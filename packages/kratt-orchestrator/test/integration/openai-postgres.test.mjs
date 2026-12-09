import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { canonicalTaskDigest } from "../../../kratt-core/src/policy.mjs";
import { createPostgresOutboxStore } from "../../../kratt-core/src/postgres-outbox-store.mjs";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { build, claim, enqueue, fixtureSQL, poolFor, reply } from "./inference-fixture.mjs";

const migrations = await Promise.all(["0001_postgres_outbox.sql","0004_openai_inference_fence.sql"].map(name =>
  readFile(new URL("../../../kratt-core/migrations/"+name, import.meta.url), "utf8")));
let schema, pool;
const one = async (sql, args) => (await pool.query(sql,args)).rows[0];
beforeEach(async () => {
  schema = "test_" + randomUUID().replaceAll("-","");
  pool = poolFor(schema);
  await pool.query("CREATE SCHEMA "+schema);
  for (const sql of migrations) await pool.query(sql);
  await pool.query(fixtureSQL);
});
afterEach(async () => {
  try { await pool.query("DROP SCHEMA "+schema+" CASCADE"); } finally { await pool.end(); }
});
const outbox = id => one("SELECT * FROM kratt_dispatch_outbox WHERE outbox_id=$1",[id]);
const budget = () => one("SELECT remaining,spent,blocked FROM budget");
const count = async table => Number((await one("SELECT count(*) FROM "+table)).count);
const expire = id => pool.query("UPDATE kratt_dispatch_outbox SET lease_until=clock_timestamp()-interval '1 second' WHERE outbox_id=$1",[id]);

test("fresh migration, repeat application and ordinary unfenced outbox rows", async () => {
  const host = build(pool);
  const id = await enqueue(host);
  for (const sql of migrations) await pool.query(sql);
  assert.equal((await outbox(id)).inference_client_request_id,null);
  assert.ok((await host.store.verifyAuditChain()).ok);
});

test("simultaneous delivery settles once at the budget boundary, with linked evidence and audit", async () => {
  const host = build(pool);
  const id = await enqueue(host), input = await claim(host,id);
  const results = await Promise.all([host.adapter.dispatch(input),host.adapter.dispatch(input)]);
  assert.equal(results.filter(r=>r.status==="completed").length,1);
  const row = await outbox(id);
  assert.equal(row.status,"DONE");
  assert.equal(row.inference_state,"VERIFIED");
  assert.equal(row.inference_receipt_digest,results.find(r=>r.status==="completed").result_digest);
  assert.equal(row.inference_provider_request_id,"req_fixture");
  assert.deepEqual(await budget(),{remaining:"36",spent:"12",blocked:false});
  assert.equal(await count("reservations"),1);
  assert.equal(await count("receipts"),1);
  assert.equal(await count("events"),1);
  assert.equal(await count("provider_calls"),1);
  assert.equal((await one("SELECT trace FROM provider_calls")).trace,row.inference_client_request_id);
  const event = await one("SELECT record_json FROM kratt_audit_events WHERE event_type='dispatch.completed'");
  assert.equal(event.record_json.result.inference_receipt_digest,row.inference_receipt_digest);
  assert.equal((await host.store.verifyAuditChain()).ok,true);
  await assert.rejects(pool.query("UPDATE kratt_dispatch_outbox SET inference_client_request_id=NULL WHERE outbox_id=$1",[id]),/FENCE_PERMANENT/);
});

test("normal worker acknowledges the atomically completed intent", async () => {
  const host = build(pool), id = await enqueue(host);
  assert.deepEqual((await host.worker().runOnce()).results,[{outbox_id:id,status:"RECORDED"}]);
  assert.equal((await one("SELECT status FROM kratt_dispatch_intents")).status,"COMPLETED");
  assert.equal((await host.worker().runOnce()).claimed,0);
});

test("separate tasks racing one account cannot reserve excess funds", async () => {
  const host = build(pool);
  await Promise.all([enqueue(host),enqueue(host)]);
  await Promise.all([host.worker("one").runOnce({limit:1}),host.worker("two").runOnce({limit:1})]);
  assert.equal(await count("provider_calls"),1);
  assert.equal(await count("reservations"),1);
  assert.deepEqual(await budget(),{remaining:"36",spent:"12",blocked:false});
});

test("secret or approval failure and an expired pre-claim lease leave no reservation", async () => {
  const denied = build(pool,{resolveCredential:async()=>{throw new Error("unavailable");}});
  const id = await enqueue(denied), input = await claim(denied,id);
  assert.equal((await denied.adapter.dispatch(input)).code,"OPENAI_CREDENTIAL_UNAVAILABLE");
  assert.equal((await build(pool,{confirmAuthorization:async()=>false}).adapter.dispatch(input)).code,"OPENAI_RESERVATION_OR_REPLAY_DENIED");
  const slow = build(pool,{resolveCredential:async()=>{await expire(id);return "local-fixture-value";}});
  assert.equal((await slow.adapter.dispatch(input)).code,"OPENAI_LEASE_LOST_PRE_CLAIM");
  assert.equal((await outbox(id)).inference_client_request_id,null);
  assert.equal(await count("provider_calls"),0);
  assert.equal(await count("reservations"),0);
});

test("a stale owner cannot commit settlement or overwrite a new lease", async () => {
  let id;
  const host = build(pool,{},async (_url,init) => {
    await pool.query("INSERT INTO provider_calls VALUES($1)",[init.headers["X-Client-Request-Id"]]);
    await expire(id);
    return reply();
  });
  id = await enqueue(host);
  const input = await claim(host,id);
  assert.equal((await host.adapter.dispatch(input)).code,"OPENAI_RECONCILIATION_REQUIRED");
  assert.equal((await outbox(id)).inference_state,"CLAIMED");
  await host.worker("replacement").runOnce();
  assert.equal((await outbox(id)).inference_state,"UNCERTAIN");
  assert.equal(await count("provider_calls"),1);
  assert.equal(await count("receipts"),0);
  assert.equal((await budget()).spent,"0");
});

test("receipt mismatch rolls back settlement, holds the reservation and retains provider trace", async () => {
  const host = build(pool,{recordEvidence:async()=>({status:"VERIFIED",requestDigest:"wrong"})});
  const id = await enqueue(host);
  await host.worker().runOnce();
  const row = await outbox(id);
  assert.equal(row.status,"DEAD");
  assert.equal(row.inference_state,"UNCERTAIN");
  assert.equal(row.inference_provider_request_id,"req_fixture");
  assert.equal((await one("SELECT state FROM reservations")).state,"UNCERTAIN");
  assert.deepEqual(await budget(),{remaining:"0",spent:"0",blocked:false});
  assert.equal(await count("receipts"),0);
  assert.equal((await host.worker().runOnce()).claimed,0);
});

test("over-reserve usage parks the attempt and blocks subsequent reservations", async () => {
  const host = build(pool,{quoteUsage: async (_tx,{binding}) => ({priceSnapshotRef:"price-v1",
    reservationId:binding.reservationId,reservedMicrounits:"48",actualMicrounits:"49"})});
  const id = await enqueue(host);
  await host.worker().runOnce();
  assert.equal((await outbox(id)).inference_state,"SETTLEMENT_ANOMALY");
  assert.deepEqual(await budget(),{remaining:"0",spent:"0",blocked:true});
  await pool.query("UPDATE budget SET remaining=1000");
  await enqueue(host);
  await host.worker().runOnce();
  assert.equal(await count("provider_calls"),1);
});

test("a lost reply retains the hold until authorized proof, duplicate reconciliation releases once", async () => {
  const host = build(pool,{},async (_url,init) => {
    await pool.query("INSERT INTO provider_calls VALUES($1)",[init.headers["X-Client-Request-Id"]]);
    throw new Error("fixture timeout");
  });
  const id = await enqueue(host);
  await host.worker().runOnce();
  assert.equal((await host.reconcile({outboxId:id,principalRef:"operator",proofRef:"timeout"})).status,"DENIED");
  const proof = {outboxId:id,principalRef:"operator",proofRef:"fixture-proof-no-charge"};
  assert.equal((await host.reconcile({...proof,principalRef:"stranger"})).status,"DENIED");
  const [a,b] = await Promise.all([host.reconcile(proof),host.reconcile(proof)]);
  assert.equal(a.status,"RELEASED_NO_CHARGE");
  assert.deepEqual(a,b);
  assert.deepEqual(await budget(),{remaining:"48",spent:"0",blocked:false});
  assert.equal((await outbox(id)).inference_state,"RELEASED_NO_CHARGE");
  assert.equal((await host.worker().runOnce()).claimed,0);
  assert.equal(await count("provider_calls"),1);
});

for (const where of ["before-send","after-send"]) {
  test("SIGKILL "+where+" holds the committed fence across worker restart", async () => {
    const host = build(pool);
    const id = await enqueue(host);
    const child = spawnSync(process.execPath,[fileURLToPath(new URL("./inference-crash-child.mjs",import.meta.url)),schema,where],
      {encoding:"utf8",timeout:15000});
    assert.equal(child.signal,"SIGKILL",child.stderr);
    const original = await outbox(id);
    assert.equal(original.inference_state,"CLAIMED");
    await expire(id);
    await host.worker("restarted-worker").runOnce();
    const parked = await outbox(id);
    assert.equal(parked.status,"DEAD");
    assert.equal(parked.inference_state,"UNCERTAIN");
    assert.equal(parked.inference_client_request_id,original.inference_client_request_id);
    assert.equal(await count("reservations"),1);
    assert.equal(await count("provider_calls"),where==="after-send"?1:0);
    assert.equal(await count("receipts"),0);
  });
}

for (const target of ["claim","settlement"]) {
  test("lost PostgreSQL COMMIT acknowledgement at "+target+" cannot repeat the side effect", async () => {
    let injected = false;
    const flaky = {
      query: pool.query.bind(pool),
      async connect() {
        const client = await pool.connect();
        let relevant = false;
        return {
          release: client.release.bind(client),
          async query(sql, args) {
            const result = await client.query(sql,args);
            if (sql.includes(target==="claim" ? "SET inference_client_request_id=$4" : "SET inference_state='VERIFIED'"))
              relevant = true;
            if (!injected && relevant && sql==="COMMIT") {
              injected = true;
              throw new Error("simulated lost acknowledgement after real commit");
            }
            return result;
          }
        };
      }
    };
    const host = build(flaky);
    const id = await enqueue(host);
    const report = await host.worker().runOnce();
    assert.equal(injected,true);
    const row = await outbox(id);
    const success = target==="settlement";
    assert.equal(row.inference_state,success?"VERIFIED":"UNCERTAIN");
    assert.equal(row.status,success?"DONE":"DEAD");
    assert.equal(await count("provider_calls"),success?1:0);
    assert.equal(await count("reservations"),1);
    assert.equal(await count("receipts"),success?1:0);
    assert.equal((await host.worker().runOnce()).claimed,0);
    if (success) assert.deepEqual(report.results,[{outbox_id:id,status:"RECORDED"}]);
  });
}

test("generic finish cannot discard an active inference fence without authoritative evidence", async () => {
  const host = build(pool);
  const id = await enqueue(host);
  const child = spawnSync(process.execPath,[fileURLToPath(new URL("./inference-crash-child.mjs",import.meta.url)),schema,"before-send"],
    {encoding:"utf8",timeout:15000});
  assert.equal(child.signal,"SIGKILL",child.stderr);
  const row = await outbox(id);
  const {createPostgresOutboxStore} = await import("../../../kratt-core/src/postgres-outbox-store.mjs");
  await assert.rejects(createPostgresOutboxStore(pool).finishOutbox({outboxId:id,leaseToken:row.lease_token,
    actorId:"generic",taskId:row.payload.task.task_id,outcome:{status:"FAILED"}}),/COMPLETION_RECEIPT_REQUIRED/);
  assert.equal((await outbox(id)).status,"LEASED");
  await expire(id);
  assert.equal((await host.reconcile({outboxId:id,principalRef:"operator",proofRef:"fixture-proof-no-charge"})).status,"RELEASED_NO_CHARGE");
  assert.equal(await count("provider_calls"),0);
});

test("operator evidence for completed work can settle an uncertain attempt exactly once", async () => {
  const host = build(pool,{
    async resolveReconciliation(tx, {binding:b,proofRef}) {
      if (proofRef!=="verified-work") return {status:"DENIED"};
      const receiptDigest="sha256:"+"b".repeat(64), responseDigest="sha256:"+"c".repeat(64);
      await tx.query("UPDATE reservations SET state='SETTLED' WHERE id=$1 AND state='UNCERTAIN'",[b.reservationId]);
      await tx.query("UPDATE budget SET remaining=remaining+36, spent=spent+12 WHERE id=$1",[b.accountRef]);
      await tx.query("INSERT INTO receipts VALUES ($1,$2,$3,$4)",[b.clientRequestId,receiptDigest,"req_reconciled",{proofRef}]);
      return {status:"VERIFIED",proofRef,reservationId:b.reservationId,requestDigest:b.requestDigest,
        clientRequestId:b.clientRequestId,receiptDigest,responseDigest,providerResponseId:"resp_fixture",providerRequestId:"req_reconciled"};
    }
  },async()=>{throw new Error("fixture timeout");});
  const id = await enqueue(host);
  await host.worker().runOnce();
  const proof = {outboxId:id,principalRef:"operator",proofRef:"verified-work"};
  const result = await host.reconcile(proof);
  assert.equal(result.status,"VERIFIED");
  assert.deepEqual(await host.reconcile(proof),result);
  assert.deepEqual(await budget(),{remaining:"36",spent:"12",blocked:false});
  assert.equal((await outbox(id)).inference_provider_request_id,"req_reconciled");
  assert.equal((await one("SELECT status FROM kratt_dispatch_intents")).status,"COMPLETED");
  assert.equal(await count("receipts"),1);
});

test("a lease expiring inside the budget port rolls back its writes and the fence", async () => {
  const host = build(pool,{async reserveWorstCase(tx,b){
    await tx.query("UPDATE budget SET remaining=0");
    await tx.query("UPDATE kratt_dispatch_outbox SET lease_until=clock_timestamp()-interval '1 second' WHERE outbox_id=$1",[b.outboxId]);
    return {status:"RESERVED",reservationId:"temporary",priceSnapshotRef:"price-v1"};
  }});
  const id = await enqueue(host), input = await claim(host,id);
  assert.equal((await host.adapter.dispatch(input)).code,"OPENAI_RECONCILIATION_REQUIRED");
  assert.equal((await outbox(id)).inference_client_request_id,null);
  assert.deepEqual(await budget(),{remaining:"48",spent:"0",blocked:false});
  assert.equal(await count("provider_calls"),0);
});

test("oversized response is held under the permanent trace without redelivery", async () => {
  const host = build(pool,{},async (_url,init)=>{
    await pool.query("INSERT INTO provider_calls VALUES($1)",[init.headers["X-Client-Request-Id"]]);
    return new Response("x".repeat(1048577),{headers:{"x-request-id":"req_fixture"}});
  });
  const id = await enqueue(host);
  await host.worker().runOnce();
  assert.equal((await outbox(id)).inference_state,"UNCERTAIN");
  assert.equal((await host.worker().runOnce()).claimed,0);
  assert.equal(await count("provider_calls"),1);
  assert.equal(await count("receipts"),0);
});


test("provider-scoped worker leaves pending and expired foreign leases untouched", async () => {
  const host = build(pool);
  const shared = createPostgresOutboxStore(pool);
  async function foreignTask() {
    const task = {schema_version:"kratt-prime/v0.1",task_id:randomUUID(),actor:"operator",action:"repo.read",
      target:{resource_type:"repository",resource_id:"KRATT-PRIME"},constraints:{provider:"github"},
      required_evidence:[],created_at:new Date().toISOString(),requested_authority:[],status:"PENDING"};
    const principal = {id:task.actor};
    const idempotencyKey = "kratt:"+task.task_id+":"+canonicalTaskDigest(task).slice(7);
    const result = await shared.reserveAuthorizedIntent({task,principal,idempotencyKey,providerPayload:{task,principal}});
    assert.equal(result.ok,true);
    return result.outbox_id;
  }
  const pending = await foreignTask(), expired = await foreignTask();
  await shared.claimOutboxById({outboxId:expired,workerId:"github-worker"});
  await expire(expired);
  const beforePending = await outbox(pending), beforeExpired = await outbox(expired);
  assert.equal(await host.store.claimOutboxById({outboxId:pending,workerId:"worker-one"}),null);
  assert.equal(await host.store.claimOutboxById({outboxId:expired,workerId:"worker-one"}),null);
  const own = await enqueue(host);
  const report = await host.createWorker({workerId:"worker-one"}).runOnce({limit:10});
  assert.deepEqual(report,{claimed:1,results:[{outbox_id:own,status:"RECORDED"}]});
  assert.equal((await outbox(own)).inference_state,"VERIFIED");
  assert.deepEqual(await outbox(pending),beforePending);
  assert.deepEqual(await outbox(expired),beforeExpired);
  assert.equal((await host.createWorker({workerId:"worker-one"}).runOnce()).claimed,0);
  assert.equal(await count("provider_calls"),1);
  const available = await shared.claimOutbox({workerId:"github-worker"});
  assert.deepEqual(available.map(row=>row.outbox_id).sort(),[pending,expired].sort());
});


test("shared workers never acquire pending or expired protected OpenAI leases", async () => {
  const host=build(pool);
  const shared=createPostgresOutboxStore(pool);
  const pending=await enqueue(host), expired=await enqueue(host);
  await host.store.claimOutboxById({outboxId:expired,workerId:"old-worker"});
  await expire(expired);
  const beforePending=await outbox(pending), beforeExpired=await outbox(expired);
  assert.equal(await shared.claimOutboxById({outboxId:pending,workerId:"shared-worker"}),null);
  assert.equal(await shared.claimOutboxById({outboxId:expired,workerId:"shared-worker"}),null);
  assert.deepEqual(await shared.claimOutbox({workerId:"shared-worker"}),[]);
  assert.deepEqual(await outbox(pending),beforePending);
  assert.deepEqual(await outbox(expired),beforeExpired);
  const claimed=await host.store.claimOutbox({workerId:"dedicated-worker"});
  assert.deepEqual(claimed.map(r=>r.outbox_id).sort(),[pending,expired].sort());
  assert.equal(await count("provider_calls"),0);
});
