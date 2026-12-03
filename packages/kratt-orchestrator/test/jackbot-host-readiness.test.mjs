import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateJackbotHostReadiness,
  startJackbotHostSafely,
} from "../src/jackbot-host-readiness.mjs";

function hostFixture({ readReady = true, bindingReady = true, startError = false } = {}) {
  const calls = { open: 0, start: 0, stop: 0 };
  const fabric = {
    snapshot: () => ({
      connections: [{ connectionId: "github-main", readReady }],
      bindings: [{
        bindingId: "github-events",
        state: "READY_FOR_HOST_ACTIVATION",
        readiness: bindingReady ? "READY_FOR_HOST_ACTIVATION" : "WAITING_FOR_CONNECTION_VERIFICATION",
      }],
    }),
  };
  const runtime = { snapshot: () => ({
    configured: true,
    externalWrites: false,
    state: "STOPPED",
    deliveryMode: "AT_LEAST_ONCE",
  }) };
  return {
    calls,
    host: {
      fabric,
      runtime,
      snapshot: runtime.snapshot,
      open: async () => { calls.open += 1; },
      start: async () => {
        calls.start += 1;
        if (startError) throw new Error("sensitive startup detail");
      },
      stop: async () => { calls.stop += 1; },
    },
  };
}

test("readiness passes only for verified read-only host and activation-ready binding", () => {
  const { host } = hostFixture();
  const result = evaluateJackbotHostReadiness(host);
  assert.equal(result.ready, true);
  assert.equal(result.connections.verifiedReadOnly, 1);
  assert.equal(result.bindings.active, 1);
  assert.equal(result.checks.find(item => item.id === "read-only-boundary").ok, true);
});

test("readiness fails closed when provider identity/connection is unverified", () => {
  const { host } = hostFixture({ readReady: false, bindingReady: false });
  const result = evaluateJackbotHostReadiness(host);
  assert.equal(result.ready, false);
  assert.ok(result.blockers.includes("verified-connection-minimum"));
  assert.ok(result.blockers.includes("active-binding-minimum"));
});

test("safe startup opens but does not start a host blocked by readiness", async () => {
  const { host, calls } = hostFixture({ readReady: false });
  const result = await startJackbotHostSafely(host);
  assert.equal(result.started, false);
  assert.equal(result.errorCode, "JACKBOT_HOST_READINESS_BLOCKED");
  assert.equal(calls.open, 1);
  assert.equal(calls.start, 0);
});

test("safe startup attempts stop and redacts startup exceptions", async () => {
  const { host, calls } = hostFixture({ startError: true });
  const result = await startJackbotHostSafely(host);
  assert.equal(result.started, false);
  assert.equal(result.errorCode, "JACKBOT_HOST_START_FAILED");
  assert.equal(calls.stop, 1);
  assert.equal(JSON.stringify(result).includes("sensitive startup detail"), false);
});

test("invalid readiness policy is rejected", () => {
  const { host } = hostFixture();
  assert.throws(
    () => evaluateJackbotHostReadiness(host, { minimumVerifiedConnections: 0 }),
    /JACKBOT_READINESS_MINIMUM_CONNECTIONS_INVALID/,
  );
});
