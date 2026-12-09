import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { attachEvidenceCardDigest } from "../../kratt-core/src/evidence-integrity.mjs";
import { PrimeStore } from "../../kratt-core/src/prime-store.mjs";
import { RATE_CAPABILITY } from "../src/omega/contract-rate.mjs";
import { createOmegaAuthority, canonicalOmegaAuthorityPayload } from "../src/omega/phase2-authority.mjs";
import { createOmegaPhase2Runtime, prepareOmegaPhase2Task } from "../src/omega/phase2-runtime.mjs";
import {
  phase2Capabilities, executePhase2Capability, preparePhase2Capability, PHASE2_DAG_CAPABILITY,
  DEPENDENCY_CAPABILITY, CONSTRAINT_CAPABILITY, OPTIMIZATION_CAPABILITY, TIME_SERIES_CAPABILITY,
  DATA_TRANSFORM_CAPABILITY, EVIDENCE_CAPABILITY,
} from "../src/omega/phase2-capabilities.mjs";

const compute = (capability,input) => executePhase2Capability(capability,input).result;
const digest = ch => "sha256:"+ch.repeat(64);
const source = "c".repeat(40);
const card = {
  schema:"3xt-omega-phase2-evidence/v1", receiptDigest:digest("a"), sourceCommit:source,
  requestDigest:digest("b"),authorityDigest:digest("d"),settlementDigest:digest("e"),
  recordedAt:"2026-12-09T00:00:00.000Z",signed:false,
};
const expected = ({receiptDigest,requestDigest,sourceCommit}) => ({receiptDigest,requestDigest,sourceCommit});

test("new direct contracts expose stable costs, limits and deterministic local execution",()=>{
  for (const capabilityId of [DEPENDENCY_CAPABILITY,CONSTRAINT_CAPABILITY,OPTIMIZATION_CAPABILITY,
    TIME_SERIES_CAPABILITY,DATA_TRANSFORM_CAPABILITY,EVIDENCE_CAPABILITY]) {
    const manifest=phase2Capabilities.find(m=>m.capabilityId===capabilityId);
    assert.match(manifest.version,/\/v1$/);
    assert.ok(Number.isInteger(manifest.units) && manifest.units>0);
    assert.ok(Object.isFrozen(manifest.limits) && Object.isFrozen(manifest.inputs) && Object.isFrozen(manifest.outputs));
    assert.equal(manifest.deterministic,true);
    assert.equal(manifest.dagEligible,false);
    assert.equal(manifest.remoteStatus,"NOT_CONNECTED");
  }
  assert.throws(()=>preparePhase2Capability(PHASE2_DAG_CAPABILITY,
    {output:"p",nodes:[{id:"p",capabilityId:CONSTRAINT_CAPABILITY,args:{}}]}),/OMEGA_DAG_DIRECT_ONLY/);
});

test("dependency resolver reuses JACKBOT, reports critical path and fails closed on unsatisfied DAGs",()=>{
  const tasks=[{id:"done",dependsOn:["right","left"],durationMs:2},
    {id:"right",dependsOn:[],durationMs:3},{id:"left",dependsOn:[],durationMs:5}];
  const result=compute(DEPENDENCY_CAPABILITY,{tasks});
  assert.deepEqual(result,{order:["left","right","done"],criticalPath:{taskIds:["left","done"],durationMs:7}});
  assert.deepEqual(compute(DEPENDENCY_CAPABILITY,{tasks:[...tasks].reverse()}),result);
  assert.throws(()=>compute(DEPENDENCY_CAPABILITY,{tasks:[{id:"a",dependsOn:["unknown"],durationMs:1}]}),
    /OMEGA_CAP_UNKNOWN_DEPENDENCY/);
  assert.throws(()=>compute(DEPENDENCY_CAPABILITY,{tasks:[{id:"a",dependsOn:["b"],durationMs:1},
    {id:"b",dependsOn:["a"],durationMs:1}]}),/OMEGA_CAP_DEPENDENCY_BLOCKED/);
});

test("constraint results distinguish false constraints from malformed intervals",()=>{
  assert.deepEqual(compute(CONSTRAINT_CAPABILITY,{ranges:[
    {value:1,min:-1,max:1},{value:5,min:0,max:4},{value:1,min:1,max:1},
  ]}),{satisfied:false,failed:[1]});
  assert.throws(()=>compute(CONSTRAINT_CAPABILITY,{ranges:[{value:7,min:8,max:6}]}),/OMEGA_CAP_RANGE_ORDER/);
  let calls=0;
  const poison={min:0,max:1,get value(){calls++;return 0;}};
  assert.throws(()=>compute(CONSTRAINT_CAPABILITY,{ranges:[poison]}),/OMEGA_CAP_FIELD/);
  assert.equal(calls,0);
});

test("optimizer rejects invalid budgets and chooses max score, then min cost, then stable ID",()=>{
  const candidates=[{id:"b",cost:2,score:12},{id:"a",cost:2,score:12},{id:"c",cost:3,score:12},
    {id:"tooExpensive",cost:4,score:13}];
  assert.deepEqual(compute(OPTIMIZATION_CAPABILITY,{budget:3,candidates}),
    {feasible:true,selection:candidates[1]});
  assert.deepEqual(compute(OPTIMIZATION_CAPABILITY,{budget:0,candidates}),{feasible:false,selection:null});
  assert.throws(()=>compute(OPTIMIZATION_CAPABILITY,{budget:-1,candidates}),/OMEGA_CAP_INTEGER/);
  assert.throws(()=>compute(OPTIMIZATION_CAPABILITY,{budget:1,candidates:[candidates[0],candidates[0]]}),/OMEGA_CAP_DUPLICATE/);
});

test("time-series and affine transform preserve deterministic order and ranges",()=>{
  assert.deepEqual(compute(TIME_SERIES_CAPABILITY,{values:[2,6,4],window:2}),{means:[4,5],min:2,max:6});
  assert.throws(()=>compute(TIME_SERIES_CAPABILITY,{values:[2],window:2}),/OMEGA_CAP_INTEGER/);
  assert.deepEqual(compute(DATA_TRANSFORM_CAPABILITY,{values:[-2,0,3],scale:2,offset:1}),{transformed:[-3,1,7]});
  assert.throws(()=>compute(DATA_TRANSFORM_CAPABILITY,{values:[1e12],scale:2,offset:0}),/OMEGA_CAP_NUMBER/);
});

test("evidence checking distinguishes integrity and binding from signature attestation",()=>{
  const good=attachEvidenceCardDigest(card);
  const check={card:good,expected:expected(good)};
  assert.deepEqual(compute(EVIDENCE_CAPABILITY,check),{verified:true,method:"LOCAL_HASH_AND_BINDINGS_ONLY",signed:false});
  assert.equal(compute(EVIDENCE_CAPABILITY,{...check,card:{...good,authorityDigest:digest("f")}}).verified,false);
  assert.equal(compute(EVIDENCE_CAPABILITY,{...check,expected:{...check.expected,receiptDigest:digest("f")}}).verified,false);
  assert.throws(()=>compute(EVIDENCE_CAPABILITY,{...check,card:{...good,signed:true}}),/OMEGA_CAP_EVIDENCE_CARD/);
});

test("scoped governed execution verifies evidence emitted by a real durable calculation",async t=>{
  const directory=await mkdtemp(join(tmpdir(),"omega-registry-"));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const {privateKey,publicKey}=generateKeyPairSync("ed25519");
  const now=Date.parse("2026-12-09T01:00:00Z");
  const issuer="registry",keyId="key-one",principalId="engineer",audience="omega-local:registry",policyVersion="v1";
  const runtime=createOmegaPhase2Runtime({store:new PrimeStore({path:join(directory,"journal")}),accountId:"registry",
    capacityUnits:5,sourceCommit:source,now:()=>now,enabled:true,
    authority:createOmegaAuthority({audience,policyVersion,now:()=>now,
      trustedKeys:[{issuer,keyId,publicKey,principals:[principalId],capabilities:[RATE_CAPABILITY,EVIDENCE_CAPABILITY]}]})});
  const submit=(taskId,capabilityId,input,computeUnits)=>{
    const wire={schemaVersion:2,taskId,correlationId:taskId,causationId:null,capabilityId,input,principalId,
      policyVersion,resourceLimits:{computeUnits},deadline:now+60_000,idempotencyKey:taskId};
    const {requestDigest,inputDigest}=prepareOmegaPhase2Task(wire);
    const grant={schema:"3xt-omega-authority/v1",issuer,keyId,audience,policyVersion,taskId,requestDigest,inputDigest,
      principalId,capabilityId,nonce:"local-verification-"+taskId,issuedAt:new Date(now-100).toISOString(),
      expiresAt:new Date(now+60_000).toISOString()};
    return runtime.process(wire,{...grant,
      signature:sign(null,canonicalOmegaAuthorityPayload(grant),privateKey).toString("base64url")});
  };
  const first=await submit("rate",RATE_CAPABILITY,{quantity:84,duration:2},1);
  assert.equal(first.status,"COMPLETED");
  const audit=await submit("audit",EVIDENCE_CAPABILITY,{card:first.evidence,expected:expected(first.receipt)},3);
  assert.equal(audit.status,"COMPLETED");
  assert.equal(audit.receipt.result.verified,true);
  assert.equal((await runtime.status()).committedUnits,4);
});
