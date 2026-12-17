import { CIA_VERSION, exact, isId, isSha, validWindow, within, digest } from './sovereign-cia-trust.mjs';
import { LINKS } from './sovereign-release-preflight.mjs';

const FIELDS=Object.freeze(['version','keyId','issuedAt','expiresAt','tenant','workloadId','nodeId','agentId',
 'component','sourceSha','audience','audienceSha','certificateFingerprint','workloadKeyId','trustRevision','capability']);
const fp=v=>typeof v==='string'&&/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(v);
const deny=()=>Object.freeze({status:'DENIED',admission:'DENY'});

/** Host-provisioned signed workload enrollment, scoped to a verified transport
 * peer, exact revision and capability. This is not a SPIFFE or OIDC adapter,
 * external identity federation, process attestation or an execution grant.
 * The caller must obtain peerFingerprint from authenticated transport, never wire JSON.
 */
export function verifyWorkloadBinding(enrollment,{trust,pins,tenant,now,peerRole,peerFingerprint,
 audience,capability,nodeId,agentId,claim}={}){
 try{
  if(!exact(enrollment,['body','signature'])||!exact(enrollment.body,FIELDS)||
   !exact(claim,['body','signature'])||!claim.body)return deny();
  const b=enrollment.body,q=claim.body;
  if(b.version!==CIA_VERSION||![b.keyId,b.workloadId,b.nodeId,b.agentId,b.workloadKeyId,b.tenant,b.capability].every(isId)||
   !isSha(b.sourceSha)||!isSha(b.audienceSha)||!fp(peerFingerprint)||b.certificateFingerprint!==peerFingerprint||
   b.tenant!==tenant||b.component!==peerRole||b.audience!==audience||b.capability!==capability||
   b.nodeId!==nodeId||b.agentId!==agentId||!LINKS.some(([s,d])=>s===b.component&&d===b.audience)||
   b.sourceSha!==pins?.[b.component]||b.audienceSha!==pins?.[b.audience]||
   !Number.isSafeInteger(b.trustRevision)||b.trustRevision!==trust?.revision||
   !validWindow(b,now)||!validWindow(q,now)||!within(q,b)||
   q.keyId!==b.workloadKeyId||q.tenant!==tenant||q.sourceSha!==b.sourceSha||q.destinationSha!==b.audienceSha||
   q.trustRevision!==b.trustRevision||!isSha(pins?.ARHIDEKT)||
   trust.verify('workload-enrollment',enrollment,{component:'ARHIDEKT',tenant,sourceSha:pins.ARHIDEKT,now})!==true||
   trust.verify(capability,claim,{component:b.component,tenant,sourceSha:b.sourceSha,now})!==true)return deny();
  return Object.freeze({status:'WORKLOAD_BINDING_VERIFIED',workloadId:b.workloadId,
   enrollmentDigest:digest('workload-enrollment-record',enrollment),admission:'DENY',runtimeVerified:false});
 }catch{return deny();}
}
