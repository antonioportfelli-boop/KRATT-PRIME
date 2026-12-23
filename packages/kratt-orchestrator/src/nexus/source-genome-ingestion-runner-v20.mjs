import { acquireSourceGenome } from './source-genome-acquirer-v20.mjs';
import { recordSourceGenomeSnapshot } from './source-genome-ledger-v20.mjs';

export const SOURCE_INGESTION_SCHEMA = '3xtrinity.source-genome-ingestion/v1';
const PROVIDERS = new Set(['github', 'gitlab']);
const fail = code => { throw new TypeError(code); };
const ordinal = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const safeErrorCode = error => {
  const value = typeof error?.message === 'string' ? error.message : '';
  return /^[A-Z][A-Z0-9_]{2,95}$/.test(value) ? value : 'SOURCE_INGESTION_FAILED';
};
const repositoryKey = repository => repository.provider + ':' + String(repository.repositoryId);

function validateRepositories(repositories) {
  if (!Array.isArray(repositories) || repositories.length === 0 || repositories.length > 500)
    fail('SOURCE_INGESTION_REPOSITORIES_INVALID');
  const keys = new Set();
  for (const repository of repositories) {
    if (!repository || typeof repository !== 'object' || Array.isArray(repository) ||
        !PROVIDERS.has(repository.provider) ||
        !/^[1-9][0-9]*$/.test(String(repository.repositoryId ?? '')) ||
        typeof repository.fullName !== 'string' || repository.fullName.length > 255 ||
        typeof repository.canonicalUrl !== 'string' ||
        !['public', 'private', 'internal'].includes(repository.visibility) ||
        typeof repository.defaultBranch !== 'string' || repository.defaultBranch.length < 1)
      fail('SOURCE_INGESTION_REPOSITORY_INVALID');
    const key = repositoryKey(repository);
    if (keys.has(key)) fail('SOURCE_INGESTION_DUPLICATE_REPOSITORY');
    keys.add(key);
  }
  return [...repositories].sort((a, b) => ordinal(repositoryKey(a), repositoryKey(b)));
}

function safeConcurrency(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 8)
    fail('SOURCE_INGESTION_CONCURRENCY_INVALID');
  return value;
}

async function mapLimit(items, concurrency, mapper, signal) {
  const results = new Array(items.length);
  let cursor = 0;
  let failure;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (!failure) {
      if (signal?.aborted) {
        failure = new TypeError('SOURCE_INGESTION_ABORTED');
        return;
      }
      const index = cursor++;
      if (index >= items.length) return;
      try {
        results[index] = await mapper(items[index], index);
      } catch (error) {
        failure = error;
        return;
      }
    }
  });
  await Promise.all(workers);
  if (failure) throw failure;
  return results;
}

/**
 * Acquire and optionally persist source snapshots for an explicit, caller-authorized repository
 * catalogue. Provider factories close over caller-owned authenticated transports; credentials are
 * never accepted as data, returned, serialized, logged or stored by this runner.
 *
 * Each repository is an independent transaction boundary. One inaccessible repository does not
 * block other identities, but the overall state remains PARTIAL until every requested identity
 * has a verified snapshot and (when enabled) durable receipt.
 */
export async function ingestSourceGenomeCatalog({
  repositories,
  providerFactories,
  pool,
  persistSnapshots = false,
  concurrency = 2,
  observedAt = new Date().toISOString(),
  maxFiles = 25000,
  maxFileBytes = 25 * 1024 * 1024,
  maxTotalBytes = 512 * 1024 * 1024,
  signal,
  persistSnapshot = recordSourceGenomeSnapshot,
} = {}) {
  const catalogue = validateRepositories(repositories);
  const limit = safeConcurrency(concurrency);
  if (!providerFactories || typeof providerFactories !== 'object' || Array.isArray(providerFactories))
    fail('SOURCE_INGESTION_PROVIDER_FACTORIES_REQUIRED');
  if (typeof observedAt !== 'string' || !Number.isFinite(Date.parse(observedAt)))
    fail('OBSERVED_AT_INVALID');
  if (typeof persistSnapshots !== 'boolean') fail('SOURCE_INGESTION_PERSIST_FLAG_INVALID');
  if (persistSnapshots && (!pool || typeof pool.connect !== 'function' || typeof persistSnapshot !== 'function'))
    fail('SOURCE_INGESTION_PERSISTENCE_REQUIRED');
  if (typeof persistSnapshot !== 'function') fail('SOURCE_INGESTION_PERSIST_CALLBACK_INVALID');
  if (signal?.aborted) fail('SOURCE_INGESTION_ABORTED');

  const results = await mapLimit(catalogue, limit, async repository => {
    const identity = Object.freeze({
      provider: repository.provider,
      repositoryId: String(repository.repositoryId),
      fullName: repository.fullName,
    });
    try {
      const factory = providerFactories[repository.provider];
      if (typeof factory !== 'function') {
        return Object.freeze({ identity, state: 'BLOCKED', errorCode: 'SOURCE_PROVIDER_FACTORY_MISSING' });
      }
      const provider = await factory(repository);
      if (!provider || typeof provider !== 'object' ||
          ['listRefs', 'getCommit', 'getTree', 'getBlob'].some(key => typeof provider[key] !== 'function')) {
        return Object.freeze({ identity, state: 'BLOCKED', errorCode: 'SOURCE_PROVIDER_ADAPTER_INVALID' });
      }
      const acquired = await acquireSourceGenome({
        repository,
        listRefs: provider.listRefs,
        getCommit: provider.getCommit,
        getTree: provider.getTree,
        getBlob: provider.getBlob,
        concurrency: Math.min(4, limit),
        maxFiles,
        maxFileBytes,
        maxTotalBytes,
        observedAt,
        includeFileBytes: persistSnapshots,
      });
      let persistence = null;
      if (persistSnapshots) {
        persistence = await persistSnapshot(pool, {
          repository,
          revision: acquired.snapshot.revision,
          files: acquired.filesForPersistence,
        }, observedAt);
        if (!persistence || persistence.state !== 'RECORDED' ||
            persistence.snapshotId !== acquired.snapshot.snapshotId ||
            persistence.manifestSha256 !== acquired.snapshot.manifestSha256 ||
            persistence.fileCount !== acquired.snapshot.metrics.fileCount) {
          fail('SOURCE_INGESTION_PERSISTENCE_RECEIPT_INVALID');
        }
      }
      return Object.freeze({
        identity,
        state: persistSnapshots ? 'PERSISTED' : 'ACQUIRED',
        revision: Object.freeze({
          commitSha: acquired.snapshot.revision.commitSha,
          treeSha: acquired.snapshot.revision.treeSha,
          parentCount: acquired.snapshot.revision.parentShas.length,
          refCount: acquired.snapshot.revision.refs.length,
        }),
        snapshot: Object.freeze({
          snapshotId: acquired.snapshot.snapshotId,
          manifestSha256: acquired.snapshot.manifestSha256,
          fileCount: acquired.snapshot.metrics.fileCount,
          sourceFiles: acquired.snapshot.metrics.sourceFiles,
          testFiles: acquired.snapshot.metrics.testFiles,
          documentationFiles: acquired.snapshot.metrics.documentationFiles,
          totalBytes: acquired.snapshot.metrics.totalBytes,
          uniqueSourceBytes: acquired.snapshot.metrics.uniqueSourceBytes,
        }),
        acquisition: acquired.acquisition,
        persistence,
      });
    } catch (error) {
      return Object.freeze({
        identity,
        state: signal?.aborted ? 'BLOCKED' : 'FAILED',
        errorCode: signal?.aborted ? 'SOURCE_INGESTION_ABORTED' : safeErrorCode(error),
      });
    }
  }, limit, signal);

  const acquiredCount = results.filter(result => result.state === 'ACQUIRED' || result.state === 'PERSISTED').length;
  const persistedCount = results.filter(result => result.state === 'PERSISTED').length;
  const failedCount = results.length - acquiredCount;
  const complete = failedCount === 0 && (!persistSnapshots || persistedCount === catalogue.length);
  return Object.freeze({
    schema: SOURCE_INGESTION_SCHEMA,
    state: complete ? (persistSnapshots ? 'PERSISTED_COMPLETE' : 'ACQUIRED_COMPLETE')
      : acquiredCount > 0 ? 'PARTIAL' : 'BLOCKED',
    authority: Object.freeze({
      sourceOnly: true,
      sourceExecution: false,
      runtimeAuthority: 'NONE',
      dispatchAllowed: false,
      executionAllowed: false,
      settlementAllowed: false,
      productionAdmission: 'DENY',
    }),
    requestedCount: catalogue.length,
    acquiredCount,
    persistedCount,
    failedCount,
    observedAt,
    results: Object.freeze(results),
  });
}
