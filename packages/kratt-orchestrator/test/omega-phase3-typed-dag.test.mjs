import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { attachEvidenceCardDigest } from "../../kratt-core/src/evidence-integrity.mjs";
import { PrimeStore } from "../../kratt-core/src/prime-store.mjs";
import { RATE_CAPABILITY } from "../src/omega/contract-rate.mjs";
import { createOmegaAuthority, canonicalOmegaAuthorityPayload } from "../src/omega/phase2-authority.mjs";
import { createOmegaPhase2Runtime, prepareOmegaPhase2Task } from "../src/omega/phase2-runtime.mjs";
import {
  omegaCapabilities, phase2Capabilities, PHASE2_DAG_CAPABILITY, PHASE3_TYPED_DAG_CAPABILITY,
  executePhase2Capability, preparePhase2Capability, STATISTICS_CAPABILITY, MATRIX_CAPABILITY,
  GRAPH_CAPABILITY, DEPENDENCY_CAPABILITY, CONSTRAINT_CAPABILITY, OPTIMIZATION_CAPABILITY,
  TIME_SERIES_CAPABILITY, DATA_TRANSFORM_CAPABILITY, EVIDENCE_CAPABILITY,
} from "../src/omega/phase2-capabilities.mjs";

const dag = PHASE3_TYPED_DAG_CAPABILITY;
const get = id=>phase2Capabilities.find(m=>m.capabilityId===id);
const makeNode = (id,capabilityId,args) => ({id,capabilityId,capabilityVersion:get(capabilityId).version,maxUnits:get(capabilityId).units,args});
const literal = input => Object.fromEntries(Object.entries(input).map(([key,value])=>[key,{value}]));
const ref = (node,field)=>({node,field});
const compute = input=>executePhase2Capability(dag,input);
const request = () => ({output:"rate",nodes:[
  makeNode("rate",RATE_CAPABILITY,{quantity:ref("mean","mean"),duration:{value:2}}),
  makeNode("roll",TIME_SERIES_CAPABILITY,{values:ref("affine","transformed"),window:{value:2}}),
  makeNode("mean",STATISTICS_CAPABILITY,{values:ref("roll","means")}),
  makeNode("affine",DATA_TRANSFORM_CAPABILITY,literal({values:[40,42,44],scale:2,offset:0})),
]});

test("typed four-stage graph transfers vectors and scalars deterministically without changing v1 discovery",()=>{
  const input=request();
  const prepared=preparePhase2Capability(dag,input);
  const reversed=preparePhase2Capability(dag,{...input,nodes:[...input.nodes].reverse()});
  assert.deepEqual(reversed,prepared);
  assert.equal(prepared.version,"kratt.omega-capabilities/v2");
  assert.equal(prepared.units,11);
  const result=compute(input).result;
  assert.deepEqual(result.output,{rate:42});
  assert.deepEqual(result.steps.map(step=>step.id),["affine","roll","mean","rate"]);
  assert.deepEqual(result.steps[1].result.means,[82,86]);
  assert.equal(phase2Capabilities.some(m=>m.capabilityId===dag),false);
  assert.equal(omegaCapabilities.find(m=>m.capabilityId===dag).maxFanOut,8);
  assert.throws(()=>preparePhase2Capability(PHASE2_DAG_CAPABILITY,input),/OMEGA_CAP_FIELDS/);
});

test("each of the ten registered capabilities can execute as a pinned v2 DAG node",()=>{
  const digest = c=>"sha256:"+c.repeat(64);
  const primary={receiptDigest:digest("a"),requestDigest:digest("b"),sourceCommit:"c".repeat(40)};
  const card=attachEvidenceCardDigest({schema:"3xt-omega-phase2-evidence/v1",...primary,
    authorityDigest:digest("d"),settlementDigest:digest("e"),recordedAt:"2026-12-09T00:00:00.000Z",signed:false});
  const cases = [
    [RATE_CAPABILITY,{quantity:84,duration:2}],
    [STATISTICS_CAPABILITY,{values:[1,2,3]}],
    [MATRIX_CAPABILITY,{left:[1,2],right:[2,3]}],
    [GRAPH_CAPABILITY,{adjacency:[[1],[]],from:0,to:1}],
    [DEPENDENCY_CAPABILITY,{tasks:[{id:"a",dependsOn:[],durationMs:2},{id:"b",dependsOn:["a"],durationMs:4}]}],
    [CONSTRAINT_CAPABILITY,{ranges:[{min:0,max:2,value:1}]}],
    [OPTIMIZATION_CAPABILITY,{budget:3,candidates:[{id:"one",cost:2,score:1}]}],
    [TIME_SERIES_CAPABILITY,{values:[1,2,3],window:2}],
    [DATA_TRANSFORM_CAPABILITY,{values:[1,2,3],scale:2,offset:1}],
    [EVIDENCE_CAPABILITY,{card,expected:primary}],
  ];
  for(const [id,input] of cases) {
    const direct=executePhase2Capability(id,input);
    const result=compute({output:"a",nodes:[makeNode("a",id,literal(input))]}).result;
    assert.deepEqual(result.output,direct.result,id);
    assert.equal(result.steps[0].capabilityVersion,direct.version);
  }
});

test("typed DAG rejects mismatched edges, non-pinned nodes, insufficient units, and nested getter/proxy",()=>{
  const bad=request();
  bad.nodes[0].args.quantity=ref("affine","transformed");
  assert.throws(()=>compute(bad),/OMEGA_DAG_EDGE_TYPE/);
  const wrong=request();
  wrong.nodes[0].capabilityVersion="unknown";
  assert.throws(()=>compute(wrong),/OMEGA_DAG_NODE_PIN_OR_BUDGET/);
  const short=request();
  short.nodes[0].maxUnits=0;
  assert.throws(()=>compute(short),/OMEGA_DAG_NODE_PIN_OR_BUDGET/);
  let accessed=0;
  const unsafe={get min(){accessed++;return 0;},max:2,value:1};
  for(const value of [unsafe,new Proxy(unsafe,{ownKeys(){accessed++;return ["min","max","value"];}})]) {
    const input={output:"c",nodes:[makeNode("c",CONSTRAINT_CAPABILITY,literal({ranges:[value]}))]};
    assert.throws(()=>compute(input),/OMEGA_CAP_FIELD|OMEGA_CAP_RECORD/);
  }
  assert.equal(accessed,0);
});

test("the destination checks resolved vector bounds, and cycles and aggregate cost are rejected",()=>{
  const tooWide=request();
  tooWide.nodes[3].args.values={value:Array(40).fill(42)};
  assert.throws(()=>compute(tooWide),/OMEGA_CAP_ARRAY/);
  const cycle=request();
  cycle.nodes[3].args.values=ref("roll","means");
  assert.throws(()=>compute(cycle),/OMEGA_DAG_CYCLE/);
  const expensive=Array.from({length:16},(_,i)=>makeNode("n"+i,TIME_SERIES_CAPABILITY,
    {values:i===0?{value:[42]}:ref("n"+(i-1),"means"),window:{value:1}}));
  assert.throws(()=>compute({output:"n15",nodes:expensive}),/OMEGA_DAG_BUDGET_OR_DUPLICATE/);
});

test("each node is limited to eight outgoing uses, including repeated input references",()=>{
  const chain=count=>{
    const nodes=[makeNode("shared",STATISTICS_CAPABILITY,literal({values:[84]}))];
    for(let i=0;i<count;i++) nodes.push(makeNode("n"+i,RATE_CAPABILITY,{
      quantity:ref("shared","mean"),duration:i===0?{value:2}:ref("n"+(i-1),"rate")
    }));
    return {output:"n"+(count-1),nodes};
  };
  assert.equal(compute(chain(8)).result.output.rate,2);
  assert.throws(()=>compute(chain(9)),/OMEGA_DAG_FANOUT/);
});

test("governed typed DAG reserves actual units and denies a signed parent-only grant",async t=>{
  const path=await mkdtemp(join(tmpdir(),"omega-typed-dag-"));
  t.after(()=>rm(path,{recursive:true,force:true}));
  const full=generateKeyPairSync("ed25519"), narrow=generateKeyPairSync("ed25519");
  const now=Date.parse("2026-12-09T01:00:00Z");
  const issuer="registry",principalId="engineer",audience="omega-local:typed",policyVersion="v1";
  const scopes=[dag,RATE_CAPABILITY,STATISTICS_CAPABILITY,TIME_SERIES_CAPABILITY,DATA_TRANSFORM_CAPABILITY];
  const runtime=createOmegaPhase2Runtime({store:new PrimeStore({path:join(path,"journal")}),accountId:"typed",
    capacityUnits:11,sourceCommit:"a".repeat(40),now:()=>now,enabled:true,
    authority:createOmegaAuthority({audience,policyVersion,now:()=>now,trustedKeys:[
      {issuer,keyId:"full",publicKey:full.publicKey,principals:[principalId],capabilities:scopes},
      {issuer,keyId:"narrow",publicKey:narrow.publicKey,principals:[principalId],capabilities:[dag]},
    ]})});
  const submit=(taskId,keyId,key,computeUnits=11)=>{
    const wire={schemaVersion:2,taskId,correlationId:taskId,causationId:null,capabilityId:dag,input:request(),
      principalId,policyVersion,resourceLimits:{computeUnits},deadline:now+60_000,idempotencyKey:taskId};
    const {requestDigest,inputDigest}=prepareOmegaPhase2Task(wire);
    const grant={schema:"3xt-omega-authority/v1",issuer,keyId,audience,policyVersion,taskId,requestDigest,inputDigest,
      principalId,capabilityId:dag,nonce:"typed-verification-"+taskId,issuedAt:new Date(now-100).toISOString(),
      expiresAt:new Date(now+60_000).toISOString()};
    return runtime.process(wire,{...grant,signature:sign(null,canonicalOmegaAuthorityPayload(grant),key).toString("base64url")});
  };
  assert.equal((await submit("narrow","narrow",narrow.privateKey)).status,"DENIED");
  assert.equal((await submit("limited","full",full.privateKey,10)).status,"DENIED");
  const ok=await submit("permitted","full",full.privateKey);
  assert.equal(ok.status,"COMPLETED",JSON.stringify(ok));
  assert.equal(ok.receipt.result.output.rate,42);
  assert.equal((await runtime.status()).committedUnits,11);
});
