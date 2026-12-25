import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createGitHubOidcRestIntake } from "../src/github-oidc-rest-intake.mjs";

const RUN_ID="51733606479", JOB_ID="159928079684", ARTIFACT_ID="17828122903";
const HEAD_SHA="3c20adb5c175ef61b581baf0c7b7085d65e9a080";
const MERGE_SHA="739605394fd7d573c711a0a016e8473f505b9168";
const API="https://api.github.com";
const TOKEN="github_test_read_token_0123456789";
const hash=b=>createHash("sha256").update(b).digest("hex");
function crc32(bytes){
 let crc=0xffffffff;
 for(const byte of bytes){crc^=byte;for(let i=0;i<8;i++)crc=crc&1?0xedb88320^(crc>>>1):crc>>>1;}
 return (crc^0xffffffff)>>>0;
}
function zipStored(name,data){
 const n=Buffer.from(name),d=Buffer.from(data),crc=crc32(d);
 const local=Buffer.alloc(30+n.length+d.length);
 local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0,6);
 local.writeUInt16LE(0,8);local.writeUInt32LE(crc,14);local.writeUInt32LE(d.length,18);
 local.writeUInt32LE(d.length,22);local.writeUInt16LE(n.length,26);local.writeUInt16LE(0,28);
 n.copy(local,30);d.copy(local,30+n.length);
 const central=Buffer.alloc(46+n.length);
 central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);
 central.writeUInt16LE(0,8);central.writeUInt16LE(0,10);central.writeUInt32LE(crc,16);
 central.writeUInt32LE(d.length,20);central.writeUInt32LE(d.length,24);
 central.writeUInt16LE(n.length,28);central.writeUInt16LE(0,30);central.writeUInt16LE(0,32);
 central.writeUInt16LE(0,34);central.writeUInt32LE(0,42);n.copy(central,46);
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);
 end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(central.length,12);
 end.writeUInt32LE(local.length,16);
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
 pullRequest:{
  number:203,headBranch:"work/v26.1/github-oidc-provenance-20261225",headSha:HEAD_SHA,
  baseBranch:"work/v26/federated-repository-evidence-20261225",
  baseSha:"da95c9da369904249adbb770130fca5e4b9ce0ee",
 },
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
const job={
 id:Number(JOB_ID),run_id:Number(RUN_ID),
 name:"GitHub Actions OIDC source identity proof",
 status:"completed",conclusion:"success",head_sha:HEAD_SHA,
};
const runArtifact={
 id:Number(ARTIFACT_ID),name:"github-oidc-provenance-"+RUN_ID,expired:false,
 workflow_run:{
  id:Number(RUN_ID),repository_id:1440426380,head_repository_id:1440426380,
  head_branch:"work/v26.1/github-oidc-provenance-20261225",head_sha:HEAD_SHA,
 },
};

function harness({badDigest=false}={}){
 const archive=zipStored("evidence.json",JSON.stringify(evidence));
 const artifact={...runArtifact,digest:"sha256:"+(badDigest?"0".repeat(64):hash(archive))};
 const location="https://prodout.blob.core.windows.net/evidence.zip?sig=temporary";
 const calls=[];
 let recordInput=null;
 const ledger={async record(input){
  recordInput=input;
  return {status:"RECORDED",duplicate:false,
   receipt:{receiptId:"c".repeat(64),bindingDigest:"d".repeat(64)},
   snapshot:{ledgerReceipts:1}};
 }};
 const fetchImpl=async(url,init)=>{
  const target=String(url);calls.push({url:target,init});
  if(target===API+"/repos/antonioportfelli-boop/KRATT-PRIME/actions/runs/"+RUN_ID){
   return new Response(JSON.stringify(run),{status:200});
  }
  if(target===API+"/repos/antonioportfelli-boop/KRATT-PRIME/actions/runs/"+RUN_ID+"/jobs?per_page=100"){
   return new Response(JSON.stringify({total_count:1,jobs:[job]}),{status:200});
  }
  if(target===API+"/repos/antonioportfelli-boop/KRATT-PRIME/actions/runs/"+RUN_ID+"/artifacts?per_page=100"){
   return new Response(JSON.stringify({total_count:1,artifacts:[artifact]}),{status:200});
  }
  if(target===API+"/repos/antonioportfelli-boop/KRATT-PRIME/actions/artifacts/"+ARTIFACT_ID+"/zip"){
   return new Response(null,{status:302,headers:{location}});
  }
  if(target===location)return new Response(archive,{status:200,"headers":{"content-length":String(archive.length)}});
  throw new Error("unexpected URL");
 };
 const intake=createGitHubOidcRestIntake({
  async getAccessToken(){return TOKEN;},fetchImpl,
  nowSignal:()=>new AbortController().signal,ledger,
 });
 return {intake,calls,recordInput:()=>recordInput,archive};
}

test("one-call REST intake reads run/jobs/artifact, verifies ZIP digest and records safe evidence",async()=>{
 const h=harness();
 const result=await h.intake.recordFromRun({runId:RUN_ID,runAttempt:"1",jobId:JOB_ID});
 assert.equal(result.status,"RECORDED");
 assert.equal(result.receiptId,"c".repeat(64));
 assert.equal(result.artifactId,ARTIFACT_ID);
 assert.equal(result.artifactDigest,hash(h.archive));
 assert.equal(result.runtimeAuthority,"NONE");
 assert.equal(result.productionAdmission,"DENY");
 assert.equal(h.recordInput().evidence.runId,RUN_ID);
 assert.equal(h.recordInput().run.head_sha,HEAD_SHA);
 assert.notEqual(h.recordInput().run.head_sha,h.recordInput().evidence.mergeSha);
 assert.equal(h.recordInput().job.id,Number(JOB_ID));
 assert.equal(h.recordInput().artifact.id,Number(ARTIFACT_ID));
 assert.equal(h.intake.repositoryId,"1440426380");
 assert.equal(h.intake.permissionRequired,"Actions: read");
 const blob=h.calls.find(x=>x.url.startsWith("https://prodout.blob.core.windows.net/"));
 assert.equal(blob.init.headers.authorization,undefined);
 assert.ok(h.calls.filter(x=>x.url.startsWith(API)).every(x=>x.init.headers.authorization==="Bearer "+TOKEN));
});

test("digest mismatch fails before any PrimeStore ledger append",async()=>{
 const h=harness({badDigest:true});
 await assert.rejects(h.intake.recordFromRun({runId:RUN_ID,runAttempt:"1",jobId:JOB_ID}),
  /ARTIFACT_ARCHIVE_DIGEST_MISMATCH/);
 assert.equal(h.recordInput(),null);
});

test("caller-supplied parsed evidence and repository overrides cannot alter pinned intake",async()=>{
 const h=harness();
 const result=await h.intake.recordFromRun({
  runId:RUN_ID,runAttempt:"1",jobId:JOB_ID,
  evidence:{schema:"attacker-controlled"},repository:"evil/repo",
 });
 assert.equal(result.status,"RECORDED");
 assert.deepEqual(h.recordInput().evidence,evidence);
 assert.notEqual(h.recordInput().evidence,evidence);
 assert.equal(h.intake.repository,"antonioportfelli-boop/KRATT-PRIME");
 assert.equal(h.intake.externalWrites,false);
 assert.equal(h.intake.registryWrites,false);
});
