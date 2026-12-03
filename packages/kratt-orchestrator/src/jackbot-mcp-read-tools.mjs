const SAFE_SOURCE = /^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,254}$/;

function exactKeys(value, allowed) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => allowed.includes(key));
}

function pageArgs(args = {}) {
  if (!exactKeys(args, ['limit', 'cursor'])) throw new TypeError('JACKBOT_TOOL_ARGUMENTS_INVALID');
  const limit = args.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new TypeError('JACKBOT_TOOL_LIMIT_INVALID');
  if (args.cursor !== undefined && (typeof args.cursor !== 'string' || args.cursor.length > 128 || !/^[A-Za-z0-9_-]+$/.test(args.cursor))) {
    throw new TypeError('JACKBOT_TOOL_CURSOR_INVALID');
  }
  return { limit, cursor: args.cursor ?? null };
}

export function createJackbotReadTools({ get, requireScopes = async () => true } = {}) {
  if (typeof get !== 'function' || typeof requireScopes !== 'function') {
    throw new TypeError('JACKBOT_MCP_READ_TOOL_DEPENDENCIES_REQUIRED');
  }

  const definitions = Object.freeze([
    { name: 'jackbot_get_system_status', description: 'Read current JACKBOT and ecosystem status.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'jackbot_get_latest_report', description: 'Read the latest consolidated JACKBOT report.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'jackbot_get_daily_report', description: 'Read the latest daily ecosystem report.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'jackbot_get_project_report', description: 'Read a stored project report for an exact project identifier.', inputSchema: { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string', maxLength: 255 } }, additionalProperties: false } },
    { name: 'jackbot_get_repository_changes', description: 'Read recent changes for one exact repository source identifier.', inputSchema: { type: 'object', required: ['sourceId'], properties: { sourceId: { type: 'string', maxLength: 255 }, limit: { type: 'integer', minimum: 1, maximum: 100 } }, additionalProperties: false } },
    { name: 'jackbot_get_ci_health', description: 'Read the latest CI/CD health report.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'jackbot_get_integration_health', description: 'Read provider and source integration health.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'jackbot_get_security_findings', description: 'Read security findings with the security-read scope.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'jackbot_get_open_blockers', description: 'Read current high and critical blockers.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'jackbot_get_recommended_next_actions', description: 'Read evidence-backed recommended next actions.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  ].map(item => Object.freeze({ ...item, readOnly: true })));

  async function callTool(name, args = {}) {
    if (!exactKeys(args, name === 'jackbot_get_repository_changes' ? ['sourceId', 'limit'] :
      name === 'jackbot_get_project_report' ? ['projectId'] : [])) {
      throw new TypeError('JACKBOT_TOOL_ARGUMENTS_INVALID');
    }
    if (name === 'jackbot_get_system_status') return get('/api/jackbot/status');
    if (name === 'jackbot_get_latest_report') return get('/api/jackbot/reports/latest');
    if (name === 'jackbot_get_daily_report') return get('/api/jackbot/reports/latest', { reportType: 'DAILY_ECOSYSTEM' });
    if (name === 'jackbot_get_project_report') {
      if (typeof args.projectId !== 'string' || !SAFE_SOURCE.test(args.projectId)) throw new TypeError('JACKBOT_TOOL_PROJECT_ID_INVALID');
      const page = await get('/api/jackbot/reports', { reportType: 'PROJECT_REPORT', limit: 100 });
      const reports = page?.data?.items ?? page?.items ?? [];
      return reports.filter(report => report.projectId === args.projectId);
    }
    if (name === 'jackbot_get_repository_changes') {
      if (typeof args.sourceId !== 'string' || !SAFE_SOURCE.test(args.sourceId)) throw new TypeError('JACKBOT_TOOL_SOURCE_ID_INVALID');
      const limit = args.limit ?? 50;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new TypeError('JACKBOT_TOOL_LIMIT_INVALID');
      return get('/api/jackbot/changes', { sourceId: args.sourceId, limit });
    }
    if (name === 'jackbot_get_ci_health') return get('/api/jackbot/reports/latest', { reportType: 'CI_CD_HEALTH' });
    if (name === 'jackbot_get_integration_health') return get('/api/jackbot/sources');
    if (name === 'jackbot_get_security_findings') {
      if (await requireScopes(['jackbot:security:read']) !== true) throw new Error('JACKBOT_TOOL_SECURITY_SCOPE_REQUIRED');
      return get('/api/jackbot/security/findings');
    }
    if (name === 'jackbot_get_open_blockers') return get('/api/jackbot/blockers');
    if (name === 'jackbot_get_recommended_next_actions') {
      const latest = await get('/api/jackbot/analysis/latest');
      const data = latest?.data ?? latest;
      return data?.findings?.map(item => ({
        findingId: item.findingId, severity: item.severity,
        confidence: item.confidence, action: item.recommendedAction,
        sourceEvidence: item.sourceEvidence,
      })) ?? [];
    }
    throw new Error('JACKBOT_TOOL_NOT_FOUND');
  }

  return Object.freeze({
    listTools: () => definitions,
    callTool,
    mode: 'READ_ONLY',
    arbitraryUrlAccess: false,
    arbitraryCommandExecution: false,
    repositoryWriteAccess: false,
  });
}
