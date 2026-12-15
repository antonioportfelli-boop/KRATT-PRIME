import { createHash } from 'node:crypto';

const REPOS = Object.freeze({
  'kratt-prime-personal': 'antonioportfelli-boop/KRATT-PRIME',
  'kratt-prime-organization': '3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME',
});
const SHA = /^[a-f0-9]{40}$/;
const REPO_IDS = Object.freeze({ 'kratt-prime-personal': 1440426380, 'kratt-prime-organization': 1440326022 });
const WORKFLOWS = Object.freeze({
  ci: 'CI', kratt_prime_ci: 'KRATT PRIME CI',
  hardening: 'KRATT hardening checks',
  governed_inference_durability: 'Governed inference durability',
});
const need = (condition, code) => { if (!condition) throw new Error(code); };
const validPath = p => typeof p === 'string' && p.length > 0 &&
  !p.includes('\0') && p.split('/').every(s => s && s !== '.' && s !== '..');
const validId = n => Number.isSafeInteger(n) && n > 0;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function add(map, path, sha) {
  need(validPath(path) && SHA.test(sha ?? ''), 'INVALID_BLOB');
  need(!map.has(path), 'DUPLICATE_PATH');
  map.set(path, sha);
}

function partition(inventory) {
  need(inventory?.schema_version === '3xtrinity.source-of-truth-inventory.v1', 'INVALID_SCHEMA');
  need(inventory.policy?.permanent_canonical_repository === null &&
    inventory.policy?.decision === 'NOT_DECLARED', 'CANONICAL_DECISION_REQUIRED');
  const repos = inventory.repositories;
  need(Array.isArray(repos) && repos.length === 2, 'INVALID_REPOSITORIES');
  for (const [id, name] of Object.entries(REPOS)) {
    const matches = repos.filter(r => r.id === id);
    need(matches.length === 1 && matches[0].full_name === name &&
      matches[0].default_branch === 'main' && SHA.test(matches[0].observed_head ?? ''), 'INVALID_REPOSITORY_BINDING');
  }
  const c = inventory.repository_comparison;
  const personal = new Map(), organization = new Map(), paths = new Set();
  let identical = 0, divergent = 0;
  const unique = path => { need(!paths.has(path), 'DUPLICATE_PARTITION_PATH'); paths.add(path); };
  for (const f of c.common_files) {
    unique(f.path);
    add(personal, f.path, f.personal_blob_sha);
    add(organization, f.path, f.organization_blob_sha);
    const same = f.personal_blob_sha === f.organization_blob_sha;
    need(f.state === (same ? 'IDENTICAL_BLOB' : 'DIVERGED_BLOB'), 'INVALID_BLOB_CLASSIFICATION');
    if (same) identical++; else divergent++;
  }
  for (const f of c.personal_only_files) { unique(f.path); add(personal, f.path, f.blob_sha); }
  for (const f of c.organization_only_files) { unique(f.path); add(organization, f.path, f.blob_sha); }
  const actual = {
    personal_files: personal.size, organization_files: organization.size,
    common_relative_paths: c.common_files.length, identical_blobs: identical,
    diverged_blobs: divergent, personal_only_paths: c.personal_only_files.length,
    organization_only_paths: c.organization_only_files.length,
  };
  for (const [key, count] of Object.entries(actual)) need(c.totals[key] === count, 'TOTAL_MISMATCH');
  return { personal, organization, actual };
}

async function verifyTree(get, repo, expected) {
  if (Object.hasOwn(repo, 'github_repository_id')) {
    need(repo.github_repository_id === REPO_IDS[repo.id], 'INVALID_REPOSITORY_ID');
    const identity = await get('/repos/' + repo.full_name);
    need(identity?.id === repo.github_repository_id && identity.full_name === repo.full_name &&
      identity.default_branch === repo.default_branch, 'REPOSITORY_IDENTITY_MISMATCH');
  }
  const name = repo.full_name, sha = repo.observed_head;
  const commit = await get('/repos/' + name + '/git/commits/' + sha);
  need(commit?.sha === sha && SHA.test(commit.tree?.sha ?? ''), 'COMMIT_BINDING_MISMATCH');
  const tree = await get('/repos/' + name + '/git/trees/' + commit.tree.sha + '?recursive=1');
  need(tree?.sha === commit.tree.sha && tree.truncated === false && Array.isArray(tree.tree), 'INCOMPLETE_TREE');
  need(tree.tree.length === repo.tree_entries && tree.tree.length <= 100000, 'TREE_ENTRY_COUNT_MISMATCH');
  const observed = new Map(), allPaths = new Set();
  for (const entry of tree.tree) {
    need(validPath(entry.path) && !allPaths.has(entry.path) && SHA.test(entry.sha ?? ''), 'INVALID_TREE_ENTRY');
    allPaths.add(entry.path);
    if (entry.type === 'tree') { need(entry.mode === '040000', 'INVALID_TREE_MODE'); continue; }
    need(entry.type === 'blob' && ['100644', '100755', '120000'].includes(entry.mode), 'UNSUPPORTED_TREE_ENTRY');
    add(observed, entry.path, entry.sha);
  }
  need(observed.size === expected.size && observed.size === repo.file_count, 'FILE_COUNT_MISMATCH');
  for (const [path, sha] of expected) need(observed.get(path) === sha, 'TREE_BLOB_MISMATCH');
  return { repository: name, commit: sha, tree: tree.sha, blobs: observed.size };
}

async function verifyRun(get, name, id, head, event, workflow) {
  need(validId(id) && SHA.test(head ?? ''), 'INVALID_RUN_BINDING');
  const run = await get('/repos/' + name + '/actions/runs/' + id);
  need(run?.id === id && run.head_sha === head && run.event === event &&
    run.repository?.full_name === name && run.name === workflow &&
    run.status === 'completed' && run.conclusion === 'success', 'RUN_PROVENANCE_MISMATCH');
  return id;
}

async function verifyDivergence(get, personal, organization, claim) {
  const expected = [personal.observed_head, organization.observed_head];
  need(claim?.personal_head === expected[0] && claim?.organization_head === expected[1] &&
    SHA.test(claim.merge_base ?? '') && validId(claim.personal_ahead) &&
    validId(claim.personal_behind) && claim.status === 'diverged', 'INVALID_DIVERGENCE_BINDING');
  const fork = personal.full_name.split('/')[0];
  const comparison = await get('/repos/' + organization.full_name + '/compare/' + expected[1] +
    '...' + fork + ':' + expected[0]);
  need(comparison?.base_commit?.sha === expected[1] &&
    comparison.merge_base_commit?.sha === claim.merge_base &&
    comparison.status === claim.status && comparison.ahead_by === claim.personal_ahead &&
    comparison.behind_by === claim.personal_behind, 'DIVERGENCE_PROVENANCE_MISMATCH');
  return {
    personal_head: expected[0], organization_head: expected[1], merge_base: claim.merge_base,
    personal_ahead: claim.personal_ahead, personal_behind: claim.personal_behind, status: claim.status,
  };
}

/**
 * Read-only attestation of the inventory's pinned trees and merged PR receipts.
 * get(path) is a trusted GitHub JSON reader supplied by the host.
 * No merge, canonical promotion, or release authorization is conferred.
 */
export async function verifySourceInventory(inventory, get) {
  const failures = [];
  let trees = [], runs = [], divergence = null;
  try {
    need(typeof get === 'function', 'READER_REQUIRED');
    const { personal, organization } = partition(inventory);
    const p = inventory.repositories.find(r => r.id === 'kratt-prime-personal');
    const o = inventory.repositories.find(r => r.id === 'kratt-prime-organization');
    trees.push(await verifyTree(get, p, personal));
    trees.push(await verifyTree(get, o, organization));
    if (Object.hasOwn(inventory.repository_comparison, 'ancestry')) {
      divergence = await verifyDivergence(get, p, o, inventory.repository_comparison.ancestry);
    }
    const records = inventory.work_items.github_pull_requests;
    const receipts = p.write_evidence.latest_merged_prs;
    need(Array.isArray(records) && Array.isArray(receipts) && receipts.length > 0, 'MERGE_RECEIPTS_REQUIRED');
    need(new Set(records.map(r => r.number)).size === records.length &&
      new Set(receipts.map(r => r.number)).size === receipts.length, 'DUPLICATE_PR');
    for (const n of [110, 111]) need(receipts.some(r => r.number === n), 'REQUIRED_RECEIPT_MISSING');
    for (const receipt of receipts) {
      need(validId(receipt.number), 'INVALID_PR_NUMBER');
      const record = records.find(r => r.number === receipt.number);
      need(record?.state === 'CLOSED' && record.merged === true && record.draft === false &&
        record.head === receipt.head_sha && record.merge_commit_sha === receipt.merge_commit &&
        record.merged_at === receipt.merged_at && SHA.test(record.head ?? '') &&
        SHA.test(record.merge_commit_sha ?? '') && record.ci?.head_sha === record.head &&
        record.ci.event === 'pull_request' && record.ci.all === 'SUCCESS' &&
        /^Verify post-merge /.test(record.next_action ?? ''), 'MERGE_RECEIPT_MISMATCH');
      const pr = await get('/repos/' + p.full_name + '/pulls/' + receipt.number);
      need(pr?.number === receipt.number && pr.state === 'closed' && pr.merged === true &&
        pr.draft === false && pr.head?.sha === record.head && pr.head.repo?.full_name === p.full_name &&
        pr.base?.repo?.full_name === p.full_name && pr.base.ref === 'main' &&
        pr.merge_commit_sha === record.merge_commit_sha && pr.merged_at === record.merged_at, 'LIVE_PR_MISMATCH');
      for (const [key, workflow] of Object.entries(WORKFLOWS)) {
        const id = await verifyRun(get, p.full_name, record.ci[key], record.head, 'pull_request', workflow);
        need(!runs.includes(id), 'DUPLICATE_RUN');
        runs.push(id);
      }
    }
    const main = inventory.work_items.current_personal_main;
    need(main?.branch === 'main' && main.sha === p.observed_head &&
      main.push_ci?.head_sha === main.sha && main.push_ci.event === 'push' &&
      main.push_ci.conclusion === 'success', 'MAIN_RECEIPT_MISMATCH');
    const id = await verifyRun(get, p.full_name, main.push_ci.run_id, main.sha, 'push', 'CI');
    need(!runs.includes(id), 'DUPLICATE_RUN');
    runs.push(id);
  } catch (error) {
    // Do not leak credentials, response bodies, or arbitrary transport errors.
    const message = error instanceof Error ? error.message : '';
    failures.push(/^[A-Z][A-Z_]{2,80}$/.test(message) ? message : 'EVIDENCE_READ_OR_SCHEMA_FAILURE');
  }
  return {
    schema: '3xtrinity.source-inventory-verification.v1',
    verdict: failures.length ? 'DENY' : 'VERIFIED_PINNED_SNAPSHOT',
    scope: 'PINNED_GIT_TREES_AND_MERGED_PR_RUNS',
    inventory_sha256: digest(inventory),
    trees, verified_run_ids: runs, divergence, failures,
    release_authorized: false, canonical_promotion_authorized: false,
  };
}

/** Fixed-origin, GET-only adapter; explicit opt-in at the CLI boundary. */
export function createGitHubEvidenceReader({ token, fetchImpl = globalThis.fetch } = {}) {
  need(typeof fetchImpl === 'function', 'READER_REQUIRED');
  return async path => {
    const orgCompare = '/repos/' + REPOS['kratt-prime-organization'] + '/compare/';
    const isPinnedForkCompare = typeof path === 'string' && path.startsWith(orgCompare) &&
      /^[a-f0-9]{40}\.\.\.antonioportfelli-boop:[a-f0-9]{40}$/.test(path.slice(orgCompare.length));
    const isRepoMetadata = Object.values(REPOS).some(name => path === '/repos/' + name);
    need(isRepoMetadata || isPinnedForkCompare || (typeof path === 'string' && /^\/repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:git\/commits\/[a-f0-9]{40}|git\/trees\/[a-f0-9]{40}\?recursive=1|pulls\/[1-9]\d*|actions\/runs\/[1-9]\d*)$/.test(path)), 'READ_PATH_DENIED');
    need(Object.values(REPOS).some(name => (path === '/repos/' + name || path.startsWith('/repos/' + name + '/'))), 'REPOSITORY_DENIED');
    const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const response = await fetchImpl('https://api.github.com' + path, {
      method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    need(response.ok, 'GITHUB_READ_FAILED');
    return response.json();
  };
}
