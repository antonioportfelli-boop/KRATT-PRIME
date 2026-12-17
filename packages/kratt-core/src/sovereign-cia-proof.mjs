import { createHash } from 'node:crypto';
import { canonicalTaskDigest, evaluatePolicy } from './policy.mjs';
import { validateTaskEnvelope, validateEvidenceRecord, validateTrustedContext } from './contracts.mjs';
import { LINKS } from './sovereign-release-preflight.mjs';
import { CIA_VERSION, exact, digest, isId, isSha, isDigest, validWindow, within } from './sovereign-cia-trust.mjs';

const SCOPE=['tenant','source','destination','sourceSha','destinationSha','taskDigest','taskId','capability','nonce'];
const GRANT=['version','keyId','issuedAt','expiresAt','issuer','subject','parentDigest',...SCOPE];
const ENVELOPE=['version','keyId','issuedAt','expiresAt','grantDigest',...SCOPE];
const ATTEST=['version','keyId','issuedAt','expiresAt','tenant','envelopeDigest','decision','detailDigest'];
const RECEIPT=['version','keyId','issuedAt','expiresAt','tenant','envelopeDigest','resultDigest'];
const DENY=reason=>Object.freeze({admission:'DENY',verified:false,reason});
const same=(a,b)=>SCOPE.every(k=>a[k]===b[k]);
const shape=(b,fields)=>exact(b,fields)&&b.version===CIA_VERSION&&isId(b.keyId);
const MAX_WIRE=262144;
function wire(input){
 if(typeof input!=='string'||Buffer.byteLength(input)>MAX_WIRE)throw new TypeError('CIA_WIRE_INVALID');
 return JSON.parse(input);
}
function scopeValid(b){
 return [b.tenant,b.source,b.destination,b.taskId,b.capability,b.nonce].every(isId)&&isSha(b.sourceSha)&&isSha(b.destinationSha)&&isDigest(b.taskDigest)&&b.source!==b.destination;
}
// Host-owned additional restrictions; never grant a permission denied by CIA.
const DELEGATION_FIELDS=['source','destination','capability','targetType','targetId','maxUnits'];
function checkDelegationPolicy(policy,minimumRevision,b,task,budget){
 if(!exact(policy,['revision','rules'])||!Number.isSafeInteger(minimumRevision)||minimumRevision<1||
  !Number.isSafeInteger(policy.revision)||policy.revision<minimumRevision||
  !Array.isArray(policy.rules)||policy.rules.length>128)return false;
 const valid=policy.rules.every(r=>exact(r,DELEGATION_FIELDS)&&
  [r.source,r.destination,r.capability,r.targetType,r.targetId].every(isId)&&
  LINKS.some(([a,z])=>a===r.source&&z===r.destination)&&
  Number.isSafeInteger(r.maxUnits)&&r.maxUnits>0);
 return valid&&policy.rules.some(r=>r.source===b.source&&r.destination===b.destination&&
  r.capability===b.capability&&r.targetType===task.target.resource_type&&
  r.targetId===task.target.resource_id&&budget.units<=r.maxUnits);
}
/** Verify a signed candidate using existing KRATT policy. Never creates an execution lease.
 * host dependencies must originate from trusted composition, never from wire data.
 */
export function verifyCandidate(input,{trust,pins,tenant,now,context,readOnlyActions,resourceLimit,delegationPolicy,minimumDelegationRevision}={}){
 try {
  const p=wire(input);
  if(!exact(p,['task','envelope','grants','attestations','evidence','budget'])||!exact(p.envelope,['body','signature'])||
   !Array.isArray(p.grants)||!Array.isArray(p.evidence)||p.evidence.length>32||!exact(p.attestations,['cerberus','toepaera','pandora']))return DENY('CIA_SHAPE');
  const b=p.envelope.body;
  if(!shape(b,ENVELOPE)||!scopeValid(b)||!validWindow(b,now)||b.tenant!==tenant||
   !LINKS.some(([a,z])=>a===b.source&&z===b.destination)||
   b.sourceSha!==pins?.[b.source]||b.destinationSha!==pins?.[b.destination])return DENY('CIA_SCOPE');
  if(!trust?.verify('task',p.envelope,{component:b.source,tenant,sourceSha:b.sourceSha,now}))return DENY('CIA_TASK_SIGNATURE');
  const t=validateTaskEnvelope(p.task);
  if(!t.ok||t.value.actor!==b.source||t.value.task_id!==b.taskId||t.value.action!==b.capability||
   canonicalTaskDigest(t.value)!==b.taskDigest)return DENY('CIA_TASK_BINDING');
  const checked=validateTrustedContext(context);
  if(!checked.ok||!Array.isArray(readOnlyActions)||!readOnlyActions.includes(b.capability)||
   !checked.value.policies?.some(rule=>rule.action===b.capability&&rule.side_effect_class==='READ_ONLY'&&rule.target_types.includes(t.value.target.resource_type))||
   checked.value.policies.some(rule=>rule.action===b.capability&&rule.side_effect_class!=='READ_ONLY'))return DENY('CIA_READ_ONLY_REQUIRED');
  // Root grants are request-bound; only GOLIATH may delegate, one hop.
  const expected=b.source==='goliath-os'?[['ARHIDEKT','goliath-os']]:[['ARHIDEKT','goliath-os'],['goliath-os',b.source]];
  if(p.grants.length!==expected.length)return DENY('CIA_GRANT_DEPTH');
  let parent=null, parentDigest=null;
  for(let i=0;i<expected.length;i++){
   const g=p.grants[i], [issuer,subject]=expected[i];
   if(!exact(g,['body','signature'])||!shape(g.body,GRANT)||!same(g.body,b)||
    g.body.issuer!==issuer||g.body.subject!==subject||g.body.parentDigest!==parentDigest||
    !validWindow(g.body,now)||(parent&&!within(g.body,parent))||
    !trust.verify('grant',g,{component:issuer,tenant,sourceSha:pins?.[issuer],now}))return DENY('CIA_GRANT');
   parent=g.body;parentDigest=digest('grant-record',g);
  }
  if(!parent||!within(b,parent)||b.grantDigest!==parentDigest)return DENY('CIA_GRANT_BINDING');
  const envelopeDigest=digest('task-record',p.envelope);
  const evidence=p.evidence.map(e=>validateEvidenceRecord(e));
  if(evidence.some(e=>!e.ok)||new Set(p.evidence.map(e=>e.evidence_id)).size!==evidence.length||
   p.evidence.some(e=>e.result!=='VERIFIED'))return DENY('CIA_EVIDENCE_SHAPE');
  if(!exact(p.budget,['units','currency','reservationId'])||!Number.isSafeInteger(p.budget.units)||p.budget.units<1||
   p.budget.currency!=='compute-unit'||!isId(p.budget.reservationId)||
   !Number.isSafeInteger(resourceLimit)||p.budget.units>resourceLimit)return DENY('CIA_BUDGET');
  const scoped=delegationPolicy!==undefined||minimumDelegationRevision!==undefined;
  if(scoped&&!checkDelegationPolicy(delegationPolicy,minimumDelegationRevision,b,t.value,p.budget))
   return DENY('CIA_DELEGATION_POLICY');
  const details={cerberus:digest('policy-context',checked.value),toepaera:digest('evidence-set',p.evidence),pandora:digest('budget',p.budget)};
  for(const role of ['cerberus','toepaera','pandora']){
   const a=p.attestations[role];
   if(role===b.source||role===b.destination||!exact(a,['body','signature'])||!shape(a.body,ATTEST)||
    a.body.tenant!==tenant||a.body.envelopeDigest!==envelopeDigest||a.body.decision!=='APPROVE'||
    a.body.detailDigest!==details[role]||!within(a.body,b)||
    !trust.verify('attestation:'+role,a,{component:role,tenant,sourceSha:pins?.[role],now}))return DENY('CIA_ATTESTATION_'+role.toUpperCase());
  }
  const verified=new Set(p.evidence.map(e=>digest('evidence-record',e)));
  const decision=evaluatePolicy(t.value,p.evidence,checked.value,{now,verifyEvidence:e=>verified.has(digest('evidence-record',e))});
  if(decision.decision!=='ALLOW')return DENY('CIA_EXISTING_POLICY_'+decision.decision);
  return Object.freeze({admission:'DENY',verified:true,reason:'CIA_PROOF_ONLY',tenant,source:b.source,destination:b.destination,
   taskId:b.taskId,nonce:b.nonce,envelopeDigest,expiresAt:b.expiresAt,destinationSha:b.destinationSha,
   ...(scoped?{delegationPolicyRevision:delegationPolicy.revision,delegationPolicyDigest:digest('cia-delegation-policy',delegationPolicy)}:{})});
 }catch{return DENY('CIA_INVALID_OR_UNAVAILABLE');}
}

/** Uses existing PrimeStore contract. A proof reservation is not dispatch or execution.
 * All callers must share one authoritative journal. A duplicate or uncertain write denies.
 */
export async function reserveCandidate(input,host,store){
 const result=verifyCandidate(input,host);
 if(!result.verified)return result;
 try{
  if(typeof store?.put!=='function')return DENY('CIA_REPLAY_STORE_REQUIRED');
  // Stable across key rotations and changed nonces. Per tenant/task ID.
  const key='cia-proof-'+createHash('sha256').update(JSON.stringify([result.tenant,result.taskId])).digest('hex');
  const saved=await store.put({idempotencyKey:key,key:'cia-proof-v1',value:{envelopeDigest:result.envelopeDigest,expiresAt:result.expiresAt}});
  if(saved?.ok!==true||saved.duplicate!==false)return DENY('CIA_REPLAY_OR_UNCERTAIN');
  return Object.freeze({...result,reservation:'PROOF_RECORDED'});
 }catch{return DENY('CIA_REPLAY_STORE_FAILED');}
}

/** Verify remote peer receipt against the exact verified request and expected result bytes.
 * Receipt authenticity is not proof that a real service performed an operation.
 */
export function verifyPeerReceipt(input,proof,resultBody,{trust,now}={}){
 try{
  const r=wire(input), b=r.body;
  if(proof?.verified!==true||!exact(r,['body','signature'])||!shape(b,RECEIPT)||
   b.tenant!==proof.tenant||b.envelopeDigest!==proof.envelopeDigest||b.expiresAt>proof.expiresAt||
   b.resultDigest!==digest('result',resultBody))return false;
  return trust.verify('receipt',r,{component:proof.destination,tenant:proof.tenant,sourceSha:proof.destinationSha,now})===true;
 }catch{return false;}
}
