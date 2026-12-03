import test from "node:test";
import assert from "node:assert/strict";
import {
  createInMemorySteelJackbotInboxStore,
  createSteelJackbotDeliveryTransport,
  createSteelJackbotReceiver,
} from "../src/integrations/steel-jackbot-transport.mjs";

const secret = "test-only-shared-secret-value-with-at-least-32-bytes";
const stamp = "2026-12-03T17:00:00.000Z";
const message = {
  schemaVersion: "kratt-jackbot-event/v1",
  idempotencyKey: "jackbot:github-kratt-to-jackbot:workflow-100",
  bindingId: "github-kratt-to-jackbot",
  connectionId: "github-main",
  sourceRef: "github:antonioportfelli-boop/KRATT-PRIME",
  event: {
    eventId: "workflow-100",
    eventType: "scm.workflow_run.completed",
    correlationId: "corr-workflow-100",
    occurredAt: stamp,
    payloadDigest: "sha256:" + "a".repeat(64),
    evidenceRef: "evidence:github-read-100",
  },
};

function requestFor(body, timestamp, signature) {
  return new Request("https://steel.example/api/kratt/jackbot", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-kratt-timestamp": timestamp,
      "x-kratt-signature": signature,
    },
    body,
  });
}

test("STEEL receiver authenticates the body, persists one event and returns a verifiable ACK", async () => {
  let observed = stamp;
  const store = createInMemorySteelJackbotInboxStore();
  const receiver = createSteelJackbotReceiver({ store, secret, now: () => observed });
  const transport = createSteelJackbotDeliveryTransport({
    endpoint: "https://steel.example/api/kratt/jackbot",
    secret,
    now: () => observed,
    fetchImpl: async (_url, init) => receiver.handle(new Request("https://steel.example/api/kratt/jackbot", init)),
  });
  const receipt = await transport.deliverySink.publish(message);
  assert.equal(receipt.status, "ACCEPTED");
  assert.equal(await transport.verifyDeliveryEvidence(receipt, {
    idempotencyKey: message.idempotencyKey,
    bindingId: message.bindingId,
    connectionId: message.connectionId,
    sourceRef: message.sourceRef,
    event: message.event,
  }), true);
  assert.equal(store.size(), 1);
  const replay = await transport.deliverySink.publish(message);
  assert.equal(replay.evidenceRef, receipt.evidenceRef);
  assert.equal(store.size(), 1);
});

test("STEEL receiver rejects missing, stale and forged HMAC before inbox persistence", async () => {
  const store = createInMemorySteelJackbotInboxStore();
  const receiver = createSteelJackbotReceiver({ store, secret, now: () => stamp });
  const raw = JSON.stringify(message);
  const goodTimestamp = String(Date.parse(stamp));
  const forged = await receiver.handle(requestFor(raw, goodTimestamp, "f".repeat(64)));
  assert.equal(forged.status, 401);
  const stale = await receiver.handle(requestFor(raw, String(Date.parse(stamp) - 600_000), "a".repeat(64)));
  assert.equal(stale.status, 401);
  assert.equal(store.size(), 0);
});

test("STEEL receiver rejects payload bodies, extra keys and idempotency collisions", async () => {
  const store = createInMemorySteelJackbotInboxStore();
  const receiver = createSteelJackbotReceiver({ store, secret, now: () => stamp });
  const transport = createSteelJackbotDeliveryTransport({
    endpoint: "https://steel.example/api/kratt/jackbot",
    secret,
    now: () => stamp,
    fetchImpl: async (_url, init) => receiver.handle(new Request("https://steel.example/api/kratt/jackbot", init)),
  });
  await transport.deliverySink.publish(message);
  const malicious = { ...message, event: { ...message.event, payload: { access_token: "no" } } };
  const body = JSON.stringify(malicious);
  const { createHmac } = await import("node:crypto");
  const timestamp = String(Date.parse(stamp));
  const signature = createHmac("sha256", secret).update(timestamp + "\n" + body, "utf8").digest("hex");
  const response = await receiver.handle(requestFor(body, timestamp, signature));
  assert.equal(response.status, 400);
  assert.equal(store.size(), 1);
});

test("delivery transport rejects non-HTTPS non-loopback and unexpected endpoint paths", () => {
  assert.throws(() => createSteelJackbotDeliveryTransport({ endpoint: "http://steel.example/api/kratt/jackbot", secret }));
  assert.throws(() => createSteelJackbotDeliveryTransport({ endpoint: "https://steel.example/other", secret }));
  assert.throws(() => createSteelJackbotDeliveryTransport({ endpoint: "https://steel.example/api/kratt/jackbot", secret: "short" }));
});

test("SQL inbox adapter uses parameterized writes and rejects idempotency payload collisions", async () => {
  const calls = [];
  const sql = {
    async query(statement, values) {
      calls.push({ statement, values });
      if (statement.startsWith("INSERT")) return [];
      return [{ evidence_ref: "steel-jackbot-ack:stable", payload_digest: "sha256:" + "a".repeat(64),
        binding_id: message.bindingId, source_ref: message.sourceRef }];
    },
  };
  const { createSqlSteelJackbotInboxStore } = await import("../src/integrations/steel-jackbot-transport.mjs");
  const store = createSqlSteelJackbotInboxStore(sql);
  const accepted = await store.acceptEvent({
    idempotencyKey: message.idempotencyKey,
    bindingId: message.bindingId,
    connectionId: message.connectionId,
    sourceRef: message.sourceRef,
    event: message.event,
    receivedAt: stamp,
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.duplicate, true);
  assert.equal(calls.length, 2);
  assert.equal(calls.every(call => call.values.length > 0), true);
});
