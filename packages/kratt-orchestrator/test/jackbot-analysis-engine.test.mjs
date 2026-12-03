import test from 'node:test';
import assert from 'node:assert/strict';
import { createJackbotAnalysisEngine } from '../src/jackbot-analysis-engine.mjs';

const now = '2026-12-03T18:00:00.000Z';
const engine = () => createJackbotAnalysisEngine({ now: () => now, staleAfterMs: 5 * 60_000 });

test('analysis detects stale sources and incomplete repository inventory without overclaiming', () => {
  const result = engine().analyze({
    sources: [{ sourceId: 'github:owner/repo', provider: 'github', status: 'VERIFIED_READ_ONLY', lastSyncedAt: '2026-12-03T17:00:00.000Z', evidenceRef: 'evidence:sync', identityVerified: true }],
    repositories: [],
  });
  assert.ok(result.findings.some(item => item.code === 'SOURCE_DATA_STALE'));
  assert.ok(result.findings.some(item => item.code === 'REPOSITORY_INVENTORY_INCOMPLETE'));
  assert.ok(result.findings.every(item => item.confidence !== 'VERIFIED' || item.sourceEvidence.length > 0));
});

test('analysis detects conflicting event evidence and failed CI only from explicit failure state', () => {
  const result = engine().analyze({
    sources: [{ sourceId: 'github:owner/repo', provider: 'github', status: 'VERIFIED_READ_ONLY', lastSyncedAt: now, evidenceRef: 'evidence:sync', identityVerified: true }],
    repositories: [{ sourceId: 'github:owner/repo' }],
    events: [
      { provider: 'github', sourceId: 'owner/repo', eventId: 'run-1', payloadDigest: 'sha256:' + 'a'.repeat(64), evidenceRef: 'evidence:event-a' },
      { provider: 'github', sourceId: 'owner/repo', eventId: 'run-1', payloadDigest: 'sha256:' + 'b'.repeat(64), evidenceRef: 'evidence:event-b' },
    ],
    ciRuns: [
      { status: 'failed', sourceId: 'owner/repo', evidenceRef: 'evidence:ci-fail', sourceVerified: true },
      { status: 'success', conclusion: 'success', sourceId: 'owner/repo', evidenceRef: 'evidence:ci-ok', sourceVerified: true },
    ],
  });
  assert.equal(result.findings.filter(item => item.code === 'CONFLICTING_EVENT_EVIDENCE').length, 1);
  assert.equal(result.findings.filter(item => item.code === 'CI_RUN_FAILED').length, 1);
  assert.equal(result.findings.find(item => item.code === 'CI_RUN_FAILED').confidence, 'VERIFIED');
});

test('analysis identifies missing source evidence and unsupported verification claims', () => {
  const result = engine().analyze({
    sources: [{ sourceId: 'gitlab:group/project', provider: 'gitlab', status: 'DISCOVERED', lastSyncedAt: null }],
    repositories: [{ sourceId: 'gitlab:group/project' }],
    requirements: [{
      requirementId: 'chatgpt-bridge', claimedStatus: 'DEPLOYED',
      implementationState: 'MOCK_ONLY', affectedRepositories: ['KRATT-PRIME'],
    }],
  });
  assert.ok(result.findings.some(item => item.code === 'SOURCE_NOT_VERIFIED_READ_ONLY' && item.confidence === 'UNKNOWN'));
  assert.ok(result.findings.some(item => item.code === 'UNSUPPORTED_VERIFICATION_CLAIM'));
  assert.ok(result.findings.some(item => item.code === 'MOCK_ONLY_IMPLEMENTATION'));
});

test('analysis has no false-positive CI finding for passing runs', () => {
  const result = engine().analyze({
    sources: [{ sourceId: 'github:owner/repo', provider: 'github', status: 'VERIFIED_READ_ONLY', lastSyncedAt: now }],
    repositories: [{ sourceId: 'github:owner/repo' }],
    ciRuns: [{ status: 'completed', conclusion: 'success', sourceId: 'owner/repo' }],
  });
  assert.equal(result.findings.some(item => item.code === 'CI_RUN_FAILED'), false);
});
