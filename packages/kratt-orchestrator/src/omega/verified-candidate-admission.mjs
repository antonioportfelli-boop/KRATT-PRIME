import { CIA_VERSION, digest, exact, isDigest, isId, isTime } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { assessIdeaEstimates } from './five-five-idea.mjs';
import { validateFunctionGraph } from './function-graph.mjs';

export const CANDIDATE_MANIFEST_SCHEMA = 'kratt-candidate-manifest/v1';
const manifestType = [
  'schema', 'candidateId', 'candidateVersion', 'objectiveId', 'objectiveVersion', 'estimateReceiptDigest',
  'graphDigest', 'registrySnapshotDigest', 'sourceRepositoryPins', 'buildEvidenceReferences',
  'testEvidenceReferences', 'dependencyManifestDigest', 'policyDigest', 'tenantIdentity',
  'creationTimestamp', 'expiryTimestamp',
];
const need = (condition, reason) => {
  if (!condition) throw new TypeError('CANDIDATE_MANIFEST_' + reason);
};
const version = v => Number.isSafeInteger(v) && v >= 1 && v <= 65535;
const pinFields = ['provider', 'repositoryId', 'repositoryCanonicalName', 'commitSha', 'treeHash'];
const comparePin = (a, b) => {
  const x = a.provider + ':' + a.repositoryId, y = b.provider + ':' + b.repositoryId;
  return x < y ? -1 : x > y ? 1 : 0;
};
const validRefs = a => Array.isArray(a) && a.length > 0 && a.length <= 16 &&
  a.every(isDigest) && a.length === new Set(a).size;

// This entry point only binds a nomination to a declaratively validated graph.
// It never authenticates evidence, accepts caller claims of trust, or admits.
export function validateCandidateManifest(manifestJson, { graphJson, hostRegistry, estimateJson,
  tenantIdentity, policyDigest, now } = {}) {
  need(typeof manifestJson === 'string' && manifestJson.length <= 32_768 &&
    Buffer.byteLength(manifestJson) <= 32_768, 'SIZE');
  let m;
  try {
    m = JSON.parse(manifestJson);
    need(JSON.stringify(m) === manifestJson, 'JSON');
  } catch { need(false, 'JSON'); }
  need(exact(m, manifestType) && m.schema === CANDIDATE_MANIFEST_SCHEMA &&
    isId(m.candidateId) && version(m.candidateVersion) && isId(m.objectiveId) && version(m.objectiveVersion) &&
    [m.estimateReceiptDigest, m.graphDigest, m.registrySnapshotDigest, m.dependencyManifestDigest,
      m.policyDigest].every(isDigest) && isId(m.tenantIdentity) &&
    validRefs(m.buildEvidenceReferences) && validRefs(m.testEvidenceReferences), 'FIELDS');
  need(isId(tenantIdentity) && isDigest(policyDigest) &&
    tenantIdentity === m.tenantIdentity && policyDigest === m.policyDigest, 'HOST_CONTEXT');
  need([now, m.creationTimestamp, m.expiryTimestamp].every(isTime) &&
    m.creationTimestamp <= now && now < m.expiryTimestamp, 'TIME_WINDOW');
  const estimate = assessIdeaEstimates(estimateJson);
  need(estimate.suggestion === m.candidateId && estimate.objective.id === m.objectiveId &&
    estimate.objective.version === m.objectiveVersion && estimate.receiptDigest === m.estimateReceiptDigest, 'NOMINATION');
  const graph = validateFunctionGraph(graphJson, hostRegistry);
  need(graph.graphDigest === m.graphDigest && graph.registrySnapshotDigest === m.registrySnapshotDigest, 'GRAPH');
  need(Array.isArray(m.sourceRepositoryPins) && m.sourceRepositoryPins.length === graph.sourcePins.length &&
    m.sourceRepositoryPins.every(p => exact(p, pinFields) &&
      pinFields.every(k => typeof p[k] === 'string' && p[k].length <= 240)), 'SOURCE_PINS');
  const pins = [...m.sourceRepositoryPins].sort(comparePin);
  need(pins.every((p, i) => pinFields.every(k => graph.sourcePins[i][k] === p[k])), 'SOURCE_PINS');
  const candidateManifestDigest = digest('candidate-manifest-v1', {
    ...m, sourceRepositoryPins: pins, buildEvidenceReferences: [...m.buildEvidenceReferences].sort(),
    testEvidenceReferences: [...m.testEvidenceReferences].sort(),
  });
  const body = {
    schema: 'kratt-candidate-manifest-validation/v1', candidateManifestDigest,
    graphReceiptDigest: graph.receiptDigest, state: 'GRAPH_VALIDATED', evidenceVerification: 'NOT_VERIFIED',
    canonicalizationScheme: CIA_VERSION, canonicalizationVersion: 1, digestAlgorithm: 'sha256',
    domainSeparator: 'candidate-manifest-validation-v1', authority: 'NONE',
    productionAdmission: 'DENY', dispatchAllowed: false,
  };
  return { ...body, receiptDigest: digest(body.domainSeparator, body) };
}
