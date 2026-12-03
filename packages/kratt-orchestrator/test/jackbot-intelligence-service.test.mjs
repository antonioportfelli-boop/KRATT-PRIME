import test from 'node:test';
import assert from 'node:assert/strict';
import { createJackbotEventStore } from '../src/jackbot-event-store.mjs';
import { createJackbotEcosystemGraph } from '../src/jackbot-ecosystem-graph.mjs';
import { createJackbotAnalysisEngine } from '../src/jackbot-analysis-engine.mjs';
import { createJackbotReportEngine } from '../src/jackbot-report-engine.mjs';
import { createJackbotReportStore } from '../src/jackbot-report-store.mjs';
import { createJackbotIntelligenceService } from '../src/jackbot-intelligence-service.mjs';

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

const time = '2026-12-03T17:00:00.000Z';
const event = {
  schemaVersion: 'jackbot-event/v1',
  eventId: 'commit-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  provider: 'github',
  sourceId: 'antonioportfelli-boop/KRATT-PRIME',
  repositoryId: 'KRATT-PRIME',
  eventType: 'commit.created',
  occurredAt: time,
  observedAt: time,
  receivedAt: time,
  correlationId: 'corr-commit-1',
  actorRef: null,
  resourceRef: 'commit:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  payloadDigest: 'sha256:' + 'a'.repeat(64),
  evidenceRef: 'evidence:github-commit-1',
  sourceUrl: 'https://github.com/antonioportfelli-boop/KRATT-PRIME/commit/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  classification: 'PRIVATE_METADATA',
};

function createService({ maxHistoricalEvents = 5000, maxEventPageSize = 100, sources = true } = {}) {
  const clock = () => time;
  const analysisEngine = createJackbotAnalysisEngine({ now: clock });
  return createJackbotIntelligenceService({
    eventStore: createJackbotEventStore({ store: memoryStore(), now: clock }),
    ecosystemGraph: createJackbotEcosystemGraph({ store: memoryStore(), now: clock }),
    analysisEngine,
    reportEngine: createJackbotReportEngine({ now: clock, analysisEngine }),
    reportStore: createJackbotReportStore({ store: memoryStore() }),
    authenticate: async () => ({ authenticated: true, principalRef: 'operator:unit-test', scopes: ['jackbot:read', 'jackbot:security:read'] }),
    consumeRateLimit: async () => true,
    getOperationalSnapshot: async () => ({
      sources: sources ? [{
        sourceId: 'github:antonioportfelli-boop/KRATT-PRIME',
        provider: 'github', status: 'VERIFIED_READ_ONLY', identityVerified: true,
        lastSyncedAt: time, freshness: 'FRESH', evidenceRef: 'evidence:source-probe-1',
      }] : [],
      repositories: sources ? [{ sourceId: 'github:antonioportfelli-boop/KRATT-PRIME' }] : [],
      ciRuns: [],
      requirements: [{ requirementId: 'event-pipeline', implementationState: 'EXTERNAL_VERIFIED', evidenceRef: 'evidence:test-1', independentlyVerified: true }],
      unavailableSources: ['netlify'],
    }),
    now: clock,
    maxHistoricalEvents,
    maxEventPageSize,
  });
}

test('intelligence service wires durable events to graph, deterministic analysis and versioned reports', async () => {
  const instance = createService();
  await instance.open();
  const stored = await instance.recordEvent(event);
  assert.equal(stored.status, 'OK');
  assert.equal(stored.duplicate, false);
  assert.equal(instance.status().eventStore.eventCount, 1);
  assert.equal(instance.status().ecosystemGraph.counts.nodes, 2);
  const analysis = await instance.analyzeNow();
  assert.equal(analysis.coverage.eventsInspected, 1);
  const generated = await instance.generateReport({ reportType: 'DAILY_ECOSYSTEM' });
  assert.equal(generated.status, 'OK');
  assert.match(generated.report.reportId, /^report-[0-9]{14}-[a-f0-9]{24}$/);
  assert.match(generated.markdown, /JACKBOT DAILY_ECOSYSTEM/);
  assert.equal(instance.getLastReport().reportId, generated.report.reportId);
});

test('information API retrieves stored events and reports and exposes a read-only status', async () => {
  const instance = createService();
  await instance.open();
  await instance.recordEvent(event);
  await instance.generateReport({ reportType: 'DAILY_ECOSYSTEM' });
  const events = await instance.informationApi.handle({
    pathname: '/api/jackbot/events',
    searchParams: new URLSearchParams('provider=github&limit=10'),
  });
  assert.equal(events.status, 200);
  assert.equal(events.body.data.total, 1);
  const report = await instance.informationApi.handle({ pathname: '/api/jackbot/reports/latest' });
  assert.equal(report.status, 200);
  assert.equal(report.body.data.reportType, 'DAILY_ECOSYSTEM');
  const status = await instance.informationApi.handle({ pathname: '/api/jackbot/status' });
  assert.equal(status.status, 200);
  assert.equal(status.body.data.eventStore.eventCount, 1);
  assert.equal(status.body.data.externalWrites, false);
});

test('intelligence service flags truncated history rather than implying complete analysis', async () => {
  const instance = createService({ maxHistoricalEvents: 1, maxEventPageSize: 1, sources: false });
  await instance.open();
  await instance.recordEvent(event);
  await instance.recordEvent({
    ...event,
    eventId: 'commit-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    resourceRef: 'commit:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    evidenceRef: 'evidence:github-commit-2',
    payloadDigest: 'sha256:' + 'b'.repeat(64),
  });
  const report = await instance.generateReport({ reportType: 'FULL_SYSTEM_STATE' });
  assert.ok(report.report.sourcesUnavailable.includes('internal:event-history-truncated'));
});

test('intelligence service rejects credential-bearing host snapshots', async () => {
  const instance = createService();
  instance.getCachedOperationalSnapshot();
  // Snapshot validation happens before it can enter analysis or reporting.
  const insecure = createJackbotIntelligenceService({
    eventStore: createJackbotEventStore({ store: memoryStore() }),
    ecosystemGraph: createJackbotEcosystemGraph({ store: memoryStore() }),
    analysisEngine: createJackbotAnalysisEngine(),
    reportEngine: createJackbotReportEngine({ analysisEngine: createJackbotAnalysisEngine() }),
    reportStore: createJackbotReportStore({ store: memoryStore() }),
    authenticate: async () => ({ authenticated: true, principalRef: 'operator:security-test', scopes: ['jackbot:read'] }),
    consumeRateLimit: async () => true,
    getOperationalSnapshot: async () => ({ sources: [{ sourceId: 'provider:repo', apiToken: 'not-allowed' }] }),
  });
  await insecure.open();
  await assert.rejects(() => insecure.analyzeNow(), /JACKBOT_SERVICE_SECRET_METADATA_DENIED/);
});

test('security findings require a distinct authorization scope', async () => {
  const restricted = createService();
  await restricted.open();
  const result = await restricted.informationApi.handle({ pathname: '/api/jackbot/security/findings' });
  assert.equal(result.status, 200);
  const denied = createJackbotIntelligenceService({
    eventStore: createJackbotEventStore({ store: memoryStore() }),
    ecosystemGraph: createJackbotEcosystemGraph({ store: memoryStore() }),
    analysisEngine: createJackbotAnalysisEngine(),
    reportEngine: createJackbotReportEngine({ analysisEngine: createJackbotAnalysisEngine() }),
    reportStore: createJackbotReportStore({ store: memoryStore() }),
    authenticate: async () => ({ authenticated: true, principalRef: 'operator:restricted', scopes: ['jackbot:read'] }),
    consumeRateLimit: async () => true,
  });
  await denied.open();
  assert.equal((await denied.informationApi.handle({ pathname: '/api/jackbot/security/findings' })).status, 403);
});
