// Captured-record reconciliation only. Never authenticates provider or admits execution.
const SHA=/^[0-9a-f]{40}$/;
const ID=/^[1-9][0-9]{0,19}$/;
const NAME=/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;
const PATH=/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/;
const REF=/^refs\/(?:heads|tags)\/[A-Za-z0-9_.\/-]+$/;
const providers=new Set(['github','gitlab']);
const plain=x=>x!==null&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype;
const exact=(x,keys)=>plain(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const str=(x,re)=>typeof x==='string'&&re.test(x);
const array=(x,max)=>Array.isArray(x)&&x.length>0&&x.length<=max&&Object.keys(x).length===x.length;
const fail=reason=>{throw new Error(reason);};
const result=(status,fields={})=>Object.freeze({status,...fields,admission:'DENY',productionAdmission:'DENY',providerAuthenticated:false});
const sourceFields=['provider','repositoryId','repositoryPath','ref','sourceCommit'];
const jobFields=['provider','repositoryId','checkedOutCommit','gate','status','passedCount','failedCount','skippedCount','testCount'];
function indexSources(rows){
 if(!array(rows,256))fail('INVALID_SOURCE_SET');
 const out=new Map();
 for(const r of rows){
  if(!exact(r,sourceFields)||!providers.has(r.provider)||!str(r.repositoryId,ID)||
   !str(r.repositoryPath,PATH)||r.repositoryPath.length>256||
   r.repositoryPath.split('/').some(p=>p==='.'||p==='..')||
   !str(r.ref,REF)||r.ref.length>256||r.ref.includes('..')||r.ref.includes('//')||
   r.ref.endsWith('/')||r.ref.endsWith('.')||r.ref.split('/').some(p=>p.startsWith('.')||p.endsWith('.lock'))||
   !str(r.sourceCommit,SHA))fail('INVALID_SOURCE_PIN');
  const key=r.provider+':'+r.repositoryId;
  if(out.has(key))fail('REPOSITORY_ID_AMBIGUOUS');
  out.set(key,r);
 }
 return out;
}
function matchSources(expected,observed){
 const a=indexSources(expected),b=indexSources(observed);
 if(a.size!==b.size)fail('REPOSITORY_SET_MISMATCH');
 for(const [key,pin] of a){
  const row=b.get(key);
  if(!row)fail('REPOSITORY_SET_MISMATCH');
  if(pin.repositoryPath!==row.repositoryPath||pin.ref!==row.ref)fail('REPOSITORY_PATH_OR_REF_MISMATCH');
  if(pin.sourceCommit!==row.sourceCommit)fail('SOURCE_COMMIT_MISMATCH');
 }
 return a;
}
function graph(edges,phases){
 if(!array(phases,128)||!phases.every(p=>str(p,NAME))||new Set(phases).size!==phases.length||
  !plain(edges))fail('INVALID_PHASE_GRAPH');
 const counts=new Map(phases.map(p=>[p,0]));
 for(const [from,children] of Object.entries(edges)){
  if(!counts.has(from)||!Array.isArray(children)||children.length>128||
   Object.keys(children).length!==children.length||new Set(children).size!==children.length||
   children.some(c=>!counts.has(c)))fail('INVALID_EDGE');
  for(const c of children)counts.set(c,counts.get(c)+1);
 }
 const queue=phases.filter(p=>counts.get(p)===0).sort(),order=[];
 while(queue.length){
  const p=queue.shift();order.push(p);
  for(const c of Object.hasOwn(edges,p)?edges[p]:[]){
   counts.set(c,counts.get(c)-1);if(counts.get(c)===0)queue.push(c);
  }
  queue.sort();
 }
 if(order.length!==phases.length)fail('DEPENDENCY_CYCLE');
 return order;
}
function verifyJobs(candidate,jobs,required){
 if(!array(required,128)||!required.every(g=>str(g,NAME))||new Set(required).size!==required.length||
  !Array.isArray(jobs)||jobs.length>4096||Object.keys(jobs).length!==jobs.length)fail('INVALID_EVIDENCE_REQUEST');
 const seen=new Set(),passed=new Set();
 for(const j of jobs){
  if(!exact(j,jobFields)||!providers.has(j.provider)||!str(j.repositoryId,ID)||
   !str(j.checkedOutCommit,SHA)||!str(j.gate,NAME)||
   !['success','failure','cancelled','skipped','pending'].includes(j.status)||
   ![j.passedCount,j.failedCount,j.skippedCount,j.testCount].every(n=>Number.isSafeInteger(n)&&n>=0)||
   !Number.isSafeInteger(j.passedCount+j.failedCount+j.skippedCount)||
   j.passedCount+j.failedCount+j.skippedCount!==j.testCount)fail('INVALID_JOB_RECORD');
  if(j.provider!==candidate.provider||j.repositoryId!==candidate.repositoryId||
   j.checkedOutCommit!==candidate.sourceCommit)continue;
  if(seen.has(j.gate))fail('AMBIGUOUS_GATE');
  seen.add(j.gate);
  if(j.status==='success'){
   if(j.passedCount===0||j.failedCount!==0||j.skippedCount!==0)fail('INVALID_SUCCESS_COUNTS');
   passed.add(j.gate);
  }
 }
 return required.filter(g=>!passed.has(g)).sort();
}
/** v2: mandatory explicit source commit pins, provider-bound jobs and safe integer counts.
 * Inputs are untrusted captured records, not authority; required gates must be selected by the host.
 */
export function reconcileEngineeringEvidence(input){
 try{
  if(!exact(input,['expected','observed','edges','phases','candidate','jobs','required'])||
   !exact(input.candidate,['provider','repositoryId','sourceCommit']))fail('INVALID_REQUEST');
  const pins=matchSources(input.expected,input.observed);
  const c=input.candidate;
  if(!providers.has(c.provider)||!str(c.repositoryId,ID)||!str(c.sourceCommit,SHA)||
   pins.get(c.provider+':'+c.repositoryId)?.sourceCommit!==c.sourceCommit)fail('CANDIDATE_NOT_PINNED');
  const order=graph(input.edges,input.phases);
  const missing=verifyJobs(c,input.jobs,input.required);
  return result(missing.length?'BLOCKED':'RECORDS_MATCH',{repositoryCount:pins.size,
   order:Object.freeze(order),missing:Object.freeze(missing),scope:'CAPTURED_RECORDS_ONLY'});
 }catch(e){
  // Only fixed validation codes are public; unexpected exceptions never echo input.
  const reason=e instanceof Error&&/^[A-Z_]{1,64}$/.test(e.message)?e.message:'RECONCILIATION_UNAVAILABLE';
  return result('BLOCKED',{reason,scope:'CAPTURED_RECORDS_ONLY'});
 }
}
