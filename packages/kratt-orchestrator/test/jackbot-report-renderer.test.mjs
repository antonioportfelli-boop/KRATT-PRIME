import test from 'node:test';
import assert from 'node:assert/strict';
import { renderJackbotReportMarkdown } from '../src/jackbot-report-renderer.mjs';

test('markdown renderer includes provenance and clearly separates blockers and evidence', () => {
  const markdown = renderJackbotReportMarkdown({
    schemaVersion: 'jackbot-report/v1',
    reportId: 'report-20261203150000-aaaaaaaaaaaaaaaaaaaaaaaa',
    reportType: 'DAILY_ECOSYSTEM',
    generatedAt: '2026-12-03T15:00:00.000Z',
    timeWindow: { from: null, to: '2026-12-03T15:00:00.000Z' },
    sourcesInspected: [{ provider: 'github', sourceId: 'owner/repo', status: 'VERIFIED_READ_ONLY', lastSyncedAt: null, freshness: 'UNKNOWN' }],
    sourcesUnavailable: ['netlify'],
    dataFreshness: { latestSourceSync: null, staleSourceCount: 0, unknownSourceCount: 1 },
    verifiedChanges: [],
    unverifiedChanges: [{ eventId: 'ev-1', eventType: 'pull_request.updated', sourceId: 'owner/repo' }],
    openBlockers: [{ severity: 'high', code: 'NO_SOURCE', description: 'No source found', recommendedAction: 'Connect a verified source' }],
    failedChecks: [],
    incompleteWork: [],
    recommendedNextActions: [{ severity: 'high', action: 'Connect a verified source', confidence: 'UNKNOWN' }],
    evidenceReferences: ['evidence:one'],
    confidence: { verified: 0, stronglySupported: 0, inferred: 0, unknown: 1 },
    analysis: { analysisVersion: 'jackbot-analysis/v1' },
  });
  assert.match(markdown, /## Open blockers/);
  assert.match(markdown, /evidence:one/);
  assert.match(markdown, /read-only intelligence/);
});
