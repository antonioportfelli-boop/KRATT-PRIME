import test from "node:test";
import assert from "node:assert/strict";
import { createGovernedOpenAIInferenceAdapter } from "../src/adapters/openai-governed-inference.mjs";
import { prepareOpenAIResponsesRequest } from "../src/adapters/openai-responses-contract.mjs";
import { canonicalTaskDigest } from "../../kratt-core/src/policy.mjs";
const limits = {allowedModels:["test-model"],maxInputBytes:128,maxOutputTokens:32};
const input = {model:"test-model",input:"Review evidence",maxOutputTokens:16};
const request = prepareOpenAIResponsesRequest(input,limits);
const task = {schema_version:"kratt-prime/v0.1",task_id:"task-inference",actor:"principal",
 action:"openai.responses.generate",target:{resource_type:"ai-model",resource_id:"test-model"},
 constraints:{provider:"openai",model:"test-model",inputDigest:request.requestDigest,maxOutputTokens:16},
 required_evidence:[],created_at:"2026-12-07T21:00:00Z",requested_authority:["ai.inference"],status:"PENDING"};
const idempotencyKey="kratt:"+task.task_id+":"+canonicalTaskDigest(task).slice(7);
const dispatchInput={payload:{task,principal:{id:"principal"}},idempotencyKey,
 execution:{provider:"openai",outboxId:"outbox:test",leaseToken:"lease-test",workerId:"worker",correlationId:"correlation",idempotencyKey}};
const response = () => new Response(JSON.stringify({object:"response",id:"resp_fixture",model:"test-model",status:"completed",
 error:null,incomplete_details:null,output:[{type:"message",role:"assistant",status:"completed",content:[{type:"output_text",text:"unverified"}]}],
 usage:{input_tokens:8,output_tokens:4,total_tokens:12}}),{status:200});
function host(overrides={}) {
 const trace=[]; let claimed=false;
 const options={enabled:true,limits,
  verifyOutboxIntent:async()=>{trace.push("lease");return true;},
  loadInput:async()=>input,
  authorizeInference:async b=>({decision:"ALLOW",requestDigest:b.requestDigest,taskDigest:b.taskDigest,
    principalRef:b.principalRef,inputTokenCeiling:32,accountRef:"account",authorizationRef:"authorization"}),
  reserveAndClaim:async b=>{trace.push("reserve");if(claimed)return {status:"REPLAY"};claimed=true;
    return {status:"CLAIMED",clientRequestId:b.clientRequestId,idempotencyKey:b.idempotencyKey,requestDigest:b.requestDigest,reservationId:"reservation"};},
  resolveCredential:async()=>{trace.push("credential");return "mock-key-not-real-123";},
  fetchImpl:async(url,init)=>{trace.push("fetch");assert.equal(url,"https://api.openai.com/v1/responses");
    assert.equal(init.redirect,"error");assert.equal(init.method,"POST");assert.equal(init.body,request.body);return response();},
  commitVerifiedOutcome:async({binding,result})=>{trace.push("commit");return {status:"VERIFIED",clientRequestId:binding.clientRequestId,requestDigest:binding.requestDigest,
    responseDigest:result.responseDigest,reservationId:binding.reservationId,receiptDigest:"sha256:"+"a".repeat(64)};},
  markUncertain:async()=>{trace.push("uncertain");},...overrides};
 return {trace,adapter:createGovernedOpenAIInferenceAdapter(options)};
}
test("disabled by default and incomplete host composition denied",async()=>{
 assert.equal((await createGovernedOpenAIInferenceAdapter().dispatch(dispatchInput)).code,"OPENAI_INFERENCE_DISABLED");
 assert.throws(()=>createGovernedOpenAIInferenceAdapter({enabled:true}),/OPENAI_TRUSTED_HOST_PORTS_REQUIRED/);
});
test("authorized one-attempt transport returns only verified receipt",async()=>{
 const {trace,adapter}=host(); const result=await adapter.dispatch(dispatchInput);
 assert.equal(result.status,"completed"); assert.deepEqual(trace,["lease","credential","lease","reserve","lease","fetch","lease","commit"]);
 assert.equal(Object.hasOwn(result,"outputText"),false);
 assert.equal((await adapter.dispatch(dispatchInput)).code,"OPENAI_RESERVATION_OR_REPLAY_DENIED");
 assert.equal(trace.filter(x=>x==="fetch").length,1);
});
test("wrong principal, input digest or lease never reserves",async()=>{
 const {trace,adapter}=host({loadInput:async()=>({...input,input:"modified"})});
 assert.equal((await adapter.dispatch(dispatchInput)).code,"OPENAI_REQUEST_BINDING_INVALID");
 assert.deepEqual(trace,["lease"]);
 const denied=host({verifyOutboxIntent:async()=>false});
 assert.equal((await denied.adapter.dispatch(dispatchInput)).code,"OPENAI_INTENT_DENIED");
 assert.deepEqual(denied.trace,[]);
});
test("policy denial prevents credential resolution and budget denial prevents dispatch",async()=>{
 const denied=host({authorizeInference:async()=>({decision:"DENY"})});
 assert.equal((await denied.adapter.dispatch(dispatchInput)).code,"OPENAI_ADMISSION_DENIED");
 assert.deepEqual(denied.trace,["lease"]);
 const budget=host({reserveAndClaim:async()=>({status:"DENIED"})});
 assert.equal((await budget.adapter.dispatch(dispatchInput)).code,"OPENAI_RESERVATION_OR_REPLAY_DENIED");
 assert.deepEqual(budget.trace,["lease","credential","lease"]);
});
test("ambiguous network error holds permanent claim and no second POST",async()=>{
 let calls=0; const {trace,adapter}=host({fetchImpl:async()=>{calls++;throw new Error("secret upstream error");}});
 assert.deepEqual(await adapter.dispatch(dispatchInput),{status:"failed",code:"OPENAI_RECONCILIATION_REQUIRED"});
 assert.ok(trace.includes("uncertain"));
 await adapter.dispatch(dispatchInput);assert.equal(calls,1);
});
test("lost reservation response is treated as uncertain and cannot trigger a second POST",async()=>{
 let committed=false, reservationCalls=0;
 const {trace,adapter}=host({reserveAndClaim:async b=>{
  reservationCalls++;
  if(!committed){committed=true;throw new Error("response lost after durable commit");}
  return {status:"REPLAY"};
 }});
 assert.deepEqual(await adapter.dispatch(dispatchInput),{status:"failed",code:"OPENAI_RECONCILIATION_REQUIRED"});
 assert.ok(trace.includes("uncertain"));
 assert.ok(trace.includes("credential"));
 assert.ok(!trace.includes("fetch"));
 assert.equal((await adapter.dispatch(dispatchInput)).code,"OPENAI_RESERVATION_OR_REPLAY_DENIED");
 assert.equal(reservationCalls,2);
 assert.equal(trace.filter(x=>x==="fetch").length,0);
});
test("malformed claimed reservation is reconciled, not classified as a safe denial",async()=>{
 const {trace,adapter}=host({reserveAndClaim:async()=>({status:"CLAIMED",idempotencyKey:"wrong"})});
 assert.deepEqual(await adapter.dispatch(dispatchInput),{status:"failed",code:"OPENAI_RECONCILIATION_REQUIRED"});
 assert.ok(trace.includes("uncertain"));
 assert.ok(trace.includes("credential"));
 assert.ok(!trace.includes("fetch"));
});
test("evidence failure is not completion; oversized body is blocked",async()=>{
 const evidence=host({commitVerifiedOutcome:async()=>({status:"VERIFIED"})});
 assert.equal((await evidence.adapter.dispatch(dispatchInput)).code,"OPENAI_RECONCILIATION_REQUIRED");
 const oversized=host({maxResponseBytes:1024,fetchImpl:async()=>new Response("x".repeat(1025))});
 assert.equal((await oversized.adapter.dispatch(dispatchInput)).code,"OPENAI_RECONCILIATION_REQUIRED");
 assert.ok(!oversized.trace.includes("commit"));
});
test("concurrent delivery admits only one claim",async()=>{
 const {trace,adapter}=host();const results=await Promise.all([adapter.dispatch(dispatchInput),adapter.dispatch(dispatchInput)]);
 assert.equal(results.filter(x=>x.status==="completed").length,1);
 assert.equal(trace.filter(x=>x==="fetch").length,1);
});
test("a mismatched claim trace never reaches transport or uses a foreign reservation in reconciliation",async()=>{
 let observed;
 const {trace,adapter}=host({reserveAndClaim:async b=>({status:"CLAIMED",clientRequestId:"wrong",reservationId:"foreign",
   requestDigest:b.requestDigest,idempotencyKey:b.idempotencyKey}),markUncertain:async event=>{observed=event;}});
 assert.equal((await adapter.dispatch(dispatchInput)).code,"OPENAI_RECONCILIATION_REQUIRED");
 assert.equal(observed.reservationId,null);
 assert.equal(observed.claimState,"UNKNOWN");
 assert.match(observed.binding.clientRequestId,/^[0-9a-f-]{36}$/);
 assert.ok(!trace.includes("fetch"));
});

test("HTTP failure carries only a bounded provider trace into reconciliation",async()=>{
 for(const [value,expected] of [["req_123","req_123"],["x".repeat(256),null]]) {
   let event,clientId;
   const {adapter}=host({fetchImpl:async(_url,init)=>{
     clientId=init.headers["X-Client-Request-Id"];
     return new Response("untrusted upstream body",{status:503,headers:{"x-request-id":value}});
   },markUncertain:async entry=>{event=entry;}});
   assert.equal((await adapter.dispatch(dispatchInput)).code,"OPENAI_RECONCILIATION_REQUIRED");
   assert.equal(event.providerRequestId,expected);
   assert.equal(event.binding.clientRequestId,clientId);
   assert.ok(!JSON.stringify(event).includes("upstream body"));
 }
});
