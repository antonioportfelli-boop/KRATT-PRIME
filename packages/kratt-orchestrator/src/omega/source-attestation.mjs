import { digest, isDigest } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { describeFunctionSource } from './function-graph.mjs';
import { verifyCrfSourceMaterial } from './sovereign-crf-checkout.mjs';

const deny = reason => Object.freeze({verificationStatus:'NOT_VERIFIED',reason,
  authority:'NONE',dispatchAllowed:false,productionAdmission:'DENY'});

/** Trusted host entry point, not a public request handler. The registry, lock
 * digest, fork policy, checkout, provider credentials and CRF trust snapshot
 * must be installed by the host. No module execution or general admission. */
export async function attestFunctionSource({
  hostRegistry,functionId,functionVersion,isFork,lockDigest,crf,
}={}) {
  try {
    const entry=describeFunctionSource(hostRegistry,functionId,functionVersion);
    if (!entry||entry.provider!=='github'||typeof isFork!=='boolean'||!isDigest(lockDigest))
      return deny('SOURCE_ATTESTATION_CONFIGURATION');
    const result=await verifyCrfSourceMaterial(crf,{...entry,isFork,lockDigest,lockPath:'package-lock.json'});
    if(result.status!=='NFC_SOURCE_CHECKOUT_MATCH') return deny(result.reason);
    const body={
      schema:'kratt-function-source-attestation/v1',verificationStatus:'SOURCE_VERIFIED',
      registrySnapshotDigest:hostRegistry.snapshotDigest,entryDigest:entry.entryDigest,
      repositoryIdentity:{provider:entry.provider,id:entry.repositoryId,path:entry.repositoryCanonicalName,isFork},
      tenantIdentity:result.tenant,sourceCommit:result.commitSHA,sourceTree:result.treeHash,
      moduleRelativePath:entry.moduleRelativePath,moduleDigest:result.moduleDigest,
      declaredExport:entry.exportName,contractDigest:entry.contractDigest,exportContractVerified:false,
      dependencyDigest:result.lockDigest,sourceIdentityDigest:result.sourceIdentityDigest,
      sourceArtifactDigest:result.sourceArtifactDigest,snapshotDigest:result.snapshotDigest,
      issuerIdentity:result.issuerKeyId,trustRevision:result.trustRevision,
      verificationTimestamp:result.verifiedAt,expiryTimestamp:result.expiry,
      buildProvenanceDigest:null,testProvenanceDigest:null,
      authority:'NONE',dispatchAllowed:false,productionAdmission:'DENY',
    };
    return Object.freeze({...body,repositoryIdentity:Object.freeze(body.repositoryIdentity),
      receiptDigest:digest('function-source-attestation-v1',body)});
  }catch{return deny('SOURCE_ATTESTATION_UNAVAILABLE');}
}
