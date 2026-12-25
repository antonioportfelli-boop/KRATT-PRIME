import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrimeStore } from "../../kratt-core/src/prime-store.mjs";
import { createGitHubOidcPrimeStoreLedger } from "../src/github-oidc-primestore-ledger.mjs";
import { runGitHubOidcOfflineLedgerAudit } from "../src/github-oidc-offline-ledger-audit.mjs";

const RUN_ID="51733606479",JOB_ID="159928079684",ARTIFACT_ID="17828122903";
const HEAD_SHA="3c20adb5c175ef61b581baf0c7b7085d65e9a080";
const MERGE_SHA="739605394fd7d573c711a0a016e8473f505b9168";
const evidence=()=>({
 schema:"3xtrinity.github-actions-oidc-evidence/v1",provider:"github",
 verification:"PROVIDER_VERIFIED",identityAssertionId:"github-oidc:"+"a".repeat(64),
 tokenSha256:"b".repeat(64),signingKeyId:"github-key",signatureAlgorithm:"RS256",
 repository:"antonioportfelli-boop/KRATT-PRIME",repositoryId:"1440426380",repositoryOwnerId:"301587961",
 issuer:"https://token.actions.githubusercontent.com",audience:"3xtrinity://kratt-prime/federation/v26.1",
 subject:"repo:antonioportfelli-boop/KRATT-PRIME:pull_request",eventName:"pull_request",workflow:"CI",
 workflowRef:"antonioportfelli-boop/KRATT-PRIME/.github/workflows/ci.yml@refs/pull/203/merge",
 runId:RUN_ID,runAttempt:"1",checkRunId:JOB_ID,runnerEnvironment:"github-hosted",
 mergeRef:"refs/pull/203/merge",mergeSha:MERGE_SHA,
 pullRequest:{number:203,headBranch:"work/v26.1/github-oidc-provenance-20261225",headSha:HEAD_SHA,
  baseBranch:"work/v26/federated-repository-evidence-20261225",
  baseSha:"da95c9da369904249adbb770130fca5e4b9ce0ee"},
 issuedAt:"2026-12-25T05:40:00.000Z",expiresAt:"2026-12-25T05:50:00.000Z",
 verifiedAt:"2026-12-25T05:40:05.000Z",runtimeAuthority:"NONE",productionAdmission:"DENY",
 audiencePolicy:"3xtrinity://kratt-prime/federation/v26.1",
 evidenceScope:"GITHUB_ACTIONS_OIDC_PROOF_ONLY",
 remoteRegistryWrite:false,secretMaterialPersisted:false,exactRepositoryPin:"1440426380",
});
const run=()=>({
 id:Number(RUN_ID),run_attempt:1,status:"completed",conclusion:"success",event:"pull_request",
 head_branch:"work/v26.1/github-oidc-provenance-20261225",head_sha:HEAD_SHA,
 path:".github/workflows/ci.yml",name:"CI",
 repository:{id:1440426380,full_name:"antonioportfelli-boop/KRATT-PRIME"},
 head_repository:{id:1440426380,full_name:"antonioportfelli-boop/KRATT-PRIME"},
});
const job=()=>({id:Number(JOB_ID),run_id:Number(RUN_ID),name:"GitHub Actions OIDC source identity proof",
 status:"completed",conclusion:"success",head_sha:HEAD_SHA});
const artifact=()=>({
 id:Number(ARTIFACT_ID),name:"github-oidc-provenance-"+RUN_ID,expired:false,
 digest:"sha256:"+"d".repeat(64),
 workflow_run:{id:Number(RUN_ID),repository_id:1440426380,head_repository_id:1440426380,
  head_branch:"work/v26.1/github-oidc-provenance-20261225",head_sha:HEAD_SHA},
});
async function setup(){
 const root=await mkdtemp(join(tmpdir(),"kratt-oidc-offline-audit-"));
 const repositoryRoot=join(root,"checkout"),stateDir=join(root,"state");
 await mkdir(repositoryRoot,{recursive:true});
 await mkdir(stateDir,{recursive:true});
 const storePath=join(stateDir,"ledger.ndjson");
 return {root,repositoryRoot,stateDir,storePath};
}
async function appendValidReceipt(storePath){
 const ledger=createGitHubOidcPrimeStoreLedger({
  store:new PrimeStore({path:storePath}),
  now:()=>Date.parse("2026-12-25T06:00:00.000Z"),
 });
 await ledger.open();
 return ledger.record({evidence:evidence(),run:run(),job:job(),artifact:artifact()});
}

test("offline audit verifies the PrimeStore journal and binding receipt without network or writes",async()=>{
 const f=await setup();
 try{
  const appended=await appendValidReceipt(f.storePath);
  const before=await readFile(f.storePath,"utf8");
  const result=await runGitHubOidcOfflineLedgerAudit({
   storePath:f.storePath,repositoryRoot:f.repositoryRoot,
  });
  const after=await readFile(f.storePath,"utf8");
  assert.equal(result.status,"VERIFIED");
  assert.equal(result.repositoryId,"1440426380");
  assert.equal(result.journalEntries,1);
  assert.equal(result.ledgerReceipts,1);
  assert.equal(result.latestReceipt.receiptId,appended.receipt.receiptId);
  assert.equal(result.latestReceipt.runId,RUN_ID);
  assert.equal(result.latestReceipt.artifactId,ARTIFACT_ID);
  assert.equal(result.networkAccess,false);
  assert.equal(result.journalWrites,false);
  assert.equal(result.runtimeAuthority,"NONE");
  assert.equal(before,after,"offline audit must not mutate the PrimeStore journal");
 }finally{await rm(f.root,{recursive:true,force:true});}
});

test("empty existing journal is reported as EMPTY and remains untouched",async()=>{
 const f=await setup();
 try{
  await writeFile(f.storePath,"","utf8");
  const result=await runGitHubOidcOfflineLedgerAudit({
   storePath:f.storePath,repositoryRoot:f.repositoryRoot,
  });
  assert.equal(result.status,"EMPTY");
  assert.equal(result.journalEntries,0);
  assert.equal(result.ledgerReceipts,0);
  assert.equal(await readFile(f.storePath,"utf8"),"");
 }finally{await rm(f.root,{recursive:true,force:true});}
});

test("rejects journal hash-chain tampering",async()=>{
 const f=await setup();
 try{
  await appendValidReceipt(f.storePath);
  const raw=await readFile(f.storePath,"utf8");
  await writeFile(f.storePath,raw.replace('"artifactDigest":"'+"d".repeat(64)+'"','"artifactDigest":"'+"e".repeat(64)+'"'),"utf8");
  await assert.rejects(runGitHubOidcOfflineLedgerAudit({
   storePath:f.storePath,repositoryRoot:f.repositoryRoot,
  }),/STORE_JOURNAL_INTEGRITY_FAILURE|STORE_JOURNAL_CORRUPT/);
 }finally{await rm(f.root,{recursive:true,force:true});}
});

test("rejects malformed receipt even when the outer PrimeStore chain is valid",async()=>{
 const f=await setup();
 try{
  const store=new PrimeStore({path:f.storePath});
  await store.open();
  await store.put({
   idempotencyKey:"fake-github-oidc-receipt",
   key:"github.oidc.binding",
   value:{schemaVersion:"attacker/v1",receiptId:"a".repeat(64)},
  });
  await assert.rejects(runGitHubOidcOfflineLedgerAudit({
   storePath:f.storePath,repositoryRoot:f.repositoryRoot,
  }),/GITHUB_OIDC_PRIMESTORE_RECEIPT_SCHEMA_INVALID/);
 }finally{await rm(f.root,{recursive:true,force:true});}
});

test("rejects repository-local, symlinked and missing journal paths",async()=>{
 const f=await setup();
 try{
  const local=join(f.repositoryRoot,"tracked.ndjson");
  await assert.rejects(runGitHubOidcOfflineLedgerAudit({
   storePath:local,repositoryRoot:f.repositoryRoot,
  }),/STORE_PATH_MUST_BE_OUTSIDE_REPOSITORY/);
  const link=join(f.stateDir,"linked.ndjson");
  await symlink(local,link);
  await assert.rejects(runGitHubOidcOfflineLedgerAudit({
   storePath:link,repositoryRoot:f.repositoryRoot,
  }),/STORE_FILE_TYPE_REJECTED/);
  await assert.rejects(runGitHubOidcOfflineLedgerAudit({
   storePath:join(f.stateDir,"missing.ndjson"),repositoryRoot:f.repositoryRoot,
  }),/STORE_FILE_NOT_FOUND/);
 }finally{await rm(f.root,{recursive:true,force:true});}
});
