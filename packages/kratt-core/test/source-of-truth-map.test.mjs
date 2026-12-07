import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const map = JSON.parse(readFileSync(new URL('../../../docs/architecture/source-of-truth-map.json', import.meta.url), 'utf8'));
const sha = /^[a-f0-9]{40}$/;

test('source map is pinned without silently electing a canonical repository', () => {
  assert.equal(map.schema, '3xtrinity-source-of-truth/v1');
  assert.equal(map.canonicalRepository, null);
  assert.ok(Number.isFinite(Date.parse(map.verifiedAt)));
  assert.deepEqual(map.repositories.map(({ id }) => id).sort(), ['organization', 'personal']);
  for (const repo of map.repositories) {
    assert.match(repo.sha, sha);
    assert.equal(repo.owner, repo.identity.split('/')[0]);
    assert.equal(repo.defaultBranch, 'main');
    assert.ok(repo.workflows.length);
  }
  for (const item of [...map.repositories.map(repo => ({ head: repo.sha, ci: repo.ci })), ...map.pullRequests]) {
    assert.match(item.head, sha);
    for (const { id, conclusion } of item.ci) {
      assert.ok(Number.isSafeInteger(id) && id > 0);
      assert.ok(['success', 'failure'].includes(conclusion));
    }
  }
});
test('component classifications agree with the recorded blob evidence', () => {
  const ids = new Set(map.components.map(({ id }) => id));
  assert.equal(ids.size, map.components.length);
  for (const { id, blobs, equivalence, dependsOn } of map.components) {
    assert.deepEqual(Object.keys(blobs).sort(), ['organization', 'personal']);
    const revisions = Object.values(blobs).filter((value) => value !== null);
    assert.ok(revisions.length);
    for (const revision of revisions) assert.match(revision, sha);
    assert.equal(equivalence, revisions.length === 1 ? 'ONE_REPOSITORY_ONLY' :
      revisions[0] === revisions[1] ? 'IDENTICAL_BLOB' : 'DIVERGENT_BLOBS');
    assert.ok(dependsOn.every((dep) => dep !== id && ids.has(dep)));
  }
  for (const binding of map.deploymentBindings) {
    if (!binding.sourceCommit) assert.equal(binding.status, 'UNVERIFIED');
  }
});
