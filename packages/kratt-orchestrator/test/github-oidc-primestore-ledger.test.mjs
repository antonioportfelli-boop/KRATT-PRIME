import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrimeStore } from "../../kratt-core/src/prime-store.mjs";
import { createGitHubOidcPrimeStoreLedger } from "../src/github-oidc-primestore-ledger.mjs";

const now = Date.parse("2026-12-25T06:00:00.000Z");
const evidence = () => ({
  schema:"3xtrinity.github-actions-oidc-evidence/v1", provider:"github",
  verification:"PROVIDER_VERIFIED", identityAssertionId:"github-oidc:"+"a".repeat(64),
  tokenSha256:"b".repeat(64), repository:"antonioportfelli-boop/KRATT-PRIME",
  repositoryId:"1440426380", repositoryOwnerId:"301587961",
  audiencePolicy:"3xtrinity://kratt-prime/federation/v26.1",
  evidenceScope:"GITHUB_ACTIONS_OIDC_PROOF_ONLY",
  remoteRegistryWrite:false, secretMaterialPersisted:false, exactRepositoryPin:"1440426380",
  issuer:"https://token.actions.githubusercontent.com",
  audience:"3xtrinity://kratt-prime/federation/v26.1",
  eventName:"pull_request", workflow:"CI",
  workflowRef:"antonioportfelli-boop/KRATT-PRIME/.github/workflows/ci.yml@refs/pull/203/merge",
  runId:"51733606479", runAttempt:"1", checkRunId:"159928079684",
  runnerEnvironment:"github-hosted", mergeRef:"refs/pull/203/merge", mergeSha:"c".repeat(40),
  pullRequest:{
    number:203, headBranch:"work/v26.1/github-oidc-provenance-20261225",
    headSha:"3c20adb5c175ef61b581baf0c7b7085d65e9a080",
    baseBranch:"work/v26/federated-repository-evidence-20261225",
    baseSha:"da95c9da369904249adbb770130fca5e4b9ce0ee",
  },
  issuedAt:"2026-12-25T05:40:00.000Z",
  expiresAt:"2026-12-25T05:50:00.000Z",
  verifiedAt:"2026-12-25T05:40:05.000Z",
  runtimeAuthority:"NONE", productionAdmission:"DENY",
});
const run = () => ({
  id:51733606479, run_attempt:1, status:"completed", conclusion:"success",
  event:"pull_request", head_branch:"work/v26.1/github-oidc-provenance-20261225",
  head_sha:"3c20adb5c175ef61b581baf0c7b7085d65e9a080", path:".github/workflows/ci.yml", name:"CI",
  repository:{id:1440426380,full_name:"antonioportfelli-boop/KRATT-PRIME"},
  head_repository:{id:1440426380,full_name:"antonioportfelli-boop/KRATT-PRIME"},
});
const job = () => ({
  id:159928079684,run_id:51733606479,
  name:"GitHub Actions OIDC source identity proof",
  status:"completed",conclusion:"success",head_sha:"3c20adb5c175ef61b581baf0c7b7085d65e9a080",
});
const artifact = () => ({
  id:17828122903,name:"github-oidc-provenance-51733606479",
  expired:false,digest:"sha256:"+"d".repeat(64),
  workflow_run:{
    id:51733606479,repository_id:1440426380,head_repository_id:1440426380,
    head_branch:"work/v26.1/github-oidc-provenance-20261225",head_sha:"3c20adb5c175ef61b581baf0c7b7085d65e9a080",
  },
});
function input() { return {evidence:evidence(),run:run(),job:job(),artifact:artifact()}; }
async function withLedger(fn) {
  const directory=await mkdtemp(join(tmpdir(),"github-oidc-primestore-"));
  let clock=now;
  try {
    const path=join(directory,"evidence.ndjson");
    const store=new PrimeStore({path});
    const ledger=createGitHubOidcPrimeStoreLedger({store,now:()=>clock});
    await ledger.open();
    await fn({ledger,path,directory,setNow(value){clock=value;}});
  } finally { await rm(directory,{recursive:true,force:true}); }
}

test("PrimeStore ledger appends an OIDC binding receipt and exposes no authority",async()=>{
 await withLedger(async({ledger})=>{
  const result=await ledger.record(input());
  assert.equal(result.status,"RECORDED");
  assert.equal(result.duplicate,false);
  assert.equal(result.receipt.binding.verification,"HOST_API_BOUND");
  assert.equal(result.snapshot.ledgerReceipts,1);
  assert.equal(result.snapshot.externalWrites,false);
  assert.equal(result.snapshot.registryWrites,false);
  assert.equal(result.snapshot.runtimeAuthority,"NONE");
  assert.equal(result.snapshot.productionAdmission,"DENY");
 });
});

test("restores receipt and verifies PrimeStore hash chain after restart",async()=>{
 await withLedger(async({ledger,path})=>{
  const first=await ledger.record(input());
  const reopened=createGitHubOidcPrimeStoreLedger({store:new PrimeStore({path}),now:()=>now});
  const restored=await reopened.open();
  assert.equal(restored.ledgerReceipts,1);
  assert.equal(restored.latestReceipt.receiptId,first.receipt.receiptId);
  assert.equal((await reopened.verify()).journalEntries,1);
 });
});

test("identical provider evidence is idempotent across separate verification timestamps",async()=>{
 await withLedger(async({ledger,setNow})=>{
  const a=await ledger.record(input());
  setNow(now+60_000);
  const b=await ledger.record(input());
  assert.equal(a.duplicate,false);
  assert.equal(b.duplicate,true);
  assert.equal(b.receipt.receiptId,a.receipt.receiptId);
  assert.equal(b.receipt.binding.boundAt,a.receipt.binding.boundAt);
  assert.equal((await ledger.verify()).ledgerReceipts,1);
 });
});

test("same identity assertion cannot be rebound to a different artifact digest",async()=>{
 await withLedger(async({ledger})=>{
  await ledger.record(input());
  const second=input();
  second.artifact.digest="sha256:"+"e".repeat(64);
  await assert.rejects(ledger.record(second),/ASSERTION_EQUIVOCATION|RUN_REPLAY_EQUIVOCATION/);
  assert.equal((await ledger.verify()).ledgerReceipts,1);
 });
});

test("failed, stale, forked or altered source metadata cannot enter the ledger",async()=>{
 await withLedger(async({ledger})=>{
  const bad=input();bad.run.conclusion="failure";
  await assert.rejects(ledger.record(bad),/GITHUB_OIDC_ARTIFACT_BINDING_/);
  const fork=input();fork.run.head_repository.id=999;
  await assert.rejects(ledger.record(fork),/GITHUB_OIDC_ARTIFACT_BINDING_/);
  const wrongHead=input();wrongHead.evidence.pullRequest.headSha="f".repeat(40);
  await assert.rejects(ledger.record(wrongHead),/GITHUB_OIDC_ARTIFACT_BINDING_/);
  const stale=input();stale.evidence.verifiedAt="2026-12-20T00:00:00.000Z";
  await assert.rejects(ledger.record(stale),/GITHUB_OIDC_ARTIFACT_BINDING_/);
  assert.equal((await ledger.verify()).ledgerReceipts,0);
 });
});

test("malformed caller envelopes are rejected before any append",async()=>{
 await withLedger(async({ledger})=>{
  await assert.rejects(ledger.record({evidence:{}}),/RECORD_INPUT_INVALID/);
  await assert.rejects(ledger.record({...input(),rawToken:"forbidden"}),/RECORD_INPUT_INVALID/);
  assert.equal((await ledger.verify()).ledgerReceipts,0);
 });
});

test("append failure cannot produce a success receipt",async()=>{
 const store={
  async open(){return this;},async readAll(){return [];},
  async verify(){return {ok:true,count:0,headHash:"0".repeat(64)};},
  async put(){throw new Error("disk unavailable");},
 };
 const ledger=createGitHubOidcPrimeStoreLedger({store,now:()=>now});
 await ledger.open();
 await assert.rejects(ledger.record(input()),/STORE_APPEND_FAILED/);
 assert.equal((await ledger.verify()).ledgerReceipts,0);
});

test("tampered PrimeStore hash chain fails closed on restore",async()=>{
 await withLedger(async({ledger,path})=>{
  await ledger.record(input());
  const raw=await readFile(path,"utf8");
  await writeFile(path,raw.replace('"artifactDigest":"'+"d".repeat(64)+'"','"artifactDigest":"'+"e".repeat(64)+'"'),"utf8");
  const reopened=createGitHubOidcPrimeStoreLedger({store:new PrimeStore({path}),now:()=>now});
  await assert.rejects(reopened.open(),/STORE_JOURNAL_INTEGRITY_FAILURE|STORE_JOURNAL_CORRUPT/);
 });
});
