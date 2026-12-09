import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildSourceEvidenceGraph, sourceNodeId } from '../src/source-evidence-graph.mjs';
import { validateSourceGraph, sourceImpact } from '../src/source-evidence-impact.mjs';
import { admitSourceEvidence } from '../src/source-evidence-admission.mjs';
import { projectSourceEvidence } from '../src/source-evidence-fabric.mjs';
import { runSourceEvidenceConvergence } from '../src/source-evidence-convergence.mjs';
import { computeEvidenceCardDigest, verifyEvidenceCardDigest } from '../../kratt-core/src/evidence-integrity.mjs';
import { validateFabricEvent } from '../../kratt-core/src/fabric-event.mjs';
import { validateEvidenceEvent } from '../../kratt-core/src/evidence-ledger.mjs';

const original = JSON.parse(await readFile(new URL('../../../reports/source-of-truth-inventory.json', import.meta.url), 'utf8'));
const hash = n => n.toString(16).padStart(40, '0');
const workflows = { ci: 'CI', kratt_prime_ci: 'KRATT PRIME CI', hardening: 'KRATT hardening checks', governed_inference_durability: 'Governed inference durability' };

function fixture() {
  const inventory = structuredClone(original);
  const responses = new Map();
  const c = inventory.repository_comparison;
  for (const [i, repo] of inventory.repositories.entries()) {
    const personal = repo.id === 'kratt-prime-personal';
    const tree = hash(i + 1);
    const entries = [
      ...c.common_files.map(f => ({ path: f.path, sha: personal ? f.personal_blob_sha : f.organization_blob_sha })),
      ...(personal ? c.personal_only_files : c.organization_only_files),
    ].map(f => ({ ...f, sha: f.sha ?? f.blob_sha, mode: '100644', type: 'blob' }));
    const dirs = new Set(entries.flatMap(f => {
      const parts = f.path.split('/');
      return parts.slice(0, -1).map((_, j) => parts.slice(0, j + 1).join('/'));
    }));
    entries.push(...[...dirs].map((path, j) => ({path, type: 'tree', mode: '040000', sha: hash(j + 100)})));
    // Fixture is intentionally synthetic; preserve the real registry blob partition.
    repo.tree_entries = entries.length;
    const prefix = '/repos/' + repo.full_name;
    responses.set(prefix + '/git/commits/' + repo.observed_head, { sha: repo.observed_head, tree: { sha: tree } });
    responses.set(prefix + '/git/trees/' + tree + '?recursive=1', { sha: tree, truncated: false, tree: entries });
  }
  const personal = inventory.repositories.find(r => r.id === 'kratt-prime-personal');
  const name = personal.full_name, prefix = '/repos/' + name;
  const putRun = (id, head, event, workflow) => responses.set(prefix + '/actions/runs/' + id, {
    id, head_sha: head, event, name: workflow, repository: { full_name: name }, status: 'completed', conclusion: 'success',
  });
  for (const receipt of personal.write_evidence.latest_merged_prs) {
    const record = inventory.work_items.github_pull_requests.find(r => r.number === receipt.number);
    responses.set(prefix + '/pulls/' + record.number, {
      number: record.number, state: 'closed', merged: true, draft: false,
      head: { sha: record.head, repo: {full_name: name} },
      base: { ref: 'main', repo: {full_name: name} },
      merge_commit_sha: record.merge_commit_sha, merged_at: record.merged_at,
    });
    for (const [key, workflow] of Object.entries(workflows)) putRun(record.ci[key], record.head, 'pull_request', workflow);
  }
  const main = inventory.work_items.current_personal_main;
  putRun(main.push_ci.run_id, main.sha, 'push', 'CI');
  const get = async path => {
    assert.ok(responses.has(path), 'unexpected evidence request');
    return structuredClone(responses.get(path));
  };
  return { inventory, responses, get, prefix, treePath: prefix + '/git/trees/' + hash(1) + '?recursive=1' };
}


const now=()=> '2026-12-09T03:00:00.000Z';
const testGraph=buildSourceEvidenceGraph(original);
const rehash=g=>{g.contentDigest=computeEvidenceCardDigest(g);return g;};

test('WP02 graph maps every real registered occurrence to five distinct relations',()=>{
  assert.equal(testGraph.counts.occurrences,725);
  assert.equal(testGraph.counts.unique_paths,547);
  assert.equal(testGraph.counts.relations,3625);
  assert.equal(new Set(testGraph.relations.map(e=>e.id)).size,3625);
  for(const kind of ['SNAPSHOT_CONTAINS','OCCURRENCE_HAS_PATH','OCCURRENCE_REFERENCES_BLOB','SNAPSHOT_REQUIRES_CHECK','CHECK_TARGETS_OCCURRENCE'])
    assert.equal(testGraph.relations.filter(e=>e.kind===kind).length,725);
  assert.equal(validateSourceGraph(testGraph,original).ok,true);
});
test('WP02 graph deterministic for same input',()=>{
  assert.equal(buildSourceEvidenceGraph(structuredClone(original)).contentDigest,testGraph.contentDigest);
});
test('WP02 graph rejects duplicate path and invalid totals',()=>{
  const bad=structuredClone(original);
  bad.repository_comparison.personal_only_files.push(bad.repository_comparison.personal_only_files[0]);
  assert.throws(()=>buildSourceEvidenceGraph(bad),/GRAPH_INVALID_OR_DUPLICATE_PATH/);
  const totals=structuredClone(original); totals.repository_comparison.totals.identical_blobs++;
  assert.throws(()=>buildSourceEvidenceGraph(totals),/GRAPH_TOTAL_MISMATCH/);
});
test('WP02 graph denies an accessor without invoking it',()=>{
  const bad=structuredClone(original);
  let called=false;
  Object.defineProperty(bad,'bad',{enumerable:true,get(){called=true;return 1;}});
  assert.throws(()=>buildSourceEvidenceGraph(bad));
  assert.equal(called,false);
});
test('WP03 rejects content tampering',()=>{
  const bad=structuredClone(testGraph);bad.nodes[0].sha='x';
  assert.equal(validateSourceGraph(bad,original).reason,'GRAPH_DIGEST_INVALID');
});
test('WP03 rejects rehashed missing relation',()=>{
  const bad=structuredClone(testGraph);bad.relations.pop();bad.counts.relations--;
  assert.equal(validateSourceGraph(rehash(bad),original).reason,'GRAPH_SOURCE_MISMATCH');
});
test('WP03 rejects rehashed invalid endpoint',()=>{
  const bad=structuredClone(testGraph);bad.relations[0].to='missing';
  assert.equal(validateSourceGraph(rehash(bad),original).reason,'GRAPH_EDGE_ENDPOINT');
});
test('WP03 shared path reaches both snapshots and both checks',()=>{
  const path=original.repository_comparison.common_files[0].path;
  const impact=sourceImpact(testGraph,original,{path});
  assert.equal(impact.occurrenceCount,2);assert.equal(impact.repositories.length,2);
  assert.equal(impact.checkIds.length,2);
  assert.equal(impact.target,sourceNodeId('path',path));
});
test('WP03 exclusive path reaches only its owning snapshot',()=>{
  const path=original.repository_comparison.personal_only_files[0].path;
  const impact=sourceImpact(testGraph,original,{path});
  assert.equal(impact.repositories.length,1);assert.equal(impact.occurrenceCount,1);
});
test('WP03 shared identical blob returns both occurrences and enforces traversal budget',()=>{
  const shared=original.repository_comparison.common_files.find(f=>f.state==='IDENTICAL_BLOB');
  const result=sourceImpact(testGraph,original,{blob:shared.personal_blob_sha});
  assert.equal(result.repositories.length,2);assert.ok(result.occurrenceCount>=2);
  assert.throws(()=>sourceImpact(testGraph,original,{blob:shared.personal_blob_sha,maxVisited:1}),/IMPACT_BUDGET_EXCEEDED/);
});
test('WP03 rejects unknown or ambiguous selector',()=>{
  assert.throws(()=>sourceImpact(testGraph,original,{path:'no-such-file'}),/IMPACT_TARGET_UNKNOWN/);
  assert.throws(()=>sourceImpact(testGraph,original,{path:'x',blob:'y'}),/IMPACT_ONE_SELECTOR_REQUIRED/);
});
test('WP04 gate verifies real-shaped fixtures and grants read-only evidence only',async()=>{
  const f=fixture(),graph=buildSourceEvidenceGraph(f.inventory);
  const result=await admitSourceEvidence({inventory:f.inventory,graph,get:f.get});
  assert.equal(result.admission.decision,'ALLOW_READ_ONLY_EVIDENCE');
  assert.equal(result.admission.execution_authorized,false);
  assert.equal(result.admission.release_authorized,false);
  assert.equal(result.verification.verified_run_ids.length,9);
});
test('WP04 gate denies unverified reader regardless of supplied positive receipt',async()=>{
  const result=await admitSourceEvidence({inventory:original,graph:testGraph,
    verification:{verdict:'VERIFIED_PINNED_SNAPSHOT'},get:async()=>{throw new Error('offline');}});
  assert.equal(result.admission.decision,'DENY');
});
test('WP04 gate denies invalid graph before any remote call',async()=>{
  const graph=structuredClone(testGraph);graph.relations.pop();
  let calls=0;
  const r=await admitSourceEvidence({inventory:original,graph,get:async()=>{calls++;}});
  assert.equal(r.admission.decision,'DENY');assert.equal(calls,0);
});
test('WP04 gate denies mismatched exact-head run',async()=>{
  const f=fixture();f.responses.get(f.prefix+'/actions/runs/47982804127').head_sha=hash(99);
  const result=await admitSourceEvidence({inventory:f.inventory,graph:buildSourceEvidenceGraph(f.inventory),get:f.get});
  assert.equal(result.admission.decision,'DENY');
});
test('WP05 receipt uses existing fabric and ledger contracts',async()=>{
  const f=fixture(),graph=buildSourceEvidenceGraph(f.inventory);
  const result=await admitSourceEvidence({inventory:f.inventory,graph,get:f.get});
  const projected=projectSourceEvidence({...result,graph,occurredAt:now()});
  assert.equal(verifyEvidenceCardDigest(projected.receipt).ok,true);
  assert.equal(validateFabricEvent(projected.fabricEvent).ok,true);
  assert.equal(validateEvidenceEvent(projected.evidenceEvent).ok,true);
  assert.equal(projected.fabricEvent.payload.receipt_digest,projected.receipt.contentDigest);
  assert.equal(projected.evidenceEvent.artifactDigest,projected.receipt.contentDigest);
});
test('WP05 rejects execution authority in admission projection',()=>{
  assert.throws(()=>projectSourceEvidence({graph:testGraph,occurredAt:now(),admission:{
    decision:'DENY',execution_authorized:true,release_authorized:false,canonical_promotion_authorized:false}}),/FABRIC_EVIDENCE_INVALID/);
});
test('WP06 full chain with 3625 relations and path impact',async()=>{
  const f=fixture(),result=await runSourceEvidenceConvergence({inventory:f.inventory,get:f.get,now,
    selector:{path:f.inventory.repository_comparison.common_files[0].path}});
  assert.equal(result.verdict,'ALLOW_READ_ONLY_EVIDENCE');
  assert.equal(result.diagnostics.relations,3625);
  assert.equal(result.impact.occurrenceCount,2);
  assert.equal(result.diagnostics.external_authority_connected,false);
  assert.equal(result.execution_authorized,false);
  assert.equal(result.diagnostics.delivery,'NOT_CONNECTED');
});
test('WP06 full chain returns DENY with blocked ledger evidence when reader fails',async()=>{
  const r=await runSourceEvidenceConvergence({inventory:original,get:async()=>{throw new Error('offline');},now});
  assert.equal(r.verdict,'DENY');assert.equal(r.evidenceEvent.decision,'BLOCKED');
  assert.equal(r.diagnostics.snapshot_verified,false);
});
test('WP06 invalid selector fails closed without calling reader',async()=>{
  let calls=0;
  const r=await runSourceEvidenceConvergence({inventory:original,selector:{path:'no-such-file'},
    get:async()=>{calls++;},now});
  assert.equal(r.verdict,'DENY');assert.equal(calls,0);
});

test('WP02 inventory rejects a root contentDigest accessor without invoking it',()=>{
  const bad=structuredClone(original);let called=false;
  Object.defineProperty(bad,'contentDigest',{enumerable:true,get(){called=true;return 'sha256:x';}});
  assert.throws(()=>buildSourceEvidenceGraph(bad),/INVENTORY_ROOT_DIGEST_DENIED/);
  assert.equal(called,false);
});
test('WP04 rejects graph mutation during async verification',async()=>{
  const f=fixture(),graph=buildSourceEvidenceGraph(f.inventory);
  let mutated=false;
  const get=async path=>{
    if(!mutated){mutated=true;graph.nodes.pop();}
    return f.get(path);
  };
  const result=await admitSourceEvidence({inventory:f.inventory,graph,get});
  assert.equal(result.admission.decision,'DENY');
  assert.equal(result.admission.reason,'GRAPH_CHANGED_DURING_VERIFICATION');
});
test('WP04 refuses a well-formed graph below 3000 typed relations',async()=>{
  const inventory=structuredClone(original),c=inventory.repository_comparison;
  c.common_files=c.common_files.slice(0,1);c.personal_only_files=[];c.organization_only_files=[];
  const identical=c.common_files[0].state==='IDENTICAL_BLOB'?1:0;
  Object.assign(c.totals,{personal_files:1,organization_files:1,common_relative_paths:1,identical_blobs:identical,
    diverged_blobs:1-identical,personal_only_paths:0,organization_only_paths:0});
  for(const repo of inventory.repositories)repo.file_count=1;
  let calls=0;
  const r=await admitSourceEvidence({inventory,graph:buildSourceEvidenceGraph(inventory),get:async()=>{calls++;}});
  assert.equal(r.admission.reason,'GRAPH_LINK_FLOOR');assert.equal(calls,0);
});
