import test from 'node:test';
import assert from 'node:assert/strict';
import { createJackbotAnalysisEngine } from '../src/jackbot-analysis-engine.mjs';
import { createJackbotReportEngine } from '../src/jackbot-report-engine.mjs';

test('report engine emits versioned JSON-shaped report with explicit incomplete work', () => {
  const analysisEngine = createJackbotAnalysisEngine({ now: () => '2026-12-03T15:00:00.000Z' });
  const reports = createJackbotReportEngine({ now: () => '2026-12-03T15:00:00.000Z', analysisEngine });
  const report = reports.generate({
    reportType: 'DAILY_ECOSYSTEM',
    sources: [{ sourceId: 'github:owner/repo', provider: 'github', status: 'DISCOVERED' }],
    repositories: [{ sourceId: 'github:owner/repo' }],
    requirements: [{ requirementId: 'bridge', implementationState: 'MOCK_ONLY' }],
    unavailableSources: ['netlify'],
  });
  assert.match(report.reportId, /^report-[0-9]{14}-[a-f0-9]{24}$/);
  assert.equal(report.sourcesUnavailable[0], 'netlify');
  assert.equal(report.incompleteWork.length, 1);
  assert.ok(report.analysis.findings.some(item => item.code === 'SOURCE_NOT_VERIFIED_READ_ONLY'));
});
