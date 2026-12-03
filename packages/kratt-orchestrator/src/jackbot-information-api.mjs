const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/;
const READ_SCOPE = 'jackbot:read';

function response(status, body, correlationId) {
  return Object.freeze({
    status,
    headers: Object.freeze({
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-correlation-id': correlationId,
    }),
    body: Object.freeze({
      schemaVersion: 'jackbot-information-api/v1',
      correlationId,
      data: body,
    }),
  });
}

function safeView(value, depth = 0) {
  if (depth > 16) return null;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.slice(0, 1000).map(item => safeView(item, depth + 1));
  if (!value || typeof value !== 'object') return null;
  const output = {};
  for (const [key, child] of Object.entries(value)) {
    if (/(^|[_-])(secret|access.?token|refresh.?token|password|private.?key|authorization|client.?secret|credential)$/i.test(key)) continue;
    output[key] = safeView(child, depth + 1);
  }
  return output;
}

function parseLimit(params, max) {
  const raw = params.get('limit');
  if (raw === null) return Math.min(50, max);
  if (!/^[0-9]{1,3}$/.test(raw)) throw new TypeError('JACKBOT_API_LIMIT_INVALID');
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new TypeError('JACKBOT_API_LIMIT_INVALID');
  return value;
}

function validCursor(value) {
  return value === null || (typeof value === 'string' && value.length <= 128 && /^[A-Za-z0-9_-]+$/.test(value));
}

export function createJackbotInformationApi({
  authenticate,
  consumeRateLimit,
  getSystemStatus,
  getSources,
  getLatestAnalysis,
  getMetrics = () => ({}),
  eventStore,
  reportStore,
  now = () => new Date().toISOString(),
  maxPageSize = 100,
} = {}) {
  for (const [name, fn] of Object.entries({ authenticate, consumeRateLimit, getSystemStatus, getSources, getLatestAnalysis })) {
    if (typeof fn !== 'function') throw new TypeError('JACKBOT_API_DEPENDENCY_REQUIRED:' + name);
  }
  if (!eventStore || typeof eventStore.list !== 'function' || !reportStore ||
      typeof reportStore.list !== 'function' || typeof reportStore.latest !== 'function' ||
      typeof reportStore.get !== 'function') throw new TypeError('JACKBOT_API_STORE_CONTRACT_REQUIRED');
  if (typeof now !== 'function' || !Number.isSafeInteger(maxPageSize) || maxPageSize < 1 || maxPageSize > 500) {
    throw new TypeError('JACKBOT_API_CONFIGURATION_INVALID');
  }

  async function handle({ method = 'GET', pathname = '', searchParams = new URLSearchParams(), headers = {} } = {}) {
    const correlationHeader = headers['x-correlation-id'];
    const correlationId = typeof correlationHeader === 'string' && ID.test(correlationHeader)
      ? correlationHeader
      : 'corr-' + now().replace(/[^0-9]/g, '').slice(0, 17);
    if (method !== 'GET') return response(405, { error: 'READ_ONLY_METHOD_REQUIRED' }, correlationId);

    let principal;
    try {
      principal = await authenticate({ headers, method, pathname, correlationId });
    } catch {
      return response(401, { error: 'AUTHENTICATION_FAILED' }, correlationId);
    }
    if (!principal || principal.authenticated !== true ||
        typeof principal.principalRef !== 'string' || !ID.test(principal.principalRef) ||
        !Array.isArray(principal.scopes) || !principal.scopes.includes(READ_SCOPE)) {
      return response(401, { error: 'AUTHENTICATION_REQUIRED' }, correlationId);
    }

    let allowed = false;
    try {
      allowed = await consumeRateLimit({ principalRef: principal.principalRef, pathname, correlationId }) === true;
    } catch {
      allowed = false;
    }
    if (!allowed) return response(429, { error: 'RATE_LIMITED' }, correlationId);

    try {
      const securityRoute = pathname === '/api/jackbot/security/findings';
      if (securityRoute && !principal.scopes.includes('jackbot:security:read')) {
        return response(403, { error: 'SECURITY_SCOPE_REQUIRED' }, correlationId);
      }
      if (pathname === '/api/jackbot/health') {
        return response(200, safeView({ observedAt: now(), status: 'AVAILABLE', readOnly: true }), correlationId);
      }
      if (pathname === '/api/jackbot/status') {
        return response(200, safeView(await getSystemStatus()), correlationId);
      }
      if (pathname === '/api/jackbot/sources') {
        return response(200, safeView(await getSources()), correlationId);
      }
      if (pathname === '/api/jackbot/events' || pathname === '/api/jackbot/changes') {
        const limit = parseLimit(searchParams, maxPageSize);
        const cursor = searchParams.get('cursor');
        if (!validCursor(cursor)) throw new TypeError('JACKBOT_API_CURSOR_INVALID');
        const result = await eventStore.list({
          limit, cursor,
          provider: searchParams.get('provider'),
          sourceId: searchParams.get('sourceId'),
          eventType: pathname.endsWith('/changes') ? null : searchParams.get('eventType'),
          since: searchParams.get('since'),
          until: searchParams.get('until'),
        });
        return response(200, safeView(result), correlationId);
      }
      if (pathname === '/api/jackbot/reports') {
        const limit = parseLimit(searchParams, maxPageSize);
        const cursor = searchParams.get('cursor');
        if (!validCursor(cursor)) throw new TypeError('JACKBOT_API_CURSOR_INVALID');
        return response(200, safeView(reportStore.list({ limit, cursor, reportType: searchParams.get('reportType') })), correlationId);
      }
      if (pathname === '/api/jackbot/reports/latest') {
        const report = reportStore.latest(searchParams.get('reportType'));
        return response(report ? 200 : 404, report ? safeView(report) : { error: 'REPORT_NOT_FOUND' }, correlationId);
      }
      const reportMatch = pathname.match(/^\/api\/jackbot\/reports\/([A-Za-z0-9._:-]{1,191})$/);
      if (reportMatch) {
        const report = reportStore.get(reportMatch[1]);
        return response(report ? 200 : 404, report ? safeView(report) : { error: 'REPORT_NOT_FOUND' }, correlationId);
      }
      if (pathname === '/api/jackbot/analysis/latest') {
        const analysis = await getLatestAnalysis();
        return response(analysis ? 200 : 404, analysis ? safeView(analysis) : { error: 'ANALYSIS_NOT_FOUND' }, correlationId);
      }
      if (pathname === '/api/jackbot/findings' || securityRoute) {
        const analysis = await getLatestAnalysis();
        const findings = analysis?.findings ?? [];
        const result = securityRoute
          ? findings.filter(item => item.category === 'SECURITY' || item.category === 'AUTHORIZATION')
          : findings;
        return response(200, safeView({ findings: result }), correlationId);
      }
      if (pathname === '/api/jackbot/blockers') {
        const analysis = await getLatestAnalysis();
        return response(200, safeView({ blockers: (analysis?.findings ?? []).filter(item => item.severity === 'critical' || item.severity === 'high') }), correlationId);
      }
      if (pathname === '/api/jackbot/metrics') {
        return response(200, safeView(await getMetrics()), correlationId);
      }
      return response(404, { error: 'NOT_FOUND' }, correlationId);
    } catch (error) {
      const code = typeof error?.message === 'string' && /^JACKBOT_[A-Z0-9_:-]{1,96}$/.test(error.message)
        ? error.message
        : 'JACKBOT_API_REQUEST_FAILED';
      return response(400, { error: code }, correlationId);
    }
  }

  return Object.freeze({ handle, readOnly: true, authenticationRequired: true });
}
