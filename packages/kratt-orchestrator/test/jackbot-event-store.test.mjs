import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrimeStore } from '../../kratt-core/src/prime-store.mjs';
import { createJackbotEventStore } from '../src/jackbot-event-store.mjs';

function memoryStore({ put } = {}) {
  const entries = [];
  return {
    entries,
    async open() {},
    async readAll() { return [...entries]; },
    async put(args) {
      if (put) return put({ entries, args });
      const existing = entries.find(entry => entry.id === args.idempotencyKey);
      if (existing) return { ok: true, duplicate: true };
      entries.push({ id: args.idempotencyKey, key: args.key, value: args.value });
      return { ok: true, duplicate: false };
    },
  };
}

const time = '2026-12-03T15:00:00.000Z';
const event = Object.freeze({
  schemaVersion: 'jackbot-event/v1',
  eventId: 'pull-99',
  provider: 'github',
  sourceId: 'antonioportfelli-boop/KRATT-PRIME',
  repositoryId: 'KRATT-PRIME',
  eventType: 'pull_request.merged',
  occurredAt: time,
  observedAt: time,
  receivedAt: time,
  correlationId: 'corr-pull-99',
  actorRef: 'github-user:antonioportfelli-boop',
  resourceRef: 'pull:99',
  payloadDigest: 'sha256:' + 'a'.repeat(64),
  evidenceRef: 'evidence:pull-99',
  sourceUrl: 'https://github.com/antonioportfelli-boop/KRATT-PRIME/pull/99',
  classification: 'PUBLIC_METADATA',
});

function makeEvent(id, changes = {}) {
  return { ...event, eventId: id, resourceRef: 'pull:' + id.replace('pull-', ''), evidenceRef: 'evidence:' + id, ...changes };
}

test('event store persists minimal normalized events and returns the original event on replay', async () => {
  const store = memoryStore();
  const events = createJackbotEventStore({ store });
  await events.open();
  const first = await events.append(event);
  const duplicate = await events.append({
    ...event,
    observedAt: '2026-12-03T15:02:00Z',
    receivedAt: '2026-12-03T15:03:00Z',
  });
  assert.equal(first.duplicate, false);
  assert.equal(duplicate.duplicate, true);
  assert.deepEqual(duplicate.event, first.event);
  assert.equal(events.snapshot().eventCount, 1);
  assert.equal(events.snapshot().rawProviderPayloadsStored, false);
});

test('same event identity rejects every immutable metadata conflict', async () => {
  const events = createJackbotEventStore({ store: memoryStore() });
  await events.open();
  await events.append(event);
  const conflicts = [
    { correlationId: 'different-correlation' },
    { classification: 'PRIVATE_METADATA' },
    { evidenceRef: 'evidence:other' },
    { actorRef: 'different-actor' },
    { repositoryId: 'other-repository' },
    { occurredAt: '2026-12-03T15:04:00Z' },
    { resourceRef: 'pull:100' },
    { sourceUrl: 'https://github.com/example/repo' },
    { eventType: 'pull_request.closed' },
    { payloadDigest: 'sha256:' + 'b'.repeat(64) },
  ];
  for (const change of conflicts) {
    await assert.rejects(events.append({ ...event, ...change }), /JACKBOT_EVENT_ID_COLLISION/);
  }
  assert.equal((await events.list()).total, 1);
});

test('simultaneous first writes are serialized and persist only one event', async () => {
  const store = memoryStore({
    put: async ({ entries, args }) => {
      await new Promise(resolve => setImmediate(resolve));
      const existing = entries.find(entry => entry.id === args.idempotencyKey);
      if (existing) return { ok: true, duplicate: true };
      entries.push({ id: args.idempotencyKey, key: args.key, value: args.value });
      return { ok: true, duplicate: false };
    },
  });
  const events = createJackbotEventStore({ store });
  const results = await Promise.all(Array.from({ length: 12 }, () => events.append(event)));
  assert.equal(results.filter(result => !result.duplicate).length, 1);
  assert.equal(results.filter(result => result.duplicate).length, 11);
  assert.equal(store.entries.length, 1);
  assert.equal(events.snapshot().eventCount, 1);
});

test('concurrent conflicting replays fail closed after the first immutable write', async () => {
  const events = createJackbotEventStore({ store: memoryStore() });
  const results = await Promise.allSettled([
    events.append(event),
    events.append({ ...event, classification: 'PRIVATE_METADATA' }),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  assert.match(results.find(result => result.status === 'rejected').reason.message, /JACKBOT_EVENT_ID_COLLISION/);
  assert.equal((await events.list()).total, 1);
});

test('event store restores from append-only journal and paginates bounded reads', async () => {
  const store = memoryStore();
  const first = createJackbotEventStore({ store });
  await first.open();
  await first.append(event);
  await first.append(makeEvent('pull-100', { occurredAt: '2026-12-03T15:01:00.000Z' }));
  const second = createJackbotEventStore({ store });
  await second.open();
  const page = await second.list({ limit: 1 });
  assert.equal(page.total, 2);
  assert.equal(page.items.length, 1);
  assert.ok(page.nextCursor);
  const next = await second.list({ limit: 1, cursor: page.nextCursor });
  assert.equal(next.items.length, 1);
  assert.notEqual(next.items[0].eventId, page.items[0].eventId);
  await assert.rejects(second.list({ limit: 101 }), /JACKBOT_EVENT_PAGE_SIZE_INVALID/);
});

test('PrimeStore restart reconstructs the durable event and preserves idempotent replay', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kratt-jackbot-restart-'));
  const path = join(directory, 'journal.jsonl');
  try {
    const firstStore = new PrimeStore({ path });
    const first = createJackbotEventStore({ store: firstStore });
    await first.open();
    const persisted = await first.append(event);
    assert.equal(persisted.duplicate, false);
    assert.equal((await firstStore.verify()).count, 1);

    const restartedStore = new PrimeStore({ path });
    const restarted = createJackbotEventStore({ store: restartedStore });
    await restarted.open();
    const replay = await restarted.append({ ...event, receivedAt: '2026-12-03T16:00:00Z' });
    assert.equal(replay.duplicate, true);
    assert.deepEqual(replay.event, persisted.event);
    assert.equal(restarted.snapshot().eventCount, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('uncertain commit closes the in-memory view and recovers from the verified persisted journal', async () => {
  let loseAcknowledgement = true;
  const store = memoryStore({
    put: async ({ entries, args }) => {
      entries.push({ id: args.idempotencyKey, key: args.key, value: args.value });
      if (loseAcknowledgement) {
        loseAcknowledgement = false;
        throw new Error('SIMULATED_LOST_COMMIT_ACK');
      }
      return { ok: true, duplicate: false };
    },
  });
  const events = createJackbotEventStore({ store });
  await assert.rejects(events.append(event), /JACKBOT_EVENT_PERSIST_UNCERTAIN/);
  assert.equal(events.snapshot().status, 'CLOSED');
  assert.equal(events.snapshot().recoveryRequired, true);
  assert.equal(events.snapshot().eventCount, 0);

  const recovered = await events.list();
  assert.equal(recovered.total, 1);
  assert.equal(events.snapshot().status, 'READY');
  assert.equal(events.snapshot().recoveryRequired, false);
  const replay = await events.append({ ...event, receivedAt: '2026-12-03T17:00:00Z' });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.event.receivedAt, event.receivedAt);
});

test('a failed write with no persisted record requires recovery before the next append', async () => {
  let failBeforeWrite = true;
  const store = memoryStore({
    put: async ({ entries, args }) => {
      if (failBeforeWrite) {
        failBeforeWrite = false;
        throw new Error('SIMULATED_PREWRITE_FAILURE');
      }
      entries.push({ id: args.idempotencyKey, key: args.key, value: args.value });
      return { ok: true, duplicate: false };
    },
  });
  const events = createJackbotEventStore({ store });
  await assert.rejects(events.append(event), /JACKBOT_EVENT_PERSIST_UNCERTAIN/);
  assert.equal(events.snapshot().recoveryRequired, true);
  assert.equal((await events.list()).total, 0);
  const appended = await events.append(event);
  assert.equal(appended.duplicate, false);
  assert.equal((await events.list()).total, 1);
});

test('storage duplicate acknowledgement is verified against the persisted event', async () => {
  const store = memoryStore({
    put: async ({ entries, args }) => {
      entries.push({ id: args.idempotencyKey, key: args.key, value: args.value });
      return { ok: true, duplicate: true };
    },
  });
  const events = createJackbotEventStore({ store });
  await events.open();
  const result = await events.append(event);
  assert.equal(result.duplicate, true);
  assert.deepEqual(result.event, event);
});

test('storage duplicate acknowledgement with conflicting persisted metadata fails closed', async () => {
  const store = memoryStore({
    put: async ({ entries, args }) => {
      entries.push({
        id: args.idempotencyKey,
        key: args.key,
        value: { ...args.value, correlationId: 'tampered-correlation' },
      });
      return { ok: true, duplicate: true };
    },
  });
  const events = createJackbotEventStore({ store });
  await assert.rejects(events.append(event), /JACKBOT_EVENT_STORAGE_DUPLICATE_UNVERIFIED/);
  assert.equal(events.snapshot().recoveryRequired, true);
});

test('storage duplicate acknowledgement without a persisted record fails closed', async () => {
  const store = memoryStore({ put: async () => ({ ok: true, duplicate: true }) });
  const events = createJackbotEventStore({ store });
  await assert.rejects(events.append(event), /JACKBOT_EVENT_STORAGE_DUPLICATE_UNVERIFIED/);
  assert.equal(events.snapshot().status, 'CLOSED');
  assert.equal(events.snapshot().recoveryRequired, true);
  const recovered = await events.list();
  assert.equal(recovered.total, 0);
  assert.equal(events.snapshot().recoveryRequired, false);
});

test('malformed property descriptors and accessors are rejected without invoking getters', async () => {
  const events = createJackbotEventStore({ store: memoryStore() });
  await events.open();
  let invoked = false;
  const getterEvent = { ...event };
  Object.defineProperty(getterEvent, 'provider', {
    enumerable: true,
    get() { invoked = true; return 'github'; },
  });
  await assert.rejects(events.append(getterEvent), /JACKBOT_EVENT_SCHEMA_INVALID/);
  assert.equal(invoked, false);

  const hiddenEvent = { ...event };
  Object.defineProperty(hiddenEvent, 'internal', { value: 'extra', enumerable: false });
  await assert.rejects(events.append(hiddenEvent), /JACKBOT_EVENT_SCHEMA_INVALID/);

  const symbolEvent = { ...event, [Symbol('extra')]: 'not-allowed' };
  await assert.rejects(events.append(symbolEvent), /JACKBOT_EVENT_SCHEMA_INVALID/);
});

test('tampered historical PrimeStore records are rejected without publishing a partial index', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kratt-jackbot-tamper-'));
  const path = join(directory, 'journal.jsonl');
  try {
    const firstStore = new PrimeStore({ path });
    const first = createJackbotEventStore({ store: firstStore });
    await first.open();
    await first.append(event);
    const raw = await readFile(path, 'utf8');
    const tampered = raw.replace('a'.repeat(64), 'b'.repeat(64));
    assert.notEqual(tampered, raw);
    await writeFile(path, tampered, 'utf8');

    const restarted = createJackbotEventStore({ store: new PrimeStore({ path }) });
    await assert.rejects(restarted.open(), /STORE_JOURNAL_INTEGRITY_FAILURE/);
    assert.equal(restarted.snapshot().status, 'CLOSED');
    assert.equal(restarted.snapshot().eventCount, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('appendBatch remains sequential and reports duplicates without claiming a transaction', async () => {
  const events = createJackbotEventStore({ store: memoryStore() });
  const result = await events.appendBatch([event, { ...event, observedAt: '2026-12-03T18:00:00Z' }]);
  assert.equal(result.appended, 1);
  assert.equal(result.duplicates, 1);
  assert.equal(result.results.length, 2);
  assert.equal((await events.list()).total, 1);
});

test('event store rejects Proxy envelopes before persistence', async () => {
  const store = memoryStore();
  const events = createJackbotEventStore({ store });
  await assert.rejects(events.append(new Proxy(event, {})), /JACKBOT_EVENT_SCHEMA_INVALID/);
  assert.equal(store.entries.length, 0);
});

test('W03 event store returns the original persisted event on delivery replay', async () => {
  const events = createJackbotEventStore({ store: memoryStore() });
  const original = await events.append(event);
  const replay = await events.append({ ...event, observedAt: '2026-12-03T15:02:00Z', receivedAt: '2026-12-03T15:03:00Z' });
  assert.equal(replay.duplicate, true);
  assert.deepEqual(replay.event, original.event);
  for (const change of [
    { correlationId: 'different-correlation' },
    { classification: 'PRIVATE_METADATA' },
    { evidenceRef: 'evidence:other' },
    { actorRef: 'different-actor' },
    { repositoryId: 'other-repository' },
    { occurredAt: '2026-12-03T15:04:00Z' },
    { resourceRef: 'pull:100' },
    { sourceUrl: 'https://github.com/example/repo' },
  ]) await assert.rejects(events.append({ ...event, ...change }), /JACKBOT_EVENT_ID_COLLISION/);
  assert.deepEqual((await events.list()).items, [original.event]);
});

test('W03 event store serializes simultaneous first writes and rejects conflicting identity', async () => {
  const store = memoryStore();
  const events = createJackbotEventStore({ store });
  const originalPut = store.put;
  let writes = 0;
  store.put = async input => {
    writes++;
    await new Promise(resolve => setImmediate(resolve));
    return originalPut(input);
  };
  const results = await Promise.allSettled([
    events.append(event),
    events.append({ ...event, receivedAt: '2026-12-03T15:03:00Z' }),
    events.append({ ...event, correlationId: 'conflict' }),
  ]);
  assert.equal(results[0].value.duplicate, false);
  assert.equal(results[1].value.duplicate, true);
  assert.deepEqual(results[0].value.event, results[1].value.event);
  assert.equal(results[2].status, 'rejected');
  assert.match(results[2].reason.message, /JACKBOT_EVENT_ID_COLLISION/);
  assert.equal(writes, 1);
  assert.equal((await events.list()).total, 1);
});

test('W03 event store restores atomically and rejects inconsistent journal metadata', async () => {
  const store = memoryStore();
  await store.put({ idempotencyKey: 'one', key: 'jackbot-event-v1', value: event });
  await store.put({ idempotencyKey: 'two', key: 'jackbot-event-v1', value: { ...event, classification: 'PRIVATE_METADATA' } });
  const events = createJackbotEventStore({ store });
  await assert.rejects(events.open(), /JACKBOT_EVENT_STORE_ID_MISMATCH/);
  assert.equal(events.snapshot().status, 'CLOSED');
  assert.equal(events.snapshot().eventCount, 0);
  await assert.rejects(events.list(), /JACKBOT_EVENT_STORE_ID_MISMATCH/);
});

test('W03 event store requires actual persisted record for backend duplicate acknowledgment', async () => {
  const store = memoryStore();
  store.put = async () => ({ ok: true, duplicate: true });
  const events = createJackbotEventStore({ store });
  await assert.rejects(events.append(event), /JACKBOT_EVENT_STORAGE_DUPLICATE_UNVERIFIED/);
  assert.equal(events.snapshot().status, 'CLOSED');
  assert.equal((await events.list()).total, 0);
});

test('W03 event store recovers a committed record after uncertain write response', async () => {
  const store = memoryStore();
  const originalPut = store.put;
  store.put = async input => {
    await originalPut(input);
    throw new Error('response lost after commit');
  };
  const events = createJackbotEventStore({ store });
  await assert.rejects(events.append(event), /JACKBOT_EVENT_PERSIST_UNCERTAIN/);
  assert.equal(events.snapshot().status, 'CLOSED');
  assert.equal(events.snapshot().eventCount, 0);
  const replay = await events.append({ ...event, receivedAt: '2026-12-03T15:03:00Z' });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.event.receivedAt, time);
  assert.equal((await events.list()).total, 1);
});

test('W03 event store validates exact data descriptors before reading input', async () => {
  const events = createJackbotEventStore({ store: memoryStore() });
  const getter = { ...event };
  Object.defineProperty(getter, 'eventId', { enumerable: true, get() { throw new Error('getter executed'); } });
  await assert.rejects(events.append(getter), /JACKBOT_EVENT_SCHEMA_INVALID/);
  const symbol = { ...event, [Symbol('extra')]: true };
  await assert.rejects(events.append(symbol), /JACKBOT_EVENT_SCHEMA_INVALID/);
  const hidden = { ...event };
  Object.defineProperty(hidden, 'extra', { value: true });
  await assert.rejects(events.append(hidden), /JACKBOT_EVENT_SCHEMA_INVALID/);
  assert.equal((await events.list()).total, 0);
});

test('W03 event store real PrimeStore concurrent writes survive restart with one receipt', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'jackbot-event-w03-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'events.jsonl');
  const journal = new PrimeStore({ path });
  const events = createJackbotEventStore({ store: journal });
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    events.append({ ...event, receivedAt: new Date(Date.parse(time) + i * 1000).toISOString() })));
  assert.equal(results.filter(result => !result.duplicate).length, 1);
  assert.ok(results.every(result => result.event.receivedAt === time));
  const verified = await journal.verify();
  assert.equal(verified.ok, true);
  assert.equal(verified.count, 1);
  const reopened = createJackbotEventStore({ store: new PrimeStore({ path }) });
  assert.deepEqual((await reopened.list()).items, [results[0].event]);
  await assert.rejects(reopened.append({ ...event, evidenceRef: 'evidence:changed' }), /JACKBOT_EVENT_ID_COLLISION/);
});
