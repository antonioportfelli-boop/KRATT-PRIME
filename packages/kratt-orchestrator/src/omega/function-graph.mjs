import { CIA_VERSION, digest, exact, isDigest, isId, isSha } from '../../../kratt-core/src/sovereign-cia-trust.mjs';

export const FUNCTION_GRAPH_SCHEMA = 'kratt-function-graph/v1';
export const FUNCTION_REGISTRY_SCHEMA = 'kratt-function-registry/v1';
export const FUNCTION_GRAPH_LIMITS = Object.freeze({
  maxNodes: 64, maxEdges: 128, maxPortsPerNode: 16, maxSerializedBytes: 65_536,
});
const L = FUNCTION_GRAPH_LIMITS;
const registryEntries = new WeakMap();
const resourceKeys = ['workUnits', 'memoryMiB'];
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const byId = (a, b) => compare(a.id, b.id);
const fail = (reason) => { throw new TypeError('FUNCTION_GRAPH_' + reason); };
const need = (ok, reason) => { if (!ok) fail(reason); };
const version = (v) => Number.isSafeInteger(v) && v > 0 && v <= 65535;
const array = (v, max, min = 0) => Array.isArray(v) && v.length >= min && v.length <= max;
const portFields = ['id', 'type', 'semanticType', 'contractVersion', 'unit'];

function parse(text) {
  need(typeof text === 'string' && text.length <= L.maxSerializedBytes &&
    Buffer.byteLength(text) <= L.maxSerializedBytes, 'SIZE');
  let value;
  try { value = JSON.parse(text); } catch { fail('JSON'); }
  // Preserve received key order for the lexical check. Round-tripping detects
  // duplicate keys (including aliases written as escapes); only whitespace
  // outside strings may differ here. Semantic sorting happens separately.
  const compact = text.replace(/"(?:[^"\\]|\\[\s\S])*"|[ \t\r\n]+/g,
    token => token[0] === '"' ? token : '');
  let roundTrip;
  try { roundTrip = JSON.stringify(value); } catch { fail('JSON_DEPTH'); }
  need(roundTrip === compact, 'NONCANONICAL_TOKENS');
  return value;
}

function mapUnique(items, key, reason) {
  const result = new Map();
  for (const item of items) {
    const k = key(item);
    need(!result.has(k), reason);
    result.set(k, item);
  }
  return result;
}

function ids(values, max, reason) {
  need(array(values, max) && values.every(isId) && new Set(values).size === values.length, reason);
  return [...values].sort(compare);
}

function refs(values) {
  need(array(values, 16) && values.every(isDigest) && new Set(values).size === values.length, 'REFERENCES');
  return [...values].sort(compare);
}

function resources(r) {
  need(exact(r, resourceKeys) && resourceKeys.every(k =>
    Number.isSafeInteger(r[k]) && r[k] >= 0 && r[k] <= 1_000_000_000), 'RESOURCES');
  return r;
}

function ports(list) {
  need(array(list, L.maxPortsPerNode), 'PORT_LIMIT');
  for (const p of list) need(exact(p, portFields) &&
    [p.id, p.type, p.semanticType, p.unit].every(isId) && version(p.contractVersion), 'PORT');
  mapUnique(list, p => p.id, 'DUPLICATE_PORT');
  return [...list].sort(byId);
}

function match(source, target) {
  need(source.type === target.type, 'TYPE_MISMATCH');
  need(source.semanticType === target.semanticType, 'SEMANTIC_MISMATCH');
  need(source.unit === target.unit, 'UNIT_MISMATCH');
  need(source.contractVersion === target.contractVersion, 'VERSION_MISMATCH');
}

// Host-only input. This is an immutable descriptor snapshot, not independent
// evidence of a checkout, module digest, or verifier receipt. The graph input
// can never create, replace, or resolve an executable from an entry.
export function createFunctionRegistrySnapshot(hostJson) {
  const raw = parse(hostJson);
  need(exact(raw, ['schema', 'entries']) && raw.schema === FUNCTION_REGISTRY_SCHEMA &&
    array(raw.entries, L.maxNodes, 1), 'REGISTRY');
  const keys = ['functionId', 'functionVersion', 'provider', 'repositoryId', 'repositoryCanonicalName',
    'commitSha', 'treeHash', 'moduleRelativePath', 'exportName', 'moduleSourceDigest',
    'verificationRequirements', 'inputPorts', 'outputPorts', 'resourceRequirements'];
  const entries = raw.entries.map(e => {
    need(exact(e, keys) && isId(e.functionId) && version(e.functionVersion) &&
      ['github', 'gitlab'].includes(e.provider) && typeof e.repositoryId === 'string' && /^[1-9][0-9]{0,23}$/.test(e.repositoryId) &&
      typeof e.repositoryCanonicalName === 'string' && e.repositoryCanonicalName.length <= 240 &&
      /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(e.repositoryCanonicalName) &&
      e.repositoryCanonicalName.split('/').every(x => x !== '.' && x !== '..') &&
      isSha(e.commitSha) && isSha(e.treeHash) && isDigest(e.moduleSourceDigest) &&
      typeof e.moduleRelativePath === 'string' && e.moduleRelativePath.length <= 240 &&
      e.moduleRelativePath.split('/').every(s => /^[A-Za-z0-9_.-]+$/.test(s) && s !== '.' && s !== '..') &&
      typeof e.exportName === 'string' && /^[A-Za-z_$][A-Za-z0-9_$]{0,127}$/.test(e.exportName), 'REGISTRY_ENTRY');
    const inputPorts = ports(e.inputPorts), outputPorts = ports(e.outputPorts);
    need(inputPorts.length + outputPorts.length <= L.maxPortsPerNode, "PORT_LIMIT");
    const entry = { ...e, inputPorts, outputPorts, inputSchemaDigest: digest('function-input-contract-v1', inputPorts),
      outputSchemaDigest: digest('function-output-contract-v1', outputPorts),
      resourceRequirements: resources(e.resourceRequirements),
      verificationRequirements: ids(e.verificationRequirements, 16, 'VERIFICATION_REQUIREMENTS') };
    return { ...entry, contractDigest: digest('function-contract-v1', {
      inputPorts, outputPorts, resourceRequirements: entry.resourceRequirements,
    }), entryDigest: digest('function-registry-entry-v1', entry) };
  }).sort((a, b) => compare(a.functionId, b.functionId) || a.functionVersion - b.functionVersion);
  const key = (id, v) => JSON.stringify([id, v]);
  const indexed = mapUnique(entries, e => key(e.functionId, e.functionVersion), 'DUPLICATE_FUNCTION');
  const snapshotDigest = digest('function-registry-snapshot-v1', {
    schema: raw.schema, entryDigests: entries.map(e => e.entryDigest),
  });
  const registry = Object.freeze({
    schema: raw.schema, snapshotDigest, entryCount: entries.length, sourceVerification: 'NOT_VERIFIED',
    descriptors: Object.freeze(entries.map(e => Object.freeze({ functionId: e.functionId,
      functionVersion: e.functionVersion, contractDigest: e.contractDigest, entryDigest: e.entryDigest }))),
  });
  registryEntries.set(registry, (id, v) => indexed.get(key(id, v)));
  return registry;
}

// Narrow host-side projection. No executable module is resolved or loaded.
export function describeFunctionSource(hostRegistry, functionId, functionVersion) {
  const entry = registryEntries.get(hostRegistry)?.(functionId,functionVersion);
  if (!entry) return null;
  const {provider,repositoryId,repositoryCanonicalName,commitSha,treeHash,moduleRelativePath,
    exportName,moduleSourceDigest,contractDigest,entryDigest} = entry;
  return Object.freeze({provider,repositoryId,repositoryCanonicalName,commitSha,treeHash,moduleRelativePath,
    exportName,moduleSourceDigest,contractDigest,entryDigest,
    verificationRequirements:Object.freeze([...entry.verificationRequirements])});
}

export function validateFunctionGraph(graphJson, hostRegistry) {
  const resolve = registryEntries.get(hostRegistry);
  need(resolve, 'HOST_REGISTRY_REQUIRED');
  const g = parse(graphJson);
  need(exact(g, ['schema', 'graphVersion', 'registrySnapshotDigest', 'declaredInputs', 'requiredRoots',
    'requiredOutputs', 'optionalNodes', 'nodes', 'edges', 'resourceBudget', 'provenanceReferences']) &&
    g.schema === FUNCTION_GRAPH_SCHEMA && g.graphVersion === 1, 'SCHEMA');
  need(g.registrySnapshotDigest === hostRegistry.snapshotDigest, 'REGISTRY_SNAPSHOT_MISMATCH');
  need(array(g.nodes, L.maxNodes, 1), 'NODE_LIMIT');
  need(array(g.edges, L.maxEdges), 'EDGE_LIMIT');
  const inputPorts = ports(g.declaredInputs);
  const graphInputs = mapUnique(inputPorts, p => p.id, 'DUPLICATE_INPUT');
  const roots = ids(g.requiredRoots, L.maxNodes, 'ROOTS');
  const optional = ids(g.optionalNodes, L.maxNodes, 'OPTIONAL_NODES');
  const budget = resources(g.resourceBudget);
  const provenanceReferences = refs(g.provenanceReferences);
  const total = {workUnits: 0, memoryMiB: 0};
  const nodes = g.nodes.map(n => {
    need(exact(n, ['id', 'functionId', 'functionVersion', 'contractDigest', 'registryEntryDigest',
      'inputPorts', 'outputPorts', 'resourceRequirements', 'evidenceReferences']) &&
      isId(n.id) && isId(n.functionId) && version(n.functionVersion), 'NODE');
    const e = resolve(n.functionId, n.functionVersion);
    need(e, 'UNKNOWN_FUNCTION');
    need(n.registryEntryDigest === e.entryDigest && n.contractDigest === e.contractDigest, 'ENTRY_BINDING');
    const node = { ...n, inputPorts: ports(n.inputPorts), outputPorts: ports(n.outputPorts),
      resourceRequirements: resources(n.resourceRequirements), evidenceReferences: refs(n.evidenceReferences) };
    const {inputPorts, outputPorts, resourceRequirements} = node;
    need(inputPorts.length + outputPorts.length <= L.maxPortsPerNode, "PORT_LIMIT");
    need(digest('function-contract-v1', {inputPorts, outputPorts, resourceRequirements}) === e.contractDigest, 'CONTRACT_BINDING');
    for (const k of resourceKeys) total[k] += resourceRequirements[k];
    return node;
  }).sort(byId);
  const all = mapUnique(nodes, n => n.id, 'DUPLICATE_NODE');
  const rootSet = new Set(roots), optionalSet = new Set(optional);
  need(resourceKeys.every(k => total[k] <= budget[k]), 'BUDGET');
  need(optional.every(id => all.has(id)), 'OPTIONAL_NODES');
  need(roots.every(id => all.get(id)?.inputPorts.length === 0 && !optionalSet.has(id)), 'ROOTS');
  const before = new Map(nodes.map(n => [n.id, new Set()]));
  const after = new Map(nodes.map(n => [n.id, new Set()]));
  const writers = new Map(nodes.map(n => [n.id, new Set()]));
  const edges = g.edges.map(edge => {
    need(exact(edge, ['id', 'sourceNode', 'sourceOutput', 'destinationNode', 'destinationInput',
      'semanticType', 'contractVersion', 'unit']) && isId(edge.id) &&
      (edge.sourceNode === null || isId(edge.sourceNode)), 'EDGE');
    const sourceNode = edge.sourceNode !== null ? all.get(edge.sourceNode) : null;
    const destination = all.get(edge.destinationNode);
    need(destination && (edge.sourceNode === null || sourceNode), 'MISSING_NODE');
    const source = sourceNode ? sourceNode.outputPorts.find(p => p.id === edge.sourceOutput) :
      graphInputs.get(edge.sourceOutput);
    const target = destination.inputPorts.find(p => p.id === edge.destinationInput);
    need(source, 'MISSING_SOURCE_PORT');
    need(target, 'MISSING_DESTINATION_PORT');
    match(source, target);
    match(source, { ...edge, type: source.type });
    const bound = writers.get(destination.id);
    need(!bound.has(target.id), 'DUPLICATE_INPUT_BINDING');
    bound.add(target.id);
    if (sourceNode) {
      before.get(destination.id).add(sourceNode.id);
      after.get(sourceNode.id).add(destination.id);
    }
    return edge;
  }).sort(byId);
  mapUnique(edges, e => e.id, 'DUPLICATE_EDGE');
  need(nodes.every(n => writers.get(n.id).size === n.inputPorts.length), 'UNBOUND_INPUT');
  const counts = new Map(nodes.map(n => [n.id, before.get(n.id).size]));
  const ready = nodes.filter(n => counts.get(n.id) === 0).map(n => n.id);
  const topologicalOrder = [], forward = new Set();
  while (ready.length > 0) {
    const id = ready.shift();
    topologicalOrder.push(id);
    const predecessors = before.get(id);
    // All required inputs must have producers reachable from declared inputs
    // or explicit roots. No implicit zero-input sources.
    if (rootSet.has(id) || (all.get(id).inputPorts.length > 0 &&
      [...predecessors].every(p => forward.has(p)))) forward.add(id);
    for (const next of after.get(id)) {
      counts.set(next, counts.get(next) - 1);
      if (counts.get(next) === 0) ready.push(next);
    }
    ready.sort(compare);
  }
  need(topologicalOrder.length === nodes.length, 'CYCLE');

  need(array(g.requiredOutputs, L.maxPortsPerNode, 1), 'OUTPUT_LIMIT');
  const outputs = g.requiredOutputs.map(o => {
    need(exact(o, [...portFields, 'sourceNode', 'sourceOutput']) && isId(o.id) &&
      isId(o.sourceNode) && isId(o.sourceOutput), 'OUTPUT');
    const producer = all.get(o.sourceNode)?.outputPorts.find(p => p.id === o.sourceOutput);
    need(producer && forward.has(o.sourceNode), 'OUTPUT_UNREACHABLE');
    match(producer, o);
    return o;
  }).sort(byId);
  mapUnique(outputs, o => o.id, 'DUPLICATE_OUTPUT');
  const contributing = new Set(outputs.map(o => o.sourceNode));
  for (const id of [...topologicalOrder].reverse()) {
    if (contributing.has(id)) for (const p of before.get(id)) contributing.add(p);
  }
  for (const n of nodes) {
    if (!optionalSet.has(n.id)) {
      need(forward.has(n.id), 'REQUIRED_UNREACHABLE');
      need(contributing.has(n.id), 'DEAD_REQUIRED_BRANCH');
    }
  }
  const graphDigest = digest('function-graph-v1', { ...g,
    nodes, edges, declaredInputs: inputPorts, requiredRoots: roots, optionalNodes: optional,
    requiredOutputs: outputs, provenanceReferences,
  });
  const sourcePins = new Map();
  for (const node of nodes) {
    const {provider, repositoryId, repositoryCanonicalName, commitSha, treeHash} =
      resolve(node.functionId, node.functionVersion);
    const pin = {provider, repositoryId, repositoryCanonicalName, commitSha, treeHash};
    const sourceKey = provider + ':' + repositoryId;
    const current = sourcePins.get(sourceKey);
    need(!current || current.repositoryCanonicalName === repositoryCanonicalName &&
      current.commitSha === commitSha && current.treeHash === treeHash, 'CONFLICTING_SOURCE_PIN');
    sourcePins.set(sourceKey, pin);
  }
  const receipt = {
    schema: 'kratt-function-graph-validation/v1', graphDigest, registrySnapshotDigest: hostRegistry.snapshotDigest,
    canonicalizationScheme: CIA_VERSION, canonicalizationVersion: 1, digestAlgorithm: 'sha256',
    domainSeparator: 'function-graph-validation-v1', validatedNodes: nodes.length, validatedEdges: edges.length,
    topologicalOrder, reachabilityAssessment: { reachable: [...forward].sort(compare),
      contributing: [...contributing].sort(compare), optionalDisconnected: optional.filter(id => !forward.has(id)) },
    compatibilityResults: { checkedEdges: edges.length, checkedOutputs: outputs.length },
    sourcePins: [...sourcePins.keys()].sort(compare).map(key => sourcePins.get(key)),
    blockers: [], resourceAssessment: { total, budget }, provenanceReferences,
    sourceVerification: 'NOT_VERIFIED', authority: 'NONE', productionAdmission: 'DENY', dispatchAllowed: false,
  };
  return { ...receipt, receiptDigest: digest(receipt.domainSeparator, receipt) };
}
