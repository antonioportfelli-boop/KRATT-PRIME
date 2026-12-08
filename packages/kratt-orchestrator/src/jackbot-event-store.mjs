import { createHash } from 'node:crypto';
import { types } from 'node:util';

const STORE_KEY = 'jackbot-event-v1';
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,254}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const CLASSIFICATIONS = new Set(['PUBLIC_METADATA', 'PRIVATE_METADATA', 'SECURITY_METADATA', 'INTERNAL_SUMMARY']);
const SECRET_KEY = /(^|[_-])(secret|access.?token|refresh.?token|password|private.?key|authorization|client.?secret|credential)$/i;

function record(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || types.isProxy(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonical(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(Object.is(value, -0) ? 0 : value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (!record(value)) throw new TypeError('JACKBOT_EVENT_VALUE_INVALID');
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
}

function hash(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function validTime(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function safeUrl(value) {
  if (value === null) return true;
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password &&
      ['github.com', 'gitlab.com', 'app.netlify.com', 'netlify.app'].includes(url.hostname);
  } catch {
    return false;
  }
}

function normalizeEvent(input) {
  const keys = [
    'schemaVersion', 'eventId', 'provider', 'sourceId', 'repositoryId', 'eventType',
    'occurredAt', 'observedAt', 'receivedAt', 'correlationId', 'actorRef',
    'resourceRef', 'payloadDigest', 'evidenceRef', 'sourceUrl', 'classification',
  ];
  if (!record(input) || Reflect.ownKeys(input).length !== keys.length ||
      keys.some(key => {
        const descriptor = Object.getOwnPropertyDescriptor(input, key);
        return !descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable;
      })) {
    throw new TypeError('JACKBOT_EVENT_SCHEMA_INVALID');
  }
  if (input.schemaVersion !== 'jackbot-event/v1' ||
      typeof input.eventId !== 'string' || !ID.test(input.eventId) ||
      typeof input.provider !== 'string' || !/^[a-z][a-z0-9_-]{1,31}$/.test(input.provider) ||
      typeof input.sourceId !== 'string' || !REF.test(input.sourceId) ||
      (input.repositoryId !== null && (typeof input.repositoryId !== 'string' || !REF.test(input.repositoryId))) ||
      typeof input.eventType !== 'string' || !/^[a-z][a-z0-9._-]{1,95}$/.test(input.eventType) ||
      !validTime(input.occurredAt) || !validTime(input.observedAt) || !validTime(input.receivedAt) ||
      typeof input.correlationId !== 'string' || !ID.test(input.correlationId) ||
      (input.actorRef !== null && (typeof input.actorRef !== 'string' || !REF.test(input.actorRef))) ||
      typeof input.resourceRef !== 'string' || !REF.test(input.resourceRef) ||
      typeof input.payloadDigest !== 'string' || !DIGEST.test(input.payloadDigest) ||
      typeof input.evidenceRef !== 'string' || !REF.test(input.evidenceRef) ||
      !safeUrl(input.sourceUrl) || !CLASSIFICATIONS.has(input.classification)) {
    throw new TypeError('JACKBOT_EVENT_FIELD_INVALID');
  }
  return Object.freeze({
    schemaVersion: input.schemaVersion,
    eventId: input.eventId,
    provider: input.provider,
    sourceId: input.sourceId,
    repositoryId: input.repositoryId,
    eventType: input.eventType,
    occurredAt: new Date(Date.parse(input.occurredAt)).toISOString(),
    observedAt: new Date(Date.parse(input.observedAt)).toISOString(),
    receivedAt: new Date(Date.parse(input.receivedAt)).toISOString(),
    correlationId: input.correlationId,
    actorRef: input.actorRef,
    resourceRef: input.resourceRef,
    payloadDigest: input.payloadDigest,
    evidenceRef: input.evidenceRef,
    sourceUrl: input.sourceUrl,
    classification: input.classification,
  });
}

function cursorOffset(cursor) {
  if (cursor === null || cursor === undefined || cursor === '') return 0;
  if (typeof cursor !== 'string' || cursor.length > 128) throw new TypeError('JACKBOT_EVENT_CURSOR_INVALID');
  let value;
  try { value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch { throw new TypeError('JACKBOT_EVENT_CURSOR_INVALID'); }
  if (!record(value) || Object.keys(value).length !== 1 || !Number.isSafeInteger(value.offset) || value.offset < 0) {
    throw new TypeError('JACKBOT_EVENT_CURSOR_INVALID');
  }
  return value.offset;
}

function encodeCursor(offset) {
  return Buffer.from(JSON.stringify({ offset }), 'utf8').toString('base64url');
}

export function createJackbotEventStore({ store, now = () => new Date().toISOString(), maxPageSize = 100 } = {}) {
  if (!store || typeof store.open !== 'function' || typeof store.readAll !== 'function' || typeof store.put !== 'function') {
    throw new TypeError('JACKBOT_EVENT_DURABLE_STORE_REQUIRED');
  }
  if (typeof now !== 'function' || !Number.isSafeInteger(maxPageSize) || maxPageSize < 1 || maxPageSize > 500) {
    throw new TypeError('JACKBOT_EVENT_STORE_CONFIGURATION_INVALID');
  }

  let opened = false;
  let events = new Map();
  // One instance owns its in-memory index. Serialize open and mutations to
  // prevent two appends from both observing a missing event.
  let tail = Promise.resolve();
  function serialize(operation) {
    const result = tail.then(operation);
    tail = result.catch(() => {});
    return result;
  }

  // Delivery can be observed or received again at a different time. No
  // other normalized metadata may change under the same event identity.
  function sameEvent(a, b) {
    return Object.keys(a).every(key =>
      key === 'observedAt' || key === 'receivedAt' || a[key] === b[key]);
  }
  const eventKey = event => event.provider + '|' + event.sourceId + '|' + event.eventId;
  const storageId = event => 'jackbot-event-' + hash(eventKey(event)).slice(0, 48);

  async function rebuildIndex() {
    const entries = await store.readAll();
    if (!Array.isArray(entries)) throw new Error('JACKBOT_EVENT_STORE_READ_FAILED');
    const restored = new Map();
    for (const entry of entries) {
      if (entry.key !== STORE_KEY) continue;
      const event = normalizeEvent(entry.value);
      const key = eventKey(event);
      const previous = restored.get(key);
      if (entry.id !== storageId(event)) throw new Error('JACKBOT_EVENT_STORE_ID_MISMATCH');
      if (previous && !sameEvent(previous, event)) throw new Error('JACKBOT_EVENT_STORE_COLLISION');
      // Preserve the first durably recorded observation.
      if (!previous) restored.set(key, event);
    }
    return restored;
  }

  async function ensureOpen() {
    if (opened) return snapshot();
    await store.open();
    // A failed recovery must never publish a partial index.
    events = await rebuildIndex();
    opened = true;
    return snapshot();
  }

  function open() {
    return serialize(ensureOpen);
  }

  async function append(input) {
    // Validate and copy before waiting in the queue.
    const event = normalizeEvent(input);
    return serialize(async () => {
      await ensureOpen();
      const key = eventKey(event);
      const previous = events.get(key);
      if (previous) {
        if (!sameEvent(previous, event)) throw new Error('JACKBOT_EVENT_ID_COLLISION');
        return Object.freeze({ status: 'OK', duplicate: true, event: previous });
      }
      try {
        const result = await store.put({
          idempotencyKey: storageId(event),
          key: STORE_KEY,
          value: event,
        });
        if (!result || result.ok !== true || typeof result.duplicate !== 'boolean')
          throw new Error('JACKBOT_EVENT_PERSIST_FAILED');
        if (result.duplicate) {
          // Storage-level idempotency alone cannot prove what was persisted.
          const restored = await rebuildIndex();
          const persisted = restored.get(key);
          if (!persisted) throw new Error('JACKBOT_EVENT_DUPLICATE_UNCONFIRMED');
          if (!sameEvent(persisted, event)) throw new Error('JACKBOT_EVENT_ID_COLLISION');
          events = restored;
          return Object.freeze({ status: 'OK', duplicate: true, event: persisted });
        }
        events.set(key, event);
        return Object.freeze({ status: 'OK', duplicate: false, event });
      } catch (error) {
        // An uncertain write may have committed. Require verified recovery
        // before serving another read or making another append.
        opened = false;
        events = new Map();
        throw error;
      }
    });
  }

  async function appendBatch(batch) {
    if (!Array.isArray(batch) || batch.length > 500) throw new TypeError('JACKBOT_EVENT_BATCH_INVALID');
    const results = [];
    for (const event of batch) results.push(await append(event));
    return Object.freeze({
      status: 'OK',
      appended: results.filter(item => !item.duplicate).length,
      duplicates: results.filter(item => item.duplicate).length,
      results: Object.freeze(results),
    });
  }

  async function list({ limit = 50, cursor = null, provider = null, sourceId = null, eventType = null, since = null, until = null } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > maxPageSize) throw new TypeError('JACKBOT_EVENT_PAGE_SIZE_INVALID');
    if (provider !== null && (typeof provider !== 'string' || !/^[a-z][a-z0-9_-]{1,31}$/.test(provider))) throw new TypeError('JACKBOT_EVENT_PROVIDER_FILTER_INVALID');
    if (sourceId !== null && (typeof sourceId !== 'string' || !REF.test(sourceId))) throw new TypeError('JACKBOT_EVENT_SOURCE_FILTER_INVALID');
    if (eventType !== null && (typeof eventType !== 'string' || !/^[a-z][a-z0-9._-]{1,95}$/.test(eventType))) throw new TypeError('JACKBOT_EVENT_TYPE_FILTER_INVALID');
    if (since !== null && !validTime(since)) throw new TypeError('JACKBOT_EVENT_SINCE_INVALID');
    if (until !== null && !validTime(until)) throw new TypeError('JACKBOT_EVENT_UNTIL_INVALID');
    const offset = cursorOffset(cursor);
    return serialize(async () => {
      await ensureOpen();
      const filtered = [...events.values()].filter(event =>
        (provider === null || event.provider === provider) &&
        (sourceId === null || event.sourceId === sourceId) &&
        (eventType === null || event.eventType === eventType) &&
        (since === null || Date.parse(event.occurredAt) >= Date.parse(since)) &&
        (until === null || Date.parse(event.occurredAt) <= Date.parse(until))
      ).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.eventId.localeCompare(b.eventId));
      const items = filtered.slice(offset, offset + limit);
      const next = offset + items.length;
      return Object.freeze({
        items: Object.freeze(items),
        total: filtered.length,
        nextCursor: next < filtered.length ? encodeCursor(next) : null,
      });
    });
  }

  function snapshot() {
    return Object.freeze({
      status: opened ? 'READY' : 'CLOSED',
      persistence: 'APPEND_ONLY',
      eventCount: events.size,
      deliverySemantics: 'AT_LEAST_ONCE_WITH_DEDUPLICATION',
      rawProviderPayloadsStored: false,
      retention: 'APPEND_ONLY_ARCHIVE_REQUIRED',
    });
  }

  return Object.freeze({ open, append, appendBatch, list, snapshot });
}
