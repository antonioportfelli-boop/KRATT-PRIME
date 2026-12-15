import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";

const SCHEMA = "kratt-jackbot-runtime/v1";
const STORE_KEY = "jackbot-runtime-state";
const DELIVERY_KEY = "jackbot-runtime-delivery-envelope-v1";
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/;
const CURSOR = /^[A-Za-z0-9._:/+=@-]{1,2048}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const EVENT_TYPE = /^[a-z][a-z0-9._-]{1,95}$/;
const MAX_EVENTS = 100;

function isRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value, keys) {
  if (!isRecord(value)) return false;
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length || own.some(key => typeof key !== "string" || !keys.includes(key))) return false;
  return keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && Object.hasOwn(descriptor, "value") && descriptor.enumerable;
  });
}

function validTime(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isoNow(now) {
  const value = now();
  const milliseconds = value instanceof Date ? value.getTime()
    : typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(milliseconds)) throw new TypeError("JACKBOT_RUNTIME_CLOCK_INVALID");
  return new Date(milliseconds).toISOString();
}

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}


function initialState(now) {
  return {
    schemaVersion: SCHEMA,
    revision: 0,
    updatedAt: isoNow(now),
    cursors: {},
    attempts: {},
    lastRunAt: null,
    lastStartedAt: null,
    lastStoppedAt: null,
    lastError: null,
  };
}

function validateState(value) {
  if (!hasExactKeys(value, [
    "schemaVersion", "revision", "updatedAt", "cursors", "attempts",
    "lastRunAt", "lastStartedAt", "lastStoppedAt", "lastError",
  ]) || value.schemaVersion !== SCHEMA ||
      !Number.isSafeInteger(value.revision) || value.revision < 1 ||
      !validTime(value.updatedAt) || !isRecord(value.cursors) || !isRecord(value.attempts) ||
      (value.lastRunAt !== null && !validTime(value.lastRunAt)) ||
      (value.lastStartedAt !== null && !validTime(value.lastStartedAt)) ||
      (value.lastStoppedAt !== null && !validTime(value.lastStoppedAt)) ||
      (value.lastError !== null && (typeof value.lastError !== "string" || !/^[A-Z0-9_:-]{1,96}$/.test(value.lastError)))) {
    throw new Error("JACKBOT_RUNTIME_STORE_SCHEMA_INVALID");
  }
  const cursors = {};
  for (const [key, cursor] of Object.entries(value.cursors)) {
    if (!ID.test(key) || typeof cursor !== "string" || !CURSOR.test(cursor)) {
      throw new Error("JACKBOT_RUNTIME_CURSOR_INVALID");
    }
    cursors[key] = cursor;
  }
  const attempts = {};
  for (const [key, attempt] of Object.entries(value.attempts)) {
    if (typeof key !== "string" || key.length > 384 || !/^[A-Za-z0-9._:-]+$/.test(key) ||
        !Number.isInteger(attempt) || attempt < 0 || attempt > 100) {
      throw new Error("JACKBOT_RUNTIME_ATTEMPT_INVALID");
    }
    attempts[key] = attempt;
  }
  return freeze({
    schemaVersion: SCHEMA,
    revision: value.revision,
    updatedAt: value.updatedAt,
    cursors,
    attempts,
    lastRunAt: value.lastRunAt,
    lastStartedAt: value.lastStartedAt,
    lastStoppedAt: value.lastStoppedAt,
    lastError: value.lastError,
  });
}

function normalizeEvent(event, binding, observedAt) {
  const keys = ["eventId", "eventType", "correlationId", "occurredAt", "payloadDigest", "evidenceRef"];
  if (!hasExactKeys(event, keys) ||
      typeof event.eventId !== "string" || !ID.test(event.eventId) ||
      typeof event.eventType !== "string" || !EVENT_TYPE.test(event.eventType) ||
      !binding.eventTypes.includes(event.eventType) ||
      typeof event.correlationId !== "string" || !ID.test(event.correlationId) ||
      !validTime(event.occurredAt) || Date.parse(event.occurredAt) > Date.parse(observedAt) ||
      typeof event.payloadDigest !== "string" || !DIGEST.test(event.payloadDigest) ||
      typeof event.evidenceRef !== "string" || !ID.test(event.evidenceRef)) {
    throw new TypeError("JACKBOT_RUNTIME_EVENT_INVALID");
  }
  return freeze({
    eventId: event.eventId,
    eventType: event.eventType,
    correlationId: event.correlationId,
    occurredAt: event.occurredAt,
    payloadDigest: event.payloadDigest,
    evidenceRef: event.evidenceRef,
  });
}

function deliveryStorageId(bindingId, eventId) {
  const digest = createHash("sha256").update(JSON.stringify([bindingId, eventId])).digest("hex");
  return "jackbot-delivery-envelope-" + digest;
}

function readDeliveryPin(entry) {
  const value = entry.value;
  if (!hasExactKeys(value, ["bindingId", "connectionId", "sourceRef", "observedAt", "event"]) ||
      typeof value.bindingId !== "string" || !ID.test(value.bindingId) ||
      typeof value.connectionId !== "string" || !ID.test(value.connectionId) ||
      typeof value.sourceRef !== "string" || !value.sourceRef || value.sourceRef.length > 512 ||
      !validTime(value.observedAt)) throw new Error("JACKBOT_DELIVERY_PIN_INVALID");
  const eventType = Object.getOwnPropertyDescriptor(value.event ?? {}, "eventType")?.value;
  const event = normalizeEvent(value.event, { eventTypes: [eventType] }, value.observedAt);
  if (entry.id !== deliveryStorageId(value.bindingId, event.eventId)) {
    throw new Error("JACKBOT_DELIVERY_PIN_ID_MISMATCH");
  }
  return freeze({ ...value, event });
}

function normalizeBatch(value, binding, maxEvents) {
  if (!hasExactKeys(value, ["events", "nextCursor", "observedAt"]) ||
      !Array.isArray(value.events) || value.events.length > maxEvents ||
      !validTime(value.observedAt) ||
      (value.nextCursor !== null && (typeof value.nextCursor !== "string" || !CURSOR.test(value.nextCursor)))) {
    throw new TypeError("JACKBOT_RUNTIME_POLL_BATCH_INVALID");
  }
  const events = value.events.map(event => normalizeEvent(event, binding, value.observedAt));
  if (new Set(events.map(event => event.eventId)).size !== events.length) {
    throw new TypeError("JACKBOT_RUNTIME_BATCH_DUPLICATE_EVENT");
  }
  return freeze({ events, nextCursor: value.nextCursor, observedAt: value.observedAt });
}

/**
 * Durable JACKBOT worker coordinator.
 *
 * The host owns credentials, request-bound READ authorization, outbox dispatch,
 * evidence verification and the delivery sink. This runtime only orchestrates
 * those injected contracts; it never accepts provider tokens or payload bodies.
 */
export function createJackbotRuntime({
  fabric,
  store,
  pollBinding,
  deliverySink,
  verifyDeliveryEvidence,
  now = () => new Date().toISOString(),
  intervalMs = 60_000,
  maxEventsPerPoll = MAX_EVENTS,
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
} = {}) {
  if (!fabric || typeof fabric.open !== "function" ||
      typeof fabric.snapshot !== "function" || typeof fabric.probe !== "function" ||
      typeof fabric.activateBinding !== "function" || typeof fabric.recordDelivery !== "function") {
    throw new TypeError("JACKBOT_RUNTIME_FABRIC_CONTRACT_REQUIRED");
  }
  if (!store || typeof store.open !== "function" ||
      typeof store.readAll !== "function" || typeof store.put !== "function") {
    throw new TypeError("JACKBOT_RUNTIME_DURABLE_STORE_REQUIRED");
  }
  if (typeof pollBinding !== "function") throw new TypeError("JACKBOT_RUNTIME_POLLER_REQUIRED");
  if (!deliverySink || typeof deliverySink.publish !== "function") {
    throw new TypeError("JACKBOT_RUNTIME_DELIVERY_SINK_REQUIRED");
  }
  if (typeof verifyDeliveryEvidence !== "function") {
    throw new TypeError("JACKBOT_RUNTIME_DELIVERY_VERIFIER_REQUIRED");
  }
  if (typeof now !== "function" || typeof setIntervalImpl !== "function" ||
      typeof clearIntervalImpl !== "function" ||
      !Number.isSafeInteger(intervalMs) || intervalMs < 5_000 || intervalMs > 86_400_000 ||
      !Number.isInteger(maxEventsPerPoll) || maxEventsPerPoll < 1 || maxEventsPerPoll > MAX_EVENTS) {
    throw new TypeError("JACKBOT_RUNTIME_CONFIGURATION_INVALID");
  }

  let state = null;
  let deliveryPins = new Map();
  let opened = false;
  let opening = null;
  let timer = null;
  let inFlight = null;
  let manualRun = false;
  let lastSummary = null;

  function requireOpen() {
    if (!opened || !state) throw new Error("JACKBOT_RUNTIME_NOT_OPEN");
  }

  async function writeState(value) {
    const idempotencyKey = "jackbot-runtime-" + value.revision;
    const stored = await store.put({ idempotencyKey, key: STORE_KEY, value });
    if (stored?.ok !== true ||
        (stored.duplicate !== undefined && typeof stored.duplicate !== "boolean")) {
      throw new Error("JACKBOT_RUNTIME_PERSIST_FAILED");
    }
    if (stored.duplicate) {
      const records = (await store.readAll()).filter(entry => entry.id === idempotencyKey);
      if (records.length !== 1 || records[0].key !== STORE_KEY ||
          !isDeepStrictEqual(validateState(records[0].value), validateState(value))) {
        throw new Error("JACKBOT_RUNTIME_STATE_UNCONFIRMED");
      }
    }
  }

  async function persist(next) {
    const updated = freeze({
      ...next,
      schemaVersion: SCHEMA,
      revision: state.revision + 1,
      updatedAt: isoNow(now),
    });
    await writeState(updated);
    state = updated;
    return updated;
  }

  async function pinDelivery(binding, connection, event, observedAt, previousAttempt) {
    const id = deliveryStorageId(binding.bindingId, event.eventId);
    async function recoverPin() {
      const matches = (await store.readAll()).filter(entry => entry.key === DELIVERY_KEY && entry.id === id);
      if (matches.length !== 1) throw new Error("JACKBOT_DELIVERY_PIN_UNCONFIRMED");
      return readDeliveryPin(matches[0]);
    }
    let pin = deliveryPins.get(id);
    // Legacy attempts without an original pin must go to reconciliation.
    // Never recreate their envelope from a newly observed provider response.
    if (!pin && previousAttempt > 0) pin = await recoverPin();
    if (!pin) {
      const candidate = readDeliveryPin({ id, value: {
        bindingId: binding.bindingId, connectionId: connection.connectionId,
        sourceRef: binding.sourceRef, observedAt, event,
      } });
      const stored = await store.put({ idempotencyKey: id, key: DELIVERY_KEY, value: candidate });
      if (stored?.ok !== true || typeof stored.duplicate !== "boolean") {
        throw new Error("JACKBOT_DELIVERY_PIN_UNCONFIRMED");
      }
      if (!stored.duplicate) {
        pin = candidate;
      } else {
        // A prior write may have committed without returning acknowledgement.
        pin = await recoverPin();
      }
    }
    if (pin.bindingId !== binding.bindingId || pin.connectionId !== connection.connectionId ||
        pin.sourceRef !== binding.sourceRef || pin.event.eventId !== event.eventId ||
        pin.event.eventType !== event.eventType || pin.event.correlationId !== event.correlationId ||
        pin.event.occurredAt !== event.occurredAt) throw new Error("JACKBOT_DELIVERY_PIN_CONFLICT");
    deliveryPins.set(id, pin);
    return pin.event;
  }

  async function open() {
    if (opened) return snapshot();
    if (opening) return opening;
    const attempt = (async () => {
      await fabric.open();
      await store.open();
      const entries = await store.readAll();
      const recoveredPins = new Map();
      for (const entry of entries) {
        if (entry.key !== DELIVERY_KEY) continue;
        if (recoveredPins.has(entry.id)) throw new Error("JACKBOT_DELIVERY_PIN_COLLISION");
        recoveredPins.set(entry.id, readDeliveryPin(entry));
      }
      const latest = [...entries].reverse().find(entry => entry.key === STORE_KEY);
      if (latest) {
        state = validateState(latest.value);
      } else {
        state = initialState(now);
        const first = { ...state, revision: 1 };
        await writeState(first);
        state = validateState(first);
      }
      deliveryPins = recoveredPins;
      opened = true;
      return snapshot();
    })();
    opening = attempt;
    try {
      return await attempt;
    } finally {
      if (opening === attempt) opening = null;
    }
  }

  function snapshot() {
    requireOpen();
    const fabricSnapshot = fabric.snapshot();
    const verifiedConnections = fabricSnapshot.connections.filter(item => item.readReady).length;
    const activeBindings = fabricSnapshot.bindings.filter(item =>
      item.readiness === "READY_FOR_HOST_ACTIVATION" &&
      fabricSnapshot.connections.some(connection => connection.connectionId === item.connectionId && connection.readReady)
    ).length;
    return freeze({
      name: "JACKBOT PROVIDER RUNTIME",
      schemaVersion: SCHEMA,
      state: timer !== null ? "RUNNING" : manualRun ? "RUNNING_ONCE" : "STOPPED",
      configured: true,
      pollingEnabled: timer !== null,
      externalConnections: verifiedConnections > 0,
      externalWrites: false,
      deliveryMode: "AT_LEAST_ONCE",
      persistence: "HOST_APPEND_ONLY_STORE",
      summary: {
        connections: fabricSnapshot.connections.length,
        verifiedReadConnections: verifiedConnections,
        bindings: fabricSnapshot.bindings.length,
        activatedBindings: activeBindings,
        recordedDeliveries: fabricSnapshot.summary.recordedDeliveries,
        cursors: Object.keys(state.cursors).length,
        retryCounters: Object.keys(state.attempts).length,
      },
      lastRunAt: state.lastRunAt,
      lastStartedAt: state.lastStartedAt,
      lastStoppedAt: state.lastStoppedAt,
      lastError: state.lastError,
      lastSummary,
    });
  }

  async function ensureConnections(summary) {
    let current = fabric.snapshot();
    for (const connection of current.connections) {
      const selectedSources = current.bindings
        .filter(binding => binding.connectionId === connection.connectionId &&
          binding.state !== "DISABLED" && binding.state !== "ERROR")
        .map(binding => binding.sourceRef);
      const missingSourceEvidence = selectedSources.some(sourceRef =>
        !connection.evidence?.targetRefs?.includes(sourceRef)
      );
      if ((!connection.readReady || missingSourceEvidence) &&
          !["DISABLED", "BLOCKED", "ERROR"].includes(connection.state)) {
        const result = await fabric.probe(connection.connectionId);
        if (result?.status === "OK") summary.probed += 1;
        else if (result?.status === "UNAVAILABLE") summary.waitingForHostProbe += 1;
        else summary.failures += 1;
      }
    }
    current = fabric.snapshot();
    for (const binding of current.bindings) {
      const connection = current.connections.find(item => item.connectionId === binding.connectionId);
      if (!connection?.readReady || binding.state === "DISABLED" || binding.state === "ERROR") continue;
      const result = await fabric.activateBinding(binding.bindingId);
      if (result?.status === "OK") summary.activated += 1;
      else if (result?.status !== "CONFLICT") summary.failures += 1;
    }
  }

  async function deliverEvent(binding, connection, observedEvent, observedAt, summary) {
    let event = observedEvent;
    const attemptKey = binding.bindingId + ":" + event.eventId;
    const existing = fabric.snapshot().deliveries.find(item =>
      item.bindingId === binding.bindingId && item.eventId === event.eventId && item.outcome === "ACKED"
    );
    if (existing) {
      summary.duplicates += 1;
      return true;
    }

    const previousAttempt = state.attempts[attemptKey] ?? 0;
    if (previousAttempt >= 100) {
      summary.failures += 1;
      summary.lastError = "DELIVERY_ATTEMPT_LIMIT_REACHED";
      return false;
    }
    const attempt = previousAttempt + 1;
    const idempotencyKey = "jackbot:" + binding.bindingId + ":" + event.eventId;
    try {
      // Per-read evidence can change when an upstream row is polled again.
      // Only the envelope first acknowledged by the journal may be delivered.
      event = await pinDelivery(binding, connection, observedEvent, observedAt, previousAttempt);
    } catch {
      summary.failures += 1;
      summary.lastError = "DELIVERY_ENVELOPE_UNCONFIRMED";
      return false;
    }
    await persist({ ...state, attempts: { ...state.attempts, [attemptKey]: attempt } });
    let receipt = null;
    let verified = false;
    try {
      receipt = await deliverySink.publish(freeze({
        schemaVersion: "kratt-jackbot-event/v1",
        idempotencyKey,
        bindingId: binding.bindingId,
        connectionId: connection.connectionId,
        sourceRef: binding.sourceRef,
        event,
      }));
      if (hasExactKeys(receipt, ["status", "evidenceRef", "issuedAt", "signature"]) &&
          receipt.status === "ACCEPTED" &&
          typeof receipt.evidenceRef === "string" && ID.test(receipt.evidenceRef) &&
          validTime(receipt.issuedAt) &&
          typeof receipt.signature === "string" && /^[a-f0-9]{64}$/.test(receipt.signature)) {
        verified = await verifyDeliveryEvidence(
          freeze({ status: receipt.status, evidenceRef: receipt.evidenceRef, issuedAt: receipt.issuedAt, signature: receipt.signature }),
          freeze({
            idempotencyKey,
            bindingId: binding.bindingId,
            connectionId: connection.connectionId,
            sourceRef: binding.sourceRef,
            event,
          }),
        ) === true;
      }
    } catch {
      verified = false;
    }

    const recorded = await fabric.recordDelivery({
      bindingId: binding.bindingId,
      eventId: event.eventId,
      correlationId: event.correlationId,
      payloadDigest: event.payloadDigest,
      attempt,
      outcome: verified ? "ACKED" : "RETRYABLE_FAILURE",
      observedAt,
      evidenceRef: verified ? receipt.evidenceRef : null,
    });
    if (recorded?.status !== "OK") {
      summary.failures += 1;
      summary.lastError = "DELIVERY_EVIDENCE_NOT_RECORDED";
      return false;
    }
    if (verified) summary.delivered += 1;
    else {
      summary.failures += 1;
      summary.lastError = "DELIVERY_RECEIPT_NOT_VERIFIED";
    }
    return verified;
  }

  async function pollOne(binding, connection, summary) {
    const cursor = state.cursors[binding.bindingId] ?? null;
    let rawBatch;
    try {
      rawBatch = await pollBinding(freeze({
        connectionId: connection.connectionId,
        provider: connection.provider,
        accountRef: connection.accountRef,
        sourceRef: binding.sourceRef,
        bindingId: binding.bindingId,
        eventTypes: binding.eventTypes,
        requiredScopes: binding.requiredScopes,
        cursor,
        limit: maxEventsPerPoll,
      }));
    } catch (error) {
      summary.failures += 1;
      summary.lastError = typeof error?.message === "string" && /^[A-Z0-9_:-]{1,96}$/.test(error.message)
        ? error.message
        : "HOST_POLL_FAILED";
      return;
    }

    let batch;
    try {
      batch = normalizeBatch(rawBatch, binding, maxEventsPerPoll);
    } catch {
      summary.failures += 1;
      summary.lastError = "POLL_BATCH_INVALID";
      return;
    }

    let complete = true;
    for (const event of batch.events) {
      const ok = await deliverEvent(binding, connection, event, batch.observedAt, summary);
      if (!ok) complete = false;
    }
    if (complete && batch.nextCursor !== null) {
      await persist({
        ...state,
        cursors: { ...state.cursors, [binding.bindingId]: batch.nextCursor },
        lastError: null,
      });
    } else if (!complete) {
      summary.lastError = summary.lastError ?? "DELIVERY_INCOMPLETE";
    }
    summary.polled += 1;
    summary.events += batch.events.length;
  }

  async function executeOnce() {
    const summary = {
      probed: 0, waitingForHostProbe: 0, activated: 0, polled: 0,
      events: 0, delivered: 0, duplicates: 0, failures: 0, lastError: null,
    };
    try {
      await ensureConnections(summary);
      const current = fabric.snapshot();
      for (const binding of current.bindings) {
        const connection = current.connections.find(item => item.connectionId === binding.connectionId);
        if (!connection?.readReady || binding.state === "DISABLED" || binding.state === "ERROR") continue;
        const refreshedBinding = fabric.snapshot().bindings.find(item => item.bindingId === binding.bindingId);
        if (refreshedBinding?.readiness !== "READY_FOR_HOST_ACTIVATION") continue;
        await pollOne(refreshedBinding, connection, summary);
      }
      const completedAt = isoNow(now);
      await persist({
        ...state,
        lastRunAt: completedAt,
        lastError: summary.lastError ?? (summary.failures > 0 ? "RUNTIME_PARTIAL_FAILURE" : null),
      });
      lastSummary = freeze({ ...summary, completedAt, status: summary.failures > 0 ? "DEGRADED" : "OK" });
      return lastSummary;
    } catch {
      const completedAt = isoNow(now);
      await persist({
        ...state,
        lastRunAt: completedAt,
        lastError: "RUNTIME_EXECUTION_FAILED",
      }).catch(() => {});
      lastSummary = freeze({ ...summary, lastError: "RUNTIME_EXECUTION_FAILED", completedAt, status: "DEGRADED" });
      return lastSummary;
    }
  }

  function runOnce() {
    requireOpen();
    if (inFlight) return inFlight;
    manualRun = true;
    inFlight = executeOnce().finally(() => {
      manualRun = false;
      inFlight = null;
    });
    return inFlight;
  }

  async function start({ runImmediately = true } = {}) {
    requireOpen();
    if (timer !== null) return snapshot();
    await persist({ ...state, lastStartedAt: isoNow(now), lastStoppedAt: null });
    if (runImmediately) await runOnce();
    timer = setIntervalImpl(() => { void runOnce(); }, intervalMs);
    return snapshot();
  }

  async function stop() {
    if (opening) {
      try { await opening; } catch { /* best-effort rollback after partial open */ }
    }
    if (timer !== null) {
      clearIntervalImpl(timer);
      timer = null;
    }
    if (inFlight) await inFlight;
    if (!opened || !state) {
      return Object.freeze({
        name: "JACKBOT PROVIDER RUNTIME",
        schemaVersion: SCHEMA,
        state: "STOPPED",
        configured: false,
        pollingEnabled: false,
        externalConnections: false,
        externalWrites: false,
        deliveryMode: "AT_LEAST_ONCE",
        persistence: "HOST_APPEND_ONLY_STORE",
        summary: Object.freeze({
          connections: 0, verifiedReadConnections: 0, bindings: 0,
          activatedBindings: 0, recordedDeliveries: 0, cursors: 0, retryCounters: 0,
        }),
        lastRunAt: null,
        lastStartedAt: null,
        lastStoppedAt: null,
        lastError: null,
        lastSummary: null,
      });
    }
    await persist({ ...state, lastStoppedAt: isoNow(now) });
    return snapshot();
  }

  return Object.freeze({ open, snapshot, runOnce, start, stop });
}
