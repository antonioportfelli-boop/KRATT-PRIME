import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ingestSourceGenomeCatalog } from '../src/nexus/source-genome-ingestion-runner-v20.mjs';

const sha = (kind, bytes) =>
  createHash('sha1').update(Buffer.from(kind + ' ' + bytes.length + '\0')).update(bytes).digest('hex');
const bytes = Buffer.from('export const captured = true;\n');
const blobSha = sha('blob', bytes);
const commitSha = 'a'.repeat(40);
const treeSha = 'b'.repeat(40);
const parentSha = 'c'.repeat(40);
const observedAt = '2026-12-23T01:00:00.000Z';

function repository(provider, id, name) {
  return {
    provider,
    repositoryId: id,
    ownerId: provider === 'github' ? 301587961 : 35985887,
    fullName: name,
    canonicalUrl: 'https://' + (provider === 'github' ? 'github.com/' : 'gitlab.com/') + name,
    visibility: 'private',
    defaultBranch: 'main',
  };
}

function factoryFor({ failCommit = false, onBlob } = {}) {
  return async () => ({
    listRefs: async () => ({
      complete: true,
      refs: [{ name: 'refs/heads/main', commitSha }],
    }),
    getCommit: async shaValue => {
      if (failCommit) throw new TypeError('GITHUB_COMMIT_HTTP_403');
      return { sha: shaValue, treeSha, parentShas: [parentSha] };
    },
    getTree: async shaValue => ({
      sha: shaValue,
      complete: true,
      truncated: false,
      entries: [{
        path: 'src/captured.mjs',
        mode: '100644',
        type: 'blob',
        sha: blobSha,
        size: bytes.length,
      }],
    }),
    getBlob: async shaValue => {
      onBlob?.();
      assert.equal(shaValue, blobSha);
      return new Uint8Array(bytes);
    },
  });
}

test('acquires multiple provider snapshots and keeps result order deterministic', async () => {
  const repos = [
    repository('github', 10, 'owner/alpha'),
    repository('gitlab', 20, 'group/beta'),
  ];
  const result = await ingestSourceGenomeCatalog({
    repositories: repos,
    providerFactories: { github: factoryFor(), gitlab: factoryFor() },
    observedAt,
    concurrency: 2,
  });
  assert.equal(result.state, 'ACQUIRED_COMPLETE');
  assert.equal(result.requestedCount, 2);
  assert.equal(result.acquiredCount, 2);
  assert.equal(result.persistedCount, 0);
  assert.deepEqual(result.results.map(item => item.identity.provider), ['github', 'gitlab']);
  assert.ok(result.results.every(item => item.state === 'ACQUIRED'));
  assert.ok(result.results.every(item => item.revision.refCount === 1));
  assert.equal(result.authority.runtimeAuthority, 'NONE');
  assert.equal(result.authority.executionAllowed, false);
});

test('one inaccessible repository is isolated and the catalogue stays partial', async () => {
  const repos = [
    repository('github', 10, 'owner/alpha'),
    repository('gitlab', 20, 'group/beta'),
  ];
  const result = await ingestSourceGenomeCatalog({
    repositories: repos,
    providerFactories: {
      github: factoryFor({ failCommit: true }),
      gitlab: factoryFor(),
    },
    observedAt,
    concurrency: 2,
  });
  assert.equal(result.state, 'PARTIAL');
  assert.equal(result.acquiredCount, 1);
  assert.equal(result.failedCount, 1);
  assert.deepEqual(result.results.map(item => item.errorCode), ['GITHUB_COMMIT_HTTP_403', undefined]);
});

test('persistence requires explicit opt-in and records the verified snapshot payload', async () => {
  const repo = repository('github', 10, 'owner/alpha');
  let calls = 0;
  const persistSnapshot = async (pool, input, at) => {
    calls++;
    assert.equal(pool, poolStub);
    assert.equal(input.repository.repositoryId, 10);
    assert.equal(input.files.length, 1);
    assert.ok(input.files[0].bytes instanceof Uint8Array);
    assert.equal(at, observedAt);
    const acquired = (await acquireOne()).results[0];
    return {
      state: 'RECORDED',
      snapshotId: acquired.snapshot.snapshotId,
      manifestSha256: acquired.snapshot.manifestSha256,
      fileCount: 1,
    };
  };
  const poolStub = { connect: async () => ({}) };
  const run = await ingestSourceGenomeCatalog({
    repositories: [repo],
    providerFactories: { github: factoryFor() },
    pool: poolStub,
    persistSnapshots: true,
    persistSnapshot: async (pool, input, at) => {
      calls++;
      assert.equal(pool, poolStub);
      assert.equal(input.files.length, 1);
      assert.ok(input.files[0].bytes instanceof Uint8Array);
      assert.equal(at, observedAt);
      return {
        state: 'RECORDED',
        snapshotId: expectedSnapshotId,
        manifestSha256: expectedManifestSha,
        fileCount: 1,
      };
    },
    observedAt,
  });
  assert.equal(run.state, 'PERSISTED_COMPLETE');
  assert.equal(run.persistedCount, 1);
  assert.equal(calls, 1);

  async function acquireOne() {
    return ingestSourceGenomeCatalog({
      repositories: [repo],
      providerFactories: { github: factoryFor() },
      observedAt,
    });
  }
});

test('rejects duplicate provider-scoped identities before calling a provider', async () => {
  let called = false;
  const repo = repository('github', 10, 'owner/alpha');
  await assert.rejects(() => ingestSourceGenomeCatalog({
    repositories: [repo, { ...repo, fullName: 'other/alpha' }],
    providerFactories: { github: async () => { called = true; return factoryFor()(); } },
    observedAt,
  }), /SOURCE_INGESTION_DUPLICATE_REPOSITORY/);
  assert.equal(called, false);
});

test('rejects missing durability prerequisites when persistence is requested', async () => {
  await assert.rejects(() => ingestSourceGenomeCatalog({
    repositories: [repository('github', 10, 'owner/alpha')],
    providerFactories: { github: factoryFor() },
    persistSnapshots: true,
    observedAt,
  }), /SOURCE_INGESTION_PERSISTENCE_REQUIRED/);
});

test('does not expose raw provider error payloads', async () => {
  const secretLikeError = new Error('Authorization: Bearer super-secret-token');
  const result = await ingestSourceGenomeCatalog({
    repositories: [repository('github', 10, 'owner/alpha')],
    providerFactories: { github: async () => { throw secretLikeError; } },
    observedAt,
  });
  assert.equal(result.state, 'BLOCKED');
  assert.equal(result.results[0].errorCode, 'SOURCE_INGESTION_FAILED');
  assert.equal(JSON.stringify(result).includes('super-secret-token'), false);
});

test('honours pre-aborted cancellation without making provider requests', async () => {
  let called = false;
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => ingestSourceGenomeCatalog({
    repositories: [repository('github', 10, 'owner/alpha')],
    providerFactories: { github: async () => { called = true; return factoryFor()(); } },
    observedAt,
    signal: controller.signal,
  }), /SOURCE_INGESTION_ABORTED/);
  assert.equal(called, false);
});

test('bounds provider concurrency', async () => {
  const repos = Array.from({ length: 5 }, (_, i) =>
    repository('github', 100 + i, 'owner/repo-' + i));
  let active = 0;
  let maximum = 0;
  const factory = async () => {
    active++;
    maximum = Math.max(maximum, active);
    return {
      ...await factoryFor()(),
      getBlob: async shaValue => {
        await new Promise(resolve => setTimeout(resolve, 5));
        return new Uint8Array(bytes);
      },
    };
  };
  const result = await ingestSourceGenomeCatalog({
    repositories: repos,
    providerFactories: { github: factory },
    observedAt,
    concurrency: 2,
  });
  assert.equal(result.state, 'ACQUIRED_COMPLETE');
  assert.ok(maximum <= 2);
  assert.equal(result.acquiredCount, 5);
});
