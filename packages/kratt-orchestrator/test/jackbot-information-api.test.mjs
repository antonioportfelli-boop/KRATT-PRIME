import test from 'node:test';
import assert from 'node:assert/strict';
import { createJackbotInformationApi } from '../src/jackbot-information-api.mjs';

function makeApi({ authenticated = true, scopes = ['jackbot:read'] } = {}) {
  const eventStore = { async list() { return { items: [{ eventId: 'e-1', eventType: 'pull_request.merged' }], total: 1, nextCursor: null }; } };
  const report = { reportId: 'report-1', reportType: 'DAILY_ECOSYSTEM', generatedAt: '2026-12-03T15:00:00.000Z' };
  const reportStore = {
    list() { return { items: [report], total: 1, nextCursor: null }; },
    latest() { return report; },
    get(id) { return id === 'report-1' ? report : null; },
  };
  return createJackbotInformationApi({
    authenticate: async () => ({ authenticated, principalRef: 'operator:1', scopes }),
    consumeRateLimit: async () => true,
    getSystemStatus: async () => ({ state: 'READY', apiToken: 'must-not-leak' }),
    getSources: async () => ({ sources: [{ sourceId: 'github:owner/repo' }] }),
    getLatestAnalysis: async () => ({ findings: [{ findingId: 'f-1', severity: 'high', category: 'SECURITY' }] }),
    getMetrics: async () => ({ events: 1 }),
    eventStore, reportStore, now: () => '2026-12-03T15:00:00.000Z',
  });
}

test('information API requires a verified principal and read scope', async () => {
  const unauth = await makeApi({ authenticated: false }).handle({ pathname: '/api/jackbot/status' });
  assert.equal(unauth.status, 401);
  const noScope = await makeApi({ scopes: [] }).handle({ pathname: '/api/jackbot/status' });
  assert.equal(noScope.status, 401);
});

test('information API exposes paginated read-only reports and events', async () => {
  const api = makeApi();
  const events = await api.handle({ pathname: '/api/jackbot/events', searchParams: new URLSearchParams('limit=10') });
  assert.equal(events.status, 200);
  assert.equal(events.body.data.total, 1);
  const latest = await api.handle({ pathname: '/api/jackbot/reports/latest' });
  assert.equal(latest.status, 200);
  assert.equal(latest.body.data.reportId, 'report-1');
});

test('information API rejects write methods and redacts sensitive fields', async () => {
  const api = makeApi();
  const denied = await api.handle({ method: 'POST', pathname: '/api/jackbot/reports' });
  assert.equal(denied.status, 405);
  const status = await api.handle({ pathname: '/api/jackbot/status' });
  assert.equal(JSON.stringify(status.body).includes('must-not-leak'), false);
});

test('security findings require the extra security scope', async () => {
  const denied = await makeApi().handle({ pathname: '/api/jackbot/security/findings' });
  assert.equal(denied.status, 403);
  const allowed = await makeApi({ scopes: ['jackbot:read', 'jackbot:security:read'] }).handle({ pathname: '/api/jackbot/security/findings' });
  assert.equal(allowed.status, 200);
});
