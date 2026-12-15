import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { verifySourceInventory, createGitHubEvidenceReader } from '../src/source-inventory-verifier.mjs';

const original = JSON.parse(await readFile(new URL('../../../reports/source-of-truth-inventory-restoration.json', import.meta.url), 'utf8'));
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
    responses.set(prefix, { id: repo.github_repository_id, full_name: repo.full_name, default_branch: 'main' });
    responses.set(prefix + '/git/commits/' + repo.observed_head, { sha: repo.observed_head, tree: { sha: tree } });
    responses.set(prefix + '/git/trees/' + tree + '?recursive=1', { sha: tree, truncated: false, tree: entries });
  }
  const personal = inventory.repositories.find(r => r.id === 'kratt-prime-personal');
  const name = personal.full_name, prefix = '/repos/' + name;
  const org = inventory.repositories.find(r => r.id === 'kratt-prime-organization');
  const ancestry = c.ancestry ?? {
    personal_head: personal.observed_head, organization_head: org.observed_head,
    merge_base: hash(700), personal_ahead: 17, personal_behind: 23, status: 'diverged',
  };
  c.ancestry = ancestry;
  const comparePath = '/repos/' + org.full_name + '/compare/' + org.observed_head +
    '...antonioportfelli-boop:' + personal.observed_head;
  responses.set(comparePath, {
    base_commit: { sha: ancestry.organization_head },
    merge_base_commit: { sha: ancestry.merge_base },
    status: ancestry.status, ahead_by: ancestry.personal_ahead, behind_by: ancestry.personal_behind,
  });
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
  return { inventory, responses, get, prefix, comparePath, treePath: prefix + '/git/trees/' + hash(1) + '?recursive=1' };
}

test('source verifier checks every blob and all nine runs without granting release', async () => {
  const { inventory, get } = fixture();
  const result = await verifySourceInventory(inventory, get);
  assert.equal(result.verdict, 'VERIFIED_PINNED_SNAPSHOT');
  assert.equal(result.trees.length, 2);
  assert.deepEqual(result.divergence, inventory.repository_comparison.ancestry);
  assert.equal(result.verified_run_ids.length, 9);
  assert.equal(result.release_authorized, false);
  assert.equal(result.canonical_promotion_authorized, false);
  assert.match(result.inventory_sha256, /^[a-f0-9]{64}$/);
});

for (const [name, alter, code] of [
  ['truncated tree', f => { f.responses.get(f.treePath).truncated = true; }, 'INCOMPLETE_TREE'],
  ['wrong repository identity', f => { f.responses.get(f.prefix).id = 1; }, 'REPOSITORY_IDENTITY_MISMATCH'],
  ['wrong ancestry base', f => { f.responses.get(f.comparePath).merge_base_commit.sha = hash(999); }, 'DIVERGENCE_PROVENANCE_MISMATCH'],
  ['wrong ancestry count', f => { f.responses.get(f.comparePath).ahead_by++; }, 'DIVERGENCE_PROVENANCE_MISMATCH'],
  ['unpinned ancestry head', f => { f.inventory.repository_comparison.ancestry.personal_head = 'main'; }, 'INVALID_DIVERGENCE_BINDING'],
  ['wrong blob', f => { f.responses.get(f.treePath).tree[0].sha = hash(999); }, 'TREE_BLOB_MISMATCH'],
  ['wrong tree count', f => { f.responses.get(f.treePath).tree.pop(); }, 'TREE_ENTRY_COUNT_MISMATCH'],
  ['duplicate partition', f => { f.inventory.repository_comparison.personal_only_files.push(f.inventory.repository_comparison.personal_only_files[0]); }, 'DUPLICATE_PARTITION_PATH'],
  ['stale PR head', f => { f.responses.get(f.prefix + '/pulls/110').head.sha = hash(999); }, 'LIVE_PR_MISMATCH'],
  ['wrong CI commit', f => { f.responses.get(f.prefix + '/actions/runs/47982804127').head_sha = hash(999); }, 'RUN_PROVENANCE_MISMATCH'],
  ['wrong CI event', f => { f.responses.get(f.prefix + '/actions/runs/47982804127').event = 'push'; }, 'RUN_PROVENANCE_MISMATCH'],
  ['pending CI', f => { f.responses.get(f.prefix + '/actions/runs/47982804127').status = 'queued'; }, 'RUN_PROVENANCE_MISMATCH'],
  ['missing receipt', f => { f.inventory.repositories[0].write_evidence.latest_merged_prs.pop(); }, 'REQUIRED_RECEIPT_MISSING'],
  ['canonical promotion', f => { f.inventory.policy.permanent_canonical_repository = 'kratt-prime-personal'; }, 'CANONICAL_DECISION_REQUIRED'],
]) {
  test('source verifier denies ' + name, async () => {
    const f = fixture();
    alter(f);
    const result = await verifySourceInventory(f.inventory, f.get);
    assert.equal(result.verdict, 'DENY');
    assert.deepEqual(result.failures, [code]);
    assert.equal(result.release_authorized, false);
  });
}

test('source verifier fails closed on unavailable reader without exposing error body', async () => {
  const result = await verifySourceInventory(original, async () => { throw new Error('private response body'); });
  assert.equal(result.verdict, 'DENY');
  assert.deepEqual(result.failures, ['EVIDENCE_READ_OR_SCHEMA_FAILURE']);
});

test('GitHub reader permits only fixed repository GET routes with no redirects', async () => {
  let calls = 0;
  const reader = createGitHubEvidenceReader({ fetchImpl: async (url, opts) => {
    calls++;
    assert.equal(url, 'https://api.github.com/repos/antonioportfelli-boop/KRATT-PRIME/pulls/110');
    assert.equal(opts.method, 'GET');
    assert.equal(opts.redirect, 'error');
    return { ok: true, json: async () => ({ number: 110 }) };
  } });
  assert.deepEqual(await reader('/repos/antonioportfelli-boop/KRATT-PRIME/pulls/110'), { number: 110 });
  await assert.rejects(reader('/repos/other/project/pulls/1'), /REPOSITORY_DENIED/);
  await assert.rejects(reader('/repos/antonioportfelli-boop/KRATT-PRIME/issues/110'), /READ_PATH_DENIED/);
  assert.equal(calls, 1);
});

test('ancestry reader accepts an exact fork comparison and rejects branch or alternate fork', async () => {
  const { comparePath } = fixture();
  const reader = createGitHubEvidenceReader({ fetchImpl: async (url, opts) => {
    assert.equal(url, 'https://api.github.com' + comparePath);
    assert.equal(opts.method, 'GET');
    return { ok: true, json: async () => ({ status: 'diverged' }) };
  } });
  assert.deepEqual(await reader(comparePath), { status: 'diverged' });
  await assert.rejects(reader(comparePath.replace(/[a-f0-9]{40}$/, 'main')), /READ_PATH_DENIED/);
  await assert.rejects(reader(comparePath.replace('...antonioportfelli-boop:', '...external:')), /READ_PATH_DENIED/);
});
