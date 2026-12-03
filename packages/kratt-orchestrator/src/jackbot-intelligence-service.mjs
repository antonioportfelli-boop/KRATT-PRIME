import { createJackbotInformationApi } from './jackbot-information-api.mjs';
import { renderJackbotReportMarkdown } from './jackbot-report-renderer.mjs';

const SECRET_KEY = /(secret|token|password|private.?key|authorization|credential|cookie)/i;

function isRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function sanitizeMetadata(value, depth = 0) {
  if (depth > 16) throw new TypeError('JACKBOT_SERVICE_METADATA_DEPTH');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('JACKBOT_SERVICE_METADATA_NUMBER');
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > 5000) throw new TypeError('JACKBOT_SERVICE_METADATA_ARRAY_LIMIT');
    return value.map(item => sanitizeMetadata(item, depth + 1));
  }
  if (!isRecord(value) || Object.keys(value).length > 512) throw new TypeError('JACKBOT_SERVICE_METADATA_SHAPE');
  const output = {};
  for (const [key, child] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) throw new TypeError('JACKBOT_SERVICE_SECRET_METADATA_DENIED');
    output[key] = sanitizeMetadata(child, depth + 1);
  }
  if (JSON.stringify(output).length > 2_000_000) throw new TypeError('JACKBOT_SERVICE_METADATA_SIZE');
  return output;
}

function arrayOrEmpty(value, label) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new TypeError('JACKBOT_SERVICE_' + label + '_INVALID');
  return value.map(item => sanitizeMetadata(item));
}

function reportSnapshot(value) {
  if (!isRecord(value)) throw new TypeError('JACKBOT_SERVICE_SNAPSHOT_INVALID');
  return {
    sources: arrayOrEmpty(value.sources, 'SOURCES'),
    repositories: arrayOrEmpty(value.repositories, 'REPOSITORIES'),
    ciRuns: arrayOrEmpty(value.ciRuns, 'CI_RUNS'),
    requirements: arrayOrEmpty(value.requirements, 'REQUIREMENTS'),
    unavailableSources: arrayOrEmpty(value.unavailableSources, 'UNAVAILABLE_SOURCES'),
    timeWindow: value.timeWindow === null || value.timeWindow === undefined
      ? null
      : sanitizeMetadata(value.timeWindow),
  };
}

export function createJackbotIntelligenceService({
  eventStore,
  ecosystemGraph,
  analysisEngine,
  reportEngine,
  reportStore,
  authenticate,
  consumeRateLimit,
  getOperationalSnapshot = async () => ({}),
  getAdditionalStatus = async () => ({}),
  getAdditionalMetrics = async () => ({}),
  markdownStore = null,
  now = () => new Date().toISOString(),
  maxHistoricalEvents = 5000,
  maxEventPageSize = 100,
} = {}) {
  const required = {
    eventStore: ['open', 'append', 'list', 'snapshot'],
    ecosystemGraph: ['open', 'ingestEvent', 'addFinding', 'snapshot', 'query'],
    analysisEngine: ['analyze'],
    reportEngine: ['generate'],
    reportStore: ['open', 'save', 'get', 'latest', 'list', 'snapshot'],
  };
  const dependencies = { eventStore, ecosystemGraph, analysisEngine, reportEngine, reportStore };
  for (const [name, methods] of Object.entries(required)) {
    const dependency = dependencies[name];
    if (!dependency || methods.some(method => typeof dependency[method] !== 'function')) {
      throw new TypeError('JACKBOT_SERVICE_DEPENDENCY_INVALID:' + name);
    }
  }
  for (const [name, fn] of Object.entries({
    authenticate, consumeRateLimit, getOperationalSnapshot, getAdditionalStatus, getAdditionalMetrics, now,
  })) {
    if (typeof fn !== 'function') throw new TypeError('JACKBOT_SERVICE_FUNCTION_REQUIRED:' + name);
  }
  if (markdownStore !== null && typeof markdownStore.save !== 'function') {
    throw new TypeError('JACKBOT_SERVICE_MARKDOWN_STORE_INVALID');
  }
  if (!Number.isSafeInteger(maxHistoricalEvents) || maxHistoricalEvents < 1 || maxHistoricalEvents > 50_000 ||
      !Number.isSafeInteger(maxEventPageSize) || maxEventPageSize < 1 || maxEventPageSize > 500) {
    throw new TypeError('JACKBOT_SERVICE_LIMIT_INVALID');
  }

  let opened = false;
  let lastAnalysis = null;
  let lastReport = null;
  let snapshotCache = null;
  let analysisCount = 0;
  let reportCount = 0;
  let lastAnalysisAt = null;
  let lastReportAt = null;

  function status() {
    return Object.freeze({
      state: opened ? 'READY' : 'CLOSED',
      readOnly: true,
      externalWrites: false,
      eventStore: eventStore.snapshot(),
      ecosystemGraph: ecosystemGraph.snapshot(),
      reportStore: reportStore.snapshot(),
      analysisAvailable: lastAnalysis !== null,
      latestReportId: lastReport?.reportId ?? null,
    });
  }

  function requireOpen() {
    if (!opened) throw new Error('JACKBOT_SERVICE_NOT_OPEN');
  }

  async function open() {
    if (opened) return status();
    await eventStore.open();
    await ecosystemGraph.open();
    await reportStore.open();
    lastReport = reportStore.latest();
    lastAnalysis = lastReport?.analysis ?? null;
    lastAnalysisAt = lastAnalysis?.generatedAt ?? null;
    lastReportAt = lastReport?.generatedAt ?? null;
    opened = true;
    return status();
  }

  async function readAllEvents() {
    const events = [];
    let cursor = null;
    let truncated = false;
    const maxPages = Math.ceil(maxHistoricalEvents / maxEventPageSize);
    for (let page = 0; page < maxPages; page += 1) {
      const remaining = maxHistoricalEvents - events.length;
      if (remaining <= 0) {
        truncated = cursor !== null;
        break;
      }
      const pageResult = await eventStore.list({
        limit: Math.min(maxEventPageSize, remaining),
        cursor,
      });
      if (!pageResult || !Array.isArray(pageResult.items)) throw new Error('JACKBOT_SERVICE_EVENT_PAGE_INVALID');
      events.push(...pageResult.items);
      cursor = pageResult.nextCursor ?? null;
      if (cursor === null) break;
      if (page === maxPages - 1) truncated = true;
    }
    return { events, truncated };
  }

  async function takeSnapshot() {
    const raw = await getOperationalSnapshot();
    const snapshot = reportSnapshot(raw);
    snapshotCache = snapshot;
    return snapshot;
  }

  async function recordEvent(event) {
    requireOpen();
    const result = await eventStore.append(event);
    if (!result || result.status !== 'OK') throw new Error('JACKBOT_SERVICE_EVENT_PERSIST_FAILED');
    const normalized = result.event ?? event;
    const graphResult = await ecosystemGraph.ingestEvent(normalized);
    if (!graphResult || graphResult.status !== 'OK') throw new Error('JACKBOT_SERVICE_GRAPH_INGEST_FAILED');
    return Object.freeze({
      status: 'OK',
      duplicate: result.duplicate === true,
      eventId: normalized.eventId,
      graph: graphResult,
    });
  }

  async function analyzeNow() {
    requireOpen();
    const [snapshot, eventPage] = await Promise.all([takeSnapshot(), readAllEvents()]);
    const unavailableSources = [...snapshot.unavailableSources];
    if (eventPage.truncated) unavailableSources.push('internal:event-history-truncated');
    const analysis = analysisEngine.analyze({
      sources: snapshot.sources,
      repositories: snapshot.repositories,
      events: eventPage.events,
      ciRuns: snapshot.ciRuns,
      requirements: snapshot.requirements,
    });
    for (const finding of analysis.findings) await ecosystemGraph.addFinding(finding);
    lastAnalysis = Object.freeze({
      ...analysis,
      coverage: Object.freeze({
        ...analysis.coverage,
        eventsTruncated: eventPage.truncated,
        historicalEventLimit: maxHistoricalEvents,
        unavailableSources: Object.freeze(unavailableSources),
      }),
    });
    analysisCount += 1;
    lastAnalysisAt = lastAnalysis.generatedAt;
    return lastAnalysis;
  }

  async function generateReport({
    reportType = 'FULL_SYSTEM_STATE',
    timeWindow = null,
    snapshot: overrideSnapshot = null,
  } = {}) {
    requireOpen();
    const snapshot = overrideSnapshot === null ? await takeSnapshot() : reportSnapshot(overrideSnapshot);
    const eventPage = await readAllEvents();
    const unavailableSources = [...snapshot.unavailableSources];
    if (eventPage.truncated) unavailableSources.push('internal:event-history-truncated');
    const report = reportEngine.generate({
      reportType,
      timeWindow: timeWindow ?? snapshot.timeWindow,
      sources: snapshot.sources,
      repositories: snapshot.repositories,
      events: eventPage.events,
      ciRuns: snapshot.ciRuns,
      requirements: snapshot.requirements,
      unavailableSources,
    });
    for (const finding of report.analysis.findings) await ecosystemGraph.addFinding(finding);
    const saved = await reportStore.save(report);
    if (!saved || saved.status !== 'OK') throw new Error('JACKBOT_SERVICE_REPORT_PERSIST_FAILED');
    const markdown = renderJackbotReportMarkdown(saved.report);
    if (markdownStore) {
      const markdownSaved = await markdownStore.save({
        reportId: saved.report.reportId,
        generatedAt: saved.report.generatedAt,
        content: markdown,
      });
      if (!markdownSaved || markdownSaved.ok !== true) throw new Error('JACKBOT_SERVICE_MARKDOWN_PERSIST_FAILED');
    }
    lastReport = saved.report;
    lastAnalysis = saved.report.analysis;
    lastAnalysisAt = lastAnalysis?.generatedAt ?? null;
    lastReportAt = saved.report.generatedAt;
    reportCount += 1;
    return Object.freeze({
      status: 'OK',
      duplicate: saved.duplicate === true,
      report: saved.report,
      markdown,
    });
  }

  function getLatestAnalysis() {
    requireOpen();
    return lastAnalysis ?? reportStore.latest()?.analysis ?? null;
  }

  async function getSystemStatus() {
    requireOpen();
    const [extra, sourceSnapshot] = await Promise.all([
      getAdditionalStatus(),
      snapshotCache ? Promise.resolve(snapshotCache) : takeSnapshot(),
    ]);
    const base = isRecord(extra) ? sanitizeMetadata(extra) : {};
    return Object.freeze({
      ...base,
      name: 'JACKBOT INTELLIGENCE SERVICE',
      state: 'READY',
      mode: 'READ_ONLY',
      readOnly: true,
      externalWrites: false,
      observedAt: now(),
      sourceCount: sourceSnapshot.sources.length,
      repositoryCount: sourceSnapshot.repositories.length,
      eventStore: eventStore.snapshot(),
      ecosystemGraph: ecosystemGraph.snapshot().counts ?? null,
      reportStore: reportStore.snapshot(),
      analysis: Object.freeze({
        available: getLatestAnalysis() !== null,
        generatedAt: lastAnalysisAt,
        runs: analysisCount,
      }),
      reports: Object.freeze({
        latestReportId: lastReport?.reportId ?? reportStore.latest()?.reportId ?? null,
        generatedAt: lastReportAt,
        generatedThisProcess: reportCount,
      }),
    });
  }

  async function getSources() {
    requireOpen();
    const snapshot = snapshotCache ?? await takeSnapshot();
    return Object.freeze({
      observedAt: now(),
      sources: Object.freeze(snapshot.sources.map(source => Object.freeze({
        sourceId: source.sourceId,
        provider: source.provider,
        status: source.status,
        identityVerified: source.identityVerified === true,
        lastSyncedAt: source.lastSyncedAt ?? null,
        freshness: source.freshness ?? 'UNKNOWN',
        evidenceRef: source.evidenceRef ?? null,
      }))),
      unavailableSources: Object.freeze([...snapshot.unavailableSources]),
    });
  }

  async function getMetrics() {
    requireOpen();
    const extra = await getAdditionalMetrics();
    const events = eventStore.snapshot();
    const graph = ecosystemGraph.snapshot();
    const reports = reportStore.snapshot();
    return Object.freeze({
      ...(isRecord(extra) ? sanitizeMetadata(extra) : {}),
      observedAt: now(),
      eventsStored: events.eventCount,
      graphNodes: graph.counts.nodes,
      graphRelations: graph.counts.relations,
      reportsStored: reports.reportCount,
      analysisRunsThisProcess: analysisCount,
      reportsGeneratedThisProcess: reportCount,
    });
  }

  const informationApi = createJackbotInformationApi({
    authenticate,
    consumeRateLimit,
    getSystemStatus,
    getSources,
    getLatestAnalysis: async () => getLatestAnalysis(),
    getMetrics,
    eventStore,
    reportStore,
    now,
  });

  return Object.freeze({
    open,
    status,
    recordEvent,
    analyzeNow,
    generateReport,
    getLatestAnalysis,
    getSources,
    getMetrics,
    informationApi,
    snapshot: status,
    getLastReport: () => lastReport,
    getCachedOperationalSnapshot: () => snapshotCache,
  });
}
