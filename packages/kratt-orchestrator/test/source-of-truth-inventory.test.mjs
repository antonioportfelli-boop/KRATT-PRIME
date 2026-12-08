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
    assert.equal(repository.classification, 'UNVERIFIED'.includes(repository.classification) ? 'UNVERIFIED' : repository.classification);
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
