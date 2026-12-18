import assert from 'node:assert/strict';
import test from 'node:test';
import { createFunctionRegistrySnapshot, validateFunctionGraph, FUNCTION_GRAPH_SCHEMA,
  FUNCTION_REGISTRY_SCHEMA, FUNCTION_GRAPH_LIMITS } from '../src/omega/function-graph.mjs';
import { digest } from '../../kratt-core/src/sovereign-cia-trust.mjs';

const sha = c => c.repeat(40);
const hash = c => 'sha256:' + c.repeat(64);
const p = (id, changes = {}) => ({id,type:'integer',semanticType:'count',
  contractVersion:1,unit:'item',...changes});
const r = {workUnits:1,memoryMiB:0};
const entry = (functionId, inputPorts, changes = {}) => ({
  functionId,functionVersion:1,provider:'github',repositoryId:'1440426380',
  repositoryCanonicalName:'antonioportfelli-boop/KRATT-PRIME',
  commitSha:sha('a'),treeHash:sha('b'),moduleRelativePath:'fixture/function.mjs',
  exportName:'operation',moduleSourceDigest:hash('c'),verificationRequirements:['source'],
  inputPorts,outputPorts:[p('out')],resourceRequirements:r,...changes,
});
const source = entry('source', []);
const stage = entry('stage', [p('in')]);
const merge = entry('merge', [p('left'),p('right')]);
const snapshot = (entries = [source, stage, merge]) =>
  createFunctionRegistrySnapshot(JSON.stringify({schema:FUNCTION_REGISTRY_SCHEMA,entries}));
function graph(registry = snapshot(), entries = [source,stage,merge]) {
  const node = (id, func) => {
    const desc = registry.descriptors.find(d => d.functionId === func.functionId);
    return {id,functionId:desc.functionId,functionVersion:desc.functionVersion,
      contractDigest:desc.contractDigest,registryEntryDigest:desc.entryDigest,
      inputPorts:func.inputPorts,outputPorts:func.outputPorts,
      resourceRequirements:func.resourceRequirements,evidenceReferences:[]};
  };
  const edge = (id, sourceNode, sourceOutput, destinationNode, destinationInput, changes={}) => ({
    id,sourceNode,sourceOutput,destinationNode,destinationInput,
    semanticType:'count',contractVersion:1,unit:'item',...changes,
  });
  const g = {schema:FUNCTION_GRAPH_SCHEMA,graphVersion:1,
    registrySnapshotDigest:registry.snapshotDigest,declaredInputs:[p('external')],
    requiredRoots:['origin'], optionalNodes:[],
    requiredOutputs:[{...p('result'),sourceNode:'join',sourceOutput:'out'}],
    nodes:[node('origin',entries[0]),node('step',entries[1]),node('join',entries[2])],
    edges:[edge('entry',null,'external','step','in'),edge('a','origin','out','join','left'),
      edge('b','step','out','join','right')],
    resourceBudget:{workUnits:3,memoryMiB:2},provenanceReferences:[hash('f')]};
  return {g, registry, node, edge};
}
const compile = ({g,registry}) => validateFunctionGraph(JSON.stringify(g),registry);
const rejects = (code, change) => {
  const fixture = graph();
  change(fixture);
  assert.throws(() => compile(fixture), {message:'FUNCTION_GRAPH_'+code});
};

test('FG graph receipt proves declarative compatibility, not source trust or execution', () => {
  const result = compile(graph());
  assert.deepEqual(result.topologicalOrder,['origin','step','join']);
  assert.deepEqual(result.reachabilityAssessment.contributing,['join','origin','step']);
  assert.deepEqual(result.resourceAssessment.total,{workUnits:3,memoryMiB:0});
  assert.equal(result.authority,'NONE');
  assert.equal(result.productionAdmission,'DENY');
  assert.equal(result.dispatchAllowed,false);
  const {receiptDigest,...body} = result;
  assert.equal(receiptDigest,digest(result.domainSeparator,body));
  assert.notEqual(receiptDigest,digest(result.domainSeparator,{...body,dispatchAllowed:true}));
});

test('FG semantically unordered lists and object keys give the same digest', () => {
  const a = graph(), b = graph(snapshot([merge,stage,source]));
  b.g.nodes.reverse();
  b.g.nodes = b.g.nodes.map(n => ({...n,inputPorts:[...n.inputPorts].reverse()}));
  b.g.edges.reverse();
  b.g = Object.fromEntries(Object.entries(b.g).reverse());
  assert.deepEqual(compile(a),compile(b));
  b.g.resourceBudget = {...b.g.resourceBudget, memoryMiB:3};
  assert.notEqual(compile(a).graphDigest,compile(b).graphDigest);
});

test('FG optional disconnected diagnostic cannot feed required work by implication', () => {
  const f = graph();
  f.g.nodes.push(f.node('diagnostic',source));
  f.g.optionalNodes.push('diagnostic');
  f.g.resourceBudget.workUnits = 4;
  assert.deepEqual(compile(f).reachabilityAssessment.optionalDisconnected,['diagnostic']);
  f.g.edges = f.g.edges.map(e=>e.id==='a'?{...e,sourceNode:'diagnostic'}:e);
  assert.throws(()=>compile(f),/OUTPUT_UNREACHABLE/);
});

test('FG cycle and depth-independent bounds', () => {
  rejects('CYCLE', ({g}) => { g.edges[0] = {...g.edges[0],sourceNode:'join',sourceOutput:'out'}; });
  rejects('NODE_LIMIT', ({g}) => { g.nodes = Array(FUNCTION_GRAPH_LIMITS.maxNodes + 1).fill(g.nodes[0]); });
  rejects('EDGE_LIMIT', ({g}) => { g.edges = Array(FUNCTION_GRAPH_LIMITS.maxEdges + 1).fill(g.edges[0]); });
  rejects('PORT_LIMIT', ({g}) => { g.declaredInputs = Array(FUNCTION_GRAPH_LIMITS.maxPortsPerNode + 1).fill(p('x')); });
  const {g,registry} = graph();
  assert.throws(()=>validateFunctionGraph(JSON.stringify(g)+' '.repeat(FUNCTION_GRAPH_LIMITS.maxSerializedBytes),registry),/SIZE/);
});

test('FG missing inputs, nodes, ports and output obligations fail closed', () => {
  rejects('MISSING_NODE', ({g}) => { g.edges[1].sourceNode='unknown'; });
  rejects('MISSING_NODE', ({g}) => { g.edges[1].destinationNode='unknown'; });
  rejects('MISSING_SOURCE_PORT', ({g}) => { g.edges[1].sourceOutput='unknown'; });
  rejects('MISSING_DESTINATION_PORT', ({g}) => { g.edges[1].destinationInput='unknown'; });
  rejects('UNBOUND_INPUT', ({g}) => { g.edges.pop(); });
  rejects('OUTPUT_UNREACHABLE', ({g}) => { g.requiredRoots=[]; });
  rejects('OUTPUT_UNREACHABLE', ({g}) => { g.requiredOutputs[0].sourceOutput='unknown'; });
  rejects('DEAD_REQUIRED_BRANCH', ({g,node}) => {
    g.nodes.push(node('unused',source)); g.requiredRoots.push('unused'); g.resourceBudget.workUnits=4;
  });
  rejects('REQUIRED_UNREACHABLE', ({g,node}) => {
    g.nodes.push(node('unused',source)); g.resourceBudget.workUnits=4;
  });
});

test('FG duplicate identifiers and multiple input writers are rejected independently', () => {
  rejects('DUPLICATE_NODE', ({g}) => { g.nodes.push(g.nodes[0]); });
  rejects('DUPLICATE_EDGE', ({g}) => { g.edges[1].id=g.edges[0].id; });
  rejects('DUPLICATE_INPUT_BINDING', ({g}) => { g.edges[1].destinationInput='right'; });
  rejects('DUPLICATE_OUTPUT', ({g}) => { g.requiredOutputs.push(g.requiredOutputs[0]); });
});

test('FG no implicit type, semantic, unit or version conversion', () => {
  for (const [k,v,error] of [['type','string','TYPE_MISMATCH'],['semanticType','sample','SEMANTIC_MISMATCH'],
    ['unit','frame','UNIT_MISMATCH'],['contractVersion',2,'VERSION_MISMATCH']]) {
    rejects(error, ({g}) => { g.declaredInputs[0][k]=v; });
  }
});

test('FG rejects resource substitution, invented sources and executable fields', () => {
  rejects('BUDGET', ({g}) => { g.resourceBudget.workUnits=2; });
  rejects('RESOURCES', ({g}) => { g.resourceBudget.workUnits=-1; });
  rejects('CONTRACT_BINDING', ({g}) => { g.nodes[0].resourceRequirements={workUnits:0,memoryMiB:0}; });
  rejects('UNKNOWN_FUNCTION', ({g}) => { g.nodes[0].functionId='outside-registry'; });
  rejects('UNKNOWN_FUNCTION', ({g}) => { g.nodes[0].functionVersion=2; });
  rejects('NODE', ({g}) => { g.nodes[0].moduleRelativePath='outside.mjs'; });
  rejects('NODE', ({g}) => { g.nodes[0].command='not-a-node-contract'; });
  rejects('SCHEMA', ({g}) => { g.schema='kratt-function-graph/v2'; });
});

test('FG lexical validation rejects duplicate keys, unsafe values and object input', () => {
  const {g,registry} = graph();
  const text=JSON.stringify(g);
  for (const v of [text.replace('"graphVersion":1','"graphVersion":1,"graphVersion":1'),
    text.replace('"graphVersion":1','"graphVersion":1e0'),
    text.replace('"workUnits":1','"workUnits":-0'),
    text.replace('"workUnits":1','"workUnits":9007199254740993')]) {
    assert.throws(()=>validateFunctionGraph(v,registry),/NONCANONICAL_TOKENS/);
  }
  assert.throws(()=>validateFunctionGraph('{',registry), /JSON/);
  assert.throws(()=>validateFunctionGraph(new Proxy({},{}),registry), /SIZE/);
  assert.deepEqual(validateFunctionGraph(JSON.stringify(g,null,2),registry),compile({g,registry}));
});

test('FG registry digest changes with all material source bindings; caller flags do not verify', () => {
  const original = graph();
  assert.equal(original.registry.sourceVerification,'NOT_VERIFIED');
  for (const change of [{commitSha:sha('d')},{treeHash:sha('e')},{moduleSourceDigest:hash('d')},
    {repositoryId:'42'},{provider:'gitlab'},{exportName:'other'},{verificationRequirements:['test']},
    {inputPorts:[p('new')]},{outputPorts:[p('out',{unit:'frame'})]}]) {
    const next = snapshot([{...source,...change},stage,merge]);
    assert.notEqual(next.snapshotDigest,original.registry.snapshotDigest);
    assert.throws(()=>compile({...original,registry:next}),/REGISTRY_SNAPSHOT_MISMATCH/);
  }
  assert.throws(()=>compile({...original,registry:{...original.registry,verified:true}}),/HOST_REGISTRY_REQUIRED/);
  assert.throws(()=>snapshot([{...source,verified:true},stage]),/REGISTRY_ENTRY/);
  assert.throws(()=>snapshot([source,source]),/DUPLICATE_FUNCTION/);
});

test('FG enforces the combined per-node port budget', () => {
  assert.throws(()=>snapshot([{...source,inputPorts:Array.from({length:16},(_,i)=>p('p'+i))}]),/PORT_LIMIT/);
  rejects('PORT_LIMIT', ({g}) => {
    g.nodes[2].outputPorts = Array.from({length:15},(_,i)=>p('port'+i));
  });
});

test('FG rejects mixed source pins for a single repository', () => {
  const entries = [source,{...stage,commitSha:sha('d')},merge];
  assert.throws(()=>compile(graph(snapshot(entries),entries)),/CONFLICTING_SOURCE_PIN/);
});
