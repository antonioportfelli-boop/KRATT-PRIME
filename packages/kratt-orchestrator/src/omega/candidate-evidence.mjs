import { createHash } from 'node:crypto';
import { digest, exact, isDigest, isId, isSha, isTime } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { verifyCandidateCiEvidence, CANDIDATE_CI_POLICY_DOMAIN } from '../../../kratt-core/src/sovereign-candidate-ci-evidence.mjs';
import { validCiPin } from '../../../kratt-core/src/sovereign-ci-provenance.mjs';
import { validateCandidateManifest } from './verified-candidate-admission.mjs';
import { describeFunctionSource } from './function-graph.mjs';
import { attestFunctionSource } from './source-attestation.mjs';

export const POLICY = 'candidate-admission-policy-v1';
export const REBUILD = 'candidate-independent-rebuild-v1';
export const TESTS = 'candidate-independent-tests-v1';
export const OPERATION = 'candidate.admit';
export const NO_RUNTIME = Object.freeze({authority:'NONE',runtimeAuthorized:false,releaseApproved:false,
  productionAdmission:'DENY',dispatchAllowed:false});
export const DENIED = Object.freeze({status:'DENY',...NO_RUNTIME});
const positive = n => Number.isSafeInteger(n) && n > 0;
const need = ok => { if (!ok) throw Error('CANDIDATE_EVIDENCE_INVALID'); };
const policyKeys = ['tenant','revision','registryRevision','registryDigest','trustRevision','componentId',
  'rootSourceSha','builderSourceSha','reviewerSourceSha','releaseDigest','isFork','lockDigest','sourceTree',
  'ciPin','recipeDigest','suites'];
const sha256 = bytes => 'sha256:'+createHash('sha256').update(bytes).digest('hex');

function checkPolicy(p,h) {
  need(exact(p,policyKeys) && isId(p.tenant) && p.tenant === h.tenant && isId(p.componentId) &&
    [p.revision,p.registryRevision,p.trustRevision].every(positive) && h.trust.revision === p.trustRevision &&
    [p.releaseDigest,p.registryDigest,p.lockDigest,p.recipeDigest].every(isDigest) &&
    h.registry.snapshotDigest === p.registryDigest && h.rootSourceSha === p.rootSourceSha &&
    [p.rootSourceSha,p.builderSourceSha,p.reviewerSourceSha,p.sourceTree].every(isSha) &&
    typeof p.isFork === 'boolean' && validCiPin(p.ciPin) && p.ciPin.provider === 'github' &&
    ![p.builderSourceSha,p.reviewerSourceSha,p.rootSourceSha].includes(p.ciPin.commitSHA) &&
    Array.isArray(p.suites) && p.suites.length > 0 && p.suites.length <= 32 &&
    new Set(p.suites.map(s=>s.id)).size === p.suites.length &&
    p.suites.every(s=>exact(s,['id','count']) && isId(s.id) && positive(s.count)));
}

// The independently enrolled builder and test reviewer attest the same tuple.
// The policy digest covers the recipe, lock, registry, exact CI pin and suite
// counts. The manifest covers every selected function through its graph.
export function witnessSubject(manifestDigest,policyDigest,reportDigest) {
  return digest('candidate-witness-subject-v1',{manifestDigest,policyDigest,reportDigest});
}

function verifyWitness(statement,kind,component,sourceSha,subjectDigest,host,now) {
  const b = statement.body;
  need(exact(b,['keyId','tenant','subjectDigest','issuedAt','expiresAt']) &&
    b.tenant === host.tenant && b.subjectDigest === subjectDigest &&
    host.trust.verify(kind,statement,{tenant:host.tenant,component,sourceSha,now}) === true);
  return b.expiresAt;
}

function checkResults(report,p) {
  const ci = p.ciPin;
  need(exact(report,['runId','attempt','jobId','sourceCommit','artifactDigest','suites']) &&
    report.runId === ci.executionRunId && report.attempt === ci.executionAttempt &&
    report.jobId === ci.jobId && report.sourceCommit === ci.commitSHA && report.artifactDigest === ci.artifactDigest &&
    Array.isArray(report.suites) && report.suites.length === p.suites.length);
  for (const [i,suite] of report.suites.entries()) {
    need(exact(suite,['id','passed','failed','skipped','cancelled']) &&
      suite.id === p.suites[i].id && suite.passed === p.suites[i].count &&
      suite.failed === 0 && suite.skipped === 0 && suite.cancelled === 0);
  }
  return digest('candidate-test-report-v1',report);
}

// Never accept a serialized verification result. A host invokes this again
// during admission. All I/O comes from trusted adapters installed by the host.
export async function inspectCandidate(input,host) {
  need(exact(input,['manifestJson','estimateJson','graphJson']));
  const {manifestJson,estimateJson,graphJson} = input;
  const h = {...host};
  const p = structuredClone(h.readPolicy());
  checkPolicy(p,h);
  const policyDigest = digest(POLICY,p);
  const nomination = validateCandidateManifest(manifestJson,{graphJson,estimateJson,hostRegistry:h.registry,
    tenantIdentity:h.tenant,policyDigest,now:Date.now()});
  const manifestDigest = nomination.candidateManifestDigest;
  const m = JSON.parse(manifestJson);
  const cp = structuredClone(h.readCandidateCiPolicy());
  const ciPolicyDigest = digest(CANDIDATE_CI_POLICY_DOMAIN,cp);
  const pin = p.ciPin;
  const source = m.sourceRepositoryPins[0];
  need(m.sourceRepositoryPins.length === 1 && source.provider === 'github' &&
    source.repositoryId === pin.repositoryId && source.repositoryCanonicalName === pin.repositoryPath &&
    source.commitSha === pin.commitSHA && source.treeHash === p.sourceTree &&
    cp.sourceTree === p.sourceTree && cp.candidateManifestDigest === manifestDigest &&
    cp.tenantIdentity === p.tenant && cp.revision === p.revision &&
    digest('sovereign-ci-pin-v1',pin) === digest('sovereign-ci-pin-v1',cp.ciPin) &&
    m.dependencyManifestDigest === p.lockDigest && m.buildEvidenceReferences.length === 1 &&
    m.buildEvidenceReferences[0] === pin.artifactDigest && m.testEvidenceReferences.length === 1);
  const key = {...h.oidcKey};
  need(key.revoked === false);
  const current = () => host.trust === h.trust && host.registry === h.registry && host.pool === h.pool &&
    host.minimumRevision === h.minimumRevision &&
    host.tenant === p.tenant && host.rootSourceSha === p.rootSourceSha && host.oidcKey.revoked === false &&
    host.oidcKey.publicKey === key.publicKey && key.kid === host.oidcKey.kid && key.issuer === host.oidcKey.issuer &&
    digest(POLICY,host.readPolicy()) === policyDigest &&
    digest(CANDIDATE_CI_POLICY_DOMAIN,host.readCandidateCiPolicy()) === ciPolicyDigest;
  let deadline = m.expiryTimestamp;
  const materials = new Map();
  for (const {functionId,functionVersion,registryEntryDigest} of JSON.parse(graphJson).nodes) {
    if (materials.has(registryEntryDigest)) continue;
    const entry = describeFunctionSource(h.registry,functionId,functionVersion);
    need(entry.verificationRequirements.every(kind=>['source','build','test'].includes(kind)));
    const crf = h.readSource(functionId,functionVersion);
    need(crf.componentId === p.componentId && digest('crf-release',crf.manifest) === p.releaseDigest);
    const att = await attestFunctionSource({hostRegistry:h.registry,functionId,functionVersion,isFork:p.isFork,
      lockDigest:p.lockDigest,crf:{...crf,hostSnapshot:()=>({tenant:h.tenant,trust:h.trust,
        minimumRevision:h.minimumRevision,rootSourceSha:h.rootSourceSha,now:Date.now()})}});
    need(att.verificationStatus === 'SOURCE_VERIFIED' && att.entryDigest === registryEntryDigest &&
      att.tenantIdentity === p.tenant && att.trustRevision === p.trustRevision &&
      att.sourceCommit === pin.commitSHA && att.sourceTree === p.sourceTree && att.dependencyDigest === p.lockDigest);
    deadline = Math.min(deadline,att.expiryTimestamp);
    materials.set(att.entryDigest,digest('candidate-source-material-v1',{entry:att.entryDigest,
      source:att.sourceIdentityDigest,artifact:att.sourceArtifactDigest,module:att.moduleDigest,
      snapshot:att.snapshotDigest,issuer:att.issuerIdentity}));
  }
  need(materials.size > 0);
  const ci = await verifyCandidateCiEvidence(await h.readArchive(manifestDigest),h);
  need(ci.status === 'WORKFLOW_ARTIFACT_VERIFIED' && ci.policyDigest === ciPolicyDigest &&
    ci.candidateManifestDigest === manifestDigest && ci.artifactDigest === pin.artifactDigest);
  const {bytes,build,test,report} = await h.readIndependentEvidence(manifestDigest);
  need(bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= 16*1024*1024 &&
    !(bytes.buffer instanceof SharedArrayBuffer) && sha256(bytes) === ci.artifactDigest);
  const reportDigest = checkResults(report,p);
  need(reportDigest === m.testEvidenceReferences[0]);
  const subject = witnessSubject(manifestDigest,policyDigest,reportDigest);
  const now = Date.now();
  deadline = Math.min(deadline,ci.expiresAt,
    verifyWitness(build,REBUILD,'genesis',p.builderSourceSha,subject,h,now),
    verifyWitness(test,TESTS,'rastik',p.reviewerSourceSha,subject,h,now));
  need(current() && isTime(deadline) && Date.now() < deadline);
  const evidence = {ciReceiptDigest:ci.receiptDigest,reportDigest,sourceDigest:digest('candidate-materials-v1',
    [...materials.values()].sort()),buildWitnessDigest:digest(REBUILD,build),testWitnessDigest:digest(TESTS,test)};
  const binding = Object.freeze({tenant:p.tenant,operation:OPERATION,manifestDigest,policyDigest,
    trustRevision:p.trustRevision,evidenceDigest:digest('candidate-evidence-v1',evidence)});
  const receipt = Object.freeze({...binding,...evidence,candidateId:m.candidateId,candidateVersion:m.candidateVersion,
    policyRevision:p.revision,registryRevision:p.registryRevision,registryDigest:p.registryDigest,
    repositoryId:pin.repositoryId,sourceCommit:pin.commitSHA,sourceTree:p.sourceTree,artifactDigest:ci.artifactDigest,
    workflowIdentity:pin.workflowIdentity,workflowRevision:pin.workflowRevision,runId:ci.runId,
    attempt:ci.attempt,jobId:ci.observedJobId,issuer:ci.issuer,dependencyDigest:p.lockDigest});
  return {binding,receipt,current,deadline,host:h};
}
