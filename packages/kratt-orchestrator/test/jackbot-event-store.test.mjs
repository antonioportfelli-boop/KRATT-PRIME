import test from 'node:test';
import assert from 'node:assert/strict';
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
