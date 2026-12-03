import test from 'node:test';
import assert from 'node:assert/strict';
import { createJackbotReportStore } from '../src/jackbot-report-store.mjs';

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

const report = {
  schemaVersion: 'jackbot-report/v1',
  reportId: 'report-20261203150000-' + 'a'.repeat(24),
  reportType: 'DAILY_ECOSYSTEM',
  generatedAt: '2026-12-03T15:00:00.000Z',
  evidenceReferences: ['evidence:1'],
};

test('report store keeps immutable versioned reports and retrieves latest', async () => {
  const store = memoryStore();
  const first = createJackbotReportStore({ store });
  await first.open();
  await first.save(report);
  await first.save(report);
  assert.equal(first.snapshot().reportCount, 1);
  const restored = createJackbotReportStore({ store });
  await restored.open();
  assert.equal(restored.latest().reportId, report.reportId);
  assert.equal(restored.get(report.reportId).reportType, 'DAILY_ECOSYSTEM');
});

test('report store rejects secret-bearing and malformed report content', async () => {
  const reports = createJackbotReportStore({ store: memoryStore() });
  await reports.open();
  await assert.rejects(() => reports.save({ ...report, providerToken: 'secret' }), /JACKBOT_REPORT_SECRET_FIELD_DENIED/);
  await assert.rejects(() => reports.save({ ...report, reportId: '../latest' }), /JACKBOT_REPORT_SCHEMA_INVALID/);
});
