import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createGitHubActionsRestReadAdapter } from "../src/github-actions-rest-read-adapter.mjs";

const RUN_ID = "51733606479";
const TOKEN = "github_test_read_token_0123456789";
const API = "https://api.github.com";
const RUN_PATH = "/repos/antonioportfelli-boop/KRATT-PRIME/actions/runs/" + RUN_ID;
const JOBS_PATH = RUN_PATH + "/jobs";
const ARTIFACTS_PATH = RUN_PATH + "/artifacts";
const digest = b => createHash("sha256").update(b).digest("hex");
const signal = () => new AbortController().signal;
const response = (body, status=200, headers={}) => new Response(body, {status,headers});

function makeAdapter(fetchImpl, calls, tokens=[]) {
  return createGitHubActionsRestReadAdapter({
    async getAccessToken() { tokens.push("called"); return TOKEN; },
    fetchImpl, nowSignal:signal,
  });
}
function runPayload() {
  return {
    id:Number(RUN_ID),
    repository:{id:1440426380,full_name:"antonioportfelli-boop/KRATT-PRIME"},
  };
}
const job = id => ({id,run_id:Number(RUN_ID),name:"job"});
const artifact = id => ({id,name:"evidence",expired:false});

test("reads a pinned GitHub Actions run using the current API version and short-lived bearer header",async()=>{
  const calls=[],tokens=[];
  const adapter=makeAdapter(async(url,init)=>{
    calls.push({url:String(url),init});
    return response(JSON.stringify(runPayload()));
  },calls,tokens);
  const run=await adapter.readWorkflowRun(RUN_ID);
  assert.equal(run.id,Number(RUN_ID));
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,API+RUN_PATH);
  assert.equal(calls[0].init.method,"GET");
  assert.equal(calls[0].init.headers.authorization,"Bearer "+TOKEN);
  assert.equal(calls[0].init.headers.accept,"application/vnd.github+json");
  assert.equal(calls[0].init.headers["x-github-api-version"],"2026-03-10");
  assert.equal(calls[0].init.redirect,"error");
  assert.equal(adapter.repositoryId,"1440426380");
  assert.equal(adapter.runtimeAuthority,"NONE");
});

test("reads every page of jobs and artifacts and rejects duplicate or missing page rows",async()=>{
  const calls=[];
  const adapter=makeAdapter(async(url,init)=>{
    const u=new URL(String(url));calls.push(u.toString());
    if(u.pathname===JOBS_PATH && !u.searchParams.has("page")){
      return response(JSON.stringify({total_count:2,jobs:[job(1)]}),200,{
        link:"<"+API+JOBS_PATH+"?per_page=100&page=2>; rel=\\"next\\"",
      });
    }
    if(u.pathname===JOBS_PATH && u.searchParams.get("page")==="2"){
      return response(JSON.stringify({total_count:2,jobs:[job(2)]}));
    }
    if(u.pathname===ARTIFACTS_PATH){
      return response(JSON.stringify({total_count:1,artifacts:[artifact(7)]}));
    }
    throw new Error("unexpected endpoint");
  },calls);
  const jobs=await adapter.readWorkflowRunJobs(RUN_ID);
  const artifacts=await adapter.readWorkflowRunArtifacts(RUN_ID);
  assert.deepEqual(jobs.jobs.map(x=>x.id),[1,2]);
  assert.equal(jobs.total_count,2);
  assert.deepEqual(artifacts.artifacts.map(x=>x.id),[7]);
  assert.equal(artifacts.total_count,1);
  assert.equal(calls.filter(x=>x.includes(JOBS_PATH)).length,2);
});

test("downloads ZIP after one pinned 302 redirect without forwarding bearer credentials",async()=>{
  const calls=[],archive=Buffer.from("bounded zip bytes");
  const location="https://prodout0001.blob.core.windows.net/container/artifact.zip?sig=short-lived";
  const adapter=makeAdapter(async(url,init)=>{
    calls.push({url:String(url),init});
    if(String(url)===API+"/repos/antonioportfelli-boop/KRATT-PRIME/actions/artifacts/77/zip"){
      return response(null,302,{location});
    }
    if(String(url)===location) return response(archive,200,{"content-length":String(archive.length)});
    throw new Error("unexpected endpoint");
  },calls);
  const result=await adapter.downloadWorkflowArtifact("77");
  assert.deepEqual(result,archive);
  assert.equal(calls.length,2);
  assert.equal(calls[0].init.headers.authorization,"Bearer "+TOKEN);
  assert.equal(calls[0].init.redirect,"manual");
  assert.equal(calls[1].init.headers.authorization,undefined);
  assert.equal(calls[1].init.headers.accept,"application/zip");
  assert.equal(calls[1].init.redirect,"error");
});

for(const location of [
 "http://prodout.blob.core.windows.net/file.zip?sig=x",
 "https://evil.invalid/file.zip",
 "https://evil.blob.core.windows.net.evil.invalid/file.zip",
 "https://user:pass@prodout.blob.core.windows.net/file.zip",
 "https://prodout.blob.core.windows.net:444/file.zip",
 "https://prodout.blob.core.windows.net/file.zip#fragment",
]){
 test("rejects unsafe artifact redirect "+location.split("/")[2],async()=>{
  const adapter=makeAdapter(async(url,init)=>response(null,302,{location}));
  await assert.rejects(adapter.downloadWorkflowArtifact("77"),/ARTIFACT_REDIRECT_HOST_REJECTED/);
 });
}

test("rejects artifact redirect without Location and expired artifact status",async()=>{
  const missing=makeAdapter(async()=>response(null,302));
  await assert.rejects(missing.downloadWorkflowArtifact("77"),/ARTIFACT_REDIRECT_MISSING_LOCATION/);
  const expired=makeAdapter(async()=>response(null,410));
  await assert.rejects(expired.downloadWorkflowArtifact("77"),/ARTIFACT_EXPIRED/);
});

test("rejects unexpected second redirect from blob storage",async()=>{
 let calls=0;
 const adapter=makeAdapter(async()=>{
  calls+=1;
  return calls===1
    ? response(null,302,{location:"https://prodout.blob.core.windows.net/file?sig=x"})
    : response(null,302,{location:"https://other.blob.core.windows.net/file?sig=y"});
 });
 await assert.rejects(adapter.downloadWorkflowArtifact("77"),/ARTIFACT_BLOB_STATUS_INVALID/);
});

test("rejects wrong repository identity and unsafe workflow run ids",async()=>{
 const wrong=makeAdapter(async()=>response(JSON.stringify({
  id:Number(RUN_ID),repository:{id:9,full_name:"attacker/repo"},
 })));
 await assert.rejects(wrong.readWorkflowRun(RUN_ID),/RUN_REPOSITORY_IDENTITY_MISMATCH/);
 await assert.rejects(wrong.readWorkflowRun("../1"),/ID_INVALID/);
});

test("rejects cross-origin or path-swapped pagination links",async()=>{
 for(const link of [
  "<https://evil.invalid/jobs?page=2&per_page=100>; rel=\\"next\\"",
  "<"+API+"/repos/attacker/repo/actions/runs/"+RUN_ID+"/jobs?page=2&per_page=100>; rel=\\"next\\"",
  "<"+API+JOBS_PATH+"?page=9&per_page=100>; rel=\\"next\\"",
 ]) {
  const adapter=makeAdapter(async()=>response(JSON.stringify({total_count:2,jobs:[job(1)]}),200,{link}));
  await assert.rejects(adapter.readWorkflowRunJobs(RUN_ID),/PAGINATION_LINK_NOT_PINNED|API_URL_NOT_PINNED/);
 }
});

test("rejects collection count mismatch, duplicate identifiers and pagination loops",async()=>{
 const mismatch=makeAdapter(async()=>response(JSON.stringify({total_count:2,jobs:[job(1)]})));
 await assert.rejects(mismatch.readWorkflowRunJobs(RUN_ID),/API_COLLECTION_INCOMPLETE/);
 const duplicate=makeAdapter(async()=>response(JSON.stringify({total_count:2,jobs:[job(1),job(1)]})));
 await assert.rejects(duplicate.readWorkflowRunJobs(RUN_ID),/JOB_COLLECTION_IDENTITY_INVALID/);
 const loop=makeAdapter(async()=>response(JSON.stringify({total_count:2,jobs:[job(1)]}),200,{
  link:"<"+API+JOBS_PATH+"?page=2&per_page=100>; rel=\\"next\\"",
 }));
 const original=loop.readWorkflowRunJobs;
 const noNext=makeAdapter(async(url)=>response(JSON.stringify({total_count:2,jobs:[job(1)]}),200,{
  link:"<"+API+JOBS_PATH+"?page=2&per_page=100>; rel=\\"next\\"",
 }));
 await assert.rejects(noNext.readWorkflowRunJobs(RUN_ID),/PAGINATION_LINK_NOT_PINNED|API_COLLECTION_INCOMPLETE/);
});

test("bounds JSON and artifact response bodies",async()=>{
 const tooLarge=makeAdapter(async()=>response("{}",200,{"content-length":String(2*1024*1024)}));
 await assert.rejects(tooLarge.readWorkflowRun(RUN_ID),/API_JSON_TOO_LARGE/);
 const blobLarge=makeAdapter(async(url)=>String(url)===API+"/repos/antonioportfelli-boop/KRATT-PRIME/actions/artifacts/77/zip"
   ? response(null,302,{location:"https://prodout.blob.core.windows.net/a?sig=x"})
   : response("x".repeat(1024*1024+1),200,{"content-length":String(1024*1024+1)}));
 await assert.rejects(blobLarge.downloadWorkflowArtifact("77"),/ARTIFACT_ARCHIVE_TOO_LARGE/);
});

test("never leaks token, authorization material, or signed URL in outward errors",async()=>{
 const adapter=makeAdapter(async()=>{throw new Error("Bearer "+TOKEN+" https://api.github.com/private?token=hidden");});
 await assert.rejects(adapter.readWorkflowRun(RUN_ID),error=>{
  assert.equal(error.message,"GITHUB_ACTIONS_REST_READ_API_REQUEST_FAILED");
  assert.equal(error.message.includes(TOKEN),false);
  assert.equal(error.message.includes("hidden"),false);
  return true;
 });
});

test("rejects missing token providers and empty token results",async()=>{
 assert.throws(()=>createGitHubActionsRestReadAdapter({}),/CONFIGURATION_INVALID/);
 const bad=makeAdapter(async()=>response(JSON.stringify(runPayload())));
 // Override is not possible by design; the dedicated constructor path is tested below.
 const invalid=createGitHubActionsRestReadAdapter({
  async getAccessToken(){return "";},fetchImpl:async()=>response("{}"),nowSignal:signal,
 });
 await assert.rejects(invalid.readWorkflowRun(RUN_ID),/TOKEN_PROVIDER_INVALID/);
 assert.equal(typeof bad.readWorkflowRun,"function");
});
