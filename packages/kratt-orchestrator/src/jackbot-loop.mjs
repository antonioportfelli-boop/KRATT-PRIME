const EVENT_TYPE = /^[A-Z][A-Z0-9_]{0,95}$/;
const HASH = /^sha256:[a-f0-9]{64}$/;

function validTime(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function normalizeEvent(event) {
  if (!event || typeof event !== "object" ||
      !Number.isSafeInteger(event.sequence) || event.sequence < 1 ||
      typeof event.eventId !== "string" || !event.eventId.trim() || event.eventId.length > 128 ||
      typeof event.type !== "string" || !EVENT_TYPE.test(event.type) ||
      typeof event.source !== "string" || !event.source.trim() || event.source.length > 160 ||
      !validTime(event.occurredAt)) {
    return null;
  }

  if (event.correlationId != null &&
      (typeof event.correlationId !== "string" || event.correlationId.length > 128)) return null;
  if (event.payloadDigest != null && !HASH.test(event.payloadDigest)) return null;
  if (event.hash != null && !HASH.test(event.hash)) return null;

  // JACKBOT deliberately receives metadata only. Payloads never enter its loop history.
  return Object.freeze({
    sequence: event.sequence,
    eventId: event.eventId,
    correlationId: event.correlationId ?? null,
    occurredAt: event.occurredAt,
    type: event.type,
    source: event.source,
    payloadDigest: event.payloadDigest ?? null,
    hash: event.hash ?? null,
  });
}

/**
 * JACKBOT v1 — bounded, event-driven integration observer for the KRATT event journal.
 *
 * It is intentionally observe-only: it does not load adapters, resolve credentials,
 * call providers, mutate tasks, or perform external writes. Side effects remain behind
 * the existing KRATT authorization and evidence gates.
 */
export function createJackbotLoop({
  subscribeEvents,
  now = () => new Date().toISOString(),
  historyLimit = 256,
} = {}) {
  if (typeof subscribeEvents !== "function") throw new TypeError("JACKBOT_EVENT_SOURCE_REQUIRED");
  if (!Number.isInteger(historyLimit) || historyLimit < 1 || historyLimit > 10_000) {
    throw new TypeError("JACKBOT_HISTORY_LIMIT_INVALID");
  }
  if (typeof now !== "function") throw new TypeError("JACKBOT_CLOCK_REQUIRED");

  let status = "STOPPED";
  let unsubscribe = null;
  let startedAt = null;
  let stoppedAt = null;
  let lastEventAt = null;
  let lastSequence = 0;
  let lastError = null;
  let acceptedEvents = 0;
  let duplicateEvents = 0;
  let malformedEvents = 0;
  let outOfOrderEvents = 0;
  let sequenceGaps = 0;
  let gapEvents = 0;
  const history = [];
  const seenEventIds = new Set();

  function clock() {
    const value = now();
    if (!validTime(value)) throw new TypeError("JACKBOT_CLOCK_INVALID");
    return value;
  }

  function ingest(rawEvent) {
    const event = normalizeEvent(rawEvent);
    if (!event) {
      malformedEvents += 1;
      status = "DEGRADED";
      lastError = "EVENT_ENVELOPE_INVALID";
      return;
    }
    if (seenEventIds.has(event.eventId)) {
      duplicateEvents += 1;
      return;
    }
    if (event.sequence <= lastSequence) {
      outOfOrderEvents += 1;
      status = "DEGRADED";
      lastError = "EVENT_SEQUENCE_CONFLICT";
      return;
    }
    if (lastSequence > 0 && event.sequence > lastSequence + 1) {
      const gap = event.sequence - lastSequence - 1;
      sequenceGaps += 1;
      gapEvents += gap;
      status = "DEGRADED";
      lastError = "EVENT_SEQUENCE_GAP";
    }

    lastSequence = event.sequence;
    lastEventAt = event.occurredAt;
    acceptedEvents += 1;
    history.push(event);
    seenEventIds.add(event.eventId);

    while (history.length > historyLimit) {
      const removed = history.shift();
      seenEventIds.delete(removed.eventId);
    }
  }

  function start({ afterSequence = lastSequence } = {}) {
    if (unsubscribe) {
      return Object.freeze({ status: "OK", reason: "JACKBOT_ALREADY_RUNNING" });
    }
    if (!Number.isSafeInteger(afterSequence) || afterSequence < 0) {
      return Object.freeze({ status: "DENY", reason: "JACKBOT_REPLAY_CURSOR_INVALID" });
    }
    try {
      startedAt = clock();
      stoppedAt = null;
      lastError = null;
      status = "RUNNING";
      const stop = subscribeEvents(ingest, { afterSequence });
      if (typeof stop !== "function") throw new TypeError("JACKBOT_UNSUBSCRIBE_REQUIRED");
      unsubscribe = stop;
      return Object.freeze({ status: "OK", reason: "JACKBOT_STARTED" });
    } catch (error) {
      status = "DEGRADED";
      lastError = error?.message === "JACKBOT_CLOCK_INVALID" ? "CLOCK_UNAVAILABLE" : "EVENT_SUBSCRIPTION_FAILED";
      unsubscribe = null;
      return Object.freeze({ status: "ERROR", reason: lastError });
    }
  }

  function stop() {
    if (!unsubscribe) {
      if (status !== "DEGRADED") status = "STOPPED";
      return Object.freeze({ status: "OK", reason: "JACKBOT_ALREADY_STOPPED" });
    }
    try {
      unsubscribe();
      unsubscribe = null;
      stoppedAt = clock();
      status = status === "DEGRADED" ? "DEGRADED" : "STOPPED";
      return Object.freeze({ status: "OK", reason: "JACKBOT_STOPPED" });
    } catch {
      status = "DEGRADED";
      lastError = "EVENT_UNSUBSCRIBE_FAILED";
      unsubscribe = null;
      return Object.freeze({ status: "ERROR", reason: lastError });
    }
  }

  function snapshot() {
    return Object.freeze({
      name: "JACKBOT",
      version: "1.0.0",
      role: "REAL_TIME_INTEGRATION_OBSERVER",
      status,
      mode: "OBSERVE_ONLY",
      externalConnections: false,
      externalWrites: false,
      startedAt,
      stoppedAt,
      lastEventAt,
      lastSequence,
      lastError,
      metrics: Object.freeze({
        acceptedEvents,
        duplicateEvents,
        malformedEvents,
        outOfOrderEvents,
        sequenceGaps,
        gapEvents,
        historySize: history.length,
        historyLimit,
      }),
      recentEvents: Object.freeze([...history]),
    });
  }

  return Object.freeze({ start, stop, snapshot });
}
