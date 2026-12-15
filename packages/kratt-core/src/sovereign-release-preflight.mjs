// Release-candidate structural preflight only. Never grants execution or verifies evidence authenticity.
const SHA = /^[a-f0-9]{40}$/;
const ID = /^[a-z][a-z0-9-]{0,63}$/;
export const REQUIRED = Object.freeze(['goliath-os','cerberus','toepaera','kratt-prime','omega','jackbot','prometheus','genesis','rastik','pandora','frame-9','steel','aura','ether-net9','koljat','observatory','nexus-omnilink']);
export const LINKS = Object.freeze([
 ['frame-9','goliath-os'],['frame-9','kratt-prime'],['goliath-os','cerberus'],
 ['goliath-os','kratt-prime'],['kratt-prime','prometheus'],['kratt-prime','pandora'],
 ['toepaera','cerberus'],['cerberus','omega'],['omega','jackbot'],['jackbot','omega'],
 ['omega','genesis'],['jackbot','ether-net9'],['ether-net9','jackbot'],
 ['steel','aura'],['steel','jackbot'],['rastik','toepaera'],['koljat','goliath-os'],
 ...REQUIRED.filter(x=>x!=='observatory').map(x=>[x,'observatory'])
].map(Object.freeze));
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const nonempty = x => typeof x === 'string' && x.trim().length > 0;
const validSha = x => typeof x === 'string' && SHA.test(x);
const validId = x => typeof x === 'string' && ID.test(x);
const repo = x => typeof x === 'string' && /^(github\.com|gitlab\.com)\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(x) && !x.split('/').some(s=>s==='.'||s==='..');
const edgeKey = (a,b) => a+'>'+b;
export function preflight(input) {
 const errors=[], blockers=[];
 const error=(code,subject)=>errors.push({code,subject});
 const block=(code,subject)=>blockers.push({code,subject});
 const result=()=>({verdict:errors.length?'INVALID':blockers.length?'BLOCKED':'STRUCTURE_ONLY',admission:'DENY',errors,blockers});
 if(!object(input)||input.schemaVersion!==1||!Array.isArray(input.components)||!Array.isArray(input.links)||input.components.length>256||input.links.length>4096){
   error('INVALID_MANIFEST','manifest'); return result();
 }
 if(input.authority!=='ARHIDEKT'||input.defaultPolicy!=='DENY'||input.autoMerge!==false||input.liveFinancialOperations!==false) error('UNSAFE_POLICY','manifest');
 const byId=new Map();
 for(const c of input.components){
   if(!object(c)||!validId(c.id)){error('INVALID_COMPONENT','component');continue;}
   if(byId.has(c.id)){error('DUPLICATE_COMPONENT',c.id);continue;}
   byId.set(c.id,c);
   if(!REQUIRED.includes(c.id)) error('UNKNOWN_COMPONENT',c.id);
   if(c.supervisor!==(c.id==='goliath-os'?'ARHIDEKT':'goliath-os')) error('INVALID_SUPERVISOR',c.id);
   if(c.selfAuthorization!==false) error('SELF_AUTHORIZATION',c.id);
   if(!Array.isArray(c.hardDependencies)||c.hardDependencies.length>REQUIRED.length||c.hardDependencies.some(d=>!validId(d))||new Set(c.hardDependencies).size!==c.hardDependencies.length) error('INVALID_DEPENDENCIES',c.id);
   if(c.source===null){block('CANONICAL_SOURCE_UNRESOLVED',c.id);}
   else if(!object(c.source)||!repo(c.source.repository)||!validSha(c.source.sha)||!nonempty(c.source.version)||!nonempty(c.source.approvalRef)) error('INVALID_SOURCE_PIN',c.id);
   if(c.runtimeBinding===null) block('RUNTIME_BINDING_UNRESOLVED',c.id);
   else if(!object(c.runtimeBinding)||!nonempty(c.runtimeBinding.transportRef)||!nonempty(c.runtimeBinding.identityRef)) error('INVALID_BINDING',c.id);
 }
 for(const id of REQUIRED) if(!byId.has(id)) error('MISSING_COMPONENT',id);
 const visiting=new Set(), done=new Set();
 function visit(id){
   if(visiting.has(id)){error('HARD_DEPENDENCY_CYCLE',id);return;}
   if(done.has(id))return;
   visiting.add(id);
   const ds=byId.get(id)?.hardDependencies;
   if(Array.isArray(ds)) for(const d of ds){
     if(!validId(d)||!byId.has(d)){error('UNKNOWN_DEPENDENCY',id);continue;}
     visit(d);
   }
   visiting.delete(id);done.add(id);
 }
 for(const id of byId.keys())visit(id);
 const requiredLinks=new Set(LINKS.map(([a,b])=>edgeKey(a,b)));
 const seen=new Set();
 for(const l of input.links){
   if(!object(l)||!validId(l.from)||!validId(l.to)||!byId.has(l.from)||!byId.has(l.to)||l.from===l.to){error('INVALID_LINK','link');continue;}
   const key=edgeKey(l.from,l.to);
   if(seen.has(key)){error('DUPLICATE_LINK',key);continue;} seen.add(key);
   if(!requiredLinks.has(key))error('UNDECLARED_LINK',key);
   if(l.evidence===null){block('RUNTIME_EVIDENCE_MISSING',key);continue;}
   const e=l.evidence;
   if(!object(e)||!validSha(e.sourceSha)||!validSha(e.targetSha)||!nonempty(e.receiptRef)||!nonempty(e.verifierRef)){error('INVALID_EVIDENCE_REFERENCE',key);continue;}
   if(e.sourceSha!==byId.get(l.from).source?.sha||e.targetSha!==byId.get(l.to).source?.sha)error('STALE_EVIDENCE_PIN',key);
   // A well-formed reference is not a cryptographically verified receipt.
   block('INDEPENDENT_EVIDENCE_VERIFICATION_REQUIRED',key);
 }
 for(const key of requiredLinks)if(!seen.has(key))error('MISSING_LINK',key);
 return result();
}
