import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateRawSync } from "node:zlib";
import { runGitHubOidcIngestion } from "../src/github-oidc-ingestion-command.mjs";

const RUN_ID="51733606479", JOB_ID="159928079684", ARTIFACT_ID="17828122903";
const HEAD_SHA="3c20adb5c175ef61b581baf0c7b7085d65e9a080";
const MERGE_SHA="739605394fd7d573c711a0a016e8473f505b9168";
const API="https://api.github.com";
const TOKEN="github_test_read_token_0123456789";
const hash=b=>createHash("sha256").update(b).digest("hex");
function u16(v){const b=Buffer.alloc(2);b.writeUInt16LE(v);return b;}
function u32(v){const b=Buffer.alloc(4);b.writeUInt32LE(v);return b;}
function crc32(bytes){
 let crc=0xffffffff;
 for(const byte of bytes){crc^=byte;for(let i=0;i<8;i+=1)crc=crc&1?0xedb88320^(crc>>>1):crc>>>1;}
 return (crc^0xffffffff)>>>0;
}
function zipStored(name,value){
 const n=Buffer.from(name),data=Buffer.from(value),crc=crc32(data);
 const local=Buffer.alloc(30+n.length+data.length);
 local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0,6);
 local.writeUInt16LE(0,8);local.writeUInt32LE(crc,14);local.writeUInt32LE(data.length,18);
 local.writeUInt32LE(data.length,22);local.writeUInt16LE(n.length,26);local.writeUInt16LE(0,28);
 n.copy(local,30);data.copy(local,30+n.length);
 const central=Buffer.alloc(46+n.length);
 central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);
 central.writeUInt16LE(0,8);central.writeUInt16LE(0,10);central.writeUInt32LE(crc,16);
 central.writeUInt32LE(data.length,20);central.writeUInt32LE(data.length,24);
 central.writeUInt16LE(n.length,28);central.writeUInt16LE(0,30);central.writeUInt16LE(0,32);
 central.writeUInt16LE(0,34);central.writeUInt32LE(0,42);n.copy(central,46);
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);
 end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);
 end.writeUInt32LE(central.length,12);end.writeUInt32LE(local.length,16);
 return Buffer.concat([local,central,end]);
}
const evidence={
 schema:"3xtrinity.github-actions-oidc-evidence/v1",provider:"github",
 verification:"PROVIDER_VERIFIED",identityAssertionId:"github-oidc:"+"a".repeat(64),
 tokenSha256:"b".repeat(64),signingKeyId:"github-key",signatureAlgorithm:"RS256",
 repository:"antonioportfelli-boop/KRATT-PRIME",repositoryId:"1440426380",repositoryOwnerId:"301587961",
 issuer:"https://token.actions.githubusercontent.com",
 audience:"3xtrinity://kratt-prime/federation/v26.1",
 subject:"repo:antonioportfelli-boop/KRATT-PRIME:pull_request",
 eventName:"pull_request",workflow:"CI",
 workflowRef:"antonioportfelli-boop/KRATT-PRIME/.github/workflows/ci.yml@refs/pull/203/merge",
 runId:RUN_ID,runAttempt:"1",checkRunId:JOB_ID,runnerEnvironment:"github-hosted",
 mergeRef:"refs/pull/203/merge",mergeSha:MERGE_SHA,
 pullRequest:{number:203,headBranch:"work/v26.1/github-oidc-provenance-20261225",
  headSha:HEAD_SHA,baseBranch:"work/v26/federated-repository-evidence-20261225",
  baseSha:"da95c9da369904249adbb770130fca5e4b9ce0ee"},
 issuedAt:"2026-12-25T05:40:00.000Z",expiresAt:"2026-12-25T05:50:00.000Z",
 verifiedAt:"2026-12-25T05:40:05.000Z",
 runtimeAuthority:"NONE",productionAdmission:"DENY",
 audiencePolicy:"3xtrinity://kratt-prime/federation/v26.1",
 evidenceScope:"GITHUB_ACTIONS_OIDC_PROOF_ONLY",
 remoteRegistryWrite:false,secretMaterialPersisted:false,exactRepositoryPin:"1440426380",
};
const run={
 id:Number(RUN_ID),run_attempt:1,status:"completed",conclusion:"success",event:"pull_request",
 head_branch:"work/v26.1/github-oidc-provenance-20261225",head_sha:HEAD_SHA,
 path:".github/workflows/ci.yml",name:"CI",
 repository:{id:1440426380,full_name:"antonioportfelli-boop/KRATT-PRIME"},
 head_repository:{id:1440426380,full_name:"antonioportfelli-boop/KRATT-PRIME"},
};
const job={id:Number(JOB_ID),run_id:Number(RUN_ID),name:"GitHub Actions OIDC source identity proof",
 status:"completed",conclusion:"success",head_sha:HEAD_SHA};
function fixture({badDigest=false}={}){
 const archive=zipStored("evidence.json",JSON.stringify(evidence));
 const location="https://prodout.blob.core.windows.net/evidence.zip?sig=ephemeral";
 const artifact={id:Number(ARTIFACT_ID),name:"github-oidc-provenance-"+RUN_ID,
  expired:false,digest:"sha256:"+(badDigest?"0".repeat(64):hash(archive)),
  workflow_run:{id:Number(RUN_ID),repository_id:1440426380,head_repository_id:1440426380,
   head_branch:"work/v26.1/github-oidc-provenance-20261225",head_sha:HEAD_SHA}};
 const calls=[];
 const fetchImpl=async(url,init)=>{
  const target=String(url);calls.push({target,init});
  if(target===API+"/repos/antonioportfelli-boop/KRATT-PRIME/actions/runs/"+RUN_ID)
   return new Response(JSON.stringify(run),{status:200});
  if(target===API+"/repos/antonioportfelli-boop/KRATT-PRIME/actions/runs/"+RUN_ID+"/jobs?per_page=100")
   return new Response(JSON.stringify({total_count:1,jobs:[job]}),{status:200});
  if(target===API+"/repos/antonioportfelli-boop/KRATT-PRIME/actions/runs/"+RUN_ID+"/artifacts?per_page=100")
   return new Response(JSON.stringify({total_count:1,artifacts:[artifact]}),{status:200});
  if(target===API+"/repos/antonioportfelli-boop/KRATT-PRIME/actions/artifacts/"+ARTIFACT_ID+"/zip")
   return new Response(null,{status:302,headers:{location}});
  if(target===location)return new Response(archive,{status:200,headers:{"content-length":String(archive.length)}});
  throw new Error("unexpected request");
 };
 return {fetchImpl,calls,archive};
}
async function withFixture(options,fn){
 const root=await mkdtemp(join(tmpdir(),"kratt-oidc-operator-"));
 const repositoryRoot=join(root,"checkout");
 const storeDir=join(root,"private-state");
 await mkdir(repositoryRoot,{recursive:true});
 await mkdir(storeDir,{recursive:true,mode:0o700});
 const env={
  GITHUB_TOKEN:TOKEN,
  KRATT_OIDC_RUN_ID:RUN_ID,
  KRATT_OIDC_RUN_ATTEMPT:"1",
  KRATT_OIDC_JOB_ID:JOB_ID,
  KRATT_OIDC_PRIMESTORE_PATH:join(storeDir,"evidence.ndjson"),
 };
 try { await fn({root,repositoryRoot,storeDir,env,...fixture(options)}); }
 finally { await rm(root,{recursive:true,force:true}); }
}

test("operator command reads pinned GitHub run and persists safe receipt outside checkout",async()=>{
 await withFixture({},async f=>{
  const result=await runGitHubOidcIngestion({
   env:f.env,repositoryRoot:f.repositoryRoot,fetchImpl:f.fetchImpl,
   now:()=>Date.parse("2026-12-25T06:00:00.000Z"),
  });
  assert.equal(result.schema,"3xtrinity.github-oidc-operator-ingestion/v1");
  assert.equal(result.status,"RECORDED");
  assert.equal(result.duplicate,false);
  assert.equal(result.runId,RUN_ID);
  assert.equal(result.jobId,JOB_ID);
  assert.equal(result.artifactId,ARTIFACT_ID);
  assert.equal(result.artifactDigest,hash(f.archive));
  assert.equal(result.ledgerReceipts,1);
  assert.equal(result.runtimeAuthority,"NONE");
  assert.equal(result.productionAdmission,"DENY");
  assert.equal(f.env.GITHUB_TOKEN,undefined);
  assert.equal(f.env.GH_TOKEN,undefined);
  assert.ok(f.calls.every(x=>x.target.startsWith(API)||x.target.startsWith("https://prodout.blob.core.windows.net/")));
  const blob=f.calls.find(x=>x.target.startsWith("https://prodout.blob.core.windows.net/"));
  assert.equal(blob.init.headers.authorization,undefined);
 });
});

test("repeat operator intake at a later time returns the first durable receipt without replay equivocation",async()=>{
 await withFixture({},async f=>{
  let clock=Date.parse("2026-12-25T06:00:00.000Z");
  const first=await runGitHubOidcIngestion({
   env:f.env,repositoryRoot:f.repositoryRoot,fetchImpl:f.fetchImpl,now:()=>clock,
  });
  const secondEnv={...f.env,GITHUB_TOKEN:TOKEN};
  clock+=90_000;
  const second=await runGitHubOidcIngestion({
   env:secondEnv,repositoryRoot:f.repositoryRoot,fetchImpl:f.fetchImpl,now:()=>clock,
  });
  assert.equal(first.status,"RECORDED");
  assert.equal(second.status,"DUPLICATE");
  assert.equal(second.duplicate,true);
  assert.equal(second.receiptId,first.receiptId);
  assert.equal(second.bindingDigest,first.bindingDigest);
  assert.equal(second.ledgerReceipts,1);
  assert.equal(secondEnv.GITHUB_TOKEN,undefined);
 });
});

test("rejects missing credentials and removes any supplied credential from env",async()=>{
 await withFixture({},async f=>{
  delete f.env.GITHUB_TOKEN;
  await assert.rejects(runGitHubOidcIngestion({env:f.env,repositoryRoot:f.repositoryRoot,fetchImpl:f.fetchImpl}),
   /GITHUB_OIDC_INGESTION_READ_TOKEN_REQUIRED/);
  assert.equal(f.env.GITHUB_TOKEN,undefined);
 });
});

test("rejects store path inside repository before any provider request",async()=>{
 await withFixture({},async f=>{
  f.env.KRATT_OIDC_PRIMESTORE_PATH=join(f.repositoryRoot,"evidence.ndjson");
  await assert.rejects(runGitHubOidcIngestion({env:f.env,repositoryRoot:f.repositoryRoot,fetchImpl:f.fetchImpl}),
   /STORE_PATH_MUST_BE_OUTSIDE_REPOSITORY/);
  assert.equal(f.calls.length,0);
 });
});

test("provider artifact digest mismatch cannot create a PrimeStore receipt",async()=>{
 await withFixture({badDigest:true},async f=>{
  await assert.rejects(runGitHubOidcIngestion({
   env:f.env,repositoryRoot:f.repositoryRoot,fetchImpl:f.fetchImpl,
   now:()=>Date.parse("2026-12-25T06:00:00.000Z"),
  }),/ARTIFACT_ARCHIVE_DIGEST_MISMATCH/);
  assert.equal(f.env.GITHUB_TOKEN,undefined);
 });
});

test("requires exact run, attempt and OIDC job lookup hints",async()=>{
 await withFixture({},async f=>{
  f.env.KRATT_OIDC_JOB_ID="../job";
  await assert.rejects(runGitHubOidcIngestion({
   env:f.env,repositoryRoot:f.repositoryRoot,fetchImpl:f.fetchImpl,
  }),/KRATT_OIDC_JOB_ID_INVALID/);
  assert.equal(f.calls.length,0);
 });
});
