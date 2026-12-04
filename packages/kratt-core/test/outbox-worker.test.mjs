import test from "node:test";
import assert from "node:assert/strict";
import { createOutboxWorker } from "../src/outbox-worker.mjs";
import { createSecurityTelemetry } from "../src/security-telemetry.mjs";

const baseItem = Object.freeze({
  outbox_id: "outbox-1",
  correlation_id: "corr-outbox-1",
  provider: "mock-provider",
  idempotency_key: "idempotency-1",
  lease_token: "lease-1",
  payload: { task: { task_id: "task-outbox-1" } }
});

function createFixture({ adapter, finished = { ok: true, durable_receipt: "sha256:" + "a".repeat(64) }, telemetry } = {}) {
  const calls = { claim: [], finish: [], retry: [] };
  const store = {
    async claimOutbox(input) {
      calls.claim.push(input);
      return [baseItem];
    },
    async finishOutbox(input) {
      calls.finish.push(input);
      return finished;
    },
    async retryOutbox(input) {
      calls.retry.push(input);
      return { ok: true, status: "RETRY_WAIT" };
    }
  };
  const adapters = adapter === undefined ? { "mock-provider": { async dispatch() { return { status: "completed" }; } } }
    : { "mock-provider": adapter };
  const worker = createOutboxWorker({ store, adapters, workerId: "worker-1", actorId: "system-1", telemetry });
  return { worker, calls };
}

test("outbox worker emits correlated completion after durable outcome recording", async () => {
  const events = [];
  const telemetry = createSecurityTelemetry({ sink: event => events.push(event) });
  const fixture = createFixture({ telemetry });
  const result = await fixture.worker.runOnce({ limit: 1 });
  assert.deepEqual(result, { claimed: 1, results: [{ outbox_id: "outbox-1", status: "RECORDED" }] });
  assert.equal(fixture.calls.finish.length, 1);
  assert.equal(fixture.calls.finish[0].taskId, "task-outbox-1");
  const completion = events.find(event => event.name === "dispatch.completed" &&
    event.outcome === "completed" && event.correlationId === "corr-outbox-1");
  assert.ok(completion);
  assert.equal(completion.durableReceipt, "sha256:" + "a".repeat(64));
  assert.equal(telemetry.snapshot().latency.length, 1);
});

test("outbox worker records bounded provider failure and preserves retry behavior", async () => {
  const events = [];
  const telemetry = createSecurityTelemetry({ sink: event => events.push(event) });
  const fixture = createFixture({
    telemetry,
    adapter: { async dispatch() { throw new Error("private provider error"); } }
  });
  const result = await fixture.worker.runOnce();
  assert.equal(result.results[0].status, "RETRY_SCHEDULED");
  assert.equal(fixture.calls.retry.length, 1);
  assert.equal(events.some(event => event.name === "dispatch.failed" &&
    event.reason === "PROVIDER_DISPATCH_FAILED" && event.correlationId === "corr-outbox-1"), true);
  assert.equal(JSON.stringify(events).includes("private provider error"), false);
});

test("missing adapter is retried and reported without disclosing task payload", async () => {
  const events = [];
  const telemetry = createSecurityTelemetry({ sink: event => events.push(event) });
  const fixture = createFixture({ telemetry, adapter: null });
  const result = await fixture.worker.runOnce();
  assert.equal(result.results[0].status, "RETRY_SCHEDULED");
  assert.equal(fixture.calls.retry[0].errorCode, "PROVIDER_ADAPTER_UNAVAILABLE");
  assert.equal(events.some(event => event.reason === "PROVIDER_ADAPTER_UNAVAILABLE"), true);
  assert.equal(Object.hasOwn(events[0] ?? {}, "payload"), false);
});

test("invalid provider receipt is durably failed and emits dispatch.failed", async () => {
  const events = [];
  const telemetry = createSecurityTelemetry({ sink: event => events.push(event) });
  const fixture = createFixture({ telemetry, adapter: { async dispatch() { return { status: "unknown" }; } } });
  const result = await fixture.worker.runOnce();
  assert.equal(result.results[0].status, "RECORDED");
  assert.equal(fixture.calls.finish[0].outcome.status, "FAILED");
  assert.equal(events.some(event => event.name === "dispatch.failed" &&
    event.reason === "INVALID_PROVIDER_RESULT"), true);
});

test("stale outbox lease emits fencing telemetry and never reports completion", async () => {
  const events = [];
  const telemetry = createSecurityTelemetry({ sink: event => events.push(event) });
  const fixture = createFixture({ telemetry, finished: { ok: false, reason: "LEASE_LOST" } });
  const result = await fixture.worker.runOnce();
  assert.equal(result.results[0].status, "LEASE_LOST");
  assert.equal(events.some(event => event.name === "lease.fenced" &&
    event.reason === "OUTBOX_LEASE_LOST" && event.correlationId === "corr-outbox-1"), true);
  assert.equal(events.some(event => event.name === "worker.lease_failed" &&
    event.reason === "OUTBOX_LEASE_LOST" && event.correlationId === "corr-outbox-1"), true);
  assert.equal(events.some(event => event.name === "dispatch.completed"), false);
});

test("outbox telemetry sink failure cannot change provider dispatch or durable result", async () => {
  const telemetry = createSecurityTelemetry({ sink: () => { throw new Error("sink down"); } });
  const fixture = createFixture({ telemetry });
  const result = await fixture.worker.runOnce();
  assert.equal(result.results[0].status, "RECORDED");
  assert.equal(fixture.calls.finish.length, 1);
  assert.equal(telemetry.snapshot().diagnostics.sinkFailures, 1);
});

test("outbox worker accepts operation without optional telemetry", async () => {
  const fixture = createFixture();
  const result = await fixture.worker.runOnce();
  assert.equal(result.results[0].status, "RECORDED");
});

const item={outbox_id:"outbox-01",idempotency_key:"kratt:task-01:"+"a".repeat(64),
 provider:"github",payload:{task:{task_id:"task-01"}},attempts:1,lease_token:"lease-01"};

test("worker forwards stable idempotency key and records a provider result",async()=>{
 const calls=[];
 const worker=createOutboxWorker({
  store:{claimOutbox:async()=>[item],finishOutbox:async input=>{calls.push(["finish",input]);return{ok:true};},
   retryOutbox:async input=>{calls.push(["retry",input]);return{ok:true,terminal:false};}},
  adapters:{github:{dispatch:async input=>{calls.push(["dispatch",input]);return{status:"completed"};}}},
  workerId:"worker-01",actorId:"worker-service",
 });
 const result=await worker.runOnce();
 assert.equal(result.claimed,1);assert.equal(result.results[0].status,"RECORDED");
 assert.equal(calls[0][1].idempotencyKey,item.idempotency_key);
 assert.equal(calls[1][1].taskId,"task-01");
});

test("worker retries safely when provider adapter is absent",async()=>{
 const calls=[];
 const worker=createOutboxWorker({
  store:{claimOutbox:async()=>[item],finishOutbox:async()=>({ok:true}),
   retryOutbox:async input=>{calls.push(input);return{ok:true,terminal:false};}},
  adapters:{},workerId:"worker-02",actorId:"worker-service",maxAttempts:2,
 });
 const result=await worker.runOnce();
 assert.equal(result.results[0].status,"RETRY_SCHEDULED");
 assert.equal(calls[0].errorCode,"PROVIDER_ADAPTER_UNAVAILABLE");
});

test("worker retries provider exceptions rather than reporting success",async()=>{
 const calls=[];
 const worker=createOutboxWorker({
  store:{claimOutbox:async()=>[item],finishOutbox:async()=>{throw new Error("must not finish");},
   retryOutbox:async input=>{calls.push(input);return{ok:true,terminal:false};}},
  adapters:{github:{dispatch:async()=>{throw new Error("provider unavailable");}}},
  workerId:"worker-03",actorId:"worker-service",maxAttempts:3,
 });
 const result=await worker.runOnce();
 assert.equal(result.results[0].status,"RETRY_SCHEDULED");
 assert.equal(calls[0].errorCode,"PROVIDER_DISPATCH_FAILED");
});

test("worker passes immutable lease and correlation context to adapters",async()=>{
 const calls=[];
 const worker=createOutboxWorker({
  store:{claimOutbox:async()=>[{...item,outbox_id:"outbox:01",correlation_id:"corr:01"}],
   finishOutbox:async()=>({ok:true}),retryOutbox:async()=>({ok:true})},
  adapters:{github:{dispatch:async input=>{calls.push(input);return{status:"completed"};}}},
  workerId:"worker-04",actorId:"worker-service",
 });
 await worker.runOnce();
 const execution=calls[0].execution;
 assert.equal(execution.outboxId,"outbox:01");
 assert.equal(execution.leaseToken,"lease-01");
 assert.equal(execution.workerId,"worker-04");
 assert.equal(execution.provider,"github");
 assert.equal(execution.idempotencyKey,item.idempotency_key);
 assert.equal(execution.correlationId,"corr:01");
 assert.equal(Object.isFrozen(execution),true);
});

test("provider adapter normalized permanent failures are durably marked failed",async()=>{
 const calls=[];
 const worker=createOutboxWorker({
  store:{claimOutbox:async()=>[item],finishOutbox:async input=>{calls.push(input);return{ok:true};},
   retryOutbox:async input=>{calls.push(input);return{ok:true};}},
  adapters:{github:{dispatch:async()=>({status:"failed",code:"PROVIDER_AUTHORIZATION_FAILED"})}},
  workerId:"worker-05",actorId:"worker-service",
 });
 const result=await worker.runOnce();
 assert.equal(result.results[0].status,"RECORDED");
 assert.equal(result.results[0].code,"PROVIDER_AUTHORIZATION_FAILED");
 assert.equal(calls[0].outcome.status,"FAILED");
 assert.equal(calls[0].outcome.audit_result.code,"PROVIDER_AUTHORIZATION_FAILED");
 assert.equal(calls.filter(x=>x.errorCode).length,0);
});

test("provider transient errors preserve normalized retry codes",async()=>{
 const calls=[];
 const worker=createOutboxWorker({
  store:{claimOutbox:async()=>[item],finishOutbox:async()=>({ok:true}),
   retryOutbox:async input=>{calls.push(input);return{ok:true};}},
  adapters:{github:{dispatch:async()=>{const error=new Error("secret");error.code="PROVIDER_RATE_LIMITED";throw error;}}},
  workerId:"worker-06",actorId:"worker-service",
 });
 await worker.runOnce();
 assert.equal(calls[0].errorCode,"PROVIDER_RATE_LIMITED");
});


test("outbox worker never emits completion telemetry without a committed durable receipt", async () => {
  const events = [];
  const telemetry = createSecurityTelemetry({ sink: event => events.push(event) });
  const fixture = createFixture({ telemetry, finished: { ok: true } });
  const result = await fixture.worker.runOnce();
  assert.equal(result.results[0].status, "RECORDED");
  assert.equal(result.results[0].telemetry, "DURABLE_RECEIPT_MISSING");
  assert.equal(events.some(event => event.name === "dispatch.completed"), false);
});


test("provider timeouts emit a distinct bounded timeout event", async () => {
  const events = [];
  const telemetry = createSecurityTelemetry({ sink: event => events.push(event) });
  const fixture = createFixture({
    telemetry,
    adapter: {
      async dispatch() {
        const error = new Error("provider request timed out");
        error.code = "PROVIDER_TIMEOUT";
        throw error;
      },
    },
  });
  const result = await fixture.worker.runOnce();
  assert.equal(result.results[0].status, "RETRY_SCHEDULED");
  assert.equal(events.some(event =>
    event.name === "provider.timeout" &&
    event.reason === "PROVIDER_TIMEOUT" &&
    event.correlationId === "corr-outbox-1"), true);
  assert.equal(JSON.stringify(events).includes("provider request timed out"), false);
});


test("retry scheduling is deterministic, capped and respects a validated Retry-After floor", async () => {
  const calls = [];
  const itemWithAttempts = { ...item, attempts: 3 };
  const worker = createOutboxWorker({
    store: {
      claimOutbox: async () => [itemWithAttempts],
      finishOutbox: async () => ({ ok: true }),
      retryOutbox: async input => { calls.push(input); return { ok: true, terminal: false }; },
    },
    adapters: {
      github: { async dispatch() {
        const error = new Error("redacted");
        error.code = "PROVIDER_RATE_LIMITED";
        error.retryable = true;
        error.retryAfterMs = 5000;
        throw error;
      } },
    },
    workerId: "worker-retry-policy",
    actorId: "worker-service",
    now: () => new Date("2026-12-04T10:00:00.000Z"),
    random: () => 0.5,
    retryBaseMs: 1000,
    retryMaxMs: 10000,
    retryJitterRatio: 0.2,
  });
  const result = await worker.runOnce();
  assert.equal(result.results[0].status, "RETRY_SCHEDULED");
  assert.equal(calls[0].retryAt, "2026-12-04T10:00:05.000Z");
  assert.equal(calls[0].errorCode, "PROVIDER_RATE_LIMITED");
});

test("retry jitter stays inside configured bounds and the maximum delay is capped", async () => {
  const scheduled = [];
  const makeWorker = (attempts, randomValue) => createOutboxWorker({
    store: {
      claimOutbox: async () => [{ ...item, attempts }],
      finishOutbox: async () => ({ ok: true }),
      retryOutbox: async input => { scheduled.push(input.retryAt); return { ok: true, terminal: false }; },
    },
    adapters: { github: { async dispatch() {
      const error = new Error("private");
      error.code = "PROVIDER_TIMEOUT";
      error.retryable = true;
      throw error;
    } } },
    workerId: "worker-jitter",
    actorId: "worker-service",
    now: () => new Date("2026-12-04T10:00:00.000Z"),
    random: () => randomValue,
    retryBaseMs: 1000,
    retryMaxMs: 2500,
    retryJitterRatio: 0.2,
  });
  await makeWorker(1, 0).runOnce();
  await makeWorker(2, 1).runOnce();
  await makeWorker(8, 1).runOnce();
  assert.deepEqual(scheduled, [
    "2026-12-04T10:00:00.800Z",
    "2026-12-04T10:00:02.400Z",
    "2026-12-04T10:00:02.500Z",
  ]);
});

test("terminal provider authorization errors are not rescheduled", async () => {
  const calls = { retry: [], finish: [] };
  const worker = createOutboxWorker({
    store: {
      claimOutbox: async () => [item],
      finishOutbox: async input => { calls.finish.push(input); return { ok: true }; },
      retryOutbox: async input => { calls.retry.push(input); return { ok: true }; },
    },
    adapters: { github: { async dispatch() {
      const error = new Error("must not be returned");
      error.code = "PROVIDER_AUTHORIZATION_FAILED";
      error.retryable = false;
      throw error;
    } } },
    workerId: "worker-terminal",
    actorId: "worker-service",
  });
  const result = await worker.runOnce();
  assert.equal(result.results[0].status, "RECORDED");
  assert.equal(result.results[0].code, "PROVIDER_AUTHORIZATION_FAILED");
  assert.equal(calls.retry.length, 0);
  assert.equal(calls.finish.length, 1);
  assert.equal(calls.finish[0].outcome.status, "FAILED");
  assert.equal(calls.finish[0].outcome.audit_result.code, "PROVIDER_AUTHORIZATION_FAILED");
});

test("worker refuses invalid injected retry randomness before rescheduling", async () => {
  const calls = [];
  const worker = createOutboxWorker({
    store: {
      claimOutbox: async () => [item],
      finishOutbox: async () => ({ ok: true }),
      retryOutbox: async input => { calls.push(input); return { ok: true }; },
    },
    adapters: { github: { async dispatch() {
      const error = new Error("temporary");
      error.code = "PROVIDER_TIMEOUT";
      error.retryable = true;
      throw error;
    } } },
    workerId: "worker-invalid-random",
    actorId: "worker-service",
    random: () => 2,
  });
  await assert.rejects(worker.runOnce(), /OUTBOX_RETRY_RANDOM_INVALID/);
  assert.equal(calls.length, 0);
});
