import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import {
  createGitHubOidcHostEvidenceReader,
  extractGitHubOidcEvidenceJson,
} from "../src/github-oidc-host-evidence-reader.mjs";

const RUN_ID = "51733606479";
const JOB_ID = "159928079684";
const ARTIFACT_ID = "17828122903";
const MERGE_SHA = "c".repeat(40);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit=0;bit<8;bit+=1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function u32(value){const b=Buffer.alloc(4);b.writeUInt32LE(value);return b;}
function zipEntry(name,data,flags=0x0008){
  const bytes=Buffer.from(data);
  const compressed=deflateRawSync(bytes);
  return {name,data:bytes,compressed,crc:crc32(bytes),flags,localOffset:0};
}
function makeZipFromEntries(entries){
  const localParts=[],centralParts=[];
  let offset=0;
  for(const entry of entries){
    const name=Buffer.from(entry.name,"utf8"),data=entry.data;
    const usesDescriptor=Boolean(entry.flags&8);
    const local=Buffer.alloc(30+name.length);
    local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);
    local.writeUInt16LE(entry.flags,6);local.writeUInt16LE(8,8);
    local.writeUInt32LE(usesDescriptor?0:entry.crc,14);
    local.writeUInt32LE(usesDescriptor?0:entry.compressed.length,18);
    local.writeUInt32LE(usesDescriptor?0:data.length,22);
    local.writeUInt16LE(name.length,26);local.writeUInt16LE(0,28);name.copy(local,30);
    const descriptor=usesDescriptor?Buffer.concat([Buffer.from([0x50,0x4b,0x07,0x08]),
      u32(entry.crc),u32(entry.compressed.length),u32(data.length)]):Buffer.alloc(0);
    const localBytes=Buffer.concat([local,entry.compressed,descriptor]);
    localParts.push(localBytes);
    const central=Buffer.alloc(46+name.length);
    central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);
    central.writeUInt16LE(entry.flags,8);central.writeUInt16LE(8,10);
    central.writeUInt32LE(entry.crc,16);central.writeUInt32LE(entry.compressed.length,20);
    central.writeUInt32LE(data.length,24);central.writeUInt16LE(name.length,28);
    central.writeUInt16LE(0,30);central.writeUInt16LE(0,32);central.writeUInt16LE(0,34);
    central.writeUInt32LE(offset,42);name.copy(central,46);centralParts.push(central);
    offset+=localBytes.length;
  }
  const locals=Buffer.concat(localParts),centrals=Buffer.concat(centralParts);
  const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);
  end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);
  end.writeUInt32LE(centrals.length,12);end.writeUInt32LE(locals.length,16);
  return Buffer.concat([locals,centrals,end]);
}
function zipEvidence(value, { name = "evidence.json", flags = 0x0008, extraEntries = [] } = {}) {
  const data=Buffer.from(typeof value==="string"?value:JSON.stringify(value));
  return makeZipFromEntries([
    zipEntry(name,data,flags),
    ...extraEntries.map(entry=>zipEntry(entry.name,entry.data,flags)),
  ]);
}
const evidence=()=>({
 schema:"3xtrinity.github-actions-oidc-evidence/v1",provider:"github",
 verification:"PROVIDER_VERIFIED",identityAssertionId:"github-oidc:"+"a".repeat(64),
 tokenSha256:"b".repeat(64),signingKeyId:"test-kid-2026",signatureAlgorithm:"RS256",
 repository:"antonioportfelli-boop/KRATT-PRIME",repositoryId:"1440426380",
 repositoryOwnerId:"301587961",issuer:"https://token.actions.githubusercontent.com",
 audience:"3xtrinity://kratt-prime/federation/v26.1",subject:"repo:antonioportfelli-boop/KRATT-PRIME:pull_request",
 eventName:"pull_request",workflow:"CI",
 workflowRef:"antonioportfelli-boop/KRATT-PRIME/.github/workflows/ci.yml@refs/pull/203/merge",
 runId:RUN_ID,runAttempt:"1",checkRunId:JOB_ID,runnerEnvironment:"github-hosted",
 mergeRef:"refs/pull/203/merge",mergeSha:MERGE_SHA,
 pullRequest:{number:203,headBranch:"work/v26.1/github-oidc-provenance-20261225",
  headSha:"3c20adb5c175ef61b581baf0c7b7085d65e9a080",
  baseBranch:"work/v26/federated-repository-evidence-20261225",
  baseSha:"da95c9da369904249adbb770130fca5e4b9ce0ee"},
 issuedAt:"2026-12-25T05:40:00.000Z",expiresAt:"2026-12-25T05:50:00.000Z",
 verifiedAt:"2026-12-25T05:40:05.000Z",runtimeAuthority:"NONE",productionAdmission:"DENY",
 audiencePolicy:"3xtrinity://kratt-prime/federation/v26.1",evidenceScope:"GITHUB_ACTIONS_OIDC_PROOF_ONLY",
 remoteRegistryWrite:false,secretMaterialPersisted:false,exactRepositoryPin:"1440426380",
});
const run=()=>({
 id:Number(RUN_ID),run_attempt:1,status:"completed",conclusion:"success",event:"pull_request",
 head_branch:"work/v26.1/github-oidc-provenance-20261225",head_sha:"3c20adb5c175ef61b581baf0c7b7085d65e9a080",
 path:".github/workflows/ci.yml",name:"CI",
 repository:{id:1440426380,full_name:"antonioportfelli-boop/KRATT-PRIME"},
 head_repository:{id:1440426380,full_name:"antonioportfelli-boop/KRATT-PRIME"},
});
const job=()=>({
 id:Number(JOB_ID),run_id:Number(RUN_ID),name:"GitHub Actions OIDC source identity proof",
 status:"completed",conclusion:"success",head_sha:"3c20adb5c175ef61b581baf0c7b7085d65e9a080",
});
function harness() {
 const archive=zipEvidence(evidence());
 const artifact={
  id:Number(ARTIFACT_ID),name:"github-oidc-provenance-"+RUN_ID,expired:false,
  digest:"sha256:"+digest(archive),
  workflow_run:{id:Number(RUN_ID),repository_id:1440426380,head_repository_id:1440426380,
   head_branch:"work/v26.1/github-oidc-provenance-20261225",head_sha:"3c20adb5c175ef61b581baf0c7b7085d65e9a080"},
 };
 let received=null;
 const calls=[];
 const ledger={async record(input){
  received=input;
  return {status:"RECORDED",duplicate:false,
   receipt:{receiptId:"e".repeat(64),bindingDigest:"f".repeat(64)},
   snapshot:{ledgerReceipts:1}};
 }};
 const adapter=createGitHubOidcHostEvidenceReader({
  async readWorkflowRun(id){calls.push(["run",id]);return run();},
  async readWorkflowRunJobs(id){calls.push(["jobs",id]);return {jobs:[job()]};},
  async readWorkflowRunArtifacts(id){calls.push(["artifacts",id]);return {artifacts:[artifact]};},
  async downloadWorkflowArtifact(id){calls.push(["download",id]);return archive;},
  ledger,
 });
 return {adapter,archive,artifact,received:()=>received,calls,
  request:{runId:RUN_ID,runAttempt:"1",jobId:JOB_ID}};
}

test("extracts root-level GitHub OIDC evidence.json from a data-descriptor ZIP",()=>{
 const payload=evidence(),archive=zipEvidence(payload);
 const result=extractGitHubOidcEvidenceJson(archive);
 assert.deepEqual(result.evidence,payload);
 assert.equal(result.evidenceSha256,digest(Buffer.from(JSON.stringify(payload))));
 assert.equal(result.archiveBytes,archive.length);
});

test("orchestrates authenticated run, job, artifact reads and records only after digest verification",async()=>{
 const h=harness();
 const result=await h.adapter.recordFromRun(h.request);
 assert.equal(result.status,"RECORDED");
 assert.equal(result.duplicate,false);
 assert.equal(result.receiptId,"e".repeat(64));
 assert.equal(result.artifactId,ARTIFACT_ID);
 assert.equal(result.artifactDigest,digest(h.archive));
 assert.equal(result.runtimeAuthority,"NONE");
 assert.equal(result.productionAdmission,"DENY");
 assert.deepEqual(h.calls,[["run",RUN_ID],["jobs",RUN_ID],["artifacts",RUN_ID],["download",ARTIFACT_ID]]);
 assert.equal(h.received().evidence.runId,RUN_ID);
 assert.equal(h.received().run.id,Number(RUN_ID));
 assert.equal(h.received().job.id,Number(JOB_ID));
 assert.equal(h.received().artifact.id,Number(ARTIFACT_ID));
});

test("rejects provider digest mismatch before ledger intake",async()=>{
 const h=harness();h.artifact.digest="sha256:"+"0".repeat(64);
 await assert.rejects(h.adapter.recordFromRun(h.request),/ARTIFACT_ARCHIVE_DIGEST_MISMATCH/);
 assert.equal(h.received(),null);
});

test("rejects unsuccessful workflow run before requesting jobs or artifacts",async()=>{
 const h=harness();
 h.adapter=createGitHubOidcHostEvidenceReader({
  async readWorkflowRun(){return {...run(),conclusion:"failure"};},
  async readWorkflowRunJobs(){throw new Error("must not be called");},
  async readWorkflowRunArtifacts(){throw new Error("must not be called");},
  async downloadWorkflowArtifact(){throw new Error("must not be called");},
  ledger:{async record(){throw new Error("must not be called");}},
 });
 await assert.rejects(h.adapter.recordFromRun(h.request),/WORKFLOW_RUN_NOT_SUCCESSFUL/);
});

test("requires exactly one successful dedicated OIDC job",async()=>{
 for(const jobs of [
  [],[job(),job()],
  [{...job(),name:"ordinary-build"}],
  [{...job(),conclusion:"failure"}],
  [{...job(),run_id:999}],
 ]) {
  const h=harness();
  h.adapter=createGitHubOidcHostEvidenceReader({
   async readWorkflowRun(){return run();},async readWorkflowRunJobs(){return jobs;},
   async readWorkflowRunArtifacts(){throw new Error("must not be called");},
   async downloadWorkflowArtifact(){throw new Error("must not be called");},
   ledger:{async record(){throw new Error("must not be called");}},
  });
  await assert.rejects(h.adapter.recordFromRun(h.request),/OIDC_JOB_/);
 }
});

test("requires unique, unexpired artifact from exact run and repository",async()=>{
 for(const change of [
  a=>{a.expired=true;},
  a=>{a.workflow_run.id=42;},
  a=>{a.workflow_run.repository_id=42;},
  a=>{a.workflow_run.head_repository_id=42;},
 ]) {
  const h=harness();change(h.artifact);
  await assert.rejects(h.adapter.recordFromRun(h.request),/OIDC_ARTIFACT_METADATA_INVALID|OIDC_ARTIFACT_NOT_UNIQUE/);
 }
 const h=harness();
 h.adapter=createGitHubOidcHostEvidenceReader({
  async readWorkflowRun(){return run();},async readWorkflowRunJobs(){return [job()];},
  async readWorkflowRunArtifacts(){return [h.artifact,{...h.artifact,id:ARTIFACT_ID+"1"}];},
  async downloadWorkflowArtifact(){throw new Error("must not be called");},
  ledger:{async record(){throw new Error("must not be called");}},
 });
 await assert.rejects(h.adapter.recordFromRun(h.request),/OIDC_ARTIFACT_NOT_UNIQUE/);
});

test("evidence run, attempt and check-run must match lookup tuple",async()=>{
 for(const key of ["runId","runAttempt","checkRunId"]) {
  const h=harness();const e=evidence();
  e[key]=key==="runId"?"42":key==="runAttempt"?"2":"42";
  const archive=zipEvidence(e);h.artifact.digest="sha256:"+digest(archive);
  h.adapter=createGitHubOidcHostEvidenceReader({
   async readWorkflowRun(){return run();},async readWorkflowRunJobs(){return [job()];},
   async readWorkflowRunArtifacts(){return [h.artifact];},
   async downloadWorkflowArtifact(){return archive;},
   ledger:{async record(){throw new Error("must not be called");}},
  });
  await assert.rejects(h.adapter.recordFromRun(h.request),/EVIDENCE_LOOKUP_BINDING_MISMATCH/);
 }
});

test("rejects unsafe ZIP names, multiple entries, corrupt CRC and oversized expansion",()=>{
 const payload=evidence();
 assert.throws(()=>extractGitHubOidcEvidenceJson(zipEvidence(payload,{name:"../evidence.json"})),/ZIP_ENTRY_NAME_INVALID/);
 assert.throws(()=>extractGitHubOidcEvidenceJson(zipEvidence(payload,{extraEntries:[{name:"other.json",data:"{}"}]})),/ZIP_LAYOUT_UNSUPPORTED/);
 const corrupt=zipEvidence(payload);corrupt[50]^=0xff;
 assert.throws(()=>extractGitHubOidcEvidenceJson(corrupt),/ZIP_DECOMPRESSION_FAILED|ZIP_CONTENT_INTEGRITY_FAILED/);
 const large=zipEvidence(payload),eocd=large.length-22,centralOffset=large.readUInt32LE(eocd+16);
 large.writeUInt32LE(128*1024,centralOffset+24);
 assert.throws(()=>extractGitHubOidcEvidenceJson(large),/ZIP_ENTRY_METADATA_INVALID/);
});

test("rejects secret-bearing, unpinned-scope and malformed evidence JSON",()=>{
 const secret={...evidence(),access_token:"do-not-store"};
 assert.throws(()=>extractGitHubOidcEvidenceJson(zipEvidence(secret)),/EVIDENCE_SCHEMA_INVALID/);
 const badScope={...evidence(),evidenceScope:"GENERAL"};
 assert.throws(()=>extractGitHubOidcEvidenceJson(zipEvidence(badScope)),/EVIDENCE_SCHEMA_INVALID/);
 const badWrite={...evidence(),remoteRegistryWrite:true};
 assert.throws(()=>extractGitHubOidcEvidenceJson(zipEvidence(badWrite)),/EVIDENCE_SCHEMA_INVALID/);
 assert.throws(()=>extractGitHubOidcEvidenceJson(zipEvidence("{broken")),/EVIDENCE_JSON_INVALID/);
});

test("refuses unbounded archives and incomplete host adapter contracts",()=>{
 const archive=zipEvidence(evidence());
 assert.throws(()=>extractGitHubOidcEvidenceJson(archive,{
  maxArchiveBytes:128,maxCompressedBytes:128,maxEvidenceBytes:64,
 }),/ARCHIVE_SIZE_INVALID/);
 assert.throws(()=>createGitHubOidcHostEvidenceReader({}),/HOST_READER_CONTRACT_REQUIRED/);
});
