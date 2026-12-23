import { buildSourceGenomeSnapshot, fingerprintSourceFile } from './source-genome-ledger-v20.mjs';

const SHA1 = /^[a-f0-9]{40}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const fail = code => { throw new TypeError(code); };
const ordinal = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const SAFE_SOURCE_MODES = new Set(['100644', '100755']);
const LANGUAGE_BY_EXT = Object.freeze({
  mjs: 'JavaScript', cjs: 'JavaScript', js: 'JavaScript', jsx: 'JavaScript',
  ts: 'TypeScript', tsx: 'TypeScript', py: 'Python', rs: 'Rust', go: 'Go',
  java: 'Java', c: 'C', h: 'C', cc: 'C++', cpp: 'C++', hpp: 'C++',
  cs: 'CSharp', swift: 'Swift', kt: 'Kotlin', sql: 'SQL', sh: 'Shell',
  ps1: 'PowerShell', html: 'HTML', css: 'CSS', scss: 'SCSS',
  json: 'JSON', yml: 'YAML', yaml: 'YAML', toml: 'TOML', ini: 'INI',
  md: 'Markdown', rst: 'reStructuredText', adoc: 'AsciiDoc',
});
const BINARY_EXTENSIONS = new Set([
  'png','jpg','jpeg','gif','webp','ico','pdf','zip','gz','7z','dll','exe',
  'so','dylib','vst3','mp3','wav','flac','ogg','woff','woff2','ttf','otf',
]);

function safePath(path) {
  return typeof path === 'string' && path.length > 0 && path.length <= 1024 &&
    !path.startsWith('/') && !path.endsWith('/') && !path.includes('\\') &&
    !path.includes('\0') && !path.includes(':') &&
    !path.split('/').some(part => !part || part === '.' || part === '..');
}

export function classifySourcePath(path) {
  if (!safePath(path)) fail('SOURCE_PATH_INVALID');
  const lower = path.toLowerCase();
  const parts = lower.split('/');
  const file = parts.at(-1);
  const ext = file.includes('.') ? file.split('.').at(-1) : '';
  const language = LANGUAGE_BY_EXT[ext] ?? 'Unknown';
  if (parts.some(part => ['node_modules','vendor','third_party','third-party','bower_components','external'].includes(part)))
    return Object.freeze({ language, classification: 'DEPENDENCY' });
  if (parts.some(part => ['dist','build','coverage','generated','.next','out'].includes(part)) ||
      /\.(min|generated)\.[^.]+$/.test(file))
    return Object.freeze({ language, classification: 'GENERATED' });
  if (parts.some(part => ['test','tests','__tests__','spec','specs'].includes(part)) ||
      /\.(test|spec)\.[^.]+$/.test(file))
    return Object.freeze({ language, classification: 'TEST' });
  if (parts.includes('docs') || ['md','rst','adoc'].includes(ext))
    return Object.freeze({ language: LANGUAGE_BY_EXT[ext] ?? 'Markdown', classification: 'DOC' });
  if (['json','yml','yaml','toml','ini','lock'].includes(ext) ||
      ['dockerfile','.gitignore','.npmrc','.nvmrc'].includes(file))
    return Object.freeze({ language: LANGUAGE_BY_EXT[ext] ?? 'Config', classification: 'CONFIG' });
  if (['mjs','cjs','js','jsx','ts','tsx','py','rs','go','java','c','h','cc','cpp','hpp',
       'cs','swift','kt','sql','sh','ps1','html','css','scss'].includes(ext))
    return Object.freeze({ language, classification: 'SOURCE' });
  if (BINARY_EXTENSIONS.has(ext))
    return Object.freeze({ language: 'Binary', classification: 'BINARY' });
  return Object.freeze({ language, classification: 'UNKNOWN' });
}

function boundedInteger(value, name, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(name + '_INVALID');
  return value;
}

async function mapLimit(items, concurrency, mapper) {
  const output = new Array(items.length);
  let cursor = 0;
  let failure = null;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (!failure) {
      const index = cursor++;
      if (index >= items.length) return;
      try { output[index] = await mapper(items[index], index); }
      catch (error) { failure = error; return; }
    }
  });
  await Promise.all(workers);
  if (failure) throw failure;
  return output;
}

/**
 * Acquire a complete source snapshot through injected, already-authenticated provider adapters.
 * The provider adapter must prove that ref and recursive-tree pagination completed. No token is
 * accepted or persisted here. A partial fetch never returns a snapshot.
 */
export async function acquireSourceGenome({
  repository,
  revisionRef = 'refs/heads/' + (repository?.defaultBranch ?? ''),
  commitSha,
  listRefs,
  getCommit,
  getTree,
  getBlob,
  concurrency = 4,
  maxFiles = 25000,
  maxFileBytes = 25 * 1024 * 1024,
  maxTotalBytes = 512 * 1024 * 1024,
  observedAt = new Date().toISOString(),
  includeFileBytes = false,
} = {}) {
  if (!repository || typeof listRefs !== 'function' || typeof getCommit !== 'function' ||
      typeof getTree !== 'function' || typeof getBlob !== 'function')
    fail('SOURCE_PROVIDER_ADAPTER_REQUIRED');
  boundedInteger(concurrency, 'CONCURRENCY', 1, 16);
  boundedInteger(maxFiles, 'MAX_FILES', 1, 25000);
  boundedInteger(maxFileBytes, 'MAX_FILE_BYTES', 1, 100 * 1024 * 1024);
  boundedInteger(maxTotalBytes, 'MAX_TOTAL_BYTES', 1, 2 * 1024 * 1024 * 1024);
  if (!Number.isFinite(Date.parse(observedAt))) fail('OBSERVED_AT_INVALID');

  const refResult = await listRefs();
  if (!refResult || refResult.complete !== true || !Array.isArray(refResult.refs))
    fail('SOURCE_REFS_INCOMPLETE');
  if (refResult.refs.length > 10000) fail('REF_LIST_LIMIT_EXCEEDED');
  const refs = refResult.refs.map(ref => {
    if (!ref || typeof ref.name !== 'string' || typeof ref.commitSha !== 'string' ||
        (!SHA1.test(ref.commitSha) && !SHA256.test(ref.commitSha)))
      fail('SOURCE_REF_INVALID');
    return { name: ref.name, commitSha: ref.commitSha };
  }).sort((a, b) => ordinal(a.name, b.name));
  if (new Set(refs.map(ref => ref.name)).size !== refs.length) fail('SOURCE_REF_DUPLICATE');

  const selectedRef = refs.find(ref => ref.name === revisionRef);
  if (!commitSha && !selectedRef) fail('SOURCE_REVISION_REF_MISSING');
  const selectedCommit = commitSha ?? selectedRef.commitSha;
  if (typeof selectedCommit !== 'string' ||
      (!SHA1.test(selectedCommit) && !SHA256.test(selectedCommit)))
    fail('SOURCE_COMMIT_SHA_INVALID');

  const commit = await getCommit(selectedCommit);
  if (!commit || commit.sha !== selectedCommit ||
      (!SHA1.test(commit.treeSha ?? '') && !SHA256.test(commit.treeSha ?? '')) ||
      !Array.isArray(commit.parentShas) || commit.parentShas.length > 32 ||
      commit.parentShas.some(sha => !SHA1.test(sha) && !SHA256.test(sha)) ||
      new Set(commit.parentShas).size !== commit.parentShas.length)
    fail('SOURCE_COMMIT_INVALID');

  const tree = await getTree(commit.treeSha);
  if (!tree || tree.sha !== commit.treeSha || tree.complete !== true || tree.truncated === true ||
      !Array.isArray(tree.entries)) fail('SOURCE_TREE_INCOMPLETE');
  const blobs = [];
  let directoryCount = 0;
  for (const entry of tree.entries) {
    if (!entry || !safePath(entry.path)) fail('SOURCE_TREE_PATH_INVALID');
    if (entry.type === 'tree' && entry.mode === '040000') {
      directoryCount++;
      continue;
    }
    if (entry.type !== 'blob' || !SAFE_SOURCE_MODES.has(entry.mode))
      fail(entry.mode === '120000' ? 'SOURCE_SYMLINK_REJECTED' : 'SOURCE_TREE_ENTRY_UNSUPPORTED');
    if ((!SHA1.test(entry.sha ?? '') && !SHA256.test(entry.sha ?? '')) ||
        (entry.size !== undefined && (!Number.isSafeInteger(entry.size) || entry.size < 0)))
      fail('SOURCE_BLOB_METADATA_INVALID');
    blobs.push(entry);
  }
  if (blobs.length > maxFiles) fail('SOURCE_FILE_LIMIT_EXCEEDED');
  if (new Set(blobs.map(entry => entry.path)).size !== blobs.length) fail('SOURCE_PATH_DUPLICATE');

  const blobPromises = new Map();
  let totalBytes = 0;
  const files = await mapLimit(blobs, concurrency, async entry => {
    let promise = blobPromises.get(entry.sha);
    if (!promise) {
      promise = Promise.resolve().then(() => getBlob(entry.sha));
      blobPromises.set(entry.sha, promise);
    }
    const bytes = await promise;
    if (!(bytes instanceof Uint8Array)) fail('SOURCE_BLOB_BYTES_INVALID');
    if (bytes.byteLength > maxFileBytes) fail('SOURCE_FILE_SIZE_LIMIT_EXCEEDED');
    if (entry.size !== undefined && bytes.byteLength !== entry.size) fail('SOURCE_BLOB_SIZE_MISMATCH');
    totalBytes += bytes.byteLength;
    if (totalBytes > maxTotalBytes) fail('SOURCE_TOTAL_SIZE_LIMIT_EXCEEDED');
    const classification = classifySourcePath(entry.path);
    const isBinary = classification.classification === 'BINARY' || bytes.includes(0);
    const finalClassification = isBinary ? 'BINARY' : classification.classification;
    const language = isBinary ? 'Binary' : classification.language;
    const fingerprint = fingerprintSourceFile({
      path: entry.path, bytes, language, classification: finalClassification, mode: entry.mode,
      gitObjectFormat: commit.sha.length === 64 ? 'sha256' : 'sha1',
    });
    if (fingerprint.gitBlobSha !== entry.sha) fail('SOURCE_BLOB_HASH_MISMATCH');
    return { path: entry.path, bytes, language, classification: finalClassification, mode: entry.mode };
  });
  const snapshot = buildSourceGenomeSnapshot({
    repository,
    revision: {
      commitSha: commit.sha, treeSha: commit.treeSha, parentShas: commit.parentShas, refs,
    },
    files,
  });
  return Object.freeze({
    snapshot,
    acquisition: Object.freeze({
      complete: true, selectedRef: selectedRef?.name ?? null,
      treeEntries: tree.entries.length, directoryEntries: directoryCount,
      blobEntries: blobs.length, uniqueBlobsFetched: blobPromises.size, totalBytes, observedAt,
    }),
    ...(includeFileBytes ? { filesForPersistence: Object.freeze(files.map(file => Object.freeze({
      ...file, bytes: new Uint8Array(file.bytes),
    }))) } : {}),
  });
}
