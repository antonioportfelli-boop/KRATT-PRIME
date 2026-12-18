import { sandboxRegistry } from '../nexus/w03-registry.mjs';
import { digest,exact,isId } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { verifyAuthority } from '../../../kratt-core/src/w03-source-authority.mjs';
import { verifyNonce } from '../../../kratt-core/src/sovereign-nonce-ledger.mjs';

// Explicitly scoped sandbox bindings. Never infer a canonical repository from a SHA.
const components=['frame-9','kratt-prime','goliath-os'];
export function enrollNative(c,trust,now=Date.now()){
 const {native:n,tenant,pins}=c;
 const rootSourceSha=pins.ARHIDEKT;
 const host={tenant,trust,now,rootSourceSha};
 if(!exact(n.pins,components)||!exact(n.approvals,components)||!exact(n.observed,components)||
  new Set(components.map(r=>n.pins[r].leafFingerprint)).size!==3||
  new Set(components.map(r=>n.pins[r].providerInstance+':'+n.pins[r].immutableRepositoryId)).size!==3)
   throw Error('W03_COMPONENT_SET');
 const catalog=sandboxRegistry(n.pins);
 for(const role of catalog.order){
  if(catalog.resolve(role).status!=='BLOCKED')throw Error('W03_GLOBAL_AUTHORITY_FORBIDDEN');
  const pin=n.pins[role];
  const result=verifyAuthority(n.approvals[role],n.observed[role],{...host,pin,revoked:n.revoked,
   approvalEvidenceId:n.approvalEvidenceId});
  if(result.status!=='SOURCE_PINNED'||pin.componentId!==role||pin.commitSha!==pins[role])throw Error('W03_SOURCE_BINDING');
 }
 const b=n.nonce.body;
 if(!verifyNonce(n.nonce,host)||b.manifestDigest!==digest('w03-manifest',n.pins)||
   b.policyDigest!==digest('w03-policy',c.context)||b.operation!=='frame9.snapshot.read'||
   b.challenge!==c.expected.challenge||b.evidenceDigest!==n.grantDigest||!isId(n.instanceId))
    throw Error('W03_CHALLENGE_BINDING');
 return {tenant,trust,pins,minimumTrustRevision:c.minimumRevision,challenge:b.challenge,
  expectedRuntimeInstanceId:n.instanceId,expectedBuildDigest:n.pins['kratt-prime'].artifactDigest,
  frameDigest:n.pins['frame-9'].artifactDigest,sourceIdentity:n.pins['frame-9'].providerInstance+':'+n.pins['frame-9'].immutableRepositoryId,
  correlationId:b.requestId,metadata:{...c.frame9Observation,sequence:1,eventId:b.nonceId,correlationId:b.requestId}};
}
