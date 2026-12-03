import { createHash } from 'node:crypto';

const CONFIDENCE = new Set(['VERIFIED', 'STRONGLY_SUPPORTED', 'INFERRED', 'UNKNOWN']);
const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,254}$/;

function hash(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function validDate(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function confidenceFor(evidence, independentlyVerified) {
  if (independentlyVerified === true && evidence.length > 0) return 'VERIFIED';
  if (evidence.length > 0) return 'STRONGLY_SUPPORTED';
  return 'UNKNOWN';
}

function finding({ code, severity, category, description, sourceEvidence = [], affectedProjects = [], affectedRepositories = [], confidence = 'UNKNOWN', verificationStatus = 'UNVERIFIED', recommendedAction }) {
  const evidenceIds = sourceEvidence.map(item => item.evidenceRef ?? 'missing').sort().join('|');
  const stableKey = [code, category, [...affectedRepositories].sort().join(','), evidenceIds].join('|');
  return Object.freeze({
    findingId: 'finding-' + hash(stableKey).slice(0, 32),
    code, severity, category, description,
    affectedProjects: Object.freeze([...affectedProjects]),
    affectedRepositories: Object.freeze([...affectedRepositories]),
    sourceEvidence: Object.freeze(sourceEvidence.map(item => Object.freeze({ ...item }))),
    sourceTimestamp: sourceEvidence.map(item => item.observedAt).filter(validDate).sort().at(-1) ?? null,
    confidence: CONFIDENCE.has(confidence) ? confidence : 'UNKNOWN',
    verificationStatus,
    recommendedAction,
  });
}

export function createJackbotAnalysisEngine({ now = () => new Date().toISOString(), staleAfterMs = 15 * 60_000 } = {}) {
  if (typeof now !== 'function' || !Number.isSafeInteger(staleAfterMs) || staleAfterMs < 60_000) {
    throw new TypeError('JACKBOT_ANALYSIS_CONFIGURATION_INVALID');
  }

  function analyze(snapshot) {
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw new TypeError('JACKBOT_ANALYSIS_SNAPSHOT_REQUIRED');
    const generatedAt = now();
    if (!validDate(generatedAt)) throw new TypeError('JACKBOT_ANALYSIS_CLOCK_INVALID');
    const sources = Array.isArray(snapshot.sources) ? snapshot.sources : [];
    const repositories = Array.isArray(snapshot.repositories) ? snapshot.repositories : [];
    const events = Array.isArray(snapshot.events) ? snapshot.events : [];
    const ciRuns = Array.isArray(snapshot.ciRuns) ? snapshot.ciRuns : [];
    const requirements = Array.isArray(snapshot.requirements) ? snapshot.requirements : [];
    const findings = [];
    const evidenceOf = item => item && typeof item.evidenceRef === 'string' && SAFE_REF.test(item.evidenceRef)
      ? [{ evidenceRef: item.evidenceRef, sourceId: item.sourceId ?? null, sourceUrl: item.sourceUrl ?? null, observedAt: item.observedAt ?? item.updatedAt ?? null }]
      : [];

    if (sources.length === 0) {
      findings.push(finding({
        code: 'NO_CONNECTED_SOURCES', severity: 'high', category: 'INTEGRATION',
        description: 'No source inventory was supplied; ecosystem coverage cannot be verified.',
        confidence: 'UNKNOWN', verificationStatus: 'UNKNOWN',
        recommendedAction: 'Register and independently verify at least one read-only provider source.',
      }));
    }

    for (const source of sources) {
      if (!source || typeof source.sourceId !== 'string') continue;
      const evidence = evidenceOf(source);
      if (source.status !== 'VERIFIED_READ_ONLY') {
        findings.push(finding({
          code: 'SOURCE_NOT_VERIFIED_READ_ONLY', severity: 'high', category: 'INTEGRATION',
          description: 'The source is not currently verified for read-only access.',
          sourceEvidence: evidence, affectedRepositories: source.repositories ?? [],
          confidence: confidenceFor(evidence, source.identityVerified === true),
          verificationStatus: evidence.length ? 'EVIDENCE_AVAILABLE' : 'UNKNOWN',
          recommendedAction: 'Verify provider identity, declared read scopes and independent read evidence before activation.',
        }));
      }
      if (!validDate(source.lastSyncedAt)) {
        findings.push(finding({
          code: 'SOURCE_NEVER_SYNCED', severity: 'medium', category: 'DATA_FRESHNESS',
          description: 'No successful synchronization timestamp is available for this source.',
          sourceEvidence: evidence, confidence: 'UNKNOWN', verificationStatus: 'UNKNOWN',
          recommendedAction: 'Run a governed read-only synchronization and persist its checkpoint.',
        }));
      } else if (Date.parse(generatedAt) - Date.parse(source.lastSyncedAt) > (source.staleAfterMs ?? staleAfterMs)) {
        findings.push(finding({
          code: 'SOURCE_DATA_STALE', severity: 'medium', category: 'DATA_FRESHNESS',
          description: 'The latest source synchronization is older than the configured freshness threshold.',
          sourceEvidence: evidence, confidence: confidenceFor(evidence, source.identityVerified === true),
          verificationStatus: evidence.length ? 'EVIDENCE_AVAILABLE' : 'UNKNOWN',
          recommendedAction: 'Reconcile the source cursor and retry synchronization with provider rate limits.',
        }));
      }
    }

    if (repositories.length === 0) {
      findings.push(finding({
        code: 'REPOSITORY_INVENTORY_INCOMPLETE', severity: 'high', category: 'REPOSITORY_HEALTH',
        description: 'No repository inventory was supplied; repository completeness is unknown.',
        confidence: 'UNKNOWN', verificationStatus: 'UNKNOWN',
        recommendedAction: 'Enumerate repositories independently for each connected provider and record inaccessible sources.',
      }));
    }

    const seen = new Map();
    for (const event of events) {
      if (!event || typeof event.eventId !== 'string' || typeof event.provider !== 'string' || typeof event.sourceId !== 'string') continue;
      const key = [event.provider, event.sourceId, event.eventId].join('|');
      const previous = seen.get(key);
      if (previous && previous.payloadDigest !== event.payloadDigest) {
        const evidence = [...evidenceOf(previous), ...evidenceOf(event)];
        findings.push(finding({
          code: 'CONFLICTING_EVENT_EVIDENCE', severity: 'high', category: 'DATA_INTEGRITY',
          description: 'The same provider event identity was observed with different payload digests.',
          sourceEvidence: evidence, affectedRepositories: [event.sourceId],
          confidence: evidence.length >= 2 ? 'STRONGLY_SUPPORTED' : 'UNKNOWN',
          verificationStatus: evidence.length >= 2 ? 'CONFLICT_REQUIRES_RECONCILIATION' : 'UNKNOWN',
          recommendedAction: 'Quarantine the conflicting event identity and reconcile source evidence before advancing its cursor.',
        }));
      } else if (!previous) {
        seen.set(key, event);
      }
    }

    for (const run of ciRuns) {
      if (!run || typeof run.status !== 'string') continue;
      const failed = run.status === 'failed' || run.conclusion === 'failure' || run.conclusion === 'timed_out' || run.conclusion === 'cancelled';
      if (!failed) continue;
      const evidence = evidenceOf(run);
      findings.push(finding({
        code: 'CI_RUN_FAILED', severity: 'high', category: 'CI_CD',
        description: 'A source-reported CI run has a failed, timed-out or cancelled outcome.',
        sourceEvidence: evidence, affectedRepositories: run.sourceId ? [run.sourceId] : [],
        confidence: confidenceFor(evidence, run.sourceVerified === true),
        verificationStatus: evidence.length ? 'EVIDENCE_AVAILABLE' : 'UNVERIFIED_SOURCE_REPORT',
        recommendedAction: 'Fetch the exact run and job evidence, identify the failing check, then repair on a feature branch.',
      }));
    }

    for (const requirement of requirements) {
      if (!requirement || typeof requirement.requirementId !== 'string') continue;
      const claimed = requirement.claimedStatus === 'VERIFIED' || requirement.claimedStatus === 'DEPLOYED';
      const evidence = evidenceOf(requirement);
      if (claimed && (!evidence.length || requirement.independentlyVerified !== true)) {
        findings.push(finding({
          code: 'UNSUPPORTED_VERIFICATION_CLAIM', severity: 'high', category: 'PRODUCT_READINESS',
          description: 'A requirement is labelled verified or deployed without independent evidence.',
          sourceEvidence: evidence, affectedRepositories: requirement.affectedRepositories ?? [],
          confidence: 'STRONGLY_SUPPORTED', verificationStatus: 'CLAIM_NOT_PROVEN',
          recommendedAction: 'Downgrade the requirement state until exact test, external verification or deployment evidence is attached.',
        }));
      }
      if (requirement.implementationState === 'DOCUMENTATION_ONLY' || requirement.implementationState === 'MOCK_ONLY') {
        findings.push(finding({
          code: requirement.implementationState === 'MOCK_ONLY' ? 'MOCK_ONLY_IMPLEMENTATION' : 'DOCUMENTATION_ONLY_IMPLEMENTATION',
          severity: 'medium', category: 'PRODUCT_READINESS',
          description: 'The requirement is not yet backed by an end-to-end implementation with external verification.',
          sourceEvidence: evidence, affectedRepositories: requirement.affectedRepositories ?? [],
          confidence: confidenceFor(evidence, requirement.independentlyVerified === true),
          verificationStatus: requirement.implementationState,
          recommendedAction: 'Implement the production adapter path and add exact-head integration evidence.',
        }));
      }
    }

    const deduped = [...new Map(findings.map(item => [item.findingId, item])).values()];
    const severityRank = { critical: 0, high: 1, medium: 2, low: 3 };
    deduped.sort((a, b) => (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9) || a.findingId.localeCompare(b.findingId));
    return Object.freeze({
      analysisVersion: 'jackbot-analysis/v1',
      generatedAt: new Date(Date.parse(generatedAt)).toISOString(),
      coverage: Object.freeze({
        sourcesInspected: sources.length,
        repositoriesInspected: repositories.length,
        eventsInspected: events.length,
        ciRunsInspected: ciRuns.length,
        requirementsInspected: requirements.length,
        complete: sources.length > 0 && repositories.length > 0,
      }),
      findings: Object.freeze(deduped),
      summary: Object.freeze({
        total: deduped.length,
        critical: deduped.filter(item => item.severity === 'critical').length,
        high: deduped.filter(item => item.severity === 'high').length,
        medium: deduped.filter(item => item.severity === 'medium').length,
        verified: deduped.filter(item => item.confidence === 'VERIFIED').length,
        unknown: deduped.filter(item => item.confidence === 'UNKNOWN').length,
      }),
    });
  }

  return Object.freeze({ analyze });
}
