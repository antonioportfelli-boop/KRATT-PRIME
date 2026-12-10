import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,sign} from "node:crypto";
import {mkdtemp,rm,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {PrimeStore} from "../../kratt-core/src/prime-store.mjs";
import {createOmegaCognitionBridge} from "../src/omega/cognition-bridge.mjs";
import {createOmegaPhase3Runtime} from "../src/omega/phase3-attestation.mjs";
import {createOmegaAuthority,canonicalOmegaAuthorityPayload} from "../src/omega/phase2-authority.mjs";
import {prepareOmegaPhase2Task} from "../src/omega/phase2-runtime.mjs";
import {RATE_CAPABILITY} from "../src/omega/contract-rate.mjs";
import {STATISTICS_CAPABILITY,PHASE3_TYPED_DAG_CAPABILITY} from "../src/omega/phase2-capabilities.mjs";

const NOW=Date.parse("2026-12-10T00:00:00Z");
const SOURCE="3ee939d02b5f588d06d07ea4590699f286a50da8";
const rate=(id="one",extra={})=>({schemaVersion:2,taskId:id,correlationId:id,causationId:null,
  capabilityId:RATE_CAPABILITY,input:{quantity:84,duration:2},principalId:"principal",
  policyVersion:"p1",resourceLimits:{computeUnits:1},deadline:NOW+60000,idempotencyKey:id,...extra});
const candidate=(candidateId,priority,task)=>({candidateId,priority,task});
function setup(){
  const admission=generateKeyPairSync("ed25519"),evidence=generateKeyPairSync("ed25519");
  const trust={issuer:"evidence",keyId:"key",audience:"review",accountId:"account",publicKey:evidence.publicKey};
  const config={sourceCommit:SOURCE,principalId:"principal",policyVersion:"p1",maxComputeUnits:8,
    allowedCapabilities:[RATE_CAPABILITY,STATISTICS_CAPABILITY,PHASE3_TYPED_DAG_CAPABILITY],trust};
  const bridge=createOmegaCognitionBridge(config);
  const credential=task=>{
    const prepared=prepareOmegaPhase2Task(task);
    const grant={schema:"3xt-omega-authority/v1",issuer:"admission",keyId:"key",audience:"account",
      ...Object.fromEntries(["taskId","requestDigest","inputDigest","principalId","capabilityId","policyVersion"].map(k=>[k,prepared[k]])),
      nonce:"cognition-test-nonce-"+task.taskId,issuedAt:new Date(NOW-1000).toISOString(),
      expiresAt:new Date(NOW+30000).toISOString()};
    return {...grant,signature:sign(null,canonicalOmegaAuthorityPayload(grant),admission.privateKey).toString("base64url")};
  };
  const runtime=path=>createOmegaPhase3Runtime({store:new PrimeStore({path}),accountId:"account",sourceCommit:SOURCE,
    capacityUnits:8,enabled:true,now:()=>NOW,authority:createOmegaAuthority({audience:"account",policyVersion:"p1",now:()=>NOW,
    trustedKeys:[{issuer:"admission",keyId:"key",publicKey:admission.publicKey,principals:["principal"],capabilities:[RATE_CAPABILITY]}]}),
    attestation:{...trust,privateKey:evidence.privateKey}});
  return {bridge,config,credential,runtime};
}
test("deterministic local proposal uses real registry cost and explicit priority, never authority",()=>{
  const {bridge}=setup();
  const choices=[candidate("b",5,rate("two")),candidate("a",5,rate("one")),
    candidate("c",4,rate("three"))];
  const result=bridge.propose({candidates:choices});
  assert.equal(result.status,"PROPOSED_NOT_AUTHORIZED");
  assert.equal(result.plan.selectedCandidateId,"a");
  assert.equal(result.plan.candidates[0].requiredUnits,1);
  assert.deepEqual(result,bridge.propose({candidates:[...choices].reverse()}));
  assert.equal(bridge.inspect(result.plan).status,"VERIFIED_LOCAL_PROPOSAL");
  assert.equal(result.canAuthorize,false);
  assert.equal(result.plan.canAuthorize,false);
  assert.ok(Object.isFrozen(result.plan.candidates[0].task.input));
});
test("deny scope, resource, invalid mathematics, duplicates and tampered plans",()=>{
  const {bridge,config}=setup();
  for(const task of [rate("a",{principalId:"other"}),rate("a",{policyVersion:"other"}),
    rate("a",{resourceLimits:{computeUnits:9}}),rate("a",{input:{quantity:84,duration:0}}),
    rate("a",{capabilityId:"unknown"}),rate("a",{capabilityId:STATISTICS_CAPABILITY,input:{values:[1,2]}})])
    assert.equal(bridge.propose({candidates:[candidate("a",1,task)]}).status,"DENIED");
  assert.equal(bridge.propose({candidates:[candidate("a",1,rate()),candidate("b",2,rate())]}).status,"DENIED");
  assert.equal(bridge.propose({candidates:[candidate("a",1,rate("one")),candidate("a",2,rate("two"))]}).status,"DENIED");
  const {plan}=bridge.propose({candidates:[candidate("a",1,rate())]});
  assert.equal(bridge.inspect({...plan,canAuthorize:true}).status,"DENIED");
  assert.equal(bridge.inspect({...plan,selectedCandidateId:"b"}).status,"DENIED");
  assert.equal(createOmegaCognitionBridge({...config,maxComputeUnits:7}).inspect(plan).status,"DENIED");
});
test("typed DAG candidate must include all child capabilities in host scope",()=>{
  const {bridge,config}=setup();
  const task=rate("dag",{capabilityId:PHASE3_TYPED_DAG_CAPABILITY,resourceLimits:{computeUnits:2},
    input:{nodes:[{id:"rate",capabilityId:RATE_CAPABILITY,capabilityVersion:"kratt.omega-capabilities/v1",
      maxUnits:1,args:{quantity:{value:84},duration:{value:2}}}],output:"rate"}});
  assert.equal(bridge.propose({candidates:[candidate("a",1,task)]}).status,"PROPOSED_NOT_AUTHORIZED");
  const restricted=createOmegaCognitionBridge({...config,allowedCapabilities:[PHASE3_TYPED_DAG_CAPABILITY]});
  assert.equal(restricted.propose({candidates:[candidate("a",1,task)]}).status,"DENIED");
});
test("real signed OMEGA settlement is observed after restart, with no journal writes",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"omega-cognition-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,"journal");
  const {bridge,credential,runtime}=setup();
  const task=rate(),other=rate("other");
  const {plan}=bridge.propose({candidates:[candidate("a",2,task),candidate("b",1,other)]});
  const rt=runtime(path),grant=credential(task);
  assert.equal((await rt.process(task,grant)).status,"COMPLETED");
  const before=await readFile(path);
  const restarted=runtime(path);
  const proof=await restarted.attest(task,grant);
  assert.equal(proof.status,"SIGNED_LOCAL_ATTESTATION");
  assert.deepEqual(proof.bundle.receipt.result,{rate:42});
  const obs=bridge.observe(plan,proof.bundle);
  assert.equal(obs.status,"OBSERVED");
  assert.equal(obs.canAuthorize,false);
  assert.equal(obs.externalAuthorityVerified,false);
  assert.deepEqual(bridge.observe(plan,proof.bundle),obs);
  const changed=structuredClone(proof.bundle);changed.receipt.result.rate=43;
  assert.equal(bridge.observe(plan,changed).status,"DENIED");
  const otherPlan=bridge.propose({candidates:[candidate("b",1,other)]}).plan;
  assert.equal(bridge.observe(otherPlan,proof.bundle).status,"DENIED");
  assert.deepEqual(await readFile(path),before);
});
test("malicious accessors and proxies cannot execute during proposal or plan verification",()=>{
  const {bridge}=setup();let reads=0;
  const input={get candidates(){reads++;return [];}};
  const proxied=new Proxy({}, {ownKeys(){reads++;return [];}});
  assert.equal(bridge.propose(input).status,"DENIED");
  assert.equal(bridge.propose(proxied).status,"DENIED");
  assert.equal(bridge.inspect(proxied).status,"DENIED");
  assert.equal(reads,0);
});
