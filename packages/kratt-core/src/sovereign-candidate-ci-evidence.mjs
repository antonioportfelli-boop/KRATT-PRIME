import { CIA_VERSION, digest, exact, isDigest, isId, isSha, isTime } from './sovereign-cia-trust.mjs';
import { validCiPin, verifyCiProvenance } from './sovereign-ci-provenance.mjs';

export const CANDIDATE_CI_POLICY = 'kratt-candidate-ci-evidence-policy/v1';
export const CANDIDATE_CI_POLICY_DOMAIN = 'kratt-candidate-ci-evidence-policy-v1';
const DOMAIN = 'kratt-candidate-ci-evidence-v1';
const DENIED = Object.freeze({status:'UNVERIFIED',admission:'DENY',productionAdmission:'DENY',dispatchAllowed:false});
const CAP = 16 * 1024 * 1024;

function validPolicy(p, now) {
  return exact(p,['schema','tenantIdentity','revision','candidateManifestDigest','sourceTree','expiresAt','ciPin']) &&
    p.schema === CANDIDATE_CI_POLICY && isId(p.tenantIdentity) &&
    Number.isSafeInteger(p.revision) && p.revision > 0 &&
    isDigest(p.candidateManifestDigest) && isSha(p.sourceTree) && isTime(p.expiresAt) &&
    now < p.expiresAt && validCiPin(p.ciPin) && p.ciPin.provider === 'github';
}

function sameAnchor(a,b) {
  return a?.revoked === false && b.revoked === false && a.kid === b.kid &&
    a.issuer === b.issuer && a.publicKey === b.publicKey;
}

/**
 * Host-only evidence primitive. The host resolves the approved candidate
 * policy, repository-scoped read grant and enrolled provider key independently.
 * A request can supply only an OIDC token and archive bytes. Source/graph,
 * test provenance and approval are separate gates; this is never admission.
 */
export async function verifyCandidateCiEvidence(input, host) {
  try {
    if (!exact(input,['token','artifact']) || typeof input.token !== 'string' || input.token.length > 16384 ||
        !(input.artifact instanceof Uint8Array) || input.artifact.byteLength === 0 ||
        input.artifact.byteLength > CAP || input.artifact.buffer instanceof SharedArrayBuffer ||
        typeof host?.readCandidateCiPolicy !== 'function') return DENIED;
    const policy = structuredClone(host.readCandidateCiPolicy());
    if (!validPolicy(policy,Date.now())) return DENIED;
    const anchor = {...host.oidcKey};
    const policyDigest = digest(CANDIDATE_CI_POLICY_DOMAIN,policy);
    const ci = await verifyCiProvenance({token:input.token,artifact:Buffer.from(input.artifact)},{
      ciPin:policy.ciPin,sourceTree:policy.sourceTree,oidcKey:anchor,requiredRunner:host.requiredRunner,
      credentialProvider:host.credentialProvider,fetchImpl:host.fetchImpl,
    });
    const after = structuredClone(host.readCandidateCiPolicy());
    if (ci.status !== 'WORKFLOW_VERIFIED' || ci.sourceTree !== policy.sourceTree ||
        !validPolicy(after,Date.now()) || digest(CANDIDATE_CI_POLICY_DOMAIN,after) !== policyDigest ||
        !sameAnchor(host.oidcKey,anchor)) return DENIED;
    const expiresAt = Math.min(policy.expiresAt,ci.expiresAt);
    if (!isTime(expiresAt) || Date.now() >= expiresAt) return DENIED;
    const p = policy.ciPin;
    const receipt = {
      schema:'kratt-candidate-ci-evidence/v1',status:'WORKFLOW_ARTIFACT_VERIFIED',
      candidateManifestDigest:policy.candidateManifestDigest,tenantIdentity:policy.tenantIdentity,
      policyRevision:policy.revision,policyDigest,canonicalizationScheme:CIA_VERSION,
      digestAlgorithm:'sha256',domainSeparator:DOMAIN,
      provider:p.provider,repositoryId:p.repositoryId,repositoryPath:p.repositoryPath,
      sourceCommit:p.commitSHA,sourceTree:policy.sourceTree,workflowRevision:p.workflowRevision,
      workflowIdentity:p.workflowIdentity,workflowRef:p.workflowRef,runId:p.executionRunId,
      attempt:p.executionAttempt,observedJobId:p.jobId,artifactId:p.artifactId,
      artifactDigest:p.artifactDigest,issuer:ci.issuer,issuerKeyId:anchor.kid,expiresAt,
      artifactScope:'WORKFLOW_RUN_ARCHIVE',admission:'DENY',productionAdmission:'DENY',dispatchAllowed:false,
    };
    return Object.freeze({...receipt,receiptDigest:digest(DOMAIN,receipt)});
  } catch { return DENIED; }
}
