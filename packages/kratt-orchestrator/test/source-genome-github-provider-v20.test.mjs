import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { acquireGitHubSourceGenome, createGitHubSourceProvider } from '../src/nexus/source-genome-github-provider-v20.mjs';

const base = 'https://api.github.test';
const repository = {
  provider: 'github', repositoryId: 12345, ownerId: 67890,
  fullName: 'trinity-test/KRATT-PRIME',
  canonicalUrl: 'https://github.com/trinity-test/KRATT-PRIME',
  visibility: 'private', defaultBranch: 'main',
};
const commitSha = 'a'.repeat(40);
const treeSha = 'b'.repeat(40);
const parentSha = 'c'.repeat(40);
const bytes = Buffer.from('export const recovered = true;\n');
const blobSha = createHash('sha1')
  .update(Buffer.from('blob ' + bytes.length + '\0'))
  .update(bytes).digest('hex');
const response = value => ({ status: 200, json: async () => value });

function fakeRequest(routes) {
  const calls = [];
  const request = async (target, init) => {
    calls.push({ target, init });
    const parsed = new URL(target);
    const value = routes(parsed);
    return value === undefined ? { status: 404, json: async () => ({ message: 'not found' }) } : response(value);
  };
  request.calls = calls;
  return request;
}

function identity() {
  return { id: 12345, full_name: repository.fullName, default_branch: 'main',
    private: true, visibility: 'private', owner: { id: 67890 } };
}

test('GitHub adapter verifies provider-native identity, paginates refs and returns exact commit/tree/blob bytes', async () => {
  const request = fakeRequest(parsed => {
    const path = parsed.pathname;
    if (path === '/repos/trinity-test/KRATT-PRIME') return identity();
    if (path.endsWith('/branches')) {
      const page = Number(parsed.searchParams.get('page'));
      if (page === 1) return [
        { name: 'main', commit: { sha: commitSha } },
        { name: 'work/v20.8', commit: { sha: commitSha } },
      ];
      if (page === 2) return [{ name: 'work/v20.8-next', commit: { sha: parentSha } }];
      return [];
    }
    if (path.endsWith('/tags')) return [{ name: 'v20.8.0', commit: { sha: commitSha } }];
    if (path.endsWith('/git/commits/' + commitSha)) return {
      sha: commitSha, tree: { sha: treeSha }, parents: [{ sha: parentSha }],
    };
    if (path.endsWith('/git/trees/' + treeSha)) return {
      sha: treeSha, truncated: false, tree: [{
        path: 'src/recovered.mjs', mode: '100644', type: 'blob', sha: blobSha, size: bytes.length,
      }],
    };
    if (path.endsWith('/git/blobs/' + blobSha)) return {
      sha: blobSha, size: bytes.length, encoding: 'base64',
      content: bytes.toString('base64').replace(/.{1,24}/g, '$&\n'),
    };
    return undefined;
  });
  const result = await acquireGitHubSourceGenome({ repository, request, pageSize: 2 });
  assert.equal(result.acquisition.complete, true);
  assert.equal(result.snapshot.revision.commitSha, commitSha);
  assert.equal(result.snapshot.revision.treeSha, treeSha);
  assert.deepEqual(result.snapshot.revision.parentShas, [parentSha]);
  assert.equal(result.snapshot.revision.refs.length, 4);
  assert.equal(result.snapshot.metrics.sourceFiles, 1);
  assert.equal(result.snapshot.files[0].gitBlobSha, blobSha);
  assert.ok(request.calls.every(call => call.init.method === 'GET'));
  assert.ok(request.calls.every(call => call.init.headers['x-github-api-version'] === '2022-11-28'));
});

test('GitHub adapter falls back to bounded per-directory traversal for truncated recursive trees', async () => {
  const request = fakeRequest(parsed => {
    const path = parsed.pathname;
    if (path === '/repos/trinity-test/KRATT-PRIME') return identity();
    if (path.endsWith('/git/trees/' + treeSha) && parsed.searchParams.get('recursive') === '1')
      return { sha: treeSha, truncated: true, tree: [] };
    if (path.endsWith('/git/trees/' + treeSha)) return {
      sha: treeSha, truncated: false, tree: [
        { path: 'src', mode: '040000', type: 'tree', sha: 'd'.repeat(40) },
        { path: 'README.md', mode: '100644', type: 'blob', sha: blobSha, size: bytes.length },
      ],
    };
    if (path.endsWith('/git/trees/' + 'd'.repeat(40))) return {
      sha: 'd'.repeat(40), truncated: false, tree: [
        { path: 'recovered.mjs', mode: '100644', type: 'blob', sha: blobSha, size: bytes.length },
      ],
    };
    return undefined;
  });
  const provider = createGitHubSourceProvider({ repository, request });
  const tree = await provider.getTree(treeSha);
  assert.equal(tree.complete, true);
  assert.equal(tree.truncated, false);
  assert.deepEqual(tree.entries.map(entry => entry.path), ['README.md', 'src', 'src/recovered.mjs']);
});

test('GitHub provider refuses mismatched repository IDs and visibility', async () => {
  const mismatch = fakeRequest(parsed => parsed.pathname === '/repos/trinity-test/KRATT-PRIME'
    ? { ...identity(), id: 99999 } : undefined);
  const provider = createGitHubSourceProvider({ repository, request: mismatch });
  await assert.rejects(() => provider.listRefs(), /GITHUB_REPOSITORY_IDENTITY_MISMATCH/);

  const visibilityMismatch = fakeRequest(parsed => parsed.pathname === '/repos/trinity-test/KRATT-PRIME'
    ? { ...identity(), visibility: 'public', private: false } : undefined);
  const other = createGitHubSourceProvider({ repository, request: visibilityMismatch });
  await assert.rejects(() => other.listRefs(), /GITHUB_REPOSITORY_VISIBILITY_MISMATCH/);
});

test('GitHub provider rejects invalid base64 and bounded pagination exhaustion', async () => {
  const badBlob = fakeRequest(parsed => {
    if (parsed.pathname === '/repos/trinity-test/KRATT-PRIME') return identity();
    if (parsed.pathname.endsWith('/git/blobs/' + blobSha)) return {
      sha: blobSha, size: bytes.length, encoding: 'base64', content: '%%%not-base64%%%',
    };
    return [];
  });
  const provider = createGitHubSourceProvider({ repository, request: badBlob });
  await assert.rejects(() => provider.getBlob(blobSha), /GITHUB_BLOB_BASE64_INVALID/);

  const endless = fakeRequest(parsed => {
    if (parsed.pathname === '/repos/trinity-test/KRATT-PRIME') return identity();
    if (parsed.pathname.endsWith('/branches')) return Array.from({ length: 2 }, (_, index) => ({
      name: 'branch-' + parsed.searchParams.get('page') + '-' + index, commit: { sha: commitSha },
    }));
    if (parsed.pathname.endsWith('/tags')) return [];
    return [];
  });
  const boundedProvider = createGitHubSourceProvider({ repository, request: endless, pageSize: 2, maxRefPages: 2 });
  await assert.rejects(() => boundedProvider.listRefs(), /GITHUB_REF_PAGINATION_LIMIT_REACHED/);
});
