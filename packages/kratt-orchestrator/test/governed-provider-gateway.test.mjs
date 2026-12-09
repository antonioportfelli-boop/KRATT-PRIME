import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {PrimeStore} from "../../kratt-core/src/prime-store.mjs";
import {createGovernedProviderGateway,GATEWAY_SCHEMA,PLAN_CAPABILITY,listGatewayRoutes} from "../src/host/governed-provider-gateway.mjs";
import {RATE_CAPABILITY} from "../src/omega/contract-rate.mjs";

const allow=b=>({decision:"ALLOW",principalRef:b.principalRef,requestDigest:b.requestDigest,
  providerId:b.providerId,capabilityId:b.capabilityId});
const req=(taskId="rate-a",quantity=84)=>({schema:GATEWAY_SCHEMA,taskId,
  providerId:"genesis-local",capabilityId:RATE_CAPABILITY,input:{quantity,duration:2}});
async function setup(t) {
  const dir=await mkdtemp(join(tmpdir(),"kratt-gateway-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,"journal.jsonl");
  const store=()=>new PrimeStore({path});
  const build=(options={})=>createGovernedProviderGateway({store:store(),principalRef:"operator-a",
    enabled:true,computeUnits:1,authorizeLocal:allow,...options});
  return {path,store,build};
}
test("real journal records rate, replays after restart and independently checks receipt",async t=>{
  const {build,store,path}=await setup(t);
  const a=await build().execute(req());
  assert.equal(a.status,"RECORDED",JSON.stringify(a));
  assert.equal(a.receipt.result.rate,42);
  assert.equal(a.externalDispatchAllowed,false);
  assert.equal(a.financialOperationsAllowed,false);
  assert.equal(a.binding.principalRef,"operator-a");
  const raw=await readFile(path);
  const b=await build().execute(req());
  assert.equal(b.status,"REPLAYED");
  assert.deepEqual(b.receipt,a.receipt);
  assert.deepEqual(b.evidence,a.evidence);
  assert.deepEqual(await readFile(path),raw);
  const c=await build().execute(req("rate-a",100));
  assert.equal(c.status,"DENY");
  assert.deepEqual(await readFile(path),raw);
  assert.equal((await store().verify()).count,2);
});
test("host principal namespaces receipt IDs",async t=>{
  const {build,store}=await setup(t);
  const a=await build().execute(req());
  const b=await build({principalRef:"operator-b"}).execute(req());
  assert.equal(a.status,"RECORDED");
  assert.equal(b.status,"RECORDED");
  assert.notEqual(a.receipt.taskId,b.receipt.taskId);
  assert.equal((await store().verify()).count,4);
});
test("disabled or wrong grants and all external routes deny without persistence",async t=>{
  const {build,path}=await setup(t);
  assert.equal((await build({enabled:false}).execute(req())).code,"GATEWAY_DISABLED");
  for (const authorizeLocal of [()=>({decision:"ALLOW"}),b=>({...allow(b),principalRef:"other"}),
    b=>({...allow(b),requestDigest:"wrong"}),()=>{throw new Error("secret detail");}]) {
    assert.equal((await build({authorizeLocal}).execute(req())).code,"GATEWAY_ADMISSION_DENIED");
  }
  let calls=0;
  const g=build({authorizeLocal:b=>{calls++;return allow(b);}});
  for (const providerId of ["openai","xai","microsoft","github","unknown"])
    assert.equal((await g.execute({...req(),providerId})).code,"GATEWAY_ROUTE_DENIED");
  assert.equal(calls,0);
  await assert.rejects(readFile(path),{code:"ENOENT"});
});
test("reject nested accessors, proxies and caller supplied authority without invoking them",async t=>{
  const {build,path}=await setup(t);
  let traps=0;
  const bad={...req(),input:{duration:2,get quantity(){traps++;return 84;}}};
  const proxy=new Proxy({quantity:84,duration:2},{ownKeys(){traps++;throw Error("trap");}});
  for (const request of [bad,{...req(),input:proxy},{...req(),authorization:"ALLOW"}])
    assert.equal((await build().execute(request)).code,"GATEWAY_REQUEST_INVALID");
  assert.equal(traps,0);
  await assert.rejects(readFile(path),{code:"ENOENT"});
});
test("bounded concurrency pins input before asynchronous admission",async t=>{
  const {build}=await setup(t);
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const g=build({authorizeLocal:async b=>{await gate;return allow(b);}});
  const r=req(), first=g.execute(r);
  r.input.quantity=999;
  assert.equal(g.snapshot().busy,true);
  assert.equal((await g.execute(req("second"))).code,"GATEWAY_BACKPRESSURE");
  release();
  assert.equal((await first).receipt.result.rate,42);
  assert.equal(g.snapshot().busy,false);
  assert.equal(g.snapshot().counters.recorded,1);
});
test("JACKBOT route uses actual bounded planner without writing execution evidence",async t=>{
  const {build,path}=await setup(t);
  const result=await build().execute({schema:GATEWAY_SCHEMA,taskId:"plan-a",providerId:"jackbot-local",
    capabilityId:PLAN_CAPABILITY,input:{tasks:[{id:"a",durationMs:10},{id:"b",durationMs:20,dependsOn:["a"]}],
      capacity:{slots:1,cpuUnits:1,memoryMiB:64}}});
  assert.equal(result.status,"PLANNED");
  assert.equal(result.plan.projectedMakespanMs,30);
  assert.equal(result.plan.dispatchAllowed,false);
  assert.equal(result.externalDispatchAllowed,false);
  await assert.rejects(readFile(path),{code:"ENOENT"});
});
test("lost journal acknowledgement blocks this owner; restart recovers without recomputing",async t=>{
  const {build,store}=await setup(t);
  const actual=store();
  const injected={open:()=>actual.open(),readAll:()=>actual.readAll(),async put(record){
    const saved=await actual.put(record);
    if(record.key==="omega-local-calculation-v1"&&!saved.duplicate)throw Error("lost acknowledgement");
    return saved;
  }};
  const g=build({store:injected});
  assert.equal((await g.execute(req())).code,"GATEWAY_LOCAL_OUTCOME_UNCERTAIN");
  assert.equal((await g.execute(req())).code,"GATEWAY_REOPEN_REQUIRED");
  assert.equal(g.snapshot().blocked,true);
  const recovered=await build().execute(req());
  assert.equal(recovered.status,"REPLAYED");
  assert.equal(recovered.receipt.result.rate,42);
  assert.equal((await store().verify()).count,2);
});
test("discovery cannot grant external execution or financial authority",()=>{
  const catalog=listGatewayRoutes();
  assert.equal(catalog.local.length,2);
  assert.ok(catalog.external.some(p=>p.providerId==="openai"));
  assert.ok(catalog.external.every(p=>p.execution==="BLOCKED_BY_GATEWAY_POLICY"));
  assert.equal(catalog.externalDispatchAllowed,false);
  assert.equal(catalog.financialOperationsAllowed,false);
});


test("timed-out trusted admission cannot write or allow a later route",async t=>{
  const {build,path}=await setup(t);
  let release;
  const delayed=new Promise(resolve=>{release=resolve;});
  let calls=0;
  const g=build({admissionTimeoutMs:50,authorizeLocal:async b=>{calls++;await delayed;return allow(b);}});
  assert.equal((await g.execute(req())).code,"GATEWAY_ADMISSION_TIMEOUT");
  assert.equal(g.snapshot().blocked,true);
  release();
  assert.equal((await g.execute(req("different"))).code,"GATEWAY_REOPEN_REQUIRED");
  assert.equal(calls,1);
  await assert.rejects(readFile(path),{code:"ENOENT"});
});
test("no local compute units denies without writing and cannot select another route",async t=>{
  const {build,path}=await setup(t);
  const g=build({computeUnits:0});
  assert.equal((await g.execute(req())).code,"INSUFFICIENT_LOCAL_COMPUTE_UNITS");
  assert.equal((await g.execute({...req(),providerId:"openai"})).code,"GATEWAY_ROUTE_DENIED");
  await assert.rejects(readFile(path),{code:"ENOENT"});
});
