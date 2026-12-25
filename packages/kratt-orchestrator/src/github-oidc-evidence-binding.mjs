import { createHash } from "node:crypto";

export const GITHUB_OIDC_EVIDENCE_BINDING_POLICY = Object.freeze({
  repository: "antonioportfelli-boop/KRATT-PRIME",
  repositoryId: "1440426380", ownerId: "301587961",
  workflowPath: ".github/workflows/ci.yml", workflowName: "CI",
  jobName: "GitHub Actions OIDC source identity proof",
  issuer: "https://token.actions.githubusercontent.com",
  audience: "3xtrinity://kratt-prime/federation/v26.1",
  candidateBranch: "work/v26.1/github-oidc-provenance-20261225",
  candidateHeadSha: "3c20adb5c175ef61b581baf0c7b7085d65e9a080",
  baseBranch: "work/v26/federated-repository-evidence-20261225",
  baseSha: "da95c9da369904249adbb770130fca5e4b9ce0ee",
});
const SHA40=/^[a-f0-9]{40}$/; const SHA256=/^[a-f0-9]{64}$/;
const NUMERIC=/^[1-9][0-9]{0,19}$/;
const isRecord=v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const digest=v=>createHash("sha256").update(v).digest("hex");
function deny(code){throw new Error("GITHUB_OIDC_ARTIFACT_BINDING_"+code);}

/** Host metadata must come from authenticated GitHub READ API calls. */
export function verifyGitHubOidcArtifactBinding({
 evidence,run,job,artifact,now=()=>Date.now(),
 maxEvidenceAgeMs=24*60*60*1000,policy=GITHUB_OIDC_EVIDENCE_BINDING_POLICY,
}={}) {
 if(![evidence,run,job,artifact,policy].every(isRecord)||typeof now!=="function"||
    !Number.isSafeInteger(maxEvidenceAgeMs)||maxEvidenceAgeMs<1||
    maxEvidenceAgeMs>7*24*60*60*1000) deny("INPUT_INVALID");
 const e=evidence,pr=e.pullRequest,hostRepo=run.repository,artifactRun=artifact.workflow_run;
 const current=now(),verifiedAt=Date.parse(e.verifiedAt),issuedAt=Date.parse(e.issuedAt),expiresAt=Date.parse(e.expiresAt);
 if(e.schema!=="3xtrinity.github-actions-oidc-evidence/v1"||e.provider!=="github"||
    e.verification!=="PROVIDER_VERIFIED"||e.runtimeAuthority!=="NONE"||e.productionAdmission!=="DENY"||
    e.issuer!==policy.issuer||e.audience!==policy.audience||e.repository!==policy.repository||
    e.repositoryId!==policy.repositoryId||e.repositoryOwnerId!==policy.ownerId||
    e.audiencePolicy!==policy.audience||e.evidenceScope!=="GITHUB_ACTIONS_OIDC_PROOF_ONLY"||
    e.remoteRegistryWrite!==false||e.secretMaterialPersisted!==false||e.exactRepositoryPin!==policy.repositoryId||
    e.workflow!==policy.workflowName||typeof e.workflowRef!=="string"||
    !e.workflowRef.startsWith(policy.repository+"/"+policy.workflowPath+"@")||
    e.eventName!=="pull_request"||e.runnerEnvironment!=="github-hosted"||
    !NUMERIC.test(String(e.runId))||!NUMERIC.test(String(e.runAttempt))||
    !NUMERIC.test(String(e.checkRunId))||!SHA256.test(e.tokenSha256??"")||
    !/^github-oidc:[a-f0-9]{64}$/.test(e.identityAssertionId??"")||
    !isRecord(pr)||!Number.isSafeInteger(pr.number)||pr.number<1||
    pr.headBranch!==policy.candidateBranch||pr.headSha!==policy.candidateHeadSha||!SHA40.test(pr.headSha??"")||
    pr.baseBranch!==policy.baseBranch||pr.baseSha!==policy.baseSha||
    e.mergeRef!=="refs/pull/"+pr.number+"/merge"||!SHA40.test(e.mergeSha??"")) deny("EVIDENCE_SHAPE_OR_PIN_MISMATCH");
 if(!Number.isFinite(current)||!Number.isFinite(verifiedAt)||!Number.isFinite(issuedAt)||
    !Number.isFinite(expiresAt)||issuedAt>verifiedAt||verifiedAt>expiresAt||
    verifiedAt>current+60000||current-verifiedAt>maxEvidenceAgeMs) deny("EVIDENCE_TIME_INVALID");
 if(String(run.id)!==e.runId||String(run.run_attempt)!==e.runAttempt||
    run.status!=="completed"||run.conclusion!=="success"||run.event!=="pull_request"||
    run.head_branch!==pr.headBranch||run.head_sha!==pr.headSha||
    run.path!==policy.workflowPath||run.name!==policy.workflowName||
    String(hostRepo?.id)!==policy.repositoryId||hostRepo?.full_name!==policy.repository||
    String(run.head_repository?.id)!==policy.repositoryId||
    run.head_repository?.full_name!==policy.repository||
    String(artifactRun?.id)!==e.runId||String(artifactRun?.repository_id)!==policy.repositoryId||
    String(artifactRun?.head_repository_id)!==policy.repositoryId||
    artifactRun?.head_branch!==pr.headBranch||artifactRun?.head_sha!==pr.headSha) deny("RUN_OR_ARTIFACT_ORIGIN_MISMATCH");
 if(String(job.run_id)!==e.runId||String(job.id)!==e.checkRunId||
    job.name!==policy.jobName||job.status!=="completed"||job.conclusion!=="success"||
    (job.head_sha&&job.head_sha!==pr.headSha)) deny("OIDC_JOB_MISMATCH");
 if(artifact.expired!==false||artifact.name!=="github-oidc-provenance-"+e.runId||
    String(artifact.workflow_run?.id)!==e.runId||
    typeof artifact.digest!=="string"||!/^sha256:[a-f0-9]{64}$/.test(artifact.digest)) deny("ARTIFACT_METADATA_INVALID");
 const binding={
  schema:"3xtrinity.github-actions-oidc-artifact-binding/v1",provider:"github",
  verification:"HOST_API_BOUND",identityAssertionId:e.identityAssertionId,
  repositoryId:e.repositoryId,repository:e.repository,pullRequestNumber:pr.number,
  candidateBranch:pr.headBranch,candidateHeadSha:pr.headSha,baseBranch:pr.baseBranch,
  baseSha:pr.baseSha,mergeSha:e.mergeSha,runId:e.runId,runAttempt:e.runAttempt,
  jobId:String(job.id),checkRunId:String(job.id),artifactId:String(artifact.id),
  artifactName:artifact.name,artifactDigest:artifact.digest.slice(7),
  evidenceVerifiedAt:new Date(verifiedAt).toISOString(),boundAt:new Date(current).toISOString(),
  runtimeAuthority:"NONE",productionAdmission:"DENY",
 };
 return Object.freeze({...binding,bindingDigest:digest(JSON.stringify(binding))});
}
