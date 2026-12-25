import { createHash } from 'node:crypto';

const SCHEMA = '3xtrinity.source-genome/v1';
const RECEIPT_SCHEMA = '3xtrinity.source-genome-acquisition-receipt/v1';
const SHA1 = /^[a-f0-9]{40}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const FILE_FIELDS = ['path', 'gitBlobSha', 'sha256', 'sizeBytes', 'language', 'classification', 'mode', 'lineCount'];
const METRIC_FIELDS = [
  'fileCount', 'sourceFiles', 'testFiles', 'documentationFiles', 'configurationFiles',
  'generatedFiles', 'dependencyFiles', 'binaryFiles', 'unknownFiles', 'totalBytes',
  'sourceBytes', 'uniqueSourceBlobs', 'uniqueSourceBytes', 'duplicateSourceFiles',
  'physicalSourceLines', 'logicalSourceLines', 'testLines', 'commentLines', 'blankLines',
  'languageDistribution',
];
const CLASSES = new Set(['SOURCE', 'TEST', 'DOC', 'CONFIG', 'GENERATED', 'DEPENDENCY', 'BINARY', 'UNKNOWN']);
const HOSTS = Object.freeze({ github: 'github.com', gitlab: 'gitlab.com' });
const fail = code => { throw new TypeError(code); };
const ordinal = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const canonicalJson = value => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(value).sort(ordinal).map(key =>
    JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
};
const exact = (value, fields) => value !== null && typeof value === 'object' &&
  !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
const validPath = value => typeof value === 'string' && value.length > 0 && value.length <= 1024 &&
  !value.startsWith('/') && !value.endsWith('/') && !value.includes('\\') &&
  !value.includes(':') && !value.includes('\0') &&
  !value.split('/').some(part => !part || part === '.' || part === '..');
const validRef = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,255}$/.test(value) &&
  !value.startsWith('/') && !value.endsWith('/') &&
  !value.split('/').some(part => !part || part === '.' || part === '..');

function normalizeRepository(input) {
  const fields = ['provider', 'repositoryId', 'ownerId', 'fullName', 'canonicalUrl', 'visibility', 'defaultBranch'];
  if (!exact(input, fields)) fail('SOURCE_GENOME_RECEIPT_REPOSITORY_SHAPE_INVALID');
  const host = HOSTS[input.provider];
  if (!host || !/^[1-9][0-9]*$/.test(String(input.repositoryId)) ||
      !/^[1-9][0-9]*$/.test(String(input.ownerId))) fail('SOURCE_GENOME_RECEIPT_REPOSITORY_ID_INVALID');
  if (typeof input.fullName !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(input.fullName))
    fail('SOURCE_GENOME_RECEIPT_REPOSITORY_NAME_INVALID');
  let url;
  try { url = new URL(input.canonicalUrl); } catch { fail('SOURCE_GENOME_RECEIPT_REPOSITORY_URL_INVALID'); }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== host || url.username || url.password ||
      url.search || url.hash || url.pathname.replace(/\/$/, '') !== '/' + input.fullName)
    fail('SOURCE_GENOME_RECEIPT_REPOSITORY_URL_INVALID');
  if (!['public', 'private', 'internal'].includes(input.visibility) || !validRef(input.defaultBranch))
    fail('SOURCE_GENOME_RECEIPT_REPOSITORY_METADATA_INVALID');
  return Object.freeze({ ...input, canonicalUrl: url.origin + url.pathname.replace(/\/$/, '') });
}

function integer(value, code, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(code);
  return value;
}

function deriveMetrics(files) {
  const count = Object.create(null);
  const languages = Object.create(null);
  const sourceBlobs = new Map();
  let totalBytes = 0;
  let sourceBytes = 0;
  let sourceLines = 0;
  let sourceLinesUnknown = false;

  for (const file of files) {
    count[file.classification] = (count[file.classification] ?? 0) + 1;
    totalBytes += file.sizeBytes;
    if (file.classification === 'SOURCE') {
      sourceBytes += file.sizeBytes;
      languages[file.language] = (languages[file.language] ?? 0) + 1;
      sourceBlobs.set(file.sha256, file.sizeBytes);
      if (file.lineCount === null) sourceLinesUnknown = true;
      else sourceLines += file.lineCount;
    }
  }

  return {
    fileCount: files.length,
    sourceFiles: count.SOURCE ?? 0,
    testFiles: count.TEST ?? 0,
    documentationFiles: count.DOC ?? 0,
    configurationFiles: count.CONFIG ?? 0,
    generatedFiles: count.GENERATED ?? 0,
    dependencyFiles: count.DEPENDENCY ?? 0,
    binaryFiles: count.BINARY ?? 0,
    unknownFiles: count.UNKNOWN ?? 0,
    totalBytes,
    sourceBytes,
    uniqueSourceBlobs: sourceBlobs.size,
    uniqueSourceBytes: [...sourceBlobs.values()].reduce((sum, size) => sum + size, 0),
    duplicateSourceFiles: (count.SOURCE ?? 0) - sourceBlobs.size,
    physicalSourceLines: sourceLinesUnknown ? null : sourceLines,
    logicalSourceLines: null,
    testLines: null,
    commentLines: null,
    blankLines: null,
    languageDistribution: Object.fromEntries(Object.entries(languages).sort(([a], [b]) => ordinal(a, b))),
  };
}

function validateReceipt(receipt) {
  const fields = [
    'schema', 'capturedAt', 'repository', 'revision', 'sourceTreeEvidence', 'refInventory',
    'byteAcquisition', 'manifestSha256', 'snapshotId', 'metrics', 'files', 'persistence', 'authority',
  ];
  if (!exact(receipt, fields)) fail('SOURCE_GENOME_RECEIPT_SHAPE_INVALID');
  if (receipt.schema !== RECEIPT_SCHEMA) fail('SOURCE_GENOME_RECEIPT_SCHEMA_INVALID');
  if (typeof receipt.capturedAt !== 'string' || !Number.isFinite(Date.parse(receipt.capturedAt)))
    fail('SOURCE_GENOME_RECEIPT_CAPTURE_TIME_INVALID');

  const repository = normalizeRepository(receipt.repository);
  if (!exact(receipt.revision, ['commitSha', 'treeSha', 'parentShas', 'refs']))
    fail('SOURCE_GENOME_RECEIPT_REVISION_INVALID');
  const { commitSha, treeSha } = receipt.revision;
  if ((!SHA1.test(commitSha ?? '') && !SHA256.test(commitSha ?? '')) ||
      (!SHA1.test(treeSha ?? '') && !SHA256.test(treeSha ?? '')))
    fail('SOURCE_GENOME_RECEIPT_REVISION_SHA_INVALID');
  const parents = receipt.revision.parentShas;
  if (!Array.isArray(parents) || parents.length > 32 ||
      parents.some(sha => !SHA1.test(sha) && !SHA256.test(sha)) || new Set(parents).size !== parents.length)
    fail('SOURCE_GENOME_RECEIPT_ANCESTRY_INVALID');
  const rawRefs = receipt.revision.refs;
  if (!Array.isArray(rawRefs) || rawRefs.length < 1 || rawRefs.length > 10000)
    fail('SOURCE_GENOME_RECEIPT_REFS_INVALID');
  const refs = rawRefs.map(ref => {
    if (!exact(ref, ['name', 'commitSha']) || !validRef(ref.name) ||
        (!SHA1.test(ref.commitSha ?? '') && !SHA256.test(ref.commitSha ?? '')))
      fail('SOURCE_GENOME_RECEIPT_REF_INVALID');
    return { name: ref.name, commitSha: ref.commitSha };
  }).sort((a, b) => ordinal(a.name, b.name));
  if (new Set(refs.map(ref => ref.name)).size !== refs.length ||
      refs.some((ref, index) => ref.name !== rawRefs[index].name))
    fail('SOURCE_GENOME_RECEIPT_REF_ORDER_OR_DUPLICATE');
  if (!refs.some(ref => ref.name === 'refs/heads/' + repository.defaultBranch && ref.commitSha === commitSha))
    fail('SOURCE_GENOME_RECEIPT_DEFAULT_BRANCH_MISMATCH');

  if (!Array.isArray(receipt.files) || receipt.files.length < 1 || receipt.files.length > 25000)
    fail('SOURCE_GENOME_RECEIPT_FILE_COUNT_INVALID');
  const gitSha = commitSha.length === 64 ? SHA256 : SHA1;
  const files = receipt.files.map(file => {
    if (!exact(file, FILE_FIELDS) || !validPath(file.path) ||
        !gitSha.test(file.gitBlobSha ?? '') || !SHA256.test(file.sha256 ?? ''))
      fail('SOURCE_GENOME_RECEIPT_FILE_HASH_OR_SHAPE_INVALID');
    if (!Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0 ||
        !/^[A-Za-z][A-Za-z0-9_+#.-]{0,47}$/.test(file.language ?? '') ||
        !CLASSES.has(file.classification) || !['100644', '100755'].includes(file.mode) ||
        !(file.lineCount === null || (Number.isSafeInteger(file.lineCount) && file.lineCount >= 0)))
      fail('SOURCE_GENOME_RECEIPT_FILE_METADATA_INVALID');
    return { ...file };
  });
  const sortedFiles = [...files].sort((a, b) => ordinal(a.path, b.path));
  if (new Set(files.map(file => file.path)).size !== files.length ||
      files.some((file, index) => file.path !== sortedFiles[index].path))
    fail('SOURCE_GENOME_RECEIPT_FILE_ORDER_OR_DUPLICATE');

  const tree = receipt.sourceTreeEvidence;
  const treeFields = [
    'providerReturnedCommitTreeSha', 'method', 'recursiveTreeEntries', 'directories',
    'blobs', 'directoryObjectShaChecks', 'rootTreeShaReconstructed',
  ];
  if (!exact(tree, treeFields) || tree.providerReturnedCommitTreeSha !== false ||
      tree.method !== 'RECONSTRUCTED_GIT_TREE_FROM_COMPLETE_PROVIDER_TREE_ENTRIES_AND_VERIFIED_BLOB_OBJECTS' ||
      tree.rootTreeShaReconstructed !== treeSha)
    fail('SOURCE_GENOME_RECEIPT_TREE_PROVENANCE_INVALID');
  integer(tree.recursiveTreeEntries, 'SOURCE_GENOME_RECEIPT_TREE_ENTRY_COUNT_INVALID', 1);
  integer(tree.directories, 'SOURCE_GENOME_RECEIPT_DIRECTORY_COUNT_INVALID');
  integer(tree.blobs, 'SOURCE_GENOME_RECEIPT_TREE_BLOB_COUNT_INVALID', 1);
  integer(tree.directoryObjectShaChecks, 'SOURCE_GENOME_RECEIPT_DIRECTORY_CHECK_COUNT_INVALID');
  if (tree.blobs !== files.length || tree.recursiveTreeEntries !== tree.directories + tree.blobs ||
      tree.directoryObjectShaChecks !== tree.directories)
    fail('SOURCE_GENOME_RECEIPT_TREE_COUNTS_MISMATCH');

  const byte = receipt.byteAcquisition;
  const byteFields = [
    'uniqueBlobsFetched', 'gitBlobHashesVerified', 'sha256FingerprintsComputed',
    'totalBytes', 'complete', 'coverage',
  ];
  if (!exact(byte, byteFields) || byte.complete !== true ||
      byte.coverage !== 'BYTE_COMPLETE_FOR_MAIN_COMMIT_TREE')
    fail('SOURCE_GENOME_RECEIPT_BYTE_ACQUISITION_INCOMPLETE');
  integer(byte.uniqueBlobsFetched, 'SOURCE_GENOME_RECEIPT_UNIQUE_BLOB_COUNT_INVALID', 1, files.length);
  integer(byte.gitBlobHashesVerified, 'SOURCE_GENOME_RECEIPT_GIT_HASH_COUNT_INVALID', 1, files.length);
  integer(byte.sha256FingerprintsComputed, 'SOURCE_GENOME_RECEIPT_SHA256_COUNT_INVALID', 1, files.length);
  integer(byte.totalBytes, 'SOURCE_GENOME_RECEIPT_TOTAL_BYTES_INVALID');
  const uniqueGitBlobCount = new Set(files.map(file => file.gitBlobSha)).size;
  if (byte.uniqueBlobsFetched !== uniqueGitBlobCount ||
      byte.gitBlobHashesVerified !== uniqueGitBlobCount ||
      byte.sha256FingerprintsComputed !== files.length)
    fail('SOURCE_GENOME_RECEIPT_UNIQUE_BLOB_COUNTER_MISMATCH');

  const inventory = receipt.refInventory;
  if (!exact(inventory, ['branchCount', 'tagCount', 'refCount', 'branches', 'tags']) ||
      !Array.isArray(inventory.branches) || !Array.isArray(inventory.tags))
    fail('SOURCE_GENOME_RECEIPT_REF_INVENTORY_INVALID');
  integer(inventory.branchCount, 'SOURCE_GENOME_RECEIPT_BRANCH_COUNT_INVALID');
  integer(inventory.tagCount, 'SOURCE_GENOME_RECEIPT_TAG_COUNT_INVALID');
  integer(inventory.refCount, 'SOURCE_GENOME_RECEIPT_REF_COUNT_INVALID', 1, 10000);
  const normalizeInventory = list => list.map(ref => {
    if (!exact(ref, ['name', 'commitSha']) || !validRef(ref.name) ||
        (!SHA1.test(ref.commitSha ?? '') && !SHA256.test(ref.commitSha ?? '')))
      fail('SOURCE_GENOME_RECEIPT_REF_INVENTORY_ENTRY_INVALID');
    return { name: ref.name, commitSha: ref.commitSha };
  }).sort((a, b) => ordinal(a.name, b.name));
  const branches = normalizeInventory(inventory.branches);
  const tags = normalizeInventory(inventory.tags);
  const expectedBranches = refs.filter(ref => ref.name.startsWith('refs/heads/'))
    .map(ref => ({ name: ref.name.slice(11), commitSha: ref.commitSha }));
  const expectedTags = refs.filter(ref => ref.name.startsWith('refs/tags/'))
    .map(ref => ({ name: ref.name.slice(10), commitSha: ref.commitSha }));
  if (inventory.branchCount !== branches.length || inventory.tagCount !== tags.length ||
      inventory.refCount !== refs.length || new Set(branches.map(ref => ref.name)).size !== branches.length ||
      new Set(tags.map(ref => ref.name)).size !== tags.length ||
      canonicalJson(branches) !== canonicalJson(expectedBranches) ||
      canonicalJson(tags) !== canonicalJson(expectedTags))
    fail('SOURCE_GENOME_RECEIPT_REF_INVENTORY_MISMATCH');

  if (!exact(receipt.metrics, METRIC_FIELDS)) fail('SOURCE_GENOME_RECEIPT_METRICS_SHAPE_INVALID');
  const metrics = deriveMetrics(files);
  if (canonicalJson(metrics) !== canonicalJson(receipt.metrics) || byte.totalBytes !== metrics.totalBytes)
    fail('SOURCE_GENOME_RECEIPT_METRICS_MISMATCH');

  const manifestSha256 = sha256(Buffer.from(canonicalJson(files)));
  if (!SHA256.test(receipt.manifestSha256 ?? '') || receipt.manifestSha256 !== manifestSha256)
    fail('SOURCE_GENOME_RECEIPT_MANIFEST_SHA_MISMATCH');
  const revision = { commitSha, treeSha, parentShas: [...parents], refs };
  const snapshotCore = { schema: SCHEMA, repository, revision, manifestSha256, metrics };
  const snapshotId = sha256(Buffer.from(canonicalJson(snapshotCore)));
  if (!SHA256.test(receipt.snapshotId ?? '') || receipt.snapshotId !== snapshotId)
    fail('SOURCE_GENOME_RECEIPT_SNAPSHOT_ID_MISMATCH');

  if (!exact(receipt.persistence, ['status', 'reason']) ||
      receipt.persistence.status !== 'NOT_PERSISTED' ||
      typeof receipt.persistence.reason !== 'string' || receipt.persistence.reason.length > 500)
    fail('SOURCE_GENOME_RECEIPT_PERSISTENCE_STATE_INVALID');
  if (!exact(receipt.authority, [
    'runtimeAuthority', 'dispatchAllowed', 'executionAllowed', 'settlementAllowed', 'productionAdmission',
  ]) || receipt.authority.runtimeAuthority !== 'NONE' || receipt.authority.dispatchAllowed !== false ||
      receipt.authority.executionAllowed !== false || receipt.authority.settlementAllowed !== false ||
      receipt.authority.productionAdmission !== 'DENY')
    fail('SOURCE_GENOME_RECEIPT_AUTHORITY_INVALID');

  return {
    repository, revision, manifestSha256, snapshotId, metrics, files,
    capturedAt: receipt.capturedAt, treeEvidence: tree, byteAcquisition: byte,
    refInventory: { branchCount: inventory.branchCount, tagCount: inventory.tagCount, refCount: inventory.refCount },
  };
}

/**
 * Persist validated source-acquisition metadata in the append-only NEXUS ledger.
 * Source bytes are not accepted or stored here. Provider authentication and byte
 * verification must have happened in the upstream acquisition adapter.
 */
export async function recordSourceGenomeReceipt(pool, receipt, observedAt = receipt?.capturedAt) {
  const valid = validateReceipt(receipt);
  if (!pool || typeof pool.connect !== 'function') fail('POSTGRES_POOL_REQUIRED');
  if (typeof observedAt !== 'string' || !Number.isFinite(Date.parse(observedAt)))
    fail('OBSERVED_AT_INVALID');

  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query('BEGIN');
    transactionOpen = true;
    await client.query('SET LOCAL ROLE nexus_source_ledger_writer');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      valid.repository.provider + ':' + String(valid.repository.repositoryId),
    ]);
    const inserted = await client.query(
      'INSERT INTO source_genome_snapshots ' +
      '(snapshot_id, schema_version, repository_id, provider, commit_sha, tree_sha, parent_shas, refs, manifest_sha256, metrics, observed_at) ' +
      'VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10::jsonb,$11) ' +
      'ON CONFLICT (snapshot_id) DO NOTHING RETURNING snapshot_id',
      [
        valid.snapshotId, SCHEMA, String(valid.repository.repositoryId), valid.repository.provider,
        valid.revision.commitSha, valid.revision.treeSha, JSON.stringify(valid.revision.parentShas),
        JSON.stringify(valid.revision.refs), valid.manifestSha256, JSON.stringify(valid.metrics), observedAt,
      ],
    );
    const headers = await client.query(
      'SELECT snapshot_id, schema_version, repository_id, provider, commit_sha, tree_sha, ' +
      'parent_shas, refs, manifest_sha256, metrics FROM source_genome_snapshots WHERE snapshot_id=$1',
      [valid.snapshotId],
    );
    const header = headers.rows[0];
    if (!header || header.snapshot_id !== valid.snapshotId || header.schema_version !== SCHEMA ||
        header.repository_id !== String(valid.repository.repositoryId) ||
        header.provider !== valid.repository.provider || header.commit_sha !== valid.revision.commitSha ||
        header.tree_sha !== valid.revision.treeSha || header.manifest_sha256 !== valid.manifestSha256 ||
        canonicalJson(header.parent_shas) !== canonicalJson(valid.revision.parentShas) ||
        canonicalJson(header.refs) !== canonicalJson(valid.revision.refs) ||
        canonicalJson(header.metrics) !== canonicalJson(valid.metrics))
      fail('SOURCE_GENOME_RECEIPT_HEADER_READBACK_MISMATCH');

    if (inserted.rowCount === 1) {
      const fileRows = valid.files.map(file => ({
        path: file.path, git_blob_sha: file.gitBlobSha, sha256: file.sha256,
        size_bytes: file.sizeBytes, language: file.language, classification: file.classification,
        mode: file.mode, line_count: file.lineCount,
      }));
      await client.query(
        'INSERT INTO source_genome_snapshot_files ' +
        '(snapshot_id, path, git_blob_sha, sha256, size_bytes, language, classification, mode, line_count) ' +
        'SELECT $1, f.path, f.git_blob_sha, f.sha256, f.size_bytes, f.language, f.classification, f.mode, f.line_count ' +
        'FROM jsonb_to_recordset($2::jsonb) AS f(path text, git_blob_sha text, sha256 text, ' +
        'size_bytes bigint, language text, classification text, mode text, line_count bigint)',
        [valid.snapshotId, JSON.stringify(fileRows)],
      );
    }
    const selectedFiles = await client.query(
      'SELECT path, git_blob_sha AS "gitBlobSha", sha256, size_bytes AS "sizeBytes", ' +
      'language, classification, mode, line_count AS "lineCount" ' +
      'FROM source_genome_snapshot_files WHERE snapshot_id=$1 ORDER BY path COLLATE "C"',
      [valid.snapshotId],
    );
    const actualFiles = selectedFiles.rows.map(row => ({
      ...row, sizeBytes: Number(row.sizeBytes),
      lineCount: row.lineCount === null ? null : Number(row.lineCount),
    }));
    if (canonicalJson(actualFiles) !== canonicalJson(valid.files))
      fail('SOURCE_GENOME_RECEIPT_FILE_READBACK_MISMATCH');

    const eventId = sha256(Buffer.from('SOURCE_SNAPSHOT_RECORDED\n' + valid.snapshotId));
    const eventPayload = {
      receiptSchema: RECEIPT_SCHEMA,
      manifestSha256: valid.manifestSha256,
      fileCount: valid.files.length,
      capturedAt: valid.capturedAt,
      sourceTreeEvidence: valid.treeEvidence,
      byteAcquisition: valid.byteAcquisition,
      refInventory: valid.refInventory,
    };
    const event = await client.query(
      'INSERT INTO source_genome_integrity_events(event_id,snapshot_id,event_type,payload) ' +
      "VALUES($1,$2,'SOURCE_SNAPSHOT_RECORDED',$3::jsonb) ON CONFLICT(event_id) DO NOTHING RETURNING event_id",
      [eventId, valid.snapshotId, JSON.stringify(eventPayload)],
    );
    if (event.rowCount === 0) {
      const prior = await client.query('SELECT payload FROM source_genome_integrity_events WHERE event_id=$1', [eventId]);
      if (!prior.rows[0] || canonicalJson(prior.rows[0].payload) !== canonicalJson(eventPayload))
        fail('SOURCE_GENOME_RECEIPT_EVENT_READBACK_MISMATCH');
    }

    await client.query('COMMIT');
    transactionOpen = false;
    return Object.freeze({
      state: 'RECORDED', idempotent: inserted.rowCount === 0,
      snapshotId: valid.snapshotId, manifestSha256: valid.manifestSha256,
      fileCount: valid.files.length, sourceTreeEvidenceMethod: valid.treeEvidence.method,
      rawFileContentsPersisted: false, runtimeAuthority: 'NONE', productionAdmission: 'DENY',
    });
  } catch (error) {
    if (transactionOpen) {
      try { await client.query('ROLLBACK'); } catch { /* preserve original failure */ }
    }
    throw error;
  } finally {
    client.release();
  }
}
