import { createHash } from 'node:crypto';

const STORE_KEY = 'jackbot-graph-v1';
const TYPES = new Set(['Project', 'Repository', 'Branch', 'Commit', 'Pull Request', 'Workflow', 'Build', 'Deployment', 'Package', 'Module', 'Integration', 'Service', 'Agent', 'Capability', 'Evidence', 'Report', 'Risk', 'Requirement']);
const RELATIONS = new Set([
  'PROJECT_CONTAINS_REPOSITORY', 'REPOSITORY_CONTAINS_MODULE', 'BRANCH_CONTAINS_COMMIT',
  'PR_MODIFIES_REPOSITORY', 'WORKFLOW_VALIDATES_COMMIT', 'DEPLOYMENT_BUILDS_FROM_COMMIT',
  'MODULE_DEPENDS_ON_MODULE', 'SERVICE_CONNECTS_TO_SERVICE', 'INTEGRATION_EXPOSES_CAPABILITY',
  'EVIDENCE_SUPPORTS_FINDING', 'REPORT_REFERENCES_EVIDENCE', 'EVIDENCE_DESCRIBES_RESOURCE',
]);
const CONFIDENCE = new Set(['VERIFIED', 'STRONGLY_SUPPORTED', 'INFERRED', 'UNKNOWN']);
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,254}$/;
const SECRET_KEY = /(^|[_-])(secret|access.?token|refresh.?token|password|private.?key|authorization|client.?secret|credential)$/i;

function record(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hash(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function safeProperties(value, depth = 0) {
  if (depth > 8) throw new TypeError('JACKBOT_GRAPH_PROPERTY_DEPTH');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    if (value.length > 100) throw new TypeError('JACKBOT_GRAPH_PROPERTY_SIZE');
    return value.map(item => safeProperties(item, depth + 1));
  }
  if (!record(value) || Object.keys(value).length > 64) throw new TypeError('JACKBOT_GRAPH_PROPERTY_INVALID');
  const output = {};
  for (const [key, child] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) throw new TypeError('JACKBOT_GRAPH_SECRET_FIELD_DENIED');
    output[key] = safeProperties(child, depth + 1);
  }
  if (JSON.stringify(output).length > 8192) throw new TypeError('JACKBOT_GRAPH_PROPERTY_SIZE');
  return output;
}

export function createJackbotEcosystemGraph({ store, now = () => new Date().toISOString() } = {}) {
  if (!store || typeof store.open !== 'function' || typeof store.readAll !== 'function' || typeof store.put !== 'function') {
    throw new TypeError('JACKBOT_GRAPH_DURABLE_STORE_REQUIRED');
  }
  if (typeof now !== 'function') throw new TypeError('JACKBOT_GRAPH_CLOCK_REQUIRED');
  const nodes = new Map();
  const relations = new Map();
  let opened = false;

  async function persist(kind, value) {
    const digest = hash(JSON.stringify(value));
    const result = await store.put({
      idempotencyKey: 'jackbot-graph-' + kind + '-' + digest.slice(0, 48),
      key: STORE_KEY,
      value: { kind, value },
    });
    if (!result || result.ok !== true) throw new Error('JACKBOT_GRAPH_PERSIST_FAILED');
  }

  async function open() {
    if (opened) return snapshot();
    await store.open();
    const entries = await store.readAll();
    for (const entry of entries) {
      if (entry.key !== STORE_KEY || !record(entry.value)) continue;
      const value = entry.value.value;
      if (entry.value.kind === 'node' && record(value)) nodes.set(value.id, Object.freeze(value));
      if (entry.value.kind === 'relation' && record(value)) relations.set(value.id, Object.freeze(value));
    }
    opened = true;
    return snapshot();
  }

  async function upsertNode(input) {
    if (!opened) await open();
    if (!record(input) || !TYPES.has(input.type) || typeof input.id !== 'string' || !SAFE_ID.test(input.id) ||
        typeof input.sourceRef !== 'string' || !SAFE_ID.test(input.sourceRef) ||
        typeof input.evidenceRef !== 'string' || !SAFE_ID.test(input.evidenceRef) ||
        !CONFIDENCE.has(input.confidence)) throw new TypeError('JACKBOT_GRAPH_NODE_INVALID');
    const node = Object.freeze({
      type: input.type,
      id: input.id,
      sourceRef: input.sourceRef,
      evidenceRef: input.evidenceRef,
      confidence: input.confidence,
      properties: Object.freeze(safeProperties(input.properties ?? {})),
      observedAt: new Date(Date.parse(now())).toISOString(),
    });
    const previous = nodes.get(node.id);
    if (previous) {
      if (previous.type !== node.type || previous.sourceRef !== node.sourceRef) throw new Error('JACKBOT_GRAPH_NODE_ID_COLLISION');
      return Object.freeze({ status: 'OK', duplicate: true, node: previous });
    }
    await persist('node', node);
    nodes.set(node.id, node);
    return Object.freeze({ status: 'OK', duplicate: false, node });
  }

  async function addRelation(input) {
    if (!opened) await open();
    if (!record(input) || !RELATIONS.has(input.type) ||
        typeof input.from !== 'string' || typeof input.to !== 'string' ||
        !nodes.has(input.from) || !nodes.has(input.to) ||
        typeof input.sourceRef !== 'string' || !SAFE_ID.test(input.sourceRef) ||
        typeof input.evidenceRef !== 'string' || !SAFE_ID.test(input.evidenceRef) ||
        !CONFIDENCE.has(input.confidence)) throw new TypeError('JACKBOT_GRAPH_RELATION_INVALID');
    const id = 'rel:' + hash([input.type, input.from, input.to, input.sourceRef, input.evidenceRef].join('|')).slice(0, 48);
    const previous = relations.get(id);
    if (previous) return Object.freeze({ status: 'OK', duplicate: true, relation: previous });
    const relation = Object.freeze({
      id, type: input.type, from: input.from, to: input.to,
      sourceRef: input.sourceRef, evidenceRef: input.evidenceRef,
      confidence: input.confidence, observedAt: new Date(Date.parse(now())).toISOString(),
    });
    await persist('relation', relation);
    relations.set(id, relation);
    return Object.freeze({ status: 'OK', duplicate: false, relation });
  }

  async function ingestEvent(event) {
    if (!record(event) || typeof event.provider !== 'string' || typeof event.sourceId !== 'string' ||
        typeof event.evidenceRef !== 'string' || typeof event.payloadDigest !== 'string') {
      throw new TypeError('JACKBOT_GRAPH_EVENT_INVALID');
    }
    const sourceRef = event.sourceId;
    const repoId = 'repo:' + event.provider + ':' + hash(sourceRef).slice(0, 32);
    const evidenceId = 'evidence:' + hash(event.evidenceRef).slice(0, 32);
    await upsertNode({
      type: 'Repository', id: repoId, sourceRef, evidenceRef: event.evidenceRef,
      confidence: 'UNKNOWN',
      properties: { provider: event.provider, sourceId: event.sourceId },
    });
    await upsertNode({
      type: 'Evidence', id: evidenceId, sourceRef, evidenceRef: event.evidenceRef,
      confidence: 'UNKNOWN',
      properties: { eventId: event.eventId, eventType: event.eventType, payloadDigest: event.payloadDigest },
    });
    await addRelation({
      type: 'EVIDENCE_DESCRIBES_RESOURCE', from: evidenceId, to: repoId,
      sourceRef, evidenceRef: event.evidenceRef, confidence: 'UNKNOWN',
    });
    return Object.freeze({ status: 'OK', repositoryId: repoId, evidenceId });
  }

  async function addFinding(finding) {
    if (!record(finding) || typeof finding.findingId !== 'string' || !SAFE_ID.test(finding.findingId) ||
        !Array.isArray(finding.sourceEvidence)) throw new TypeError('JACKBOT_GRAPH_FINDING_INVALID');
    const sourceRef = finding.affectedRepositories?.[0] ?? finding.findingId;
    const evidenceRef = finding.sourceEvidence[0]?.evidenceRef ?? ('missing-evidence:' + hash(finding.findingId).slice(0, 24));
    await upsertNode({
      type: 'Risk', id: 'risk:' + finding.findingId, sourceRef, evidenceRef,
      confidence: finding.confidence,
      properties: { severity: finding.severity, category: finding.category, description: finding.description, verificationStatus: finding.verificationStatus },
    });
    for (const evidence of finding.sourceEvidence) {
      if (!evidence || typeof evidence.evidenceRef !== 'string' || !SAFE_ID.test(evidence.evidenceRef)) continue;
      const evidenceId = 'evidence:' + hash(evidence.evidenceRef).slice(0, 32);
      await upsertNode({
        type: 'Evidence', id: evidenceId, sourceRef: evidence.sourceId ?? sourceRef,
        evidenceRef: evidence.evidenceRef, confidence: finding.confidence,
        properties: { sourceUrl: evidence.sourceUrl ?? null },
      });
      await addRelation({
        type: 'EVIDENCE_SUPPORTS_FINDING', from: evidenceId, to: 'risk:' + finding.findingId,
        sourceRef: evidence.sourceId ?? sourceRef, evidenceRef: evidence.evidenceRef,
        confidence: finding.confidence,
      });
    }
    return Object.freeze({ status: 'OK', findingId: finding.findingId });
  }

  function snapshot() {
    return Object.freeze({
      status: opened ? 'READY' : 'CLOSED',
      nodes: Object.freeze([...nodes.values()]),
      relations: Object.freeze([...relations.values()]),
      counts: Object.freeze({ nodes: nodes.size, relations: relations.size }),
    });
  }

  function query({ type = null, sourceRef = null } = {}) {
    if (!opened) throw new Error('JACKBOT_GRAPH_NOT_OPEN');
    return Object.freeze([...nodes.values()].filter(node =>
      (type === null || node.type === type) &&
      (sourceRef === null || node.sourceRef === sourceRef)
    ));
  }

  return Object.freeze({ open, upsertNode, addRelation, ingestEvent, addFinding, snapshot, query });
}
