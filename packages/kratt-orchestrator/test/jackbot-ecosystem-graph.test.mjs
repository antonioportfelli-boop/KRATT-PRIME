import test from 'node:test';
import assert from 'node:assert/strict';
import { createJackbotEcosystemGraph } from '../src/jackbot-ecosystem-graph.mjs';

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

test('ecosystem graph persists evidence-backed resource nodes and relations', async () => {
  const store = memoryStore();
  const graph = createJackbotEcosystemGraph({ store, now: () => '2026-12-03T15:00:00.000Z' });
  await graph.open();
  const result = await graph.ingestEvent({
    provider: 'github', sourceId: 'owner/repo', eventId: 'pr-1',
    eventType: 'pull_request.updated', evidenceRef: 'evidence:pr-1',
    payloadDigest: 'sha256:' + 'a'.repeat(64),
  });
  assert.equal(result.status, 'OK');
  assert.equal(graph.snapshot().counts.nodes, 2);
  assert.equal(graph.snapshot().counts.relations, 1);
  const restored = createJackbotEcosystemGraph({ store });
  await restored.open();
  assert.equal(restored.snapshot().counts.nodes, 2);
  assert.equal(restored.snapshot().counts.relations, 1);
});

test('graph refuses unsupported relation types and missing provenance', async () => {
  const graph = createJackbotEcosystemGraph({ store: memoryStore() });
  await graph.open();
  await graph.upsertNode({ type: 'Repository', id: 'repo-1', sourceRef: 'github:owner/repo', evidenceRef: 'evidence:1', confidence: 'UNKNOWN' });
  await graph.upsertNode({ type: 'Module', id: 'module-1', sourceRef: 'github:owner/repo', evidenceRef: 'evidence:1', confidence: 'UNKNOWN' });
  await assert.rejects(() => graph.addRelation({
    type: 'INVENTED_DEPENDENCY', from: 'repo-1', to: 'module-1',
    sourceRef: 'github:owner/repo', evidenceRef: 'evidence:1', confidence: 'VERIFIED',
  }), /JACKBOT_GRAPH_RELATION_INVALID/);
  await assert.rejects(() => graph.addRelation({
    type: 'REPOSITORY_CONTAINS_MODULE', from: 'repo-1', to: 'module-1',
    sourceRef: 'github:owner/repo', evidenceRef: '', confidence: 'VERIFIED',
  }), /JACKBOT_GRAPH_RELATION_INVALID/);
});

test('graph rejects credential-shaped properties', async () => {
  const graph = createJackbotEcosystemGraph({ store: memoryStore() });
  await graph.open();
  await assert.rejects(() => graph.upsertNode({
    type: 'Integration', id: 'integration-1', sourceRef: 'github:owner/repo',
    evidenceRef: 'evidence:1', confidence: 'UNKNOWN',
    properties: { apiToken: 'do-not-store' },
  }), /JACKBOT_GRAPH_SECRET_FIELD_DENIED/);
});
