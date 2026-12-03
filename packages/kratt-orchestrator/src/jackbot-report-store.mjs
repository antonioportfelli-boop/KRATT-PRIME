import { createHash } from 'node:crypto';

const STORE_KEY = 'jackbot-report-v1';
const SECRET_KEY = /(^|[_-])(secret|access.?token|refresh.?token|password|private.?key|authorization|client.?secret|credential)$/i;

function record(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hash(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function safeJson(value, depth = 0) {
  if (depth > 16) throw new TypeError('JACKBOT_REPORT_DEPTH_LIMIT');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    if (value.length > 5000) throw new TypeError('JACKBOT_REPORT_ARRAY_LIMIT');
    return value.map(item => safeJson(item, depth + 1));
  }
  if (!record(value) || Object.keys(value).length > 512) throw new TypeError('JACKBOT_REPORT_SHAPE_INVALID');
  const result = {};
  for (const [key, child] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) throw new TypeError('JACKBOT_REPORT_SECRET_FIELD_DENIED');
    result[key] = safeJson(child, depth + 1);
  }
  return result;
}

function offsetFrom(cursor) {
  if (cursor == null || cursor === '') return 0;
  if (typeof cursor !== 'string' || cursor.length > 128) throw new TypeError('JACKBOT_REPORT_CURSOR_INVALID');
  let parsed;
  try { parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch { throw new TypeError('JACKBOT_REPORT_CURSOR_INVALID'); }
  if (!record(parsed) || Object.keys(parsed).length !== 1 || !Number.isSafeInteger(parsed.offset) || parsed.offset < 0) {
    throw new TypeError('JACKBOT_REPORT_CURSOR_INVALID');
  }
  return parsed.offset;
}

function makeCursor(offset) {
  return Buffer.from(JSON.stringify({ offset }), 'utf8').toString('base64url');
}

export function createJackbotReportStore({ store, maxPageSize = 100 } = {}) {
  if (!store || typeof store.open !== 'function' || typeof store.readAll !== 'function' || typeof store.put !== 'function') {
    throw new TypeError('JACKBOT_REPORT_DURABLE_STORE_REQUIRED');
  }
  if (!Number.isSafeInteger(maxPageSize) || maxPageSize < 1 || maxPageSize > 500) {
    throw new TypeError('JACKBOT_REPORT_PAGE_SIZE_INVALID');
  }

  const reports = new Map();
  let opened = false;

  async function open() {
    if (opened) return snapshot();
    await store.open();
    for (const entry of await store.readAll()) {
      if (entry.key !== STORE_KEY) continue;
      const report = safeJson(entry.value);
      if (!report || report.schemaVersion !== 'jackbot-report/v1' ||
          typeof report.reportId !== 'string' || !/^report-[0-9]{14}-[a-f0-9]{24}$/.test(report.reportId)) {
        throw new Error('JACKBOT_REPORT_STORE_RECORD_INVALID');
      }
      reports.set(report.reportId, Object.freeze(report));
    }
    opened = true;
    return snapshot();
  }

  async function save(input) {
    if (!opened) await open();
    const report = safeJson(input);
    if (!record(report) || report.schemaVersion !== 'jackbot-report/v1' ||
        typeof report.reportId !== 'string' || !/^report-[0-9]{14}-[a-f0-9]{24}$/.test(report.reportId) ||
        typeof report.generatedAt !== 'string' || !Number.isFinite(Date.parse(report.generatedAt))) {
      throw new TypeError('JACKBOT_REPORT_SCHEMA_INVALID');
    }
    const serialized = JSON.stringify(report);
    if (Buffer.byteLength(serialized, 'utf8') > 2_000_000) throw new TypeError('JACKBOT_REPORT_TOO_LARGE');
    const digest = hash(serialized);
    const existing = reports.get(report.reportId);
    if (existing) {
      if (hash(JSON.stringify(existing)) !== digest) throw new Error('JACKBOT_REPORT_ID_COLLISION');
      return Object.freeze({ status: 'OK', duplicate: true, report: existing });
    }
    const result = await store.put({
      idempotencyKey: 'jackbot-report-' + hash(report.reportId).slice(0, 48),
      key: STORE_KEY,
      value: report,
    });
    if (!result || result.ok !== true) throw new Error('JACKBOT_REPORT_PERSIST_FAILED');
    const saved = Object.freeze(report);
    reports.set(report.reportId, saved);
    return Object.freeze({ status: 'OK', duplicate: result.duplicate === true, report: saved });
  }

  function get(reportId) {
    if (!opened) throw new Error('JACKBOT_REPORT_STORE_NOT_OPEN');
    return reports.get(reportId) ?? null;
  }

  function latest(reportType = null) {
    if (!opened) throw new Error('JACKBOT_REPORT_STORE_NOT_OPEN');
    return [...reports.values()]
      .filter(report => reportType === null || report.reportType === reportType)
      .sort((a, b) => b.generatedAt.localeCompare(a.generatedAt) || b.reportId.localeCompare(a.reportId))[0] ?? null;
  }

  function list({ reportType = null, limit = 50, cursor = null } = {}) {
    if (!opened) throw new Error('JACKBOT_REPORT_STORE_NOT_OPEN');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > maxPageSize) throw new TypeError('JACKBOT_REPORT_PAGE_SIZE_INVALID');
    if (reportType !== null && (typeof reportType !== 'string' || !/^[A-Z][A-Z0-9_]{1,63}$/.test(reportType))) {
      throw new TypeError('JACKBOT_REPORT_TYPE_FILTER_INVALID');
    }
    const values = [...reports.values()]
      .filter(report => reportType === null || report.reportType === reportType)
      .sort((a, b) => b.generatedAt.localeCompare(a.generatedAt) || b.reportId.localeCompare(a.reportId));
    const offset = offsetFrom(cursor);
    const items = values.slice(offset, offset + limit);
    const next = offset + items.length;
    return Object.freeze({ items: Object.freeze(items), total: values.length, nextCursor: next < values.length ? makeCursor(next) : null });
  }

  function snapshot() {
    return Object.freeze({
      status: opened ? 'READY' : 'CLOSED',
      reportCount: reports.size,
      persistence: 'APPEND_ONLY',
      historicalReportsOverwritten: false,
    });
  }

  return Object.freeze({ open, save, get, latest, list, snapshot });
}
