import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrimeStore } from '../../kratt-core/src/prime-store.mjs';
import { createJackbotEventStore } from '../src/jackbot-event-store.mjs';

function memoryStore() {
  const entries = [];
  const ids = new Set();
  return {
    async open() {},
    async readAll() { return [...entries]; },
    async put({ idempotencyKey, key, value }) {
      if (ids.has(idempotencyKey)) return { ok: true, duplicate: true };
      ids.add(idempotencyKey);
      entries.push({ id: idempotencyKey, key, value });
      return { ok: true, duplicate: false };
    },
  };
}

const time = '2026-12-03T15:00:00.000Z';
const event = {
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
};

test('event store persists minimal normalized events and deduplicates idempotently', async () => {
  const store = memoryStore();
  const events = createJackbotEventStore({ store });
  await events.open();
  const first = await events.append(event);
  const duplicate = await events.append(event);
  assert.equal(first.duplicate, false);
  assert.equal(duplicate.duplicate, true);
  assert.equal(events.snapshot().eventCount, 1);
  assert.equal(events.snapshot().rawProviderPayloadsStored, false);
});

test('event store restores from append-only journal and paginates', async () => {
  const store = memoryStore();
  const first = createJackbotEventStore({ store });
  await first.open();
  await first.append(event);
  await first.append({ ...event, eventId: 'pull-100', resourceRef: 'pull:100', occurredAt: '2026-12-03T15:01:00.000Z', evidenceRef: 'evidence:pull-100' });
  const second = createJackbotEventStore({ store });
  await second.open();
  const page = await second.list({ limit: 1 });
  assert.equal(page.total, 2);
  assert.equal(page.items.length, 1);
  assert.ok(page.nextCursor);
  const next = await second.list({ limit: 1, cursor: page.nextCursor });
  assert.equal(next.items.length, 1);
  assert.notEqual(next.items[0].eventId, page.items[0].eventId);
});

test('event store rejects payload content, unknown fields and identity collisions', async () => {
  const events = createJackbotEventStore({ store: memoryStore() });
  await events.open();
  await assert.rejects(() => events.append({ ...event, providerPayload: { token: 'secret' } }), /JACKBOT_EVENT_SCHEMA_INVALID/);
  await events.append(event);
  await assert.rejects(() => events.append({ ...event, payloadDigest: 'sha256:' + 'b'.repeat(64) }), /JACKBOT_EVENT_ID_COLLISION/);
  await assert.rejects(() => events.append({ ...event, sourceUrl: 'http://github.com/example/repo' }), /JACKBOT_EVENT_FIELD_INVALID/);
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
  await createJackbotEventStore({ store }).append(event);
  const original = (await store.readAll())[0];
  store.readAll = async () => [original, { ...original, value: { ...event, classification: 'PRIVATE_METADATA' } }];
  const events = createJackbotEventStore({ store });
  await assert.rejects(events.open(), /JACKBOT_EVENT_STORE_COLLISION/);
  assert.equal(events.snapshot().status, 'CLOSED');
  assert.equal(events.snapshot().eventCount, 0);
  await assert.rejects(events.list(), /JACKBOT_EVENT_STORE_COLLISION/);
});

test('W03 event store requires actual persisted record for backend duplicate acknowledgment', async () => {
  const store = memoryStore();
  store.put = async () => ({ ok: true, duplicate: true });
  const events = createJackbotEventStore({ store });
  await assert.rejects(events.append(event), /JACKBOT_EVENT_DUPLICATE_UNCONFIRMED/);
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
  await assert.rejects(events.append(event), /response lost/);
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

test('W03 recovering a lost acknowledgement on real PrimeStore returns the disk receipt without another put', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'jackbot-real-uncertain-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'events.jsonl');
  const journal = new PrimeStore({ path });
  let puts = 0;
  const writer = createJackbotEventStore({ store: {
    open: () => journal.open(),
    readAll: () => journal.readAll(),
    async put(input) {
      puts++;
      await journal.put(input);
      throw new Error('lost acknowledgement after sync');
    },
  } });
  await assert.rejects(writer.append(event), /lost acknowledgement/);
  assert.equal(writer.snapshot().status, 'CLOSED');
  const bytes = await readFile(path);
  const replay = await writer.append({ ...event, observedAt: '2026-12-03T15:02:00Z' });
  assert.equal(replay.duplicate, true);
  assert.deepEqual(replay.event, event);
  assert.equal(puts, 1);
  assert.equal((await journal.verify()).count, 1);
  assert.deepEqual(await readFile(path), bytes);
});

test('W03 rejects a hash-valid historical record under the wrong storage identity', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'jackbot-wrong-identity-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'events.jsonl');
  const journal = new PrimeStore({ path });
  const store = createJackbotEventStore({ store: journal });
  await store.append(event);
  await journal.put({
    idempotencyKey: 'wrong-storage-id', key: 'jackbot-event-v1',
    value: { ...event, eventId: 'different-event' },
  });
  assert.equal((await journal.verify()).count, 2);
  const bytes = await readFile(path);
  const reopened = createJackbotEventStore({ store: new PrimeStore({ path }) });
  await assert.rejects(reopened.list(), /JACKBOT_EVENT_STORE_ID_MISMATCH/);
  assert.equal(reopened.snapshot().eventCount, 0);
  assert.deepEqual(await readFile(path), bytes);
});

test('W03 queued read waits for uncertain write recovery and enforces its page limit', async () => {
  const store = memoryStore();
  const put = store.put;
  let entered, resume;
  const enteredWrite = new Promise(resolve => { entered = resolve; });
  const resumeWrite = new Promise(resolve => { resume = resolve; });
  store.put = async input => {
    entered();
    await resumeWrite;
    await put(input);
    throw new Error('lost write response');
  };
  const writer = createJackbotEventStore({ store, maxPageSize: 1 });
  const failure = assert.rejects(writer.append(event), /lost write response/);
  await enteredWrite;
  const read = writer.list({ limit: 1 });
  await assert.rejects(writer.list({ limit: 2 }), /JACKBOT_EVENT_PAGE_SIZE_INVALID/);
  resume();
  await failure;
  assert.deepEqual((await read).items, [event]);
  assert.equal((await writer.list({ limit: 1 })).nextCursor, null);
});

test('W03 rejects proxy envelopes without invoking their traps', async () => {
  const events = createJackbotEventStore({ store: memoryStore() });
  const trapped = new Proxy(event, { getPrototypeOf() { throw new Error('trap invoked'); } });
  await assert.rejects(events.append(trapped), /JACKBOT_EVENT_SCHEMA_INVALID/);
});
