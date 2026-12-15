import { exact, digest, isId, isSha, validWindow, CIA_VERSION } from './sovereign-cia-trust.mjs';
import { REQUIRED, LINKS } from './sovereign-release-preflight.mjs';

const VERSION='sovereign-crf/v1';
const repo=/^(github\.com|gitlab\.com)\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/;
const safeRepo=s=>typeof s==='string'&&s.length<=256&&repo.test(s)&&!s.split('/').some(x=>x==='.'||x==='..');
const safePath=s=>typeof s==='string'&&s.length<=256&&(s==='.'||/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(s)&&!s.split('/').some(x=>x==='.'||x==='..'));
const pin=p=>exact(p,['repository','sha','modulePath'])&&safeRepo(p.repository)&&isSha(p.sha)&&safePath(p.modulePath);
const key=p=>p.repository+'@'+p.sha+':'+p.modulePath;
const bad=reason=>Object.freeze({status:'BLOCKED',reason,admission:'DENY',runtimeVerified:false});
export function validateFederationManifest(m){
 try{
  if(!exact(m,['version','tenant','releaseId','revision','components','defaultPolicy','autoMerge','liveFinancialOperations'])||
   m.version!==VERSION||!isId(m.tenant)||!isId(m.releaseId)||!Number.isSafeInteger(m.revision)||m.revision<1||
   m.defaultPolicy!=='DENY'||m.autoMerge!==false||m.liveFinancialOperations!==false||
   !Array.isArray(m.components)||m.components.length!==REQUIRED.length)return false;
  const seen=new Set(), approved=new Set();
  for(const c of m.components){
   if(!exact(c,['id','candidates','selected'])||!REQUIRED.includes(c.id)||seen.has(c.id)||
    !Array.isArray(c.candidates)||c.candidates.length>16||!c.candidates.every(pin)||
    new Set(c.candidates.map(key)).size!==c.candidates.length)return false;
   seen.add(c.id);
   if(c.selected!==null){
    if(!pin(c.selected)||!c.candidates.some(p=>key(p)===key(c.selected))||approved.has(key(c.selected)))return false;
    approved.add(key(c.selected));
   }
  }
  return true;
 }catch{return false;}
}

/** A source approval is not runtime identity, deployment provenance or execution.
 * Root trust and its release pin must be authenticated by the local host.
 * minimumRevision is a trusted durable floor, not supplied by the candidate. */
export function verifyFederationRelease(manifest,approval,host){
 try{
  if(!validateFederationManifest(manifest)||host?.tenant!==manifest.tenant||
   !Number.isSafeInteger(host.minimumRevision)||host.minimumRevision<1||
   manifest.revision<host.minimumRevision||!isSha(host.rootSourceSha))return bad('CRF_MANIFEST_OR_FLOOR');
  const b=approval?.body;
  if(!exact(b,['version','keyId','issuedAt','expiresAt','tenant','manifestDigest','revision','decision'])||
   b.version!==CIA_VERSION||b.tenant!==manifest.tenant||b.revision!==manifest.revision||
   b.decision!=='APPROVE_SOURCE_SELECTION'||b.manifestDigest!==digest('crf-release',manifest)||
   !validWindow(b,host.now)||host.trust?.verify('crf-release-approval',approval,{component:'ARHIDEKT',tenant:manifest.tenant,sourceSha:host.rootSourceSha,now:host.now})!==true)
   return bad('CRF_ROOT_APPROVAL_REQUIRED');
  const unresolved=manifest.components.filter(c=>c.selected===null).map(c=>c.id);
  return Object.freeze({status:unresolved.length?'PARTIAL_SOURCE_APPROVAL':'SOURCE_APPROVAL_ONLY',admission:'DENY',
   runtimeVerified:false,manifestDigest:b.manifestDigest,unresolved:Object.freeze(unresolved)});
 }catch{return bad('CRF_INVALID_OR_UNAVAILABLE');}
}

/** Two endpoint signatures over the same observation, bound to a host-issued
 * challenge and approved source pins. No execution authority, no self-attestation
 * substitutes, and no claim that a signed observation proves deployed code. */
export function verifyFederationLink(manifest,approval,observation,statements,host){
 try{
  const release=verifyFederationRelease(manifest,approval,host);
  if(release.status==='BLOCKED'||!exact(observation,['source','destination','challenge','receiptDigest','manifestDigest'])||
   !LINKS.some(([a,b])=>a===observation.source&&b===observation.destination)||
   typeof host.challenge!=='string'||!/^[a-f0-9]{64}$/.test(host.challenge)||observation.challenge!==host.challenge||
   typeof observation.receiptDigest!=='string'||!/^sha256:[a-f0-9]{64}$/.test(observation.receiptDigest)||
   observation.manifestDigest!==release.manifestDigest||!exact(statements,['source','destination']))return bad('CRF_LINK_SCOPE');
  const selected=role=>manifest.components.find(c=>c.id===role)?.selected;
  const h=digest('crf-link-observation',observation);
  for(const side of ['source','destination']){
   const role=observation[side], p=selected(role), s=statements[side], b=s?.body;
   if(!p||!exact(b,['version','keyId','issuedAt','expiresAt','tenant','role','observationDigest'])||
    b.version!==CIA_VERSION||b.role!==role||b.tenant!==manifest.tenant||b.observationDigest!==h||
    b.expiresAt>approval.body.expiresAt||!validWindow(b,host.now)||
    host.trust.verify('crf-link-observation',s,{component:role,tenant:manifest.tenant,sourceSha:p.sha,now:host.now})!==true)
     return bad('CRF_PEER_PROOF_REQUIRED');
  }
  return Object.freeze({status:'DUAL_SIGNATURE_PROOF_ONLY',admission:'DENY',runtimeVerified:false,observationDigest:h});
 }catch{return bad('CRF_INVALID_OR_UNAVAILABLE');}
}
