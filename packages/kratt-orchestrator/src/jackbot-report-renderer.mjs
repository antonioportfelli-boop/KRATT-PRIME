function text(value, max = 1000) {
  if (value === null || value === undefined) return '—';
  return String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').slice(0, max)
    .replace(/[<>]/g, '');
}

function list(items, render) {
  return items.length ? items.map(item => '- ' + render(item)).join('\n') : '- None recorded';
}

export function renderJackbotReportMarkdown(report) {
  if (!report || report.schemaVersion !== 'jackbot-report/v1' ||
      typeof report.reportId !== 'string' || !Array.isArray(report.sourcesInspected) ||
      !Array.isArray(report.openBlockers) || !Array.isArray(report.failedChecks) ||
      !Array.isArray(report.recommendedNextActions)) {
    throw new TypeError('JACKBOT_REPORT_MARKDOWN_INPUT_INVALID');
  }
  const window = report.timeWindow ?? {};
  const lines = [
    '# JACKBOT ' + text(report.reportType, 64),
    '',
    '- Report ID: ' + text(report.reportId, 100),
    '- Generated: ' + text(report.generatedAt, 64),
    '- Window: ' + text(window.from, 64) + ' to ' + text(window.to, 64),
    '- Analysis: ' + text(report.analysis?.analysisVersion, 64),
    '',
    '## Source coverage',
    list(report.sourcesInspected, item => text(item.provider, 32) + ' / ' + text(item.sourceId, 160) +
      ' — ' + text(item.status, 48) + '; last sync: ' + text(item.lastSyncedAt, 64) +
      '; freshness: ' + text(item.freshness, 24)),
    '',
    '## Unavailable sources',
    list(report.sourcesUnavailable ?? [], item => text(item, 160)),
    '',
    '## Data freshness',
    '- Latest source sync: ' + text(report.dataFreshness?.latestSourceSync, 64),
    '- Stale sources: ' + text(report.dataFreshness?.staleSourceCount, 16),
    '- Unknown freshness: ' + text(report.dataFreshness?.unknownSourceCount, 16),
    '',
    '## Verified changes',
    list(report.verifiedChanges ?? [], item => text(item.eventType, 96) + ' — ' + text(item.sourceId, 160) + ' / ' + text(item.eventId, 160)),
    '',
    '## Unverified changes',
    list(report.unverifiedChanges ?? [], item => text(item.eventType, 96) + ' — ' + text(item.sourceId, 160) + ' / ' + text(item.eventId, 160)),
    '',
    '## Open blockers',
    list(report.openBlockers, item => '[' + text(item.severity, 16) + '] ' + text(item.code, 96) +
      ' — ' + text(item.description, 300) + ' — next: ' + text(item.recommendedAction, 300)),
    '',
    '## Failed checks',
    list(report.failedChecks, item => text(item.sourceId, 160) + ' — ' + text(item.name ?? item.conclusion ?? item.status, 100) +
      ' — ' + text(item.sourceUrl ?? item.url, 200)),
    '',
    '## Incomplete work',
    list(report.incompleteWork ?? [], item => text(item.requirementId, 100) + ' — ' + text(item.implementationState, 48)),
    '',
    '## Recommended next actions',
    list(report.recommendedNextActions, item => '[' + text(item.severity, 16) + '] ' + text(item.action, 400) +
      ' (' + text(item.confidence, 24) + ')'),
    '',
    '## Evidence references',
    list(report.evidenceReferences ?? [], item => text(item, 160)),
    '',
    '## Confidence summary',
    '- Verified findings: ' + text(report.confidence?.verified, 16),
    '- Strongly supported: ' + text(report.confidence?.stronglySupported, 16),
    '- Inferred: ' + text(report.confidence?.inferred, 16),
    '- Unknown: ' + text(report.confidence?.unknown, 16),
    '',
    '> This report is read-only intelligence. It does not authorize execution.',
    '',
  ];
  return lines.join('\n');
}
