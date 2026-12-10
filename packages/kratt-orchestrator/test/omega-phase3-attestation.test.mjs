import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,sign} from "node:crypto";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {PrimeStore} from "../../kratt-core/src/prime-store.mjs";
import {RATE_CAPABILITY} from "../src/omega/contract-rate.mjs";
import {createOmegaAuthority,canonicalOmegaAuthorityPayload} from "../src/omega/phase2-authority.mjs";
import {prepareOmegaPhase2Task} from "../src/omega/phase2-runtime.mjs";
import {createOmegaPhase3Runtime,createOmegaAttestationVerifier,createOmegaComputationVerifier} from "../src/omega/phase3-attestation.mjs";

const NOW=Date.parse("2026-12-09T12:00:00.000Z");
const SOURCE="28bd823dbca6dfd4a806f043806eba8aa2e8b7f8";
const identity={issuer:"local-evidence",keyId:"evidence-key",audience:"offline-review",accountId:"phase3-test"};
async function setup(t) {
  const dir=await mkdtemp(join(tmpdir(),"omega3-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,"prime.jsonl");
  const admission=generateKeyPairSync("ed25519"), evidence=generateKeyPairSync("ed25519");
  const task={schemaVersion:2,taskId:"one",correlationId:"one",causationId:null,capabilityId:RATE_CAPABILITY,
    input:{quantity:84,duration:2},principalId:"principal",policyVersion:"p1",resourceLimits:{computeUnits:1},
    deadline:NOW+60000,idempotencyKey:"one"};
  const prepared=prepareOmegaPhase2Task(task);
  const grant={schema:"3xt-omega-authority/v1",issuer:"admission",keyId:"admission-key",audience:"phase3-test",
    ...Object.fromEntries(["taskId","requestDigest","inputDigest","principalId","capabilityId","policyVersion"].map(k=>[k,prepared[k]])),
    nonce:"phase3-nonce-one-0001",issuedAt:new Date(NOW-1000).toISOString(),expiresAt:new Date(NOW+30000).toISOString()};
  const credential={...grant,signature:sign(null,canonicalOmegaAuthorityPayload(grant),admission.privateKey).toString("base64url")};
  const build=(overrides={})=>createOmegaPhase3Runtime({
    store:new PrimeStore({path}),accountId:identity.accountId,sourceCommit:SOURCE,capacityUnits:1,enabled:true,
    now:()=>NOW,authority:createOmegaAuthority({audience:"phase3-test",policyVersion:"p1",now:()=>NOW,
      trustedKeys:[{issuer:"admission",keyId:"admission-key",publicKey:admission.publicKey,
        principals:["principal"],capabilities:[RATE_CAPABILITY]}]}),
    attestation:{...identity,privateKey:evidence.privateKey},...overrides});
  const verifier=(overrides={})=>createOmegaAttestationVerifier({...identity,publicKey:evidence.publicKey,...overrides});
  return {path,task,credential,build,verifier,evidence,expected:{taskId:task.taskId,requestDigest:prepared.requestDigest,sourceCommit:SOURCE}};
}
test("real Phase II store settles once; Phase III attests read-only and verifies across restart",async t=>{
  const {path,task,credential,build,verifier,expected}=await setup(t);
  const runtime=build();
  assert.equal((await runtime.attest(task,credential)).status,"DENIED");
  const result=await runtime.process(task,credential);
  assert.equal(result.status,"COMPLETED",JSON.stringify(result));
  assert.deepEqual(result.receipt.result,{rate:42});
  const before=await readFile(path);
  const proof=await runtime.attest(task,credential);
  assert.equal(proof.status,"SIGNED_LOCAL_ATTESTATION",JSON.stringify(proof));
  assert.equal(verifier().verify(proof.bundle,expected).status,"VERIFIED_LOCAL_ATTESTATION");
  assert.equal(verifier().verify(proof.bundle,expected).externalAuthorityVerified,false);
  const restarted=build();
  assert.deepEqual(await restarted.attest(task,credential),proof);
  assert.equal((await restarted.process(task,credential)).status,"REPLAYED");
  assert.deepEqual(await readFile(path),before);
  assert.equal((await restarted.status()).committedUnits,1);
});
test("reject modified record, evidence, signature, audience, account, task and source",async t=>{
  const {task,credential,build,verifier,expected}=await setup(t);
  const runtime=build();
  assert.equal((await runtime.process(task,credential)).status,"COMPLETED");
  const {bundle}=await runtime.attest(task,credential);
  const v=verifier();
  for(const modify of [
    b=>{b.receipt.result.rate=43;},
    b=>{b.receipt.settlement.units=2;},
    b=>{b.evidence.recordedAt="2026-12-10T00:00:00.000Z";},
    b=>{b.attestation.signature="A".repeat(86);},
    b=>{b.attestation.audience="other";},
    b=>{b.attestation.extra=true;}
  ]) {
    const changed=structuredClone(bundle); modify(changed);
    assert.equal(v.verify(changed,expected).status,"DENIED");
  }
  assert.equal(verifier({accountId:"other"}).verify(bundle,expected).status,"DENIED");
  assert.equal(verifier({publicKey:generateKeyPairSync("ed25519").publicKey}).verify(bundle,expected).status,"DENIED");
  assert.equal(v.verify(bundle,{...expected,taskId:"other"}).status,"DENIED");
  assert.equal(v.verify(bundle,{...expected,sourceCommit:"0".repeat(40)}).status,"DENIED");
  assert.equal(v.verify(bundle,{...expected,requestDigest:"sha256:"+"0".repeat(64)}).status,"DENIED");
  assert.equal(v.verify(bundle,undefined).status,"DENIED");
});
test("attestation is opt-in; credential and revocation gates fail closed",async t=>{
  const {task,credential,build,verifier,evidence,expected}=await setup(t);
  const runtime=build();
  assert.equal((await runtime.process(task,credential)).status,"COMPLETED");
  assert.equal((await runtime.attest(task,{...credential,signature:"A".repeat(86)})).status,"DENIED");
  assert.equal((await build({attestation:undefined}).attest(task,credential)).status,"DENIED");
  assert.equal((await build({enabled:false}).attest(task,credential)).status,"DENIED");
  assert.equal((await build({attestation:{...identity,privateKey:evidence.privateKey,isRevoked:()=>true}}).attest(task,credential)).status,"DENIED");
  const {bundle}=await runtime.attest(task,credential);
  assert.equal(verifier({isRevoked:()=>true}).verify(bundle,expected).status,"DENIED");
  assert.equal(verifier({isRevoked:()=>Promise.resolve(false)}).verify(bundle,expected).status,"DENIED");
});
test("offline verification refuses accessors, proxies and cycles before invoking user code",async t=>{
  const {task,credential,build,verifier,expected}=await setup(t);
  const runtime=build();
  assert.equal((await runtime.process(task,credential)).status,"COMPLETED");
  const {bundle}=await runtime.attest(task,credential);
  let reads=0;
  const getter={...bundle};
  Object.defineProperty(getter,"receipt",{enumerable:true,get(){reads++;return bundle.receipt;}});
  const proxied={...bundle,receipt:new Proxy(bundle.receipt,{ownKeys(){reads++;return [];}})};
  const cycle={...bundle};cycle.receipt=cycle;
  for(const input of [getter,proxied,cycle]) assert.equal(verifier().verify(input,expected).status,"DENIED");
  assert.equal(reads,0);
});
test("offline verifier CLI accepts a pinned public key and rejects changed claims",async t=>{
  const {execFile}=await import("node:child_process");
  const {promisify}=await import("node:util");
  const {fileURLToPath}=await import("node:url");
  const {path,task,credential,build,evidence,expected}=await setup(t);
  const runtime=build();
  assert.equal((await runtime.process(task,credential)).status,"COMPLETED");
  const {bundle}=await runtime.attest(task,credential);
  const evidenceFile=path+".evidence", trustFile=path+".trust";
  await writeFile(evidenceFile,JSON.stringify(bundle),{mode:0o600});
  await writeFile(trustFile,JSON.stringify({...identity,expected,
    publicKey:evidence.publicKey.export({format:"pem",type:"spki"})}),{mode:0o600});
  const cli=()=>promisify(execFile)(process.execPath,[
    fileURLToPath(new URL("../../../scripts/omega-verify-evidence.mjs",import.meta.url)),evidenceFile,trustFile]);
  assert.equal(JSON.parse((await cli()).stdout).status,"VERIFIED_LOCAL_ATTESTATION");
  await writeFile(evidenceFile,JSON.stringify({...bundle,attestation:{...bundle.attestation,taskId:"other"}}));
  await assert.rejects(cli,{code:1});
});


test("offline computation verifier rechecks signed task and result without journal writes",async t=>{
  const {path,task,credential,build,evidence}=await setup(t);
  const runtime=build();
  assert.equal((await runtime.process(task,credential)).status,"COMPLETED");
  const {bundle}=await runtime.attest(task,credential);
  const before=await readFile(path);
  const config={...identity,publicKey:evidence.publicKey,sourceCommit:SOURCE};
  const v=createOmegaComputationVerifier(config);
  const proof=v.verify(bundle,task);
  assert.equal(proof.status,"VERIFIED_LOCAL_RECOMPUTATION",JSON.stringify(proof));
  assert.equal(proof.computeUnits,1);
  assert.equal(proof.localSignatureVerified,true);
  assert.equal(proof.deterministicRecomputationVerified,true);
  for (const key of ["independentImplementation","admissionAuthorityVerified","journalInclusionVerified",
    "externalAuthorityVerified","executionAuthorized"]) assert.equal(proof[key],false);
  for (const changed of [{...task,input:{quantity:86,duration:2}},{...task,principalId:"other"},
    {...task,correlationId:"other"},{...task,resourceLimits:{computeUnits:2}}])
    assert.equal(v.verify(bundle,changed).status,"DENIED");
  assert.equal(createOmegaComputationVerifier({...config,sourceCommit:"0".repeat(40)}).verify(bundle,task).status,"DENIED");
  assert.throws(()=>createOmegaComputationVerifier({...config,sourceCommit:undefined}),/COMPUTATION_SOURCE_PIN_REQUIRED/);
  let traps=0;
  assert.equal(v.verify(bundle,new Proxy(task,{ownKeys(){traps++;return [];}})).status,"DENIED");
  assert.equal(traps,0);
  assert.deepEqual(await readFile(path),before);
});

test("valid signature over false result or incorrect accounting is insufficient for computation proof",async t=>{
  const {task,credential,build,verifier,evidence,expected}=await setup(t);
  const runtime=build();
  assert.equal((await runtime.process(task,credential)).status,"COMPLETED");
  const {bundle}=await runtime.attest(task,credential);
  const {digestCanonicalRequest,canonicalizeRequest}=await import("../../kratt-core/src/canonical-request.mjs");
  const {computeEvidenceCardDigest}=await import("../../kratt-core/src/evidence-integrity.mjs");
  const digest=v=>digestCanonicalRequest(v,{maxBytes:32768}).digest;
  const v=createOmegaComputationVerifier({...identity,publicKey:evidence.publicKey,sourceCommit:SOURCE});
  for (const [modify,reason] of [
    [b=>{b.receipt.result.rate=99;},"COMPUTATION_RESULT_MISMATCH"],
    [b=>{b.receipt.settlement.units=2;},"COMPUTATION_TASK_OR_RESOURCE_MISMATCH"],
    [b=>{b.receipt.principalId="other";},"COMPUTATION_TASK_OR_RESOURCE_MISMATCH"],
    [b=>{b.receipt.settlement.committedAt=task.deadline;},"COMPUTATION_TASK_OR_RESOURCE_MISMATCH"]
  ]) {
    const forged=structuredClone(bundle);modify(forged);
    const r=forged.receipt,e=forged.evidence,a=forged.attestation;
    r.resultDigest=digest(r.result);
    r.settlement.resultDigest=r.resultDigest;
    r.settlementDigest=digest(r.settlement);
    delete r.receiptDigest;r.receiptDigest=digest(r);
    e.receiptDigest=r.receiptDigest;e.settlementDigest=r.settlementDigest;
    e.recordedAt=new Date(r.settlement.committedAt).toISOString();
    e.contentDigest=computeEvidenceCardDigest(e);
    Object.assign(a,{receiptDigest:r.receiptDigest,resultDigest:r.resultDigest,
      settlementDigest:r.settlementDigest,evidenceDigest:e.contentDigest,recordedAt:e.recordedAt});
    delete a.signature;
    a.signature=sign(null,Buffer.from("3xt:omega:local-attestation:v1\0"+
      canonicalizeRequest(a,{maxBytes:4096}).text),evidence.privateKey).toString("base64url");
    assert.equal(verifier().verify(forged,expected).status,"VERIFIED_LOCAL_ATTESTATION");
    assert.equal(v.verify(forged,task).reason,reason);
  }
});

test("computation verifier CLI verifies pinned task and rejects altered task without writing journal",async t=>{
  const {execFile}=await import("node:child_process");
  const {promisify}=await import("node:util");
  const {fileURLToPath}=await import("node:url");
  const {path,task,credential,build,evidence}=await setup(t);
  const runtime=build();
  assert.equal((await runtime.process(task,credential)).status,"COMPLETED");
  const {bundle}=await runtime.attest(task,credential);
  const before=await readFile(path);
  const files=[path+".evidence",path+".trust",path+".task"];
  await Promise.all([bundle,{...identity,sourceCommit:SOURCE,
    publicKey:evidence.publicKey.export({format:"pem",type:"spki"})},task]
    .map((value,i)=>writeFile(files[i],JSON.stringify(value),{mode:0o600})));
  const cli=()=>promisify(execFile)(process.execPath,[
    fileURLToPath(new URL("../../../scripts/omega-verify-computation.mjs",import.meta.url)),...files]);
  assert.equal(JSON.parse((await cli()).stdout).status,"VERIFIED_LOCAL_RECOMPUTATION");
  await writeFile(files[2],JSON.stringify({...task,input:{quantity:100,duration:2}}));
  await assert.rejects(cli,{code:1});
  assert.deepEqual(await readFile(path),before);
});
