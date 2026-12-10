import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,sign,randomBytes} from "node:crypto";
import {mkdtemp,rm,readFile,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {PrimeStore} from "../../kratt-core/src/prime-store.mjs";
import {canonicalizeRequest} from "../../kratt-core/src/canonical-request.mjs";
import {createOmegaAuthority,canonicalOmegaAuthorityPayload} from "../src/omega/phase2-authority.mjs";
import {prepareOmegaPhase2Task} from "../src/omega/phase2-runtime.mjs";
import {RATE_CAPABILITY} from "../src/omega/contract-rate.mjs";
import {PHASE2_GATEWAY_SCHEMA} from "../src/host/governed-provider-gateway.mjs";
import {createOmegaSandboxTransport} from "../src/host/omega-sandbox-transport.mjs";
import {createOmegaExecutionArchive} from "../src/continuum/execution-archive.mjs";

const NOW=Date.parse("2026-12-10T00:00:00Z"), SOURCE="3ee939d02b5f588d06d07ea4590699f286a50da8";
async function setup(t){
  const dir=await mkdtemp(join(tmpdir(),"omega-closure-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const journal=join(dir,"journal"), archivePath=join(dir,"archive");
  const admission=generateKeyPairSync("ed25519"), signer=generateKeyPairSync("ed25519");
  const trust={issuer:"evidence",keyId:"key",audience:"review",accountId:"account",publicKey:signer.publicKey};
  const task={schemaVersion:2,taskId:"one",correlationId:"one",causationId:null,capabilityId:RATE_CAPABILITY,
    input:{quantity:84,duration:2},principalId:"principal",policyVersion:"p1",resourceLimits:{computeUnits:1},
    deadline:NOW+60000,idempotencyKey:"one"};
  const prepared=prepareOmegaPhase2Task(task);
  const grant={schema:"3xt-omega-authority/v1",issuer:"admission",keyId:"key",audience:"account",
    ...Object.fromEntries(["taskId","requestDigest","inputDigest","principalId","capabilityId","policyVersion"].map(k=>[k,prepared[k]])),
    nonce:"closure-test-nonce-0001",issuedAt:new Date(NOW-1000).toISOString(),expiresAt:new Date(NOW+30000).toISOString()};
  const credential={...grant,signature:sign(null,canonicalOmegaAuthorityPayload(grant),admission.privateKey).toString("base64url")};
  const request={schema:PHASE2_GATEWAY_SCHEMA,providerId:"genesis-local",task,credential};
  const token=randomBytes(32).toString("base64url");
  const archive=()=>createOmegaExecutionArchive({path:archivePath,trust,sourceCommits:[SOURCE]});
  const make=(enabled=true)=>createOmegaSandboxTransport({enabled,transportToken:token,archive:archive(),
    gatewayOptions:{store:new PrimeStore({path:journal}),enabled:true,accountId:"account",principalRef:"principal",
      sourceCommit:SOURCE,capacityUnits:1,now:()=>NOW,
      authority:createOmegaAuthority({audience:"account",policyVersion:"p1",now:()=>NOW,
        trustedKeys:[{issuer:"admission",keyId:"key",publicKey:admission.publicKey,principals:["principal"],capabilities:[RATE_CAPABILITY]}]}),
      attestation:{...trust,privateKey:signer.privateKey}}});
  const call=async(url,route,value=request,auth=token,raw=false)=>{
    const res=await fetch(url+route,{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+auth},
      body:raw?value:canonicalizeRequest(value).text});
    return {...await res.json(),httpStatus:res.status};
  };
  return {make,archive,archivePath,journal,call,request,expected:{taskId:task.taskId,requestDigest:prepared.requestDigest,sourceCommit:SOURCE}};
}

test("real loopback signed transport archives independently verified evidence and reopens without execution",async t=>{
  const f=await setup(t);
  const server=f.make(), url=await server.listen();
  try {
    assert.equal((await f.call(url,"/omega/submit",f.request,"wrong")).httpStatus,403);
    assert.equal((await f.call(url,"/omega/archive")).status,"DENIED");
    const first=await f.call(url,"/omega/submit");
    assert.equal(first.status,"COMPLETED",JSON.stringify(first));
    assert.deepEqual(first.receipt.result,{rate:42});
    const before=await readFile(f.journal);
    const archived=await f.call(url,"/omega/archive");
    assert.equal(archived.status,"ARCHIVED",JSON.stringify(archived));
    assert.equal((await f.call(url,"/omega/archive")).status,"REPLAYED");
    assert.equal((await f.call(url,"/omega/status")).status,"SETTLED");
    const stored=await f.call(url,"/omega/archive/read");
    assert.equal(stored.status,"VERIFIED_ARCHIVED_RECORD");
    assert.equal(stored.bundle.receipt.receiptDigest,first.receipt.receiptDigest);
    assert.deepEqual(await readFile(f.journal),before);
  }finally{await server.close();}
  const restarted=f.make(), next=await restarted.listen();
  try {
    const restored=await f.call(next,"/omega/archive/read");
    assert.equal(restored.status,"VERIFIED_ARCHIVED_RECORD");
    assert.equal((await f.call(next,"/omega/submit")).status,"REPLAYED");
    assert.equal((await f.archive().read(f.expected)).status,"VERIFIED_ARCHIVED_RECORD");
    assert.equal((await new PrimeStore({path:f.journal}).readAll()).length,5);
    assert.equal((await new PrimeStore({path:f.archivePath}).readAll()).length,1);
  }finally{await restarted.close();}
});

test("transport fails closed on disabled host, duplicate keys, forged grant, remote provider and unknown route",async t=>{
  const f=await setup(t);
  await assert.rejects(f.make(false).listen(),/TRANSPORT_LISTEN_DENIED/);
  const server=f.make(),url=await server.listen();
  try{
    assert.equal((await f.call(url,"/omega/submit",'{"x":1,"x":2}',undefined,true)).httpStatus,400);
    const denied=await f.call(url,"/omega/submit",{...f.request,providerId:"openai"});
    assert.equal(denied.httpStatus,403);
    assert.equal(denied.code,"GATEWAY_ROUTE_DENIED");
    assert.equal((await f.call(url,"/omega/submit",{...f.request,credential:{...f.request.credential,signature:"invalid"}})).httpStatus,403);
    assert.equal((await f.call(url,"/omega/other")).httpStatus,400);
    assert.equal((await new PrimeStore({path:f.journal}).readAll()).length,0);
  }finally{await server.close();}
});

test("archive rejects tampered signed data, incorrect pins and corrupted journal",async t=>{
  const f=await setup(t),server=f.make(),url=await server.listen();
  try{
    assert.equal((await f.call(url,"/omega/submit")).status,"COMPLETED");
    const proof=await f.call(url,"/omega/attest");
    assert.equal(proof.status,"SIGNED_LOCAL_ATTESTATION");
    const changed=structuredClone(proof.bundle);changed.receipt.result.rate=43;
    assert.equal((await f.archive().append(changed,f.expected)).status,"DENIED");
    assert.equal((await f.archive().append(proof.bundle,{...f.expected,sourceCommit:"0".repeat(40)})).status,"DENIED");
    assert.equal((await f.call(url,"/omega/archive")).status,"ARCHIVED");
    const raw=await readFile(f.archivePath,"utf8");
    await writeFile(f.archivePath,raw.replace("VERIFIED_LOCAL_ATTESTATION","x").replace('"rate":42','"rate":43'));
    assert.equal((await f.archive().read(f.expected)).status,"BLOCKED");
  }finally{await server.close();}
});
