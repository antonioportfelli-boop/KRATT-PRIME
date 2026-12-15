import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrimeStore } from "../../kratt-core/src/prime-store.mjs";
import {
  createInMemoryJackbotFabricStore,
  createJackbotIntegrationFabric,
} from "../src/jackbot-integration-fabric.mjs";
import { createJackbotEventStore } from "../src/jackbot-event-store.mjs";
import { createJackbotRuntime } from "../src/jackbot-runtime.mjs";

const now = "2026-12-03T16:00:00.000Z";
const digest = "sha256:" + "a".repeat(64);

function evidenceFor(connection) {
  return {
    schemaVersion: "jackbot-connection-evidence/v1",
    connectionId: connection.connectionId,
    provider: connection.provider,
    accountRef: connection.accountRef,
    targetRefs: connection.provider === "github" ? connection.targets.map(target => target.targetRef) : [],
    capabilities: [connection.readCapabilities[0]],
    observedAt: now,
    expiresAt: "2026-12-03T16:10:00.000Z",
    evidenceRef: "evidence:probe:" + connection.connectionId,
    adapterVersion: "1.0.0",
    transport: "HTTPS_GET",
  };
}

function makeEvent(eventId = "workflow-100") {
  return {
    eventId,
    eventType: "scm.workflow_run.completed",
    correlationId: "correlation-100",
    occurredAt: now,
    payloadDigest: digest,
    evidenceRef: "evidence:provider-read-100",
  };
}

function fixture(overrides = {}) {
  const fabricStore = createInMemoryJackbotFabricStore();
  const runtimeStore = createInMemoryJackbotFabricStore();
  const calls = { probes: [], polls: [], publishes: [], verifies: [] };
  const fabric = createJackbotIntegrationFabric({
    store: fabricStore,
    now: () => now,
    probeConnection: async connection => {
      calls.probes.push(connection.connectionId);
      return { evidence: evidenceFor(connection) };
    },
    verifyConnectionEvidence: async evidence => evidence.evidenceRef.startsWith("evidence:probe:"),
  });
  const runtime = createJackbotRuntime({
    fabric,
    store: runtimeStore,
    now: () => now,
    intervalMs: 60_000,
    pollBinding: async input => {
      calls.polls.push(input);
      return {
        events: input.bindingId === "github-kratt-to-jackbot" ? [makeEvent()] : [],
        nextCursor: "cursor-" + input.bindingId,
        observedAt: now,
      };
    },
    deliverySink: {
      publish: async input => {
        calls.publishes.push(input);
        return { status: "ACCEPTED", evidenceRef: "evidence:steel-ack-100", issuedAt: now, signature: "a".repeat(64) };
      },
    },
    verifyDeliveryEvidence: async receipt => {
      calls.verifies.push(receipt);
      return receipt.evidenceRef === "evidence:steel-ack-100";
    },
    ...overrides,
  });
  return { fabricStore, runtimeStore, fabric, runtime, calls };
}

test("JACKBOT runtime probes verified connections, activates bindings and delivers read-only SCM events", async () => {
  const { runtime, fabric, calls } = fixture();
  await runtime.open();
  const result = await runtime.runOnce();

  assert.equal(result.status, "OK");
  assert.equal(result.probed, 2);
  assert.equal(result.activated, 3);
  assert.equal(result.polled, 3);
  assert.equal(result.events, 1);
  assert.equal(result.delivered, 1);
  assert.equal(calls.publishes.length, 1);
  assert.equal(calls.publishes[0].schemaVersion, "kratt-jackbot-event/v1");
  assert.equal(calls.publishes[0].event.evidenceRef, "evidence:provider-read-100");
  assert.equal(calls.publishes[0].event.payload, undefined);
  assert.equal(JSON.stringify(calls.publishes).includes("secret-token"), false);
  assert.equal(fabric.snapshot().summary.verifiedReadConnections, 2);
  assert.equal(fabric.snapshot().summary.readyBindings, 3);
  assert.equal(fabric.snapshot().deliveries[0].outcome, "ACKED");
  assert.equal(runtime.snapshot().externalWrites, false);
});

test("JACKBOT runtime persists cursor and delivery deduplication across restart", async () => {
  const first = fixture();
  await first.runtime.open();
  await first.runtime.runOnce();
  assert.equal(first.runtime.snapshot().summary.cursors, 3);

  const calls = { polls: [], publishes: [] };
  const fabric = createJackbotIntegrationFabric({
    store: first.fabricStore,
    now: () => now,
    probeConnection: async connection => ({ evidence: evidenceFor(connection) }),
    verifyConnectionEvidence: async () => true,
  });
  const second = createJackbotRuntime({
    fabric,
    store: first.runtimeStore,
    now: () => now,
    pollBinding: async input => {
      calls.polls.push(input);
      return { events: [makeEvent()], nextCursor: "cursor-next", observedAt: now };
    },
    deliverySink: { publish: async input => { calls.publishes.push(input); return { status: "ACCEPTED", evidenceRef: "evidence:ack-next", issuedAt: now, signature: "b".repeat(64) }; } },
    verifyDeliveryEvidence: async () => true,
  });
  await second.open();
  assert.equal(second.snapshot().summary.cursors, 3);
  await second.runOnce();

  const krattPoll = calls.polls.find(item => item.bindingId === "github-kratt-to-jackbot");
  assert.equal(krattPoll.cursor, "cursor-github-kratt-to-jackbot");
  assert.equal(calls.publishes.some(item =>
    item.bindingId === "github-kratt-to-jackbot" && item.event.eventId === "workflow-100"
  ), false);
});

test("untrusted provider payloads are rejected and never forwarded to STEEL", async () => {
  const { runtime, calls } = fixture({
    pollBinding: async () => ({
      events: [{ ...makeEvent(), payload: { access_token: "must-not-be-forwarded" } }],
      nextCursor: "cursor-secret-test",
      observedAt: now,
    }),
  });
  await runtime.open();
  const result = await runtime.runOnce();
  assert.equal(result.status, "DEGRADED");
  assert.equal(result.lastError, "POLL_BATCH_INVALID");
  assert.equal(calls.publishes.length, 0);
  assert.equal(runtime.snapshot().summary.cursors, 0);
});

test("unverified delivery receipt is retryable and never advances the cursor", async () => {
  const { runtime, fabric, calls } = fixture({
    verifyDeliveryEvidence: async () => false,
  });
  await runtime.open();
  const first = await runtime.runOnce();
  assert.equal(first.status, "DEGRADED");
  assert.equal(first.delivered, 0);
  assert.equal(runtime.snapshot().summary.cursors, 2);
  assert.equal(fabric.snapshot().deliveries.find(item => item.eventId === "workflow-100").outcome, "RETRYABLE_FAILURE");
  assert.equal(calls.publishes.length, 1);
});

test("runtime refuses incomplete host dependencies and invalid polling intervals", () => {
  assert.throws(() => createJackbotRuntime({}), /JACKBOT_RUNTIME_FABRIC_CONTRACT_REQUIRED/);
  const { fabric } = fixture();
  assert.throws(() => createJackbotRuntime({
    fabric,
    store: createInMemoryJackbotFabricStore(),
    pollBinding: async () => ({}),
    deliverySink: { publish: async () => ({}) },
    verifyDeliveryEvidence: async () => true,
    intervalMs: 100,
  }), /JACKBOT_RUNTIME_CONFIGURATION_INVALID/);
});


test("runtime stop before successful open is safe and reports a stopped state", async () => {
  const { runtime } = fixture();
  const stopped = await runtime.stop();
  assert.equal(stopped.state, "STOPPED");
  assert.equal(stopped.configured, false);
  assert.equal(stopped.pollingEnabled, false);
  assert.equal(stopped.externalConnections, false);
  assert.equal(stopped.externalWrites, false);
});

test("concurrent runtime open requests share one initialization", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let fabricOpens = 0;
  let storeOpens = 0;
  let initialWrites = 0;
  const fakeFabric = {
    async open() { fabricOpens += 1; },
    snapshot() { return { connections: [], bindings: [], summary: { recordedDeliveries: 0 } }; },
    async probe() { return { status: "UNAVAILABLE" }; },
    async activateBinding() { return { status: "OK" }; },
    async recordDelivery() { return { status: "OK" }; },
  };
  const fakeStore = {
    async open() { storeOpens += 1; await gate; },
    async readAll() { return []; },
    async put() { initialWrites += 1; return { ok: true }; },
  };
  const runtime = createJackbotRuntime({
    fabric: fakeFabric,
    store: fakeStore,
    pollBinding: async () => ({ events: [], nextCursor: null, observedAt: now }),
    deliverySink: { publish: async () => ({}) },
    verifyDeliveryEvidence: async () => false,
  });
  const first = runtime.open();
  const second = runtime.open();
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.state, "STOPPED");
  assert.equal(b.state, "STOPPED");
  assert.equal(fabricOpens, 1);
  assert.equal(storeOpens, 1);
  assert.equal(initialWrites, 1);
  await runtime.stop();
});

test("runtime startup and shutdown keep scheduler state explicit", async () => {
  let nextHandle = 0;
  const handles = new Set();
  const { runtime } = fixture({
    setIntervalImpl: callback => {
      const handle = ++nextHandle;
      handles.add(handle);
      assert.equal(typeof callback, "function");
      return handle;
    },
    clearIntervalImpl: handle => handles.delete(handle),
  });
  await runtime.open();
  const started = await runtime.start({ runImmediately: false });
  assert.equal(started.state, "RUNNING");
  assert.equal(started.pollingEnabled, true);
  assert.equal(handles.size, 1);
  const stopped = await runtime.stop();
  assert.equal(stopped.state, "STOPPED");
  assert.equal(stopped.pollingEnabled, false);
  assert.equal(handles.size, 0);
});

test("runtime coalesces overlapping run requests", async () => {
  let release;
  let polls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const { runtime } = fixture({
    pollBinding: async input => {
      polls += 1;
      if (polls === 1) await gate;
      return { events: [], nextCursor: "cursor-" + input.bindingId, observedAt: now };
    },
  });
  await runtime.open();
  const one = runtime.runOnce();
  const two = runtime.runOnce();
  release();
  const [a, b] = await Promise.all([one, two]);
  assert.equal(a.status, "OK");
  assert.equal(b.status, "OK");
  assert.equal(polls, 3);
});

test("durable delivery pin survives restart and prevents overlapping provider reads from rewriting replay", async t => {
  const dir = await mkdtemp(join(tmpdir(), "jackbot-delivery-pin-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "runtime.jsonl");
  const ledgerPath = join(dir, "events.jsonl");
  const firstLedger = createJackbotEventStore({ store: new PrimeStore({ path: ledgerPath }) });
  function appendToLedger(ledger, { event }) {
    return ledger.append({
      ...event, schemaVersion: "jackbot-event/v1", provider: "github",
      sourceId: "synthetic/kratt", repositoryId: "synthetic/kratt",
      observedAt: now, receivedAt: now, actorRef: null, resourceRef: "event:" + event.eventId,
      sourceUrl: null, classification: "PRIVATE_METADATA",
    });
  }
  const attempts = [];
  const first = fixture({
    store: new PrimeStore({ path }),
    deliverySink: { async publish(message) {
      attempts.push(message);
      assert.equal((await appendToLedger(firstLedger, message)).duplicate, false);
      throw new Error("lost downstream ACK");
    } },
  });
  await first.runtime.open();
  const firstResult = await first.runtime.runOnce();
  assert.equal(firstResult.delivered, 0);
  assert.equal(attempts.length, 1);

  const store = new PrimeStore({ path });
  const replayLedger = createJackbotEventStore({ store: new PrimeStore({ path: ledgerPath }) });
  const second = createJackbotRuntime({
    store, fabric: first.fabric, now: () => now,
    pollBinding: async input => ({
      events: input.bindingId === "github-kratt-to-jackbot" ? [{
        ...makeEvent(), payloadDigest: "sha256:" + "b".repeat(64),
        evidenceRef: "evidence:subsequent-provider-response",
      }] : [],
      nextCursor: "cursor-next", observedAt: now,
    }),
    deliverySink: { async publish(message) {
      attempts.push(message);
      assert.equal((await appendToLedger(replayLedger, message)).duplicate, true);
      return { status: "ACCEPTED", evidenceRef: "evidence:ack", issuedAt: now, signature: "a".repeat(64) };
    } },
    verifyDeliveryEvidence: async (receipt, receiptContext) =>
      receipt.evidenceRef === "evidence:ack" && receiptContext.event.evidenceRef === makeEvent().evidenceRef,
  });
  await second.open();
  const secondResult = await second.runOnce();
  assert.equal(secondResult.delivered, 1);
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.equal((await replayLedger.list()).total, 1);
  assert.equal((await store.readAll()).filter(entry => entry.key === "jackbot-runtime-delivery-envelope-v1").length, 1);
  assert.equal(first.fabric.snapshot().deliveries.filter(d => d.outcome === "ACKED").length, 1);
});

test("storage duplicate without a persisted delivery pin never reaches the sink", async () => {
  const store = createInMemoryJackbotFabricStore();
  const { runtime, calls } = fixture({
    store: {
      open: () => store.open(),
      readAll: () => store.readAll(),
      put: input => input.key === "jackbot-runtime-delivery-envelope-v1"
        ? Promise.resolve({ ok: true, duplicate: true })
        : store.put(input),
    },
  });
  await runtime.open();
  const result = await runtime.runOnce();
  assert.equal(result.status, "DEGRADED");
  assert.equal(result.lastError, "DELIVERY_ENVELOPE_UNCONFIRMED");
  assert.equal(calls.publishes.length, 0);
});

test("runtime refuses to backfill an unpinned legacy attempt from a different observation", async () => {
  const store = createInMemoryJackbotFabricStore();
  const first = fixture({ store });
  await first.runtime.open();
  const [initial] = await store.readAll();
  await store.put({
    key: initial.key, idempotencyKey: "jackbot-runtime-2",
    value: { ...initial.value, revision: 2, attempts: { "github-kratt-to-jackbot:workflow-100": 1 } },
  });
  const next = fixture({ store, fabric: first.fabric });
  await next.runtime.open();
  const result = await next.runtime.runOnce();
  assert.equal(result.status, "DEGRADED");
  assert.equal(result.lastError, "DELIVERY_ENVELOPE_UNCONFIRMED");
  assert.equal(next.calls.publishes.length, 0);
  assert.equal(next.runtime.snapshot().summary.cursors, 2);
  assert.equal((await store.readAll()).filter(entry => entry.key === "jackbot-runtime-delivery-envelope-v1").length, 0);
});

test("duplicate runtime snapshot acknowledgment must identify the exact persisted attempt state", async () => {
  const durable = createInMemoryJackbotFabricStore();
  const { runtime, calls } = fixture({
    store: {
      open: () => durable.open(),
      readAll: () => durable.readAll(),
      put: async input => {
        if (input.key === "jackbot-runtime-state" && Object.keys(input.value.attempts).length > 0) {
          return { ok: true, duplicate: true }; // a false acknowledgment
        }
        return durable.put(input);
      },
    },
  });
  await runtime.open();
  assert.equal((await runtime.runOnce()).status, "DEGRADED");
  assert.equal(calls.publishes.length, 0);
  assert.equal((await durable.readAll()).filter(e => e.key === "jackbot-runtime-delivery-envelope-v1").length, 1);
});
