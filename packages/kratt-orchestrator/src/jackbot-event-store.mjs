import { createHash } from 'node:crypto';
import { types } from 'node:util';

const STORE_KEY = 'jackbot-event-v1';
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,254}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const CLASSIFICATIONS = new Set(['PUBLIC_METADATA', 'PRIVATE_METADATA', 'SECURITY_METADATA', 'INTERNAL_SUMMARY']);
const EVENT_KEYS = Object.freeze([
  'schemaVersion', 'eventId', 'provider', 'sourceId', 'repositoryId', 'eventType',
  'occurredAt', 'observedAt', 'receivedAt', 'correlationId', 'actorRef',
  'resourceRef', 'payloadDigest', 'evidenceRef', 'sourceUrl', 'classification',
]);

function record(value) {
  if (!value || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasOnlyDataProperties(value) {
  if (!record(value)) return false;
  return Reflect.ownKeys(value).every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && Object.hasOwn(descriptor, 'value');
  });
}

function hasExactDataProperties(value, keys) {
  if (!record(value)) return false;
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length !== keys.length || ownKeys.some(key => typeof key !== 'string' || !keys.includes(key))) {
    return false;
  }
  return keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && descriptor.enumerable === true && Object.hasOwn(descriptor, 'value');
  });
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
  if (!hasExactDataProperties(input, EVENT_KEYS)) {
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
  try { value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); }
  catch { throw new TypeError('JACKBOT_EVENT_CURSOR_INVALID'); }
  if (!record(value) || Object.keys(value).length !== 1 ||
      !Number.isSafeInteger(value.offset) || value.offset < 0) {
    throw new TypeError('JACKBOT_EVENT_CURSOR_INVALID');
  }
  return value.offset;
}

function encodeCursor(offset) {
  return Buffer.from(JSON.stringify({ offset }), 'utf8').toString('base64url');
}

function eventKey(event) {
  return event.provider + '|' + event.sourceId + '|' + event.eventId;
}

function storageId(event) {
  return 'jackbot-event-' + hash(eventKey(event)).slice(0, 48);
}

function sameEvent(left, right) {
  return EVENT_KEYS.every(key =>
    key === 'observedAt' || key === 'receivedAt' || left[key] === right[key]);
}

function storedEntryParts(entry) {
  if (!hasOnlyDataProperties(entry) ||
      !Object.hasOwn(entry, 'id') || !Object.hasOwn(entry, 'key') || !Object.hasOwn(entry, 'value')) {
    throw new Error('JACKBOT_EVENT_STORE_ENTRY_INVALID');
  }
  if (typeof entry.id !== 'string' || typeof entry.key !== 'string') {
    throw new Error('JACKBOT_EVENT_STORE_ENTRY_INVALID');
  }
  return { id: entry.id, key: entry.key, value: entry.value };
}

function recoverEventIndex(entries) {
  if (!Array.isArray(entries)) throw new Error('JACKBOT_EVENT_STORE_READ_INVALID');
  const recovered = new Map();
  for (const entry of entries) {
    const stored = storedEntryParts(entry);
    if (stored.key !== STORE_KEY) continue;
    const event = normalizeEvent(stored.value);
    const identity = eventKey(event);
    if (stored.id !== storageId(event)) throw new Error('JACKBOT_EVENT_STORE_ID_MISMATCH');
    if (recovered.has(identity)) throw new Error('JACKBOT_EVENT_STORE_COLLISION');
    recovered.set(identity, event);
  }
  return recovered;
}

async function findPersistedEvent(store, expectedId, expectedEvent) {
  const entries = await store.readAll();
  if (!Array.isArray(entries)) throw new Error('JACKBOT_EVENT_STORE_READ_INVALID');
  const matches = [];
  for (const entry of entries) {
    const stored = storedEntryParts(entry);
    if (stored.id === expectedId) {
      if (stored.key !== STORE_KEY) throw new Error('JACKBOT_EVENT_STORAGE_DUPLICATE_CONFLICT');
      matches.push(normalizeEvent(stored.value));
    }
  }
  if (matches.length !== 1 || !sameEvent(matches[0], expectedEvent)) {
    throw new Error('JACKBOT_EVENT_STORAGE_DUPLICATE_UNVERIFIED');
  }
  return matches[0];
}

export function createJackbotEventStore({ store, now = () => new Date().toISOString(), maxPageSize = 100 } = {}) {
  if (!store || typeof store.open !== 'function' || typeof store.readAll !== 'function' ||
      typeof store.put !== 'function') {
    throw new TypeError('JACKBOT_EVENT_DURABLE_STORE_REQUIRED');
  }
  if (typeof now !== 'function' || !Number.isSafeInteger(maxPageSize) ||
      maxPageSize < 1 || maxPageSize > 500) {
    throw new TypeError('JACKBOT_EVENT_STORE_CONFIGURATION_INVALID');
  }

  let state = 'CLOSED';
  let events = new Map();
  let tail = Promise.resolve();

  function serialize(operation) {
    const result = tail.then(operation);
    tail = result.catch(() => {});
    return result;
  }

  function snapshot() {
    return Object.freeze({
      status: state === 'READY' ? 'READY' : 'CLOSED',
      recoveryRequired: state === 'UNCERTAIN',
      persistence: 'APPEND_ONLY',
      eventCount: events.size,
      deliverySemantics: 'AT_LEAST_ONCE_WITH_DEDUPLICATION',
      rawProviderPayloadsStored: false,
      retention: 'APPEND_ONLY_ARCHIVE_REQUIRED',
    });
  }

  function requireRecovery() {
    state = 'UNCERTAIN';
    events = new Map();
  }

  async function openInternal() {
    if (state === 'READY') return snapshot();
    const previousState = state;
    try {
      await store.open();
      const entries = await store.readAll();
      const recovered = recoverEventIndex(entries);
      events = recovered;
      state = 'READY';
      return snapshot();
    } catch (error) {
      events = new Map();
      state = previousState === 'UNCERTAIN' ? 'UNCERTAIN' : 'CLOSED';
      throw error;
    }
  }

  async function ensureOpen() {
    if (state !== 'READY') await openInternal();
  }

  async function appendInternal(input) {
    await ensureOpen();
    const event = normalizeEvent(input);
    const identity = eventKey(event);
    const previous = events.get(identity);
    if (previous) {
      if (!sameEvent(previous, event)) throw new Error('JACKBOT_EVENT_ID_COLLISION');
      return Object.freeze({ status: 'OK', duplicate: true, event: previous });
    }

    const idempotencyKey = storageId(event);
    try {
      const result = await store.put({ idempotencyKey, key: STORE_KEY, value: event });
      if (!result || result.ok !== true || typeof result.duplicate !== 'boolean') {
        throw new Error('JACKBOT_EVENT_PERSIST_UNCERTAIN');
      }
      if (result.duplicate) {
        let persisted;
        try {
          persisted = await findPersistedEvent(store, idempotencyKey, event);
        } catch {
          throw new Error('JACKBOT_EVENT_STORAGE_DUPLICATE_UNVERIFIED');
        }
        events.set(identity, persisted);
        return Object.freeze({ status: 'OK', duplicate: true, event: persisted });
      }
      events.set(identity, event);
      return Object.freeze({ status: 'OK', duplicate: false, event });
    } catch (error) {
      requireRecovery();
      if (error?.message === 'JACKBOT_EVENT_STORAGE_DUPLICATE_UNVERIFIED') throw error;
      throw new Error('JACKBOT_EVENT_PERSIST_UNCERTAIN', { cause: error });
    }
  }

  async function listInternal({
    limit = 50, cursor = null, provider = null, sourceId = null, eventType = null, since = null, until = null,
  } = {}) {
    await ensureOpen();
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > maxPageSize) {
      throw new TypeError('JACKBOT_EVENT_PAGE_SIZE_INVALID');
    }
    if (provider !== null && (typeof provider !== 'string' || !/^[a-z][a-z0-9_-]{1,31}$/.test(provider))) {
      throw new TypeError('JACKBOT_EVENT_PROVIDER_FILTER_INVALID');
    }
    if (sourceId !== null && (typeof sourceId !== 'string' || !REF.test(sourceId))) {
      throw new TypeError('JACKBOT_EVENT_SOURCE_FILTER_INVALID');
    }
    if (eventType !== null && (typeof eventType !== 'string' || !/^[a-z][a-z0-9._-]{1,95}$/.test(eventType))) {
      throw new TypeError('JACKBOT_EVENT_TYPE_FILTER_INVALID');
    }
    if (since !== null && !validTime(since)) throw new TypeError('JACKBOT_EVENT_SINCE_INVALID');
    if (until !== null && !validTime(until)) throw new TypeError('JACKBOT_EVENT_UNTIL_INVALID');

    const filtered = [...events.values()].filter(event =>
      (provider === null || event.provider === provider) &&
      (sourceId === null || event.sourceId === sourceId) &&
      (eventType === null || event.eventType === eventType) &&
      (since === null || Date.parse(event.occurredAt) >= Date.parse(since)) &&
      (until === null || Date.parse(event.occurredAt) <= Date.parse(until))
    ).sort((left, right) =>
      left.receivedAt.localeCompare(right.receivedAt) || left.eventId.localeCompare(right.eventId));

    const offset = cursorOffset(cursor);
    const items = filtered.slice(offset, offset + limit);
    const next = offset + items.length;
    return Object.freeze({
      items: Object.freeze(items),
      total: filtered.length,
      nextCursor: next < filtered.length ? encodeCursor(next) : null,
    });
  }

  return Object.freeze({
    open: () => serialize(openInternal),
    append: input => serialize(() => appendInternal(input)),
    appendBatch: batch => serialize(async () => {
      await ensureOpen();
      if (!Array.isArray(batch) || batch.length > 500) throw new TypeError('JACKBOT_EVENT_BATCH_INVALID');
      const results = [];
      for (const event of batch) results.push(await appendInternal(event));
      return Object.freeze({
        status: 'OK',
        appended: results.filter(item => !item.duplicate).length,
        duplicates: results.filter(item => item.duplicate).length,
        results: Object.freeze(results),
      });
    }),
    list: options => serialize(() => listInternal(options)),
    snapshot,
  });
}