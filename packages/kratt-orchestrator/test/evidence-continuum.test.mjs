import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile,writeFile,mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { safeCopy,checkDigest,seal } from '../src/continuum/contracts.mjs';
import { createBudgetedGateway } from '../src/continuum/gateway.mjs';
import { loadPinnedTree } from '../src/continuum/tree.mjs';
import { collectMergeReceipt } from '../src/continuum/merge.mjs';
import { reconstructInventory } from '../src/continuum/refresh.mjs';
import { computeInventoryDelta } from '../src/continuum/delta.mjs';
import { planRevalidation } from '../src/continuum/revalidation.mjs';
import { buildBundle,validateBundle } from '../src/continuum/bundle.mjs';
import { createContinuumArchive } from '../src/continuum/archive.mjs';
import { replayJournal,BUNDLE_KEY,bundleId } from '../src/continuum/replay.mjs';
import { queryArchive,getArchivedBundle } from '../src/continuum/query.mjs';
import { pendingFabricEvents,acknowledgeLocalDelivery } from '../src/continuum/outbox.mjs';
import { auditContinuumArchive } from '../src/continuum/audit.mjs';
import { continuumDiagnostics } from '../src/continuum/diagnostics.mjs';
import { runContinuum } from '../src/continuum/runtime.mjs';
import { runSourceEvidenceConvergence } from '../src/source-evidence-convergence.mjs';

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



const now=()=> '2026-12-09T16:25:00.000Z';
const plan=JSON.parse(await readFile(new URL('../../../reports/continuum-refresh-plan-2026-12-09.json',import.meta.url),'utf8'));
function freshFixture(){
  const f=fixture(),p=structuredClone(plan);
  const personal=f.inventory.repositories.find(r=>r.id==='kratt-prime-personal');
  const tree=f.responses.get(f.treePath);
  // A synthetic new snapshot: add one root file, modify one existing blob.
  tree.tree.push({path:'continuum-fixture.mjs',sha:hash(9001),mode:'100644',type:'blob'});
  const target=tree.tree.find(e=>e.type==='blob'&&e.path==='packages/kratt-core/src/prime-store.mjs');
  assert.ok(target);target.sha=hash(9002);
  f.responses.set(f.prefix+'/git/commits/'+p.personal,{sha:p.personal,tree:{sha:tree.sha}});
  const putRun=(id,head,event,name)=>f.responses.set(f.prefix+'/actions/runs/'+id,{
    id,head_sha:head,event,name,repository:{full_name:personal.full_name},status:'completed',conclusion:'success'});
  for(const pr of p.merges){
    f.responses.set(f.prefix+'/pulls/'+pr.number,{
      number:pr.number,state:'closed',merged:true,draft:false,
      head:{sha:pr.head,ref:'test/pr-'+pr.number,repo:{full_name:personal.full_name}},
      base:{ref:'main',repo:{full_name:personal.full_name}},merge_commit_sha:pr.merge,merged_at:now()});
    for(const [key,name] of Object.entries(workflows))putRun(pr.runs[key],pr.head,'pull_request',name);
  }
  putRun(p.mainRunId,p.personal,'push','CI');
  return {...f,plan:p};
}
async function refresh(f=freshFixture()){
  return reconstructInventory({baseline:original,plan:f.plan,read:f.get,observedAt:now()});
}
async function bundle(){
  const f=freshFixture(),inventory=await refresh(f);
  const result=await runSourceEvidenceConvergence({inventory,get:f.get,now});
  return buildBundle(inventory,result);
}
async function temp(t){
  const dir=await mkdtemp(join(tmpdir(),'kratt-continuum-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'archive.jsonl');
  return {path,archive:createContinuumArchive({path})};
}

test('WP07 rejects getters, cycles, sparse arrays and oversized payloads',()=>{
  let called=false;const bad={};Object.defineProperty(bad,'a',{enumerable:true,get(){called=true;return 1;}});
  assert.throws(()=>safeCopy(bad),/DATA_ACCESSOR/);assert.equal(called,false);
  const cyclic={};cyclic.self=cyclic;assert.throws(()=>safeCopy(cyclic),/DATA_SHAPE/);
  assert.throws(()=>safeCopy([,1]),/DATA_OBJECT/);
  assert.throws(()=>safeCopy({a:'long'},{maxBytes:4}),/DATA_BYTES/);
});
test('WP08 bounds requests and returns isolated responses',async()=>{
  const object={a:[1]};const gateway=createBudgetedGateway({get:async()=>object,maxCalls:1});
  const data=await gateway.read('/fixture');data.a.push(2);
  assert.deepEqual(object,{a:[1]});
  await assert.rejects(gateway.read('/fixture'),/GATEWAY_BUDGET/);
  assert.equal(gateway.stats().calls,1);
});
test('WP08 denies concurrent requests beyond limit',async()=>{
  let release;const gateway=createBudgetedGateway({get:()=>new Promise(r=>{release=r;}),maxParallel:1});
  const first=gateway.read('/first');
  await assert.rejects(gateway.read('/second'),/GATEWAY_CONCURRENCY/);release({});await first;
});
test('WP09 denies truncated tree and invalid entry mode',async()=>{
  for(const mutate of [t=>{t.truncated=true;},t=>{t.tree[0].mode='160000';}]){
    const f=freshFixture();mutate(f.responses.get(f.treePath));
    await assert.rejects(loadPinnedTree(f.get,{repository:original.repositories[0].full_name,revision:plan.personal}),/TREE_/);
  }
});
test('WP10 refuses a wrong CI event despite success',async()=>{
  const f=freshFixture();f.responses.get(f.prefix+'/actions/runs/'+plan.merges[2].runs.ci).event='push';
  await assert.rejects(collectMergeReceipt(f.get,plan.merges[2]),/RUN_PIN_MISMATCH/);
});
test('WP11 reconstructs updated inventory and preserves historical baseline',async()=>{
  const next=await refresh();
  assert.equal(next.repository_comparison.totals.personal_files,original.repository_comparison.totals.personal_files+1);
  assert.equal(next.repositories[0].observed_head,plan.personal);
  assert.deepEqual(next.refresh_scope.refreshed_merge_prs,[110,111,112,114]);
  assert.equal(next.refresh_scope.current_tip_verified,false);
  assert.notEqual(original.repositories[0].observed_head,plan.personal);
  assert.equal(next.policy.permanent_canonical_repository,null);
});
test('WP12 delta separates added modified removed and unchanged',async()=>{
  const next=await refresh(),delta=computeInventoryDelta(original,next);
  assert.equal(delta.counts.added,1);assert.equal(delta.counts.modified,1);
  assert.equal(delta.counts.removed,0);assert.equal(delta.counts.unchanged,724);
  const reverse=computeInventoryDelta(next,original);
  assert.equal(reverse.counts.removed,1);assert.equal(reverse.counts.added,0);
  assert.equal(checkDigest(delta),true);
});
test('WP13 prioritizes authority/store review and never authorizes execution',async()=>{
  const d=computeInventoryDelta(original,await refresh()),p=planRevalidation(d);
  assert.equal(p.jobs[0].gate,'AUTHORITY_AND_DURABILITY');assert.equal(p.execution_authorized,false);
  assert.equal(checkDigest(p),true);
  d.counts.added++;assert.throws(()=>planRevalidation(d),/PLAN_DELTA_INVALID/);
});
test('WP14 detects modified receipt even if outer bundle is rehashed',async()=>{
  const b=await bundle();assert.equal(validateBundle(b).contentDigest,b.contentDigest);
  const bad=structuredClone(b);delete bad.contentDigest;bad.receipt.verified_runs=0;
  assert.throws(()=>validateBundle(seal(bad)),/BUNDLE_PROJECTION_MISMATCH/);
});
test('WP15 durable append is replayable and duplicate safe',async t=>{
  const {path,archive}=await temp(t),b=await bundle();
  assert.equal((await archive.append(b)).duplicate,false);
  assert.equal((await archive.append(b)).duplicate,true);
  const restarted=createContinuumArchive({path});
  const r=await restarted.read();assert.equal(r.state.bundles.size,1);
  assert.equal(r.state.bundles.get(b.contentDigest).bundle.contentDigest,b.contentDigest);
});
test('WP16 replay rejects sequence gaps and unknown records',async()=>{
  const b=await bundle();
  assert.throws(()=>replayJournal([{sequence:2,key:BUNDLE_KEY,id:bundleId(b),value:b}]),/ARCHIVE_SEQUENCE/);
  assert.throws(()=>replayJournal([{sequence:1,key:'foreign',id:'x',value:{}}]),/ARCHIVE_UNKNOWN_RECORD/);
});
test('WP17 query exposes bounded metadata and exact digest lookup',async t=>{
  const {archive}=await temp(t),b=await bundle();await archive.append(b);
  const page=await queryArchive(archive,{limit:1});
  assert.equal(page.items.length,1);assert.equal(page.items[0].digest,b.contentDigest);
  assert.equal(page.next,null);assert.equal((await getArchivedBundle(archive,b.contentDigest)).contentDigest,b.contentDigest);
  await assert.rejects(queryArchive(archive,{limit:101}),/QUERY_RANGE/);
});
test('WP18 pending survives restart; local acknowledgement is bound and idempotent',async t=>{
  const {path,archive}=await temp(t),b=await bundle();await archive.append(b);
  const restarted=createContinuumArchive({path});
  const pending=await pendingFabricEvents(restarted);assert.equal(pending.pending,1);
  const args={bundleDigest:b.contentDigest,eventId:b.fabricEvent.event_id,receiptDigest:b.receipt.contentDigest,now:now()};
  await assert.rejects(acknowledgeLocalDelivery(restarted,{...args,eventId:'wrong'}),/OUTBOX_ACK_BINDING/);
  const ack=await acknowledgeLocalDelivery(restarted,args);
  assert.equal(ack.ack.scope,'LOCAL_ACK_NOT_REMOTE_DELIVERY');
  assert.equal((await acknowledgeLocalDelivery(restarted,args)).duplicate,true);
  assert.equal((await pendingFabricEvents(createContinuumArchive({path}))).pending,0);
});
test('WP19 detects tampered on-disk journal',async t=>{
  const {path,archive}=await temp(t),b=await bundle();await archive.append(b);
  const raw=await readFile(path,'utf8');await writeFile(path,raw.replace('continuum.bundle.v1','continuum.bundle.v2'));
  const audit=await auditContinuumArchive(createContinuumArchive({path}));
  assert.equal(audit.verdict,'DENY');assert.equal(audit.source_reverified,false);
});
test('WP20 diagnostics are digest-bound and explicitly non-authoritative',()=>{
  const d=continuumDiagnostics({verdict:'DENY',reason:'FIXTURE'});
  assert.equal(d.execution_authorized,false);assert.equal(d.external_authority_connected,false);assert.equal(checkDigest(d),true);
});
test('WP21 end-to-end refresh, verification, fsync journal, restart and outbox',async t=>{
  const {path,archive}=await temp(t),f=freshFixture();
  const r=await runContinuum({baseline:original,plan:f.plan,get:f.get,archive,now});
  assert.equal(r.verdict,'LOCAL_SNAPSHOT_ARCHIVED',JSON.stringify(r.diagnostics));
  assert.equal(r.delta.counts.modified,1);assert.equal(r.outbox.pending,1);
  assert.equal(r.execution_authorized,false);assert.equal(r.audit.bundles,1);
  const audit=await auditContinuumArchive(createContinuumArchive({path}));
  assert.equal(audit.verdict,'LOCAL_JOURNAL_INTEGRITY_VERIFIED');
  assert.equal(audit.source_reverified,false);assert.equal(audit.remote_delivery_verified,false);
});
test('WP21 failed source evidence produces no journal write',async t=>{
  const {archive}=await temp(t),f=freshFixture();
  const r=await runContinuum({baseline:original,plan:f.plan,get:f.get,archive,now,maxCalls:1});
  assert.equal(r.verdict,'DENY');assert.equal((await auditContinuumArchive(archive)).bundles,0);
});
