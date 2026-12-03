import { createHash } from 'node:crypto';

function hash(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createJackbotReportEngine({ now = () => new Date().toISOString(), analysisEngine } = {}) {
  if (typeof now !== 'function' || !analysisEngine || typeof analysisEngine.analyze !== 'function') {
    throw new TypeError('JACKBOT_REPORT_ENGINE_DEPENDENCIES_REQUIRED');
  }

  function generate({ reportType = 'FULL_SYSTEM_STATE', timeWindow = null, sources = [], repositories = [], events = [], ciRuns = [], requirements = [], unavailableSources = [] } = {}) {
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(reportType)) throw new TypeError('JACKBOT_REPORT_TYPE_INVALID');
    const generatedAt = new Date(Date.parse(now())).toISOString();
    const analysis = analysisEngine.analyze({ sources, repositories, events, ciRuns, requirements });
    const sortedEvents = [...events].sort((a, b) =>
      (b.receivedAt ?? '').localeCompare(a.receivedAt ?? '') || (a.eventId ?? '').localeCompare(b.eventId ?? '')
    );
    const id = 'report-' + generatedAt.replace(/[^0-9]/g, '').slice(0, 14) + '-' +
      hash(JSON.stringify({ reportType, generatedAt, sourceIds: sources.map(item => item.sourceId).sort(), eventIds: events.map(item => item.eventId).sort(), analysis: analysis.analysisVersion })).slice(0, 24);
    const evidenceReferences = [...new Set([
      ...analysis.findings.flatMap(item => item.sourceEvidence.map(evidence => evidence.evidenceRef).filter(Boolean)),
      ...events.map(item => item.evidenceRef).filter(Boolean),
    ])].sort();
    return Object.freeze({
      schemaVersion: 'jackbot-report/v1',
      reportId: id,
      reportType,
      generatedAt,
      timeWindow: timeWindow && typeof timeWindow === 'object'
        ? Object.freeze({ from: timeWindow.from ?? null, to: timeWindow.to ?? generatedAt })
        : Object.freeze({ from: null, to: generatedAt }),
      sourcesInspected: Object.freeze(sources.map(item => Object.freeze({
        sourceId: item.sourceId, provider: item.provider, status: item.status,
        lastSyncedAt: item.lastSyncedAt ?? null, freshness: item.freshness ?? 'UNKNOWN',
      }))),
      sourcesUnavailable: Object.freeze([...unavailableSources]),
      dataFreshness: Object.freeze({
        latestSourceSync: sources.map(item => item.lastSyncedAt).filter(value => typeof value === 'string').sort().at(-1) ?? null,
        staleSourceCount: sources.filter(item => item.freshness === 'STALE').length,
        unknownSourceCount: sources.filter(item => item.freshness === 'UNKNOWN' || !item.freshness).length,
      }),
      verifiedChanges: Object.freeze(sortedEvents.filter(item => item.verificationStatus === 'VERIFIED')),
      unverifiedChanges: Object.freeze(sortedEvents.filter(item => item.verificationStatus !== 'VERIFIED')),
      openBlockers: Object.freeze(analysis.findings.filter(item => item.severity === 'critical' || item.severity === 'high')),
      failedChecks: Object.freeze(ciRuns.filter(item => item.status === 'failed' || item.conclusion === 'failure')),
      newlyDetectedRisks: analysis.findings,
      completedWork: Object.freeze(requirements.filter(item => item.implementationState === 'EXTERNAL_VERIFIED' || item.implementationState === 'DEPLOYED')),
      incompleteWork: Object.freeze(requirements.filter(item => !['EXTERNAL_VERIFIED', 'DEPLOYED'].includes(item.implementationState))),
      recommendedNextActions: Object.freeze(analysis.findings.map(item => Object.freeze({
        findingId: item.findingId, severity: item.severity, action: item.recommendedAction, confidence: item.confidence,
      }))),
      evidenceReferences: Object.freeze(evidenceReferences),
      confidence: Object.freeze({
        verified: analysis.findings.filter(item => item.confidence === 'VERIFIED').length,
        stronglySupported: analysis.findings.filter(item => item.confidence === 'STRONGLY_SUPPORTED').length,
        inferred: analysis.findings.filter(item => item.confidence === 'INFERRED').length,
        unknown: analysis.findings.filter(item => item.confidence === 'UNKNOWN').length,
      }),
      analysis,
    });
  }

  return Object.freeze({ generate });
}
