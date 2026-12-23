import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { acquireSourceGenome, classifySourcePath } from '../src/nexus/source-genome-acquirer-v20.mjs';
import { buildSourceGenomeSnapshot, compareSourceGenomes } from '../src/nexus/source-genome-ledger-v20.mjs';

const hash = (bytes, algorithm = 'sha1') =>
  createHash(algorithm).update(Buffer.from('blob ' + bytes.length + '\0')).update(bytes).digest('hex');
const repo = {
  provider: 'github', repositoryId: 1440426380, ownerId: 301587961,
  fullName: 'antonioportfelli-boop/KRATT-PRIME',
  canonicalUrl: 'https://github.com/antonioportfelli-boop/KRATT-PRIME',
  visibility: 'public', defaultBranch: 'main',
};
const commit = { sha: 'a'.repeat(40), treeSha: 'b'.repeat(40), parentShas: ['c'.repeat(40)] };

function fixture(overrides = {}) {
  const contents = new Map([
    ['src/index.mjs', Buffer.from('export const value = 1;\n')],
    ['test/index.test.mjs', Buffer.from('test("ok", () => {});\n')],
    ['docs/README.md', Buffer.from('# Source genome\n')],
    ['vendor/library.js', Buffer.from('/* upstream */\n')],
    ['src/naïve module@2.mjs', Buffer.from('export const unicode = true;\n')],
  ]);
  const entries = [...contents].map(([path, bytes]) => ({
    path, mode: '100644', type: 'blob', sha: hash(bytes), size: bytes.length,
  }));
  const blobs = new Map(entries.map((entry, index) => [entry.sha, [...contents.values()][index]]));
  return {
    repository: repo,
    listRefs: async () => ({
      complete: true,
      refs: [
        { name: 'refs/heads/main', commitSha: commit.sha },
        { name: 'refs/tags/v1.0.0', commitSha: commit.sha },
      ],
    }),
    getCommit: async sha => ({ ...commit, sha }),
    getTree: async sha => ({ sha, complete: true, truncated: false, entries }),
    getBlob: async sha => blobs.get(sha),
    ...overrides,
  };
}

test('classifies source, tests, docs and third-party code independently', () => {
  assert.deepEqual(classifySourcePath('src/index.mjs'), { language: 'JavaScript', classification: 'SOURCE' });
  assert.deepEqual(classifySourcePath('test/index.test.mjs'), { language: 'JavaScript', classification: 'TEST' });
  assert.deepEqual(classifySourcePath('docs/README.md'), { language: 'Markdown', classification: 'DOC' });
  assert.deepEqual(classifySourcePath('vendor/library.js'), { language: 'JavaScript', classification: 'DEPENDENCY' });
});

test('accepts safe UTF-8 paths and rejects traversal', () => {
  assert.equal(classifySourcePath('src/naïve module@2.mjs').classification, 'SOURCE');
  for (const path of ['/absolute.mjs', '../escape.mjs', 'src/../escape.mjs', 'src\\escape.mjs'])
    assert.throws(() => classifySourcePath(path), /SOURCE_PATH_INVALID/);
});

test('acquires a complete provider snapshot and verifies every Git blob before returning', async () => {
  const result = await acquireSourceGenome(fixture());
  assert.equal(result.acquisition.complete, true);
  assert.equal(result.acquisition.blobEntries, 5);
  assert.equal(result.acquisition.uniqueBlobsFetched, 5);
  assert.equal(result.snapshot.metrics.sourceFiles, 2);
  assert.equal(result.snapshot.metrics.testFiles, 1);
  assert.equal(result.snapshot.metrics.documentationFiles, 1);
  assert.equal(result.snapshot.metrics.dependencyFiles, 1);
  assert.equal(result.snapshot.revision.refs.length, 2);
});

test('rejects incomplete ref pagination before retrieving commits', async () => {
  const f = fixture({ listRefs: async () => ({ complete: false, refs: [] }) });
  await assert.rejects(() => acquireSourceGenome(f), /SOURCE_REFS_INCOMPLETE/);
});

test('rejects truncated or incomplete recursive trees', async () => {
  const f = fixture({ getTree: async sha => ({ sha, complete: true, truncated: true, entries: [] }) });
  await assert.rejects(() => acquireSourceGenome(f), /SOURCE_TREE_INCOMPLETE/);
});

test('rejects symlinks rather than following untrusted repository paths', async () => {
  const f = fixture();
  f.getTree = async sha => ({
    sha, complete: true, truncated: false,
    entries: [{ path: 'src/link', mode: '120000', type: 'blob', sha: 'd'.repeat(40), size: 3 }],
  });
  await assert.rejects(() => acquireSourceGenome(f), /SOURCE_SYMLINK_REJECTED/);
});

test('rejects an incorrect blob digest and does not return a partial snapshot', async () => {
  const f = fixture();
  const originalGetBlob = f.getBlob;
  f.getBlob = async sha => {
    const original = await originalGetBlob(sha);
    return Buffer.alloc(original.byteLength, 0x78);
  };
  await assert.rejects(() => acquireSourceGenome(f), /SOURCE_BLOB_HASH_MISMATCH/);
});

test('enforces bounded file and total sizes', async () => {
  const f = fixture();
  await assert.rejects(() => acquireSourceGenome({ ...f, maxFileBytes: 4 }), /SOURCE_FILE_SIZE_LIMIT_EXCEEDED/);
});

test('scopes numeric repository identity by provider', () => {
  const revision = { commitSha: 'a'.repeat(40), treeSha: 'b'.repeat(40), parentShas: [], refs: [] };
  const github = buildSourceGenomeSnapshot({ repository: repo, revision, files: [] });
  const gitlab = buildSourceGenomeSnapshot({
    repository: { ...repo, provider: 'gitlab', canonicalUrl: 'https://gitlab.com/antonioportfelli-boop/KRATT-PRIME' },
    revision, files: [],
  });
  assert.throws(() => compareSourceGenomes(github, gitlab), /REPOSITORY_IDENTITY_MISMATCH/);
});
