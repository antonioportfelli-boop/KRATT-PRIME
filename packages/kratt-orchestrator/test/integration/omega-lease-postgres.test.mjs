import {createGovernedPhase2Gateway,PHASE2_GATEWAY_SCHEMA} from "../../src/host/governed-provider-gateway.mjs";
import { createPersistentAgentHarness } from "../../src/persistent-agent-harness.mjs";
import { digest } from "../../../kratt-core/src/sovereign-cia-trust.mjs";
import { createOmegaPhase2PostgresRuntime } from "../../src/omega/phase2-postgres.mjs";
import { createOmegaPhase3PostgresRuntime, createOmegaAttestationVerifier, createOmegaComputationVerifier } from "../../src/omega/phase3-attestation.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { poolFor } from "./inference-fixture.mjs";
import { createPostgresOmegaJournal } from "../../../kratt-core/src/postgres-omega-journal.mjs";
import { createPostgresOmegaLeaseManager } from "../../../kratt-core/src/postgres-omega-lease.mjs";
import { RATE_CAPABILITY } from "../../src/omega/contract-rate.mjs";
import { omegaCapabilities, PHASE2_DAG_CAPABILITY, PHASE3_TYPED_DAG_CAPABILITY, STATISTICS_CAPABILITY, MATRIX_CAPABILITY,
  GRAPH_CAPABILITY, DEPENDENCY_CAPABILITY, CONSTRAINT_CAPABILITY, OPTIMIZATION_CAPABILITY,
  TIME_SERIES_CAPABILITY, DATA_TRANSFORM_CAPABILITY, EVIDENCE_CAPABILITY } from "../../src/omega/phase2-capabilities.mjs";
import { canonicalOmegaAuthorityPayload, createOmegaAuthority } from "../../src/omega/phase2-authority.mjs";
import { createOmegaPhase2Runtime, prepareOmegaPhase2Task } from "../../src/omega/phase2-runtime.mjs";

const migrations = await Promise.all([
  "0005_omega_postgres_journal.sql",
  "0006_omega_execution_lease.sql",
].map(name=>readFile(new URL(`../../../kratt-core/migrations/${name}`,import.meta.url),"utf8")));
const skip = process.env.KRATT_INFERENCE_TEST_DATABASE_URL
  ? false : "disposable loopback PostgreSQL not configured";
const ACCOUNT = "lease-test-account";
const policyVersion = "lease-policy";
const principalId = "local-principal";
const now = Date.parse("2026-12-09T12:00:00.000Z");
const clock = () => now;
const ttlMs = 10_000;
const sourceCommit = "28bd823dbca6dfd4a806f043806eba8aa2e8b7f8";
const entry = id => ({idempotencyKey:id,key:"test-entry",value:{sequenceMarker:id}});

async function fixture(t,{capabilities=[RATE_CAPABILITY]}={}) {
  const schema = "test_" + randomUUID().replaceAll("-","");
  const first = poolFor(schema);
  const second = poolFor(schema);
  t.after(async () => {
    try {
      await second.end();
      await first.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    } finally { await first.end(); }
  });
  await first.query("CREATE SCHEMA " + schema);
  for (const migration of migrations) await first.query(migration);
  await first.query("INSERT INTO omega_journal_heads(journal_id,lease_required) VALUES($1,true)",[ACCOUNT]);
  const manager = (pool=first,journalId=ACCOUNT) => createPostgresOmegaLeaseManager({pool,journalId});
  const store = (pool,lease,journalId=ACCOUNT) => createPostgresOmegaJournal({
    pool,journalId,...(lease ? {lease}:{}),
  });
  async function acquire(ownerId,pool=first,leaseTtl=ttlMs) {
    const result=await manager(pool).acquire({ownerId,ttlMs:leaseTtl});
    assert.equal(result.status,"ACQUIRED",JSON.stringify(result));
    assert.equal(result.lease.journalId,ACCOUNT);
    assert.equal(result.lease.ownerId,ownerId);
    assert.ok(BigInt(result.lease.fence)>0n);
    return result.lease;
  }
  const {privateKey,publicKey}=generateKeyPairSync("ed25519");
  const audience=`omega-local:${ACCOUNT}`,issuer="local-fixture",keyId="fixture-key";
  const authority=createOmegaAuthority({audience,policyVersion,now:clock,trustedKeys:[
    {issuer,keyId,publicKey,principals:[principalId],capabilities},
  ]});
  const runtime = journal => createOmegaPhase2Runtime({
    store:journal,authority,accountId:ACCOUNT,capacityUnits:1,sourceCommit,now:clock,enabled:true,
  });
  function signed(taskId="signed-calculation",overrides={}) {
    const task={schemaVersion:2,taskId,correlationId:taskId,causationId:null,capabilityId:RATE_CAPABILITY,
      input:{quantity:84,duration:2},principalId,policyVersion,resourceLimits:{computeUnits:1},
      deadline:now+60_000,idempotencyKey:taskId,...overrides};
    const {inputDigest,requestDigest}=prepareOmegaPhase2Task(task);
    const unsigned={schema:"3xt-omega-authority/v1",issuer,keyId,audience,taskId,
      requestDigest,inputDigest,principalId,capabilityId:task.capabilityId,policyVersion,
      nonce:`lease-fixture-nonce-${taskId}`,issuedAt:new Date(now-1000).toISOString(),
      expiresAt:new Date(now+30_000).toISOString()};
    const grant={...unsigned,signature:sign(null,canonicalOmegaAuthorityPayload(unsigned),privateKey).toString("base64url")};
    return [task,grant];
  }
  const composed = (pool,lease) => createOmegaPhase2PostgresRuntime({
    pool,accountId:ACCOUNT,capacityUnits:1,sourceCommit,now:clock,enabled:true,authority,lease,
  });
  return {first,second,manager,store,acquire,runtime,signed,composed,authority};
}

test("one of two independent PostgreSQL connections acquires the journal; release increments the fence", {skip}, async t=>{
  const {first,second,manager,acquire}=await fixture(t);
  const candidates=[
    {manager:manager(first),ownerId:"concurrent-a"},
    {manager:manager(second),ownerId:"concurrent-b"},
  ];
  const outcomes=await Promise.all(candidates.map(({manager,ownerId})=>manager.acquire({ownerId,ttlMs})));
  assert.deepEqual(outcomes.map(x=>x.status).sort(),["ACQUIRED","BUSY"]);
  const index=outcomes.findIndex(x=>x.status==="ACQUIRED");
  const original=outcomes[index].lease;
  assert.equal((await candidates[index].manager.renew({lease:original,ttlMs})).status,"RENEWED");
  assert.equal((await candidates[index].manager.release(original)).status,"RELEASED");
  const next=await acquire("replacement",second);
  assert.ok(BigInt(next.fence)>BigInt(original.fence));
  assert.equal((await candidates[index].manager.renew({lease:original,ttlMs})).status,"STALE");
  assert.equal((await candidates[index].manager.release(original)).status,"STALE");
  assert.equal((await manager(first).acquire({ownerId:"late",ttlMs})).status,"BUSY");
});

test("an expired owner cannot append even before takeover; successor uses a higher fence", {skip,timeout:15_000}, async t=>{
  const {first,second,manager,store,acquire}=await fixture(t);
  const original=await acquire("short-lived",first,150);
  await sleep(350);
  await assert.rejects(async()=>store(first,original).put(entry("expired")));
  let outcome, limit=Date.now()+5000;
  do {
    outcome=await manager(second).acquire({ownerId:"db-clock-successor",ttlMs});
    if (outcome.status==="BUSY") await sleep(50);
  } while (outcome.status==="BUSY" && Date.now()<limit);
  assert.equal(outcome.status,"ACQUIRED",JSON.stringify(outcome));
  assert.ok(BigInt(outcome.lease.fence)>BigInt(original.fence));
  assert.equal((await store(second,outcome.lease).put(entry("new-owner"))).ok,true);
  assert.deepEqual((await store(second).readAll()).map(x=>x.id),["new-owner"]);
});

test("a durable append to a fenced journal rejects missing and superseded fences at the same head", {skip}, async t=>{
  const {first,second,manager,store,acquire}=await fixture(t);
  const old=await acquire("old-owner");
  const pinned=store(first,old);
  await pinned.open();
  assert.equal((await manager(first).release(old)).status,"RELEASED");
  const replacement=await acquire("new-owner",second);
  // No new entry has been written yet: rejection must be based on the lease, not head movement.
  await assert.rejects(async()=>pinned.put(entry("stale")));
  await assert.rejects(async()=>store(first).put(entry("missing")));
  assert.deepEqual(await store(first).readAll(),[]);
  assert.equal((await store(second,replacement).put(entry("accepted"))).sequence,1);
  assert.deepEqual((await store(second).readAll()).map(x=>x.id),["accepted"]);
});

test("a fenced journal replays the same signed 84 ÷ 2 receipt after a new owner takes over", {skip},async t=>{
  const {first,second,manager,store,acquire,runtime,signed}=await fixture(t);
  const firstLease=await acquire("initial-worker");
  const task=signed();
  const completed=await runtime(store(first,firstLease)).process(...task);
  assert.equal(completed.status,"COMPLETED",JSON.stringify(completed));
  assert.deepEqual(completed.receipt.result,{rate:42});
  assert.equal((await manager(first).release(firstLease)).status,"RELEASED");
  const secondLease=await acquire("new-worker",second);
  const replay=await runtime(store(second,secondLease)).process(...task);
  assert.equal(replay.status,"REPLAYED",JSON.stringify(replay));
  assert.deepEqual(replay.receipt,completed.receipt);
  assert.deepEqual((await store(second).readAll()).map(x=>x.key),
    ["omega2-account-v1","omega2-reserved-v1","omega2-claimed-v1","omega2-settled-v1","jackbot-event-v1"]);
});

test("lease takeover holds an orphaned claim and cannot start a second claim or settlement", {skip},async t=>{
  const {first,second,manager,store,acquire,runtime,signed}=await fixture(t);
  const old=await acquire("orphaned-worker");
  const actual=store(first,old);
  const interrupted={
    open:()=>actual.open(),
    readAll:()=>actual.readAll(),
    async put(row) {
      const result=await actual.put(row);
      if (row.key==="omega2-claimed-v1") throw Error("test boundary: interrupted after durable claim");
      return result;
    },
  };
  const task=signed("orphaned-task");
  assert.equal((await runtime(interrupted).process(...task)).status,"BLOCKED");
  assert.equal((await manager(first).release(old)).status,"RELEASED");
  const replacement=await acquire("recovering-worker",second);
  const recovery=runtime(store(second,replacement));
  const result=await recovery.process(...task);
  assert.equal(result.status,"RECOVERY_REQUIRED",JSON.stringify(result));
  const balances=await recovery.status();
  assert.equal(balances.reservedUnits,1);
  assert.equal(balances.committedUnits,0);
  assert.equal(balances.availableUnits,0);
  assert.deepEqual((await store(second).readAll()).map(x=>x.key),
    ["omega2-account-v1","omega2-reserved-v1","omega2-claimed-v1"]);
});

test("the database enforces the fence at COMMIT, atomically rolling back entry and head", {skip},async t=>{
  const {first,second,store,acquire}=await fixture(t);
  const lease=await acquire("expiring-during-write");
  let injected=false;
  const injectedPool={
    query:(...args)=>first.query(...args),
    async connect() {
      const connection=await first.connect();
      return {
        release:(...args)=>connection.release(...args),
        async query(sql,args) {
          // Use the test administrator to advance this transaction's lease cutoff,
          // deterministically reproducing expiry after both writes but before COMMIT.
          if (sql==="COMMIT") {
            const result=await connection.query(
              "UPDATE omega_journal_heads SET lease_until=clock_timestamp()-interval '1 millisecond' WHERE journal_id=$1",
              [ACCOUNT]);
            assert.equal(result.rowCount,1);
            injected=true;
          }
          return connection.query(sql,args);
        },
      };
    },
  };
  await assert.rejects(async()=>store(injectedPool,lease).put(entry("must-rollback")));
  assert.equal(injected,true);
  assert.deepEqual(await store(second).readAll(),[]);
  assert.equal((await store(second,lease).put(entry("after-rollback"))).sequence,1);
});

test("reusing an owner name cannot resurrect an epoch or authorize a different journal", {skip},async t=>{
  const {first,second,manager,store,acquire}=await fixture(t);
  const old=await acquire("same-name");
  assert.equal((await manager(first).release(old)).status,"RELEASED");
  const current=await acquire("same-name",second);
  assert.notEqual(current.fence,old.fence);
  await assert.rejects(async()=>store(first,old).put(entry("old-epoch")));
  const otherJournal="separate-lease-account";
  await first.query("INSERT INTO omega_journal_heads(journal_id,lease_required) VALUES($1,true)",[otherJournal]);
  assert.throws(()=>store(first,current,otherJournal),/OMEGA_LEASE_BINDING_INVALID/);
  await assert.rejects(()=>manager(first,otherJournal).renew({lease:current,ttlMs}),/OMEGA_LEASE_BINDING_INVALID/);
  assert.deepEqual(await store(first,undefined,otherJournal).readAll(),[]);
  assert.equal((await store(second,current).put(entry("current-epoch"))).sequence,1);
});

test("fenced PostgreSQL runtime attests durable 42 after takeover with an independent sandbox signer", {skip}, async t=>{
  const {first,second,manager,acquire,composed,signed,authority}=await fixture(t);
  const initial=await acquire("before-attestation");
  const task=signed("attestation");
  const recorded=await composed(first,initial).process(...task);
  assert.equal(recorded.status,"COMPLETED",JSON.stringify(recorded));
  assert.deepEqual(recorded.receipt.result,{rate:42});
  assert.equal((await manager(first).release(initial)).status,"RELEASED");
  const replacement=await acquire("after-attestation",second);
  const {privateKey,publicKey}=generateKeyPairSync("ed25519");
  const opts={audience:"offline-verifier",issuer:"test-evidence",keyId:"proof-1",accountId:ACCOUNT};
  const runtime=createOmegaPhase3PostgresRuntime({pool:second,lease:replacement,accountId:ACCOUNT,
    authority,capacityUnits:1,sourceCommit,now:clock,enabled:true,attestation:{...opts,privateKey}});
  const proof=await runtime.attest(...task);
  assert.equal(proof.status,"SIGNED_LOCAL_ATTESTATION",JSON.stringify(proof));
  const verified=createOmegaAttestationVerifier({...opts,publicKey}).verify(proof.bundle,
    {taskId:recorded.receipt.taskId,requestDigest:recorded.receipt.requestDigest,sourceCommit});
  assert.equal(verified.status,"VERIFIED_LOCAL_ATTESTATION",JSON.stringify(verified));
  assert.equal(verified.externalAuthorityVerified,false);
});

test("converged Gateway v2 respects the PostgreSQL fence and signs durable evidence after takeover", {skip}, async t=>{
  const {first,second,manager,store,acquire,signed,authority}=await fixture(t);
  const [task,credential]=signed();
  const request={schema:PHASE2_GATEWAY_SCHEMA,providerId:"genesis-local",task,credential};
  const keys=generateKeyPairSync("ed25519");
  const identity={issuer:"gateway-evidence",keyId:"gateway-key",audience:"offline-review",accountId:ACCOUNT};
  const build=(pool,lease,attestation)=>createGovernedPhase2Gateway({
    pool,lease,attestation,principalRef:principalId,authority,accountId:ACCOUNT,
    capacityUnits:2,sourceCommit,now:clock,enabled:true,
  });
  const withoutLease=build(first,null);
  assert.equal((await withoutLease.submit(request)).status,"BLOCKED");
  assert.deepEqual(await store(first).readAll(),[]);
  const initialLease=await acquire("gateway-initial");
  const initial=build(first,initialLease);
  assert.equal((await initial.attest(request)).status,"DENIED");
  const completed=await initial.submit(request);
  assert.equal(completed.status,"COMPLETED",JSON.stringify(completed));
  assert.deepEqual(completed.receipt.result,{rate:42});
  assert.equal(completed.continuum.external_attestation,false);
  const before=await store(first).readAll();
  assert.equal((await manager(first).release(initialLease)).status,"RELEASED");
  const replacement=await acquire("gateway-successor",second);
  const [otherTask,otherGrant]=signed("different-task");
  const stale=await initial.submit({...request,task:otherTask,credential:otherGrant});
  assert.equal(stale.status,"BLOCKED",JSON.stringify(stale));
  assert.deepEqual(await store(second).readAll(),before);
  const current=build(second,replacement,{...identity,privateKey:keys.privateKey});
  assert.equal((await current.submit(request)).status,"REPLAYED");
  assert.equal((await current.status(request)).status,"SETTLED");
  assert.deepEqual((await current.receipt(request)).continuum,completed.continuum);
  assert.equal((await current.attest({...request,task:{...task,principalId:"wrong"}})).status,"DENIED");
  const attested=await current.attest(request);
  assert.equal(attested.status,"SIGNED_LOCAL_ATTESTATION",JSON.stringify(attested));
  const prepared=prepareOmegaPhase2Task(task);
  const verifier=createOmegaAttestationVerifier({...identity,publicKey:keys.publicKey});
  assert.equal(verifier.verify(attested.bundle,{taskId:prepared.taskId,
    requestDigest:prepared.requestDigest,sourceCommit}).status,"VERIFIED_LOCAL_ATTESTATION");
  assert.deepEqual(await store(second).readAll(),before);
});


test("all twelve advertised capabilities settle and replay through one signed fenced Gateway v2", {skip,timeout:60000},async t=>{
  const ids=omegaCapabilities.map(x=>x.capabilityId);
  const node=(id,capabilityId,args)=>{
    const manifest=omegaCapabilities.find(x=>x.capabilityId===capabilityId);
    return {id,capabilityId,capabilityVersion:manifest.version,maxUnits:manifest.units,args};
  };
  const {first,second,manager,store,acquire,signed,authority}=await fixture(t,{capabilities:ids});
  const lease=await acquire("registry-gateway",first,60000);
  const keys=generateKeyPairSync("ed25519");
  const trust={issuer:"registry-evidence",keyId:"offline-key",audience:"offline-review",accountId:ACCOUNT};
  const verifier=createOmegaComputationVerifier({...trust,publicKey:keys.publicKey,sourceCommit});
  const make=(pool,grant)=>createGovernedPhase2Gateway({pool,lease:grant,
    principalRef:principalId,authority,accountId:ACCOUNT,capacityUnits:1000,sourceCommit,now:clock,enabled:true,
    attestation:{...trust,privateKey:keys.privateKey}});
  const gateway=make(first,lease);
  assert.deepEqual(gateway.discover().local.map(x=>x.capabilityId).sort(),[...ids].sort());
  const tasks=[
    [RATE_CAPABILITY,{quantity:84,duration:2},{rate:42}],
    [STATISTICS_CAPABILITY,{values:[80,88]},{mean:84}],
    [MATRIX_CAPABILITY,{left:[2,0],right:[1,17]},{dot:2}],
    [GRAPH_CAPABILITY,{adjacency:[[1,2],[3],[3],[]],from:0,to:3},{distance:2}],
    [DEPENDENCY_CAPABILITY,{tasks:[{id:"a",dependsOn:[],durationMs:5},{id:"b",dependsOn:["a"],durationMs:2}]},
      {order:["a","b"],criticalPath:{taskIds:["a","b"],durationMs:7}}],
    [CONSTRAINT_CAPABILITY,{ranges:[{value:5,min:0,max:4}]},{satisfied:false,failed:[0]}],
    [OPTIMIZATION_CAPABILITY,{budget:3,candidates:[{id:"b",cost:2,score:12},{id:"a",cost:2,score:12}]},
      {feasible:true,selection:{id:"a",cost:2,score:12}}],
    [TIME_SERIES_CAPABILITY,{values:[2,6,4],window:2},{means:[4,5],min:2,max:6}],
    [DATA_TRANSFORM_CAPABILITY,{values:[-2,0,3],scale:2,offset:1},{transformed:[-3,1,7]}],
    [PHASE2_DAG_CAPABILITY,{output:"ratio",nodes:[
      {id:"mean",capabilityId:STATISTICS_CAPABILITY,args:{values:{value:[80,88]}}},
      {id:"dot",capabilityId:MATRIX_CAPABILITY,args:{left:{value:[2,0]},right:{value:[1,17]}}},
      {id:"ratio",capabilityId:RATE_CAPABILITY,args:{quantity:{node:"mean",field:"mean"},duration:{node:"dot",field:"dot"}}},
    ]},null],
    [PHASE3_TYPED_DAG_CAPABILITY,{output:"rate",nodes:[
      node("rate",RATE_CAPABILITY,{quantity:{node:"mean",field:"mean"},duration:{value:2}}),
      node("roll",TIME_SERIES_CAPABILITY,{values:{node:"affine",field:"transformed"},window:{value:2}}),
      node("mean",STATISTICS_CAPABILITY,{values:{node:"roll",field:"means"}}),
      node("affine",DATA_TRANSFORM_CAPABILITY,{values:{value:[40,42,44]},scale:{value:2},offset:{value:0}}),
    ]},null],
  ];
  const recorded=[];
  let spent=0;
  async function submit(capabilityId,input,expected,index) {
    const [task,credential]=signed("registry-case-"+index,{capabilityId,input,resourceLimits:{computeUnits:100}});
    const request={schema:PHASE2_GATEWAY_SCHEMA,providerId:"genesis-local",task,credential};
    const result=await gateway.submit(request);
    assert.equal(result.status,"COMPLETED",capabilityId+" "+JSON.stringify(result));
    if([PHASE2_DAG_CAPABILITY,PHASE3_TYPED_DAG_CAPABILITY].includes(capabilityId)) assert.deepEqual(result.receipt.result.output,{rate:42});
    else assert.deepEqual(result.receipt.result,expected,capabilityId);
    assert.equal(result.continuum.receiptDigest,result.receipt.receiptDigest);
    assert.equal(result.continuum.external_attestation,false);
    spent+=prepareOmegaPhase2Task(task).units;
    recorded.push({request,receipt:result.receipt,continuum:result.continuum});
    return result;
  }
  let firstResult;
  for(const [index,[id,input,expected]] of tasks.entries()) {
    const result=await submit(id,input,expected,index);
    if(index===0) firstResult=result;
  }
  await submit(EVIDENCE_CAPABILITY,{card:firstResult.evidence,expected:{receiptDigest:firstResult.receipt.receiptDigest,
    requestDigest:firstResult.receipt.requestDigest,sourceCommit:firstResult.receipt.sourceCommit}},
    {verified:true,method:"LOCAL_HASH_AND_BINDINGS_ONLY",signed:false},tasks.length);
  assert.deepEqual(recorded.map(x=>x.request.task.capabilityId).sort(),[...ids].sort());
  const before=await store(first).readAll();
  assert.equal(before.filter(x=>x.key==="omega2-settled-v1").length,12);
  assert.equal(before.filter(x=>x.key==="jackbot-event-v1").length,12);
  assert.equal(before.filter(x=>x.key==="omega2-account-v1").length,1);
  assert.equal((await createOmegaPhase2Runtime({store:store(first,lease),authority,accountId:ACCOUNT,
    capacityUnits:1000,sourceCommit,now:clock,enabled:true}).status()).committedUnits,spent);
  assert.equal((await manager(first).release(lease)).status,"RELEASED");
  const next=await acquire("registry-replay",second,60000);
  const reopened=make(second,next);
  for(const item of recorded) {
    const replay=await reopened.submit(item.request);
    assert.equal(replay.status,"REPLAYED",JSON.stringify(replay));
    assert.deepEqual(replay.receipt,item.receipt);
    assert.deepEqual(replay.continuum,item.continuum);
    const attested=await reopened.attest(item.request);
    assert.equal(attested.status,"SIGNED_LOCAL_ATTESTATION",JSON.stringify(attested));
    const verified=verifier.verify(attested.bundle,item.request.task);
    assert.equal(verified.status,"VERIFIED_LOCAL_RECOMPUTATION",JSON.stringify(verified));
    assert.equal(verified.receiptDigest,item.receipt.receiptDigest);
    assert.equal(verified.computeUnits,prepareOmegaPhase2Task(item.request.task).units);
    assert.equal(verified.externalAuthorityVerified,false);
  }
  assert.deepEqual(await store(second).readAll(),before);
});

test("fenced PostgreSQL loopback transport archives signed evidence after takeover", {skip,timeout:60000},async t=>{
  const {createOmegaSandboxTransport}=await import("../../src/host/omega-sandbox-transport.mjs");
  const {createOmegaExecutionArchive}=await import("../../src/continuum/execution-archive.mjs");
  const {canonicalizeRequest}=await import("../../../kratt-core/src/canonical-request.mjs");
  const {mkdtemp,rm}=await import("node:fs/promises");
  const {tmpdir}=await import("node:os");
  const {join}=await import("node:path");
  const {randomBytes}=await import("node:crypto");
  const dir=await mkdtemp(join(tmpdir(),"omega-fenced-archive-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const {first,second,manager,store,acquire,signed,authority}=await fixture(t);
  const [task,credential]=signed("loopback-archive");
  const request={schema:PHASE2_GATEWAY_SCHEMA,providerId:"genesis-local",task,credential};
  const keys=generateKeyPairSync("ed25519");
  const identity={issuer:"archive-evidence",keyId:"archive-key",audience:"offline-review",accountId:ACCOUNT};
  const token=randomBytes(32).toString("base64url");
  const archive=()=>createOmegaExecutionArchive({path:join(dir,"evidence.jsonl"),
    trust:{...identity,publicKey:keys.publicKey},sourceCommits:[sourceCommit]});
  const build=(pool,lease)=>createOmegaSandboxTransport({enabled:true,transportToken:token,archive:archive(),
    gatewayOptions:{pool,lease,principalRef:principalId,authority,accountId:ACCOUNT,
      capacityUnits:1,sourceCommit,now:clock,enabled:true,attestation:{...identity,privateKey:keys.privateKey}}});
  const call=async(url,path)=>{
    const res=await fetch(url+path,{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token},
      body:canonicalizeRequest(request).text});
    return res.json();
  };
  const lease=await acquire("transport-initial",first,60000);
  const initial=build(first,lease),url=await initial.listen();
  let receipt;
  try{
    const result=await call(url,"/omega/submit");
    assert.equal(result.status,"COMPLETED",JSON.stringify(result));
    receipt=result.receipt;
    assert.deepEqual(receipt.result,{rate:42});
  }finally{await initial.close();}
  const before=await store(first).readAll();
  assert.equal((await manager(first).release(lease)).status,"RELEASED");
  const next=await acquire("transport-successor",second,60000);
  const reopened=build(second,next),nextUrl=await reopened.listen();
  try{
    assert.equal((await call(nextUrl,"/omega/archive")).status,"ARCHIVED");
    const saved=await call(nextUrl,"/omega/archive/read");
    assert.equal(saved.status,"VERIFIED_ARCHIVED_RECORD");
    assert.deepEqual(saved.bundle.receipt,receipt);
    assert.equal((await call(nextUrl,"/omega/archive")).status,"REPLAYED");
    assert.equal((await call(nextUrl,"/omega/submit")).status,"REPLAYED");
    assert.deepEqual(await store(second).readAll(),before);
  }finally{await reopened.close();}
});


test("renewal extends the current owner fence beyond its original TTL and rejects mismatched renewals", {skip,timeout:15000}, async t=>{
  const {first,second,manager,store,acquire}=await fixture(t);
  const original=await acquire("renewal-owner",first,200);
  await sleep(50);

  const renewed=await manager(second).renew({lease:original,ttlMs:10_000});
  assert.equal(renewed.status,"RENEWED");
  assert.equal(renewed.lease.fence,original.fence);

  const wrongOwner=await manager(first).renew({
    lease:{...original,ownerId:"untrusted-owner"},ttlMs:10_000,
  });
  assert.equal(wrongOwner.status,"STALE");
  const wrongFence=await manager(first).renew({
    lease:{...original,fence:(BigInt(original.fence)+1n).toString()},ttlMs:10_000,
  });
  assert.equal(wrongFence.status,"STALE");

  // Wait beyond the original 200 ms TTL. The successful renewal must still
  // block takeover and permit the exact original fenced writer.
  await sleep(350);
  assert.equal((await manager(second).acquire({ownerId:"renewal-contender",ttlMs})).status,"BUSY");
  assert.equal((await store(first,original).put(entry("renewed-after-original-expiry"))).ok,true);
});

test("expired lease cannot be released or revived; reacquisition advances the fence", {skip,timeout:15000}, async t=>{
  const {first,second,manager,acquire}=await fixture(t);
  const expired=await acquire("expired-release-owner",first,150);
  await sleep(350);

  assert.equal((await manager(second).release(expired)).status,"STALE");
  assert.equal((await manager(first).renew({lease:expired,ttlMs})).status,"STALE");

  const successor=await acquire("expired-release-successor",second);
  assert.ok(BigInt(successor.fence)>BigInt(expired.fence));
  assert.equal((await manager(first).release(expired)).status,"STALE");
  assert.equal((await manager(first).acquire({ownerId:"must-remain-busy",ttlMs})).status,"BUSY");
});

test("PostgreSQL-fenced persistent checkpoint resumes review-only state after owner restart", {skip,timeout:15000}, async t=>{
  const {first,second,manager,store,acquire}=await fixture(t);
  const session={
    tenant:"tenant-a",
    sessionId:"omega-pg-checkpoint",
    goalDigest:digest("agent-goal-v1","lease-checkpoint-fixture"),
    createdAt:now-10_000,
  };
  const acceptedEvidence=digest("agent-checkpoint-evidence-v1","trusted-fixture");
  const verifyCheckpoint=checkpoint=>checkpoint.evidenceDigest===acceptedEvidence;
  const checkpoint=(revision,state)=>({
    revision,state,observedAt:now-5_000+revision,
    taskDigest:digest("agent-task-v1","task-"+revision),
    planDigest:digest("agent-plan-v1","plan-"+revision),
    evidenceDigest:acceptedEvidence,
  });

  const firstLease=await acquire("checkpoint-worker-1",first,60_000);
  const firstHarness=createPersistentAgentHarness({
    store:store(first,firstLease),session,verifyCheckpoint,now:clock,
  });
  const saved=await firstHarness.checkpoint(checkpoint(1,"RUNNING"));
  assert.equal(saved.status,"CHECKPOINT_REVIEW_ONLY",JSON.stringify(saved));
  assert.equal(saved.revision,1);
  assert.equal(saved.state,"RUNNING");
  assert.equal(saved.dispatchAllowed,false);
  assert.equal(saved.admission,"DENY");

  const persisted=await store(first,firstLease).readAll();
  assert.equal(persisted.length,1);
  assert.equal(persisted[0].key,"genome-agent-checkpoint-v1");
  assert.equal(persisted[0].value.checkpoint.revision,1);

  assert.equal((await manager(first).release(firstLease)).status,"RELEASED");
  const successor=await acquire("checkpoint-worker-2",second,60_000);
  const resumedHarness=createPersistentAgentHarness({
    store:store(second,successor),session,verifyCheckpoint,now:clock,
  });
  const resumed=await resumedHarness.resume();
  assert.equal(resumed.status,"CHECKPOINT_REVIEW_ONLY",JSON.stringify(resumed));
  assert.equal(resumed.revision,1);
  assert.equal(resumed.state,"RUNNING");
  assert.equal(resumed.requiresFreshAdmission,true);
  assert.equal(resumed.dispatchAllowed,false);
  assert.equal(resumed.admission,"DENY");

  const completed=await resumedHarness.checkpoint(checkpoint(2,"SUCCEEDED"));
  assert.equal(completed.status,"CHECKPOINT_REVIEW_ONLY",JSON.stringify(completed));
  assert.equal(completed.revision,2);
  assert.equal(completed.state,"SUCCEEDED");
  assert.equal(completed.dispatchAllowed,false);
  assert.equal(completed.admission,"DENY");

  const independentRestart=createPersistentAgentHarness({
    store:store(second,successor),session,verifyCheckpoint,now:clock,
  });
  const finalState=await independentRestart.resume();
  assert.equal(finalState.revision,2);
  assert.equal(finalState.state,"SUCCEEDED");
  assert.equal(finalState.requiresFreshAdmission,true);
  assert.equal(finalState.dispatchAllowed,false);
  assert.equal(finalState.admission,"DENY");
});
