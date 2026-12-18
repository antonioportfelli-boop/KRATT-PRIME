import { EvidenceLedger,EVIDENCE_LEDGER_SCHEMA,verifyEvidenceChain } from './evidence-ledger.mjs';
import { digest,exact,isId,isSha,isDigest,validWindow,signStatement } from './sovereign-cia-trust.mjs';
import { verifyCiProvenance } from './sovereign-ci-provenance.mjs';

export const evidenceStates=Object.freeze(['CONFIRMED_IN_SOURCE','CONFIRMED_BY_TEST','CONFIRMED_BY_CI',
 'CONFIRMED_BY_INTEGRATION_TEST','CONFIRMED_IN_SANDBOX','DOCUMENTED_ONLY','UNVERIFIED','NOT_CONNECTED','NOT_RUN','FAILED','BLOCKED']);
const fields=['recordId','source','sourceIdentity','sourceCommit','artifactDigest','observedAt',
 'verificationMethod','verificationScope','verificationResult','verifierIdentity','tenantId'];
const kind='w03-evidence';
function scoped(r,h){
 return exact(r,fields)&&isId(r.recordId)&&isId(r.source)&&isId(r.sourceIdentity)&&
  isId(r.verificationMethod)&&isId(r.tenantId)&&isDigest(r.artifactDigest)&&isSha(r.sourceCommit)&&
  r.verifierIdentity==='toepaera'&&r.verificationScope==='w03.sandbox'&&
  evidenceStates.includes(r.verificationResult)&&
  ['tenantId','source','sourceIdentity','sourceCommit','artifactDigest','verificationScope','verificationMethod'].every(k=>r[k]===h[k])&&
  Array.isArray(h.revoked)&&!h.revoked.includes(r.recordId)&&
  Number.isSafeInteger(h.now)&&Number.isSafeInteger(r.observedAt)&&r.observedAt<=h.now&&h.now-r.observedAt<60000;
}
async function provenance(r,h){
 if(r.verificationResult==='CONFIRMED_BY_CI'){
  const p=h.ciHost?.ciPin;
  if(!p||p.commitSHA!==r.sourceCommit||p.provider+'.com:'+p.repositoryId!==r.sourceIdentity||
    p.artifactDigest!==r.artifactDigest||r.verificationMethod!=='provider-oidc')return false;
  return (await verifyCiProvenance(h.ciInput,h.ciHost)).status==='WORKFLOW_VERIFIED';
 }
 if(r.verificationResult==='CONFIRMED_IN_SANDBOX')
  return r.verificationMethod==='native-drc'&&typeof h.verifyNative==='function'&&
    await h.verifyNative(Object.freeze({...r}))===true;
 return true;
}
function event(statement){
 const r=statement.body.record;
 return {schemaVersion:EVIDENCE_LEDGER_SCHEMA,eventId:r.recordId,eventType:'w03.verification',
  actorId:r.verifierIdentity,occurredAt:new Date(r.observedAt).toISOString(),subject:r.source,
  decision:'OBSERVED',artifactDigest:r.artifactDigest,
  sourceRef:{provider:r.sourceIdentity.split('.')[0],resource:r.sourceIdentity,revision:r.sourceCommit},
  metadata:{statement}};
}
// Use the existing ledger's entryHash as recordDigest. The external head
// prevents suffix truncation. No second execution journal or admission token.
export function createEvidenceProjection(){
 const ledger=new EvidenceLedger();
 return Object.freeze({
  async append(input,h,privateKey){
   const record=structuredClone(input);
   if(!scoped(record,h)||!await provenance(record,h)||ledger.size>=256)throw Error('W03_EVIDENCE_SCOPE');
   const previousRecordDigest='sha256:'+ledger.verify().headHash;
   const statement=signStatement(kind,{record,keyId:h.keyId,previousRecordDigest,
    issuedAt:record.observedAt,expiresAt:record.observedAt+60000},privateKey);
   if(!h.trust.verify(kind,statement,{tenant:h.tenantId,sourceSha:h.verifierSha,component:'toepaera',now:h.now}))
    throw Error('W03_EVIDENCE_SIGNER');
   const saved=ledger.append(event(statement));
   if(!saved.ok)throw Error('W03_EVIDENCE_APPEND');
   return {recordDigest:'sha256:'+saved.entry.entryHash,previousRecordDigest};
  },
  entries:()=>ledger.list({limit:256}).entries
 });
}
export async function verifyProjection(entries,expectedHead,h){
 try{
  if(!Array.isArray(entries)||!entries.length||entries.length>256||!isDigest(expectedHead))return false;
  const copy=structuredClone(entries),chain=verifyEvidenceChain(copy),seen=new Set();
  if(!chain.ok||expectedHead!=='sha256:'+chain.headHash)return false;
  for(const entry of copy){
   const s=entry.event.metadata.statement,b=s.body,r=b.record;
   if(!exact(b,['record','keyId','previousRecordDigest','issuedAt','expiresAt'])||
    b.previousRecordDigest!=='sha256:'+entry.previousHash||b.issuedAt!==r.observedAt||
    b.expiresAt!==b.issuedAt+60000||!validWindow(b,h.now)||seen.has(r.recordId)||!scoped(r,h)||
    digest('w03-entry',event(s))!==digest('w03-entry',entry.event)||
    !h.trust.verify(kind,s,{tenant:h.tenantId,sourceSha:h.verifierSha,component:'toepaera',now:h.now})||
    !await provenance(r,h))return false;
   seen.add(r.recordId);
  }
  return true;
 }catch{return false;}
}
