import { validateEvidenceRecord, EVIDENCE_CLAIMS } from './contracts.mjs';
import { exact, digest, isId, isSha, isDigest, validWindow } from './sovereign-cia-trust.mjs';

export const CONTRADICTION_KIND='typed-evidence-claim-v1';
const fields=['version','keyId','tenant','issuedAt','expiresAt','queryDigest','record'];
const sourceFields=['sourceType','sourceId','component','sourceSha','keyId'];
const policyFields=['tenant','subject','claimType','revision','artifactDigest','maxAgeMs','minSources','sources'];
const deny=(status,details={})=>Object.freeze({status,...details,admission:'DENY',truthEstablished:false,productionAdmission:'DENY'});
const key=(a,b)=>JSON.stringify([a,b]);

/** Compares signed typed claims about one exact artifact and source revision.
 * No natural-language inference, independent source authenticity or truth claim.
 * The host provides an authenticated policy and CIA trust store.
 */
export function evaluateTypedContradiction({policy,statements,host}={}){
 try{
  if(!exact(policy,policyFields)||!isId(policy.tenant)||policy.tenant!==host?.tenant||
   !isId(policy.subject)||!EVIDENCE_CLAIMS.includes(policy.claimType)||!isSha(policy.revision)||
   !isDigest(policy.artifactDigest)||!Number.isSafeInteger(policy.maxAgeMs)||policy.maxAgeMs<1||policy.maxAgeMs>300000||
   !Number.isSafeInteger(policy.minSources)||policy.minSources<1||
   !Array.isArray(policy.sources)||policy.sources.length<policy.minSources||policy.sources.length>32||
   !Array.isArray(statements)||statements.length>32||!Number.isSafeInteger(host.now)||
   typeof host.trust?.verify!=='function')return deny('BLOCKED',{reason:'CLAIM_POLICY_INVALID'});
  const queryDigest=digest('typed-evidence-query-v1',policy);
  if(host.policyDigest!==queryDigest)return deny('BLOCKED',{reason:'CLAIM_POLICY_BINDING'});
  const sources=new Map(),keys=new Set();
  for(const source of policy.sources){
   if(!exact(source,sourceFields)||!isId(source.sourceType)||!isId(source.sourceId)||!isId(source.component)||
    !isSha(source.sourceSha)||!isId(source.keyId)||keys.has(source.keyId)||
    sources.has(key(source.sourceType,source.sourceId)))return deny('BLOCKED',{reason:'CLAIM_SOURCE_POLICY_INVALID'});
   keys.add(source.keyId);sources.set(key(source.sourceType,source.sourceId),source);
  }
  const seen=new Map(),ids=new Set(),counts={VERIFIED:0,REJECTED:0,UNAVAILABLE:0};
  for(const statement of statements){
   if(!exact(statement,['body','signature'])||!exact(statement.body,fields))return deny('BLOCKED',{reason:'CLAIM_SHAPE_INVALID'});
   const b=statement.body,checked=validateEvidenceRecord(b.record);
   if(b.version!==CONTRADICTION_KIND||b.tenant!==policy.tenant||b.queryDigest!==queryDigest||
    !validWindow(b,host.now)||!checked.ok)return deny('BLOCKED',{reason:'CLAIM_BINDING_INVALID'});
   const rec=checked.value,observed=Date.parse(rec.observed_at);
   const k=key(rec.source.source_type,rec.source.source_id),source=sources.get(k);
   if(!source||b.keyId!==source.keyId||rec.subject!==policy.subject||rec.claim_type!==policy.claimType||
    rec.source.revision!==policy.revision||rec.artifact_digest!==policy.artifactDigest||
    observed> b.issuedAt||observed<host.now-policy.maxAgeMs||
    host.trust.verify(CONTRADICTION_KIND,statement,{component:source.component,tenant:policy.tenant,sourceSha:source.sourceSha,now:host.now})!==true)
     return deny('BLOCKED',{reason:'CLAIM_SOURCE_OR_SCOPE_INVALID'});
   if(seen.has(k))return deny('BLOCKED',{reason:seen.get(k)!==rec.result?'CLAIM_SOURCE_EQUIVOCATION':'CLAIM_SOURCE_DUPLICATE'});
   if(ids.has(rec.evidence_id))return deny('BLOCKED',{reason:'CLAIM_ID_DUPLICATE'});
   seen.set(k,rec.result);ids.add(rec.evidence_id);counts[rec.result]++;
  }
  const missing=sources.size-seen.size;
  const status=counts.VERIFIED&&counts.REJECTED?'CONTRADICTORY':
   missing||counts.VERIFIED+counts.REJECTED<policy.minSources||counts.UNAVAILABLE?'INSUFFICIENT_EVIDENCE':
   counts.VERIFIED?'CONSISTENT_SUPPORT':'CONSISTENT_REJECTION';
  return deny(status,{queryDigest,registeredSources:sources.size,missingSources:missing,counts:Object.freeze(counts)});
 }catch{return deny('BLOCKED',{reason:'CLAIM_EVALUATION_UNAVAILABLE'});}
}
