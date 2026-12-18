import assert from 'node:assert/strict';
import test from 'node:test';
import { createFunctionRegistrySnapshot, validateFunctionGraph, FUNCTION_GRAPH_SCHEMA,
  FUNCTION_REGISTRY_SCHEMA } from '../src/omega/function-graph.mjs';
import { assessIdeaEstimates, IDEA_SCHEMA } from '../src/omega/five-five-idea.mjs';
import { CANDIDATE_MANIFEST_SCHEMA, validateCandidateManifest } from '../src/omega/verified-candidate-admission.mjs';

const h = n => 'sha256:'+n.repeat(64);
function fixture() {
  const metric = {goalAlignment:1,reliability:1,timeMs:10,complexity:1,resources:1};
  const estimateJson = JSON.stringify({schema:IDEA_SCHEMA,objective:{id:'example',version:1,
    weights:{timeMs:1,complexity:0,resources:0},minimumGoalAlignment:1,minimumReliability:1,
    maximumCosts:{timeMs:20,complexity:1,resources:1}},
    baseline:metric,candidates:[{id:'lower-latency',metrics:{...metric,timeMs:5}}]});
  const port = {id:'result',type:'int',semanticType:'count',unit:'item',contractVersion:1};
  const resourceRequirements = {workUnits:1,memoryMiB:1};
  const hostRegistry = createFunctionRegistrySnapshot(JSON.stringify({schema:FUNCTION_REGISTRY_SCHEMA,entries:[{
    functionId:'source',functionVersion:1,provider:'github',repositoryId:'1440426380',
    repositoryCanonicalName:'antonioportfelli-boop/KRATT-PRIME',commitSha:'a'.repeat(40),treeHash:'b'.repeat(40),
    moduleRelativePath:'fixture.mjs',exportName:'source',moduleSourceDigest:h('c'),verificationRequirements:['source'],
    inputPorts:[],outputPorts:[port],resourceRequirements,
  }]}));
  const d = hostRegistry.descriptors[0];
  const graphJson = JSON.stringify({schema:FUNCTION_GRAPH_SCHEMA,graphVersion:1,
    registrySnapshotDigest:hostRegistry.snapshotDigest,declaredInputs:[],requiredRoots:['start'],optionalNodes:[],
    requiredOutputs:[{...port,sourceNode:'start',sourceOutput:'result'}],
    nodes:[{id:'start',...d,registryEntryDigest:d.entryDigest,inputPorts:[],outputPorts:[port],
      resourceRequirements,evidenceReferences:[]}].map(({entryDigest,...n})=>n),
    edges:[],resourceBudget:resourceRequirements,provenanceReferences:[]});
  const g = validateFunctionGraph(graphJson,hostRegistry);
  const host = {graphJson,hostRegistry,estimateJson,tenantIdentity:'tenant-a',policyDigest:h('e'),now:1000};
  const manifest = {schema:CANDIDATE_MANIFEST_SCHEMA,candidateId:'lower-latency',candidateVersion:1,
    objectiveId:'example',objectiveVersion:1,estimateReceiptDigest:assessIdeaEstimates(estimateJson).receiptDigest,
    graphDigest:g.graphDigest,registrySnapshotDigest:g.registrySnapshotDigest,
    sourceRepositoryPins:g.sourcePins,buildEvidenceReferences:[h('3'),h('2')],testEvidenceReferences:[h('4')],
    dependencyManifestDigest:h('d'),policyDigest:host.policyDigest,tenantIdentity:host.tenantIdentity,
    creationTimestamp:999,expiryTimestamp:1001};
  return {host,manifest};
}
const run = (m,host) => validateCandidateManifest(JSON.stringify(m),host);

test('candidate nomination is structurally bound, without verification, admission or dispatch', () => {
  const {manifest:m,host} = fixture();
  const result = run(m,host);
  assert.equal(result.state,'GRAPH_VALIDATED');
  assert.equal(result.evidenceVerification,'NOT_VERIFIED');
  assert.equal(result.authority,'NONE');
  assert.equal(result.dispatchAllowed,false);
  assert.equal(result.productionAdmission,'DENY');
  assert.deepEqual(run({...m,buildEvidenceReferences:[...m.buildEvidenceReferences].reverse()},host),result);
  assert.notEqual(run({...m,buildEvidenceReferences:[h('5')]},host).candidateManifestDigest,result.candidateManifestDigest);
});

test('cohesive candidate binding rejects untrusted flags and substitutions', () => {
  const {manifest:m,host} = fixture();
  for (const [change,error] of [
    [{verified:true},/FIELDS/], [{admitted:true},/FIELDS/], [{approval:true},/FIELDS/],
    [{tenantIdentity:'tenant-b'},/HOST_CONTEXT/], [{policyDigest:h('b')},/HOST_CONTEXT/],
    [{graphDigest:h('b')},/GRAPH/], [{registrySnapshotDigest:h('b')},/GRAPH/],
    [{estimateReceiptDigest:h('b')},/NOMINATION/], [{candidateId:'other'},/NOMINATION/],
    [{buildEvidenceReferences:[]},/FIELDS/], [{testEvidenceReferences:[]},/FIELDS/],
    [{expiryTimestamp:1000},/TIME_WINDOW/],
  ]) assert.throws(()=>run({...m,...change},host),error);
  for (const change of [{provider:'gitlab'},{repositoryId:'42'},{commitSha:'3'.repeat(40)},{treeHash:'4'.repeat(40)}]) {
    assert.throws(()=>run({...m,sourceRepositoryPins:[{...m.sourceRepositoryPins[0],...change}]},host),/SOURCE_PINS/);
  }
});
