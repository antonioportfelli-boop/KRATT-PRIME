import { createHash } from 'node:crypto';
import { types } from 'node:util';

export const SOURCE_GENOME_SCHEMA = '3xtrinity.source-genome/v1';
const SHA1 = /^[a-f0-9]{40}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const compareOrdinal = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const HOSTS = Object.freeze({ github: 'github.com', gitlab: 'gitlab.com' });
const fail = code => { throw new TypeError(code); };
const isRecord = value => value !== null && typeof value === 'object' &&
  !Array.isArray(value) && !types.isProxy(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const exact = (value, required, optional = []) => isRecord(value) &&
  Reflect.ownKeys(value).every(key => typeof key === 'string' && [...required, ...optional].includes(key) &&
    Object.getOwnPropertyDescriptor(value, key)?.get === undefined &&
    Object.getOwnPropertyDescriptor(value, key)?.set === undefined) &&
  required.every(key => Object.hasOwn(value, key));
const canonicalJson = value => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (!isRecord(value)) fail('CANONICAL_VALUE_INVALID');
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
};
const json = canonicalJson;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const validRef = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,255}$/.test(value) &&
  !value.startsWith('/') && !value.endsWith('/') && !value.split('/').some(part => !part || part === '.' || part === '..');
const validPath = value => typeof value === 'string' && value.length > 0 && value.length <= 1024 &&
  !value.startsWith('/') && !value.endsWith('/') && !value.includes('\\') && !value.includes(':') &&
  !value.includes('\0') && !value.split('/').some(part => !part || part === '.' || part === '..');

function normalizeRepository(input) {
  const required = ['provider', 'repositoryId', 'ownerId', 'fullName', 'canonicalUrl', 'visibility', 'defaultBranch'];
  if (!exact(input, required)) fail('REPOSITORY_SHAPE_INVALID');
  const host = HOSTS[input.provider];
  if (!host || !/^[1-9][0-9]*$/.test(String(input.repositoryId)) ||
      !/^[1-9][0-9]*$/.test(String(input.ownerId))) fail('REPOSITORY_IDENTITY_INVALID');
  if (typeof input.fullName !== 'string' || input.fullName.length > 255 ||
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(input.fullName)) fail('REPOSITORY_NAME_INVALID');
  let url;
  try { url = new URL(input.canonicalUrl); } catch { fail('REPOSITORY_URL_INVALID'); }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== host || url.username || url.password ||
      url.search || url.hash || url.pathname.replace(/\/$/, '') !== '/' + input.fullName) fail('REPOSITORY_URL_INVALID');
  if (!['public', 'private', 'internal'].includes(input.visibility) || !validRef(input.defaultBranch))
    fail('REPOSITORY_METADATA_INVALID');
  return Object.freeze({ ...input, canonicalUrl: url.origin + url.pathname.replace(/\/$/, '') });
}

export function fingerprintSourceFile({ path, bytes, language, classification = 'SOURCE', mode = '100644', gitObjectFormat = 'sha1' } = {}) {
  if (!validPath(path)) fail('SOURCE_PATH_INVALID');
  if (!(bytes instanceof Uint8Array) || types.isProxy(bytes)) fail('SOURCE_BYTES_INVALID');
  if (!/^[A-Za-z][A-Za-z0-9_+#.-]{0,47}$/.test(language ?? '') ||
      !['SOURCE', 'TEST', 'DOC', 'CONFIG', 'GENERATED', 'DEPENDENCY', 'BINARY', 'UNKNOWN'].includes(classification))
    fail('SOURCE_CLASSIFICATION_INVALID');
  if (!['100644', '100755'].includes(mode)) fail('SOURCE_MODE_INVALID');
  if (!['sha1', 'sha256'].includes(gitObjectFormat)) fail('GIT_OBJECT_FORMAT_INVALID');
  const content = Buffer.from(bytes);
  const header = Buffer.from('blob ' + content.length + '\0', 'utf8');
  const gitBlobSha = createHash(gitObjectFormat).update(header).update(content).digest('hex');
  const isBinary = classification === 'BINARY' || content.includes(0);
  const lineCount = isBinary ? null : content.length === 0 ? 0 :
    (content.toString('utf8').match(/\n/g) ?? []).length + (content.at(-1) === 10 ? 0 : 1);
  return Object.freeze({ path, gitBlobSha, sha256: sha256(content), sizeBytes: content.length,
    language, classification, mode, lineCount });
}

export function buildSourceGenomeSnapshot({ repository, revision, files } = {}) {
  if (!exact(arguments[0] ?? {}, ['repository', 'revision', 'files']) ||
      !exact(revision, ['commitSha', 'treeSha', 'parentShas', 'refs'])) fail('SNAPSHOT_SHAPE_INVALID');
  const source = normalizeRepository(repository);
  if (!SHA1.test(revision.commitSha ?? '') && !SHA256.test(revision.commitSha ?? '')) fail('COMMIT_SHA_INVALID');
  if (!SHA1.test(revision.treeSha ?? '') && !SHA256.test(revision.treeSha ?? '')) fail('TREE_SHA_INVALID');
  if (!Array.isArray(revision.parentShas) || revision.parentShas.length > 32 ||
      revision.parentShas.some(sha => !SHA1.test(sha) && !SHA256.test(sha)) ||
      new Set(revision.parentShas).size !== revision.parentShas.length) fail('PARENT_LIST_INVALID');
  if (!Array.isArray(revision.refs) || revision.refs.length > 10000) fail('REF_LIST_INVALID');
  const refs = revision.refs.map(ref => {
    if (!exact(ref, ['name', 'commitSha']) || !validRef(ref.name) ||
        (!SHA1.test(ref.commitSha ?? '') && !SHA256.test(ref.commitSha ?? ''))) fail('REF_INVALID');
    return { name: ref.name, commitSha: ref.commitSha };
  }).sort((a, b) => compareOrdinal(a.name, b.name));
  if (new Set(refs.map(ref => ref.name)).size !== refs.length) fail('REF_DUPLICATE');
  if (!Array.isArray(files) || files.length > 25000) fail('FILE_LIST_INVALID');
  const normalized = files.map(file => fingerprintSourceFile({ ...file, gitObjectFormat:
    (revision.commitSha.length === 64 ? 'sha256' : 'sha1') })).sort((a, b) => compareOrdinal(a.path, b.path));
  if (new Set(normalized.map(file => file.path)).size !== normalized.length) fail('SOURCE_PATH_DUPLICATE');
  const byClass = Object.create(null), byLanguage = Object.create(null), blobs = new Map();
  for (const file of normalized) {
    byClass[file.classification] = (byClass[file.classification] ?? 0) + 1;
    if (file.classification === 'SOURCE') byLanguage[file.language] = (byLanguage[file.language] ?? 0) + 1;
    if (file.classification === 'SOURCE') blobs.set(file.sha256, file.sizeBytes);
  }
  const metrics = Object.freeze({ fileCount: normalized.length,
    sourceFiles: byClass.SOURCE ?? 0, testFiles: byClass.TEST ?? 0, documentationFiles: byClass.DOC ?? 0,
    configurationFiles: byClass.CONFIG ?? 0, generatedFiles: byClass.GENERATED ?? 0,
    dependencyFiles: byClass.DEPENDENCY ?? 0, binaryFiles: byClass.BINARY ?? 0,
    unknownFiles: byClass.UNKNOWN ?? 0,
    totalBytes: normalized.reduce((n, file) => n + file.sizeBytes, 0),
    sourceBytes: normalized.filter(file => file.classification === 'SOURCE').reduce((n, file) => n + file.sizeBytes, 0),
    uniqueSourceBlobs: blobs.size, uniqueSourceBytes: [...blobs.values()].reduce((n, size) => n + size, 0),
    duplicateSourceFiles: (byClass.SOURCE ?? 0) - blobs.size,
    physicalSourceLines: normalized.some(file => file.classification === 'SOURCE' && file.lineCount === null)
      ? null : normalized.filter(file => file.classification === 'SOURCE').reduce((n, file) => n + file.lineCount, 0),
    logicalSourceLines: null, testLines: null, commentLines: null, blankLines: null,
    languageDistribution: Object.freeze(Object.fromEntries(Object.entries(byLanguage).sort(([a], [b]) => compareOrdinal(a, b)))) });
  const manifest = normalized.map(({ path, gitBlobSha, sha256: digest, sizeBytes, language, classification, mode, lineCount }) =>
    ({ path, gitBlobSha, sha256: digest, sizeBytes, language, classification, mode, lineCount }));
  const manifestSha256 = sha256(Buffer.from(json(manifest)));
  const snapshotCore = { schema: SOURCE_GENOME_SCHEMA, repository: source, revision: {
    commitSha: revision.commitSha, treeSha: revision.treeSha, parentShas: [...revision.parentShas], refs },
    manifestSha256, metrics };
  return Object.freeze({ ...snapshotCore, snapshotId: sha256(Buffer.from(json(snapshotCore))), files: Object.freeze(manifest) });
}

export function compareSourceGenomes(previous, current, { currentAccess = 'ACCESSIBLE' } = {}) {
  const previousRepository = previous?.repository;
  const currentRepository = current?.repository;
  if (!previousRepository || !currentRepository ||
      previousRepository.provider !== currentRepository.provider ||
      String(previousRepository.repositoryId) !== String(currentRepository.repositoryId))
    fail('REPOSITORY_IDENTITY_MISMATCH');
  if (currentAccess !== 'ACCESSIBLE') return Object.freeze({ state: currentAccess === 'NOT_FOUND'
    ? 'UNKNOWN_NOT_FOUND' : 'BLOCKED', deletionConfirmed: false, reason: currentAccess === 'NOT_FOUND'
    ? 'NOT_FOUND_IS_NOT_DELETION_PROOF' : 'CURRENT_SOURCE_UNAVAILABLE' });
  const old = new Map(previous.files.map(file => [file.path, file]));
  const now = new Map(current.files.map(file => [file.path, file]));
  const missingFiles = [...old].filter(([path]) => !now.has(path)).map(([path, file]) => ({ path, sha256: file.sha256 }));
  const newFiles = [...now].filter(([path]) => !old.has(path)).map(([path, file]) => ({ path, sha256: file.sha256 }));
  const modifiedFiles = [...now].filter(([path, file]) => old.has(path) && old.get(path).sha256 !== file.sha256)
    .map(([path, file]) => ({ path, previousSha256: old.get(path).sha256, currentSha256: file.sha256 }));
  return Object.freeze({ state: 'OBSERVED', missingFiles, newFiles, modifiedFiles, deletionConfirmed: false });
}

export async function recordSourceGenomeSnapshot(pool, input, observedAt = new Date().toISOString()) {
  if (!pool || typeof pool.connect !== 'function') fail('POSTGRES_POOL_REQUIRED');
  if (!Number.isFinite(Date.parse(observedAt))) fail('OBSERVED_AT_INVALID');
  const snapshot = buildSourceGenomeSnapshot(input), client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query('BEGIN'); transactionOpen = true;
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [snapshot.repository.provider + ':' + snapshot.repository.repositoryId]);
    const inserted = await client.query('INSERT INTO source_genome_snapshots ' +
      '(snapshot_id, schema_version, repository_id, provider, commit_sha, tree_sha, parent_shas, refs, manifest_sha256, metrics, observed_at) ' +
      'VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10::jsonb,$11) ON CONFLICT (snapshot_id) DO NOTHING RETURNING snapshot_id',
    [snapshot.snapshotId, snapshot.schema, String(snapshot.repository.repositoryId), snapshot.repository.provider,
      snapshot.revision.commitSha, snapshot.revision.treeSha, JSON.stringify(snapshot.revision.parentShas),
      JSON.stringify(snapshot.revision.refs), snapshot.manifestSha256, JSON.stringify(snapshot.metrics), observedAt]);
    const persistedFiles = snapshot.files.map(file => ({
      path: file.path,
      git_blob_sha: file.gitBlobSha,
      sha256: file.sha256,
      size_bytes: file.sizeBytes,
      language: file.language,
      classification: file.classification,
      mode: file.mode,
      line_count: file.lineCount,
    }));
    await client.query('INSERT INTO source_genome_snapshot_files ' +
      '(snapshot_id, path, git_blob_sha, sha256, size_bytes, language, classification, mode, line_count) ' +
      'SELECT $1, f.path, f.git_blob_sha, f.sha256, f.size_bytes, f.language, f.classification, f.mode, f.line_count ' +
      'FROM jsonb_to_recordset($2::jsonb) AS f(path text, git_blob_sha text, sha256 text, ' +
      'size_bytes bigint, language text, classification text, mode text, line_count bigint) ' +
      'ON CONFLICT (snapshot_id, path) DO NOTHING', [snapshot.snapshotId, JSON.stringify(persistedFiles)]);
    const rows = await client.query('SELECT path, git_blob_sha AS "gitBlobSha", sha256, size_bytes AS "sizeBytes", ' +
      'language, classification, mode, line_count AS "lineCount" FROM source_genome_snapshot_files ' +
      'WHERE snapshot_id=$1 ORDER BY path COLLATE "C"', [snapshot.snapshotId]);
    const actual = rows.rows.map(row => ({ ...row, sizeBytes: Number(row.sizeBytes), lineCount: row.lineCount === null ? null : Number(row.lineCount) }));
    if (JSON.stringify(actual) !== JSON.stringify(snapshot.files)) fail('SOURCE_GENOME_PERSISTENCE_MISMATCH');
    const eventId = sha256(Buffer.from('SOURCE_SNAPSHOT_RECORDED\n' + snapshot.snapshotId));
    await client.query('INSERT INTO source_genome_integrity_events(event_id,snapshot_id,event_type,payload) ' +
      "VALUES($1,$2,'SOURCE_SNAPSHOT_RECORDED',$3::jsonb) ON CONFLICT(event_id) DO NOTHING",
    [eventId, snapshot.snapshotId, JSON.stringify({ manifestSha256: snapshot.manifestSha256, fileCount: snapshot.files.length })]);
    await client.query('COMMIT'); transactionOpen = false;
    return Object.freeze({ state: 'RECORDED', idempotent: inserted.rowCount === 0,
      snapshotId: snapshot.snapshotId, manifestSha256: snapshot.manifestSha256, fileCount: snapshot.files.length });
  } catch (error) {
    if (transactionOpen) { try { await client.query('ROLLBACK'); } catch { /* preserve original failure */ } }
    throw error;
  } finally { client.release(); }
}