import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateJackbotHostReadiness,
  startJackbotHostSafely,
} from "../src/jackbot-host-readiness.mjs";

function hostFixture({
  readReady = true,
  bindingReady = true,
  startError = false,
  openError = false,
  stopError = false,
  now = () => "2026-12-04T00:00:00.000Z",
} = {}) {
  const calls = { open: 0, start: 0, stop: 0 };
  const fabric = {
    snapshot: () => ({
      connections: [{ connectionId: "github-main", state: "VERIFIED_READ_ONLY", readReady }],
      bindings: [{
        bindingId: "github-events",
        connectionId: "github-main",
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
      open: async () => {
        calls.open += 1;
        if (openError) throw new Error("sensitive open detail");
      },
      start: async () => {
        calls.start += 1;
        if (startError) throw new Error("sensitive startup detail");
      },
      stop: async () => {
        calls.stop += 1;
        if (stopError) throw new Error("sensitive cleanup detail");
      },
    },
    now,
  };
}

test("readiness passes only for verified read-only host and binding on that connection", () => {
  const { host, now } = hostFixture();
  const result = evaluateJackbotHostReadiness(host, { now });
  assert.equal(result.ready, true);
  assert.equal(result.checkedAt, "2026-12-04T00:00:00.000Z");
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

test("readiness rejects activation-ready bindings attached to an unverified connection", () => {
  const { host } = hostFixture();
  host.fabric.snapshot = () => ({
    connections: [
      { connectionId: "github-main", readReady: true },
      { connectionId: "gitlab-main", readReady: false },
    ],
    bindings: [{
      bindingId: "gitlab-events",
      connectionId: "gitlab-main",
      state: "READY_FOR_HOST_ACTIVATION",
      readiness: "READY_FOR_HOST_ACTIVATION",
    }],
  });
  const result = evaluateJackbotHostReadiness(host, { requireAllConnections: false });
  assert.equal(result.ready, false);
  assert.equal(result.bindings.active, 0);
  assert.equal(result.bindings.unverifiedActive, 1);
  assert.ok(result.blockers.includes("active-bindings-have-verified-connection"));
  assert.ok(result.blockers.includes("active-binding-minimum"));
});

test("safe startup stops and releases a host blocked by readiness", async () => {
  const { host, calls } = hostFixture({ readReady: false });
  const result = await startJackbotHostSafely(host);
  assert.equal(result.started, false);
  assert.equal(result.errorCode, "JACKBOT_HOST_READINESS_BLOCKED");
  assert.equal(result.cleanupAttempted, true);
  assert.equal(result.cleanupCompleted, true);
  assert.equal(calls.open, 1);
  assert.equal(calls.start, 0);
  assert.equal(calls.stop, 1);
});

test("safe startup attempts cleanup and redacts startup exceptions", async () => {
  const { host, calls } = hostFixture({ startError: true });
  const result = await startJackbotHostSafely(host);
  assert.equal(result.started, false);
  assert.equal(result.errorCode, "JACKBOT_HOST_START_FAILED");
  assert.equal(result.cleanupCompleted, true);
  assert.equal(calls.stop, 1);
  assert.equal(JSON.stringify(result).includes("sensitive startup detail"), false);
});

test("open failure triggers best-effort cleanup and a redacted result", async () => {
  const { host, calls } = hostFixture({ openError: true });
  const result = await startJackbotHostSafely(host);
  assert.equal(result.started, false);
  assert.equal(result.errorCode, "JACKBOT_HOST_OPEN_FAILED");
  assert.equal(result.cleanupAttempted, true);
  assert.equal(result.cleanupCompleted, true);
  assert.equal(calls.start, 0);
  assert.equal(calls.stop, 1);
});

test("readiness evaluation failure also releases the opened host", async () => {
  const { host, calls } = hostFixture();
  host.fabric.snapshot = () => { throw new Error("private storage path"); };
  const result = await startJackbotHostSafely(host);
  assert.equal(result.started, false);
  assert.equal(result.errorCode, "JACKBOT_HOST_READINESS_EVALUATION_FAILED");
  assert.equal(result.cleanupCompleted, true);
  assert.equal(calls.stop, 1);
  assert.equal(JSON.stringify(result).includes("private storage path"), false);
});

test("cleanup failure is redacted and does not mask the original gate failure", async () => {
  const { host, calls } = hostFixture({ readReady: false, stopError: true });
  const result = await startJackbotHostSafely(host);
  assert.equal(result.errorCode, "JACKBOT_HOST_READINESS_BLOCKED");
  assert.equal(result.cleanupAttempted, true);
  assert.equal(result.cleanupCompleted, false);
  assert.equal(calls.stop, 1);
  assert.equal(JSON.stringify(result).includes("sensitive cleanup detail"), false);
});

test("invalid readiness policy and clock are rejected", () => {
  const { host } = hostFixture();
  assert.throws(
    () => evaluateJackbotHostReadiness(host, { minimumVerifiedConnections: 0 }),
    /JACKBOT_READINESS_MINIMUM_CONNECTIONS_INVALID/,
  );
  assert.throws(
    () => evaluateJackbotHostReadiness(host, { requireAllConnections: "yes" }),
    /JACKBOT_READINESS_POLICY_INVALID/,
  );
  assert.throws(
    () => evaluateJackbotHostReadiness(host, { now: () => "invalid-date" }),
    /JACKBOT_READINESS_CLOCK_INVALID/,
  );
});
