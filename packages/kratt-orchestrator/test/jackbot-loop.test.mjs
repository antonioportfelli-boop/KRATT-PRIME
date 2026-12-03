import test from "node:test";
import assert from "node:assert/strict";
import { createJackbotLoop } from "../src/jackbot-loop.mjs";
import { createOrchestrator } from "../src/orchestrator.mjs";

const stamp = "2026-12-03T12:00:00.000Z";

function event(sequence, overrides = {}) {
  return {
    sequence,
    eventId: `event-${sequence}`,
    correlationId: `corr-${sequence}`,
    occurredAt: stamp,
    type: "ADAPTER_STATE_CHANGED",
    source: "adapter-test",
    payloadDigest: `sha256:${"a".repeat(64)}`,
    hash: `sha256:${"b".repeat(64)}`,
    payload: { secret: "must-not-enter-JACKBOT-history" },
    ...overrides,
  };
}

test("JACKBOT subscribes to orchestrator events and retains only bounded metadata", () => {
  const orchestrator = createOrchestrator({ now: () => stamp });
  const adapter = orchestrator.registerAdapter({
    id: "github-main",
    name: "GitHub",
    capabilities: ["repo.read"],
    permissions: { read: true, write: false },
  });
  const jackbot = createJackbotLoop({ subscribeEvents: orchestrator.subscribeEvents, now: () => stamp });

  assert.equal(jackbot.start().reason, "JACKBOT_STARTED");
  assert.equal(jackbot.snapshot().metrics.acceptedEvents, 1, "replay captures events written before startup");
  assert.equal(orchestrator.transitionAdapter(adapter.id, "CONNECTED_UNVERIFIED").status, "OK");

  const snapshot = jackbot.snapshot();
  assert.equal(snapshot.status, "RUNNING");
  assert.equal(snapshot.metrics.acceptedEvents, 2);
  assert.equal(snapshot.lastSequence, 2);
  assert.equal(snapshot.recentEvents.at(-1).type, "ADAPTER_STATE_CHANGED");
  assert.equal("payload" in snapshot.recentEvents.at(-1), false);
  assert.equal(JSON.stringify(snapshot).includes("must-not-enter-JACKBOT-history"), false);
  assert.equal(snapshot.externalConnections, false);
  assert.equal(snapshot.externalWrites, false);
  jackbot.stop();
});

test("JACKBOT deduplicates repeated event IDs and detects sequence gaps", () => {
  let listener;
  const jackbot = createJackbotLoop({
    subscribeEvents: callback => { listener = callback; return () => { listener = null; }; },
    now: () => stamp,
  });
  jackbot.start();
  listener(event(1));
  listener(event(1));
  listener(event(4));

  const snapshot = jackbot.snapshot();
  assert.equal(snapshot.metrics.acceptedEvents, 2);
  assert.equal(snapshot.metrics.duplicateEvents, 1);
  assert.equal(snapshot.metrics.sequenceGaps, 1);
  assert.equal(snapshot.metrics.gapEvents, 2);
  assert.equal(snapshot.status, "DEGRADED");
  assert.equal(snapshot.lastError, "EVENT_SEQUENCE_GAP");
});

test("JACKBOT rejects malformed envelopes and bounds its history", () => {
  let listener;
  const jackbot = createJackbotLoop({
    subscribeEvents: callback => { listener = callback; return () => {}; },
    now: () => stamp,
    historyLimit: 2,
  });
  jackbot.start();
  listener({ ...event(1), type: "contains spaces" });
  listener(event(1));
  listener(event(2));
  listener(event(3));

  const snapshot = jackbot.snapshot();
  assert.equal(snapshot.metrics.malformedEvents, 1);
  assert.equal(snapshot.metrics.acceptedEvents, 3);
  assert.equal(snapshot.metrics.historySize, 2);
  assert.deepEqual(snapshot.recentEvents.map(item => item.sequence), [2, 3]);
  assert.equal(snapshot.status, "DEGRADED");
  assert.equal(snapshot.lastError, "EVENT_ENVELOPE_INVALID");
});

test("JACKBOT start and stop are idempotent and validate replay cursors", () => {
  let subscriptions = 0;
  let unsubscribes = 0;
  const jackbot = createJackbotLoop({
    subscribeEvents: () => { subscriptions += 1; return () => { unsubscribes += 1; }; },
    now: () => stamp,
  });
  assert.equal(jackbot.start({ afterSequence: -1 }).status, "DENY");
  assert.equal(jackbot.start().status, "OK");
  assert.equal(jackbot.start().reason, "JACKBOT_ALREADY_RUNNING");
  assert.equal(subscriptions, 1);
  assert.equal(jackbot.stop().reason, "JACKBOT_STOPPED");
  assert.equal(jackbot.stop().reason, "JACKBOT_ALREADY_STOPPED");
  assert.equal(unsubscribes, 1);
});
