import { digest, exact, isDigest, isId, validWindow, within } from './sovereign-cia-trust.mjs';
import { reconcileTrustedEngineeringEvidence } from './sovereign-engineering-trusted-evidence.mjs';
import { verifyNonce, NONCE_KIND } from './sovereign-nonce-ledger.mjs';
import { validCiPin, verifyCiProvenance } from './sovereign-ci-provenance.mjs';

export const EXECUTION_KIND = 'sovereign-execution-v1';
export const POLICY_KIND = 'sovereign-sandbox-policy-v1';
const blocked = Object.freeze({status:'DENY',admission:'DENY',productionAdmission:'DENY'});
const pinKeys = ['provider','repositoryId','repositoryPath','commitSHA','workflowIdentity',
  'workflowRevision','executionRunId','executionAttempt','jobId','artifactDigest'];
const requestKeys = ['tenant','requestId','nonceId','challenge','operation','manifestDigest',
  'policyDigest','evidenceDigest','trustRevision'];
const attested = ['version','keyId','componentId','issuedAt','expiresAt','sourceArtifactDigest',
  'ciDigest','nonceDigest',...pinKeys,...requestKeys];
const same = (a,b,fields) => fields.every(k=>a[k] === b[k]);

// One independently observed job per sandbox decision. Never upgrade other
// captured gates or a partial source approval into a global release decision.
function matches({nonce,engineering,attestation},host,now) {
  const {policy,trust,tenant} = host;
  const p = policy.ciPin;
  const n = nonce.body;
  const a = attestation.body;
  const {capture,records,identities,releaseManifest} = engineering;
  const c = records.candidate;
  const i = identities[0].body;
  return exact(policy,['version','operation','componentId','executorKeyId','engineeringPolicyDigest','ciPin']) &&
    policy.version === POLICY_KIND && policy.operation === 'sandbox.verify' && isId(policy.executorKeyId) &&
    isDigest(policy.engineeringPolicyDigest) && validCiPin(p) &&
    verifyNonce(nonce,{...host,now}) && n.requestId === host.requestId && n.challenge === host.challenge &&
    n.operation === policy.operation && n.policyDigest === digest(POLICY_KIND,policy) &&
    n.evidenceDigest === capture.body.recordsDigest && n.manifestDigest === capture.body.manifestDigest &&
    identities.length === 1 && i.componentId === policy.componentId &&
    i.repositoryPath === p.provider+'.com/'+p.repositoryPath && same(i,p,['provider','repositoryId','commitSHA']) &&
    releaseManifest.components.filter(x=>x.selected !== null).length === 1 &&
    same(c,p,['provider','repositoryId']) && c.sourceCommit === p.commitSHA &&
    records.required.length === 1 && records.required[0] === p.jobName &&
    exact(attestation,['body','signature']) && exact(a,attested) && a.version === EXECUTION_KIND &&
    a.componentId === i.componentId && a.keyId === policy.executorKeyId &&
    same(a,n,requestKeys) && same(a,p,pinKeys) && isDigest(a.sourceArtifactDigest) &&
    a.ciDigest === digest('sovereign-ci-pin-v1',p) && a.nonceDigest === digest(NONCE_KIND,n) &&
    validWindow(a,now) && within(a,n) &&
    trust.verify(EXECUTION_KIND,attestation,{component:a.componentId,tenant,sourceSha:p.commitSHA,now}) === true;
}

// Only the host supplies authority, trust, time source (system clock), policy
// and transports. Requests carry statements and bytes, never verification flags.
export async function verifyExecutionAttestation(input,host) {
  try {
    if (!exact(input,['nonce','engineering','attestation','ci']) || !exact(input.ci,['token','artifact']) ||
        !(input.ci.artifact instanceof Uint8Array) || input.ci.artifact.byteLength > 16*1024*1024 ||
        input.ci.artifact.buffer instanceof SharedArrayBuffer ||
        !exact(input.engineering,['releaseManifest','approval','identities','capture','records'])) return blocked;
    const data = structuredClone(input);
    const h = {...host,policy:structuredClone(host.policy),oidcKey:{...host.oidcKey},now:Date.now()};
    if (!matches(data,h,h.now)) return blocked;
    const {engineering:e,attestation:{body:a}} = data;
    const r = await reconcileTrustedEngineeringEvidence({...e,host:{...h,policyDigest:h.policy.engineeringPolicyDigest}});
    if (r.status !== 'SIGNED_CAPTURE_AND_SOURCE_ACQUISITION' || r.sources.length !== 1 ||
        r.sources[0].artifactDigest !== a.sourceArtifactDigest) return blocked;
    const ci = await verifyCiProvenance(data.ci,{...h,ciPin:h.policy.ciPin});
    const expiresAt = Math.min(a.expiresAt,e.approval.body.expiresAt,e.identities[0].body.expiresAt,
      e.capture.body.expiresAt,ci.expiresAt);
    if (ci.workflowExecutionVerified !== true || !(Date.now() < expiresAt) || host.trust !== h.trust ||
        host.oidcKey.revoked !== false || host.oidcKey.publicKey !== h.oidcKey.publicKey ||
        digest(POLICY_KIND,host.policy) !== a.policyDigest) return blocked;
    const {provider,repositoryId,executionRunId,executionAttempt} = a;
    // Exclude nonce, job, subject and artifact: re-signing a run cannot create a new attempt.
    const executionDigest = digest('sovereign-attempt-v1',{provider,repositoryId,executionRunId,executionAttempt});
    return Object.freeze({status:'EVIDENCE_VERIFIED',admission:'DENY',productionAdmission:'DENY',
      attestationDigest:digest(EXECUTION_KIND,a),executionDigest,expiresAt,ci});
  } catch { return blocked; }
}
