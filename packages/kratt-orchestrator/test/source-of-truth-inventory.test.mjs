import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const inventoryUrl = new URL('../../../reports/source-of-truth-inventory.json', import.meta.url);
const inventory = JSON.parse(await readFile(fileURLToPath(inventoryUrl), 'utf8'));
const allowedClassifications = new Set([
  'CANONICAL', 'PRODUCT_SHELL', 'ADAPTER', 'SHARED_CONTRACT',
  'EXPERIMENTAL', 'DUPLICATE_CANDIDATE', 'LEGACY', 'UNVERIFIED',
]);
const allowedStatuses = new Set([
  'DISCOVERED', 'AUTHENTICATED', 'READ_VERIFIED',
  'WRITE_APPROVAL_REQUIRED', 'BLOCKED', 'ERROR',
]);

test('inventory schema and evidence date are valid', () => {
  assert.equal(inventory.schema_version, '3xtrinity.source-of-truth-inventory.v1');
  assert.match(inventory.observed_at, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(Array.isArray(inventory.repositories));
  assert.ok(Array.isArray(inventory.services));
  assert.ok(Array.isArray(inventory.component_inventory));
});

test('neither divergent KRATT PRIME repository is silently promoted', () => {
  assert.equal(inventory.policy.permanent_canonical_repository, null);
  assert.equal(inventory.policy.decision, 'NOT_DECLARED');
  assert.equal(inventory.repositories.length, 2);
  for (const repository of inventory.repositories) {
    assert.equal(repository.default_branch, 'main');
    assert.match(repository.observed_head, /^[a-f0-9]{40}$/);
    assert.ok(allowedClassifications.has(repository.classification), repository.full_name);
    assert.ok(repository.file_count > 0);
  }
});

test('recursive tree comparison partitions all observed files', () => {
  const comparison = inventory.repository_comparison;
  assert.equal(comparison.totals.common_relative_paths,
    comparison.totals.identical_blobs + comparison.totals.diverged_blobs);
  assert.equal(comparison.common_files.length, comparison.totals.common_relative_paths);
  assert.equal(comparison.personal_only_files.length, comparison.totals.personal_only_paths);
  assert.equal(comparison.organization_only_files.length, comparison.totals.organization_only_paths);
  assert.equal(comparison.totals.personal_files,
    comparison.totals.common_relative_paths + comparison.totals.personal_only_paths);
  assert.equal(comparison.totals.organization_files,
    comparison.totals.common_relative_paths + comparison.totals.organization_only_paths);
  for (const file of comparison.common_files) {
    assert.match(file.personal_blob_sha, /^[a-f0-9]{40}$/);
    assert.match(file.organization_blob_sha, /^[a-f0-9]{40}$/);
    assert.equal(file.state, file.personal_blob_sha === file.organization_blob_sha ? 'IDENTICAL_BLOB' : 'DIVERGED_BLOB');
  }
});

test('component classifications and service evidence states are constrained', () => {
  for (const component of inventory.component_inventory) {
    assert.ok(allowedClassifications.has(component.classification), component.path);
    assert.ok(component.path.length > 0);
    assert.ok(component.reason.length > 0);
  }
  for (const service of inventory.services) {
    assert.ok(allowedStatuses.has(service.status), service.id);
    assert.ok(service.id);
    assert.ok(service.system);
  }
});

test('readiness semantics keep build, integration and release distinct', () => {
  assert.match(inventory.acceptance.build_complete, /code slice/i);
  assert.match(inventory.acceptance.integration_verified, /authenticated/i);
  assert.match(inventory.acceptance.release_ready, /independent review/i);
});

test('inventory partitions have unique paths and consistent blob counts', () => {
  const { common_files, personal_only_files, organization_only_files, totals } = inventory.repository_comparison;
  const all = [...common_files, ...personal_only_files, ...organization_only_files];
  assert.equal(new Set(all.map(file => file.path)).size, all.length);
  for (const file of [...personal_only_files, ...organization_only_files]) {
    assert.match(file.blob_sha, /^[a-f0-9]{40}$/);
  }
  assert.equal(common_files.filter(file => file.state === 'IDENTICAL_BLOB').length, totals.identical_blobs);
  assert.equal(common_files.filter(file => file.state === 'DIVERGED_BLOB').length, totals.diverged_blobs);
  const personal = inventory.repositories.find(repo => repo.id === 'kratt-prime-personal');
  const organization = inventory.repositories.find(repo => repo.id === 'kratt-prime-organization');
  assert.equal(personal.file_count, totals.personal_files);
  assert.equal(organization.file_count, totals.organization_files);
});

test('merged PR evidence binds final HEAD, merge receipt and CI to the same observation', () => {
  // Pinned GitHub PR metadata and SHA-filtered Actions runs, observed 2026-12-08/09.
  // This is an offline regression guard, not a live GitHub attestation.
  const expected = [
    [110, '5907c3e93b708a48a66f48c5d99715a10fa16fe3', 'd5d6a6a2498f66b6d447c47c33d76e7096c6c6db', [47982804127, 47982804101, 47982804218, 47982804072]],
    [111, 'e291a71e926e9220f2beba10e330ef4d79821312', 'e0116b1eefc37df2c13f9b906e58c0b383eb5893', [47982220572, 47982220614, 47982220785, 47982220726]],
  ];
  const records = inventory.work_items.github_pull_requests;
  const evidence = inventory.repositories.find(repo => repo.id === 'kratt-prime-personal').write_evidence;
  assert.equal(new Set(records.map(record => record.number)).size, records.length);
  for (const [number, head, merge, runs] of expected) {
    const record = records.find(item => item.number === number);
    const receipt = evidence.latest_merged_prs.find(item => item.number === number);
    assert.equal(record.state, 'CLOSED');
    assert.equal(record.merged, true);
    assert.equal(record.draft, false);
    assert.equal(record.head, head);
    assert.equal(record.merge_commit_sha, merge);
    assert.equal(receipt.head_sha, head);
    assert.equal(receipt.merge_commit, merge);
    assert.equal(receipt.merged_at, record.merged_at);
    assert.equal(record.ci.head_sha, head);
    assert.equal(record.ci.event, 'pull_request');
    assert.equal(record.ci.all, 'SUCCESS');
    assert.deepEqual([record.ci.ci, record.ci.kratt_prime_ci, record.ci.hardening, record.ci.governed_inference_durability], runs);
    assert.match(record.next_action, /^Verify post-merge /);
  }
  assert.match(evidence.evidence_scope, /Historical isolated-branch write observation/);
  const main = inventory.work_items.current_personal_main;
  assert.equal(main.sha, inventory.repositories.find(repo => repo.id === 'kratt-prime-personal').observed_head);
  assert.equal(main.push_ci.head_sha, main.sha);
  assert.equal(main.push_ci.event, 'push');
});
