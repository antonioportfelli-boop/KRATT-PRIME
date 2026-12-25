import test from "node:test";
import assert from "node:assert/strict";
import { verifyGitHubOidcArtifactBinding } from "../src/github-oidc-evidence-binding.mjs";
const now=Date.parse("2026-12-25T06:00:00.000Z");
const evidence=()=>({
 schema:"3xtrinity.github-actions-oidc-evidence/v1",provider:"github",verification:"PROVIDER_VERIFIED",
 identityAssertionId:"github-oidc:"+"a".repeat(64),tokenSha256:"b".repeat(64),
 repository:"antonioportfelli-boop/KRATT-PRIME",repositoryId:"1440426380",repositoryOwnerId:"301587961",
 audiencePolicy:"3xtrinity://kratt-prime/federation/v26.1",evidenceScope:"GITHUB_ACTIONS_OIDC_PROOF_ONLY",
 remoteRegistryWrite:false,secretMaterialPersisted:false,exactRepositoryPin:"1440426380",
 issuer:"https://token.actions.githubusercontent.com",audience:"3xtrinity://kratt-prime/federation/v26.1",
 eventName:"pull_request",workflow:"CI",
 workflowRef:"antonioportfelli-boop/KRATT-PRIME/.github/workflows/ci.yml@refs/pull/203/merge",
 runId:"51733606479",runAttempt:"1",checkRunId:"159928079684",runnerEnvironment:"github-hosted",
 mergeRef:"refs/pull/203/merge",mergeSha:"c".repeat(40),
 pullRequest:{number:203,headBranch:"work/v26.1/github-oidc-provenance-20261225",
 headSha:"3c20adb5c175ef61b581baf0c7b7085d65e9a080",
 baseBranch:"work/v26/federated-repository-evidence-20261225",baseSha:"da95c9da369904249adbb770130fca5e4b9ce0ee"},
 issuedAt:"2026-12-25T05:40:00.000Z",expiresAt:"2026-12-25T05:50:00.000Z",
 verifiedAt:"2026-12-25T05:40:05.000Z",runtimeAuthority:"NONE",productionAdmission:"DENY",
});
const run=()=>({id:51733606479,run_attempt:1,status:"completed",conclusion:"success",event:"pull_request",
 head_branch:"work/v26.1/github-oidc-provenance-20261225",head_sha:"3c20adb5c175ef61b581baf0c7b7085d65e9a080",
 path:".github/workflows/ci.yml",name:"CI",
 repository:{id:1440426380,full_name:"antonioportfelli-boop/KRATT-PRIME"},
 head_repository:{id:1440426380,full_name:"antonioportfelli-boop/KRATT-PRIME"}});
const job=()=>({id:159928079684,run_id:51733606479,name:"GitHub Actions OIDC source identity proof",
 status:"completed",conclusion:"success",head_sha:"3c20adb5c175ef61b581baf0c7b7085d65e9a080"});
const artifact=()=>({id:17828122903,name:"github-oidc-provenance-51733606479",expired:false,
 digest:"sha256:"+"d".repeat(64),workflow_run:{id:51733606479,repository_id:1440426380,
 head_repository_id:1440426380,head_branch:"work/v26.1/github-oidc-provenance-20261225",head_sha:"3c20adb5c175ef61b581baf0c7b7085d65e9a080"}});
const input=()=>({evidence:evidence(),run:run(),job:job(),artifact:artifact(),now:()=>now});
test("binds exact successful run, OIDC job, PR and artifact",()=>{
 const r=verifyGitHubOidcArtifactBinding(input());
 assert.equal(r.verification,"HOST_API_BOUND");assert.equal(r.artifactId,"17828122903");
 assert.equal(r.runtimeAuthority,"NONE");assert.match(r.bindingDigest,/^[a-f0-9]{64}$/);
 assert.notEqual(input().evidence.mergeSha,run().head_sha,"OIDC merge SHA is distinct from the API PR head SHA");
});
for(const [name,mutate] of [
 ["wrong repository",x=>{x.run.repository.id=1;}],
 ["fork head",x=>{x.run.head_repository.id=2;}],
 ["wrong candidate SHA",x=>{x.evidence.pullRequest.headSha="f".repeat(40);}],
 ["wrong base SHA",x=>{x.evidence.pullRequest.baseSha="f".repeat(40);}],
 ["wrong run ID",x=>{x.run.id=2;}],
 ["failed run",x=>{x.run.conclusion="failure";}],
 ["wrong job identity",x=>{x.job.name="build";}],
 ["failed OIDC job",x=>{x.job.conclusion="failure";}],
 ["wrong check run ID",x=>{x.job.id=3;}],
 ["expired artifact",x=>{x.artifact.expired=true;}],
 ["malformed artifact digest",x=>{x.artifact.digest="sha256:bad";}],
 ["artifact attached to another run",x=>{x.artifact.workflow_run.id=2;}],
 ["wrong issuer",x=>{x.evidence.issuer="https://attacker.invalid";}],
 ["wrong audience",x=>{x.evidence.audience="other";}],
 ["wrong audience policy",x=>{x.evidence.audiencePolicy="other";}],
 ["wrong evidence scope",x=>{x.evidence.evidenceScope="GENERAL";}],
 ["external registry write claimed",x=>{x.evidence.remoteRegistryWrite=true;}],
 ["secret persistence claimed",x=>{x.evidence.secretMaterialPersisted=true;}],
 ["wrong exact repository pin",x=>{x.evidence.exactRepositoryPin="9";}],
 ["run API merge SHA substituted for PR head SHA",x=>{x.run.head_sha=x.evidence.mergeSha;}],
 ["stale evidence replay",x=>{x.evidence.verifiedAt="2026-12-23T00:00:00.000Z";}],
 ["future verification",x=>{x.evidence.verifiedAt="2026-12-25T07:00:00.000Z";}],
 ["token expired before verification",x=>{x.evidence.expiresAt="2026-12-25T05:40:01.000Z";}],
]) test("rejects "+name,()=>{const x=input();mutate(x);assert.throws(()=>verifyGitHubOidcArtifactBinding(x),/GITHUB_OIDC_ARTIFACT_BINDING_/);});
