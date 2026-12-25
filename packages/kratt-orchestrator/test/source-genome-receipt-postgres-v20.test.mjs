import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { recordSourceGenomeReceipt } from '../src/nexus/source-genome-receipt-v20.mjs';

const skip = !process.env.KRATT_INFERENCE_TEST_DATABASE_URL &&
  'disposable PostgreSQL 17 test database required';
const migrationFiles = [
  new URL('../../kratt-core/migrations/0024_source_genome_ledger_v20.sql', import.meta.url),
  new URL('../../kratt-core/migrations/0025_source_genome_revision_refs_v20.sql', import.meta.url),
  new URL('../../kratt-core/migrations/0026_source_genome_ledger_roles_v20.sql', import.meta.url),
];
const canonicalJson = value => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(value).sort().map(key =>
    JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
};
const sha256 = value => createHash('sha256').update(value).digest('hex');
const ordinal = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function makeReceipt() {
  const repository = {
    provider: 'gitlab',
    repositoryId: 990001,
    ownerId: 990002,
    fullName: 'fixture-owner/fixture-repository',
    canonicalUrl: 'https://gitlab.com/fixture-owner/fixture-repository',
    visibility: 'private',
    defaultBranch: 'main',
  };
  const commitSha = 'a'.repeat(40);
  const treeSha = 'b'.repeat(40);
  const refs = [{
    name: 'refs/heads/main',
    commitSha,
  }];
  for (let index = 1; index < 28; index++) {
    refs.push({
      name: 'refs/heads/branch-' + String(index).padStart(2, '0'),
      commitSha: createHash('sha1').update('fixture-branch-' + index).digest('hex'),
    });
  }
  refs.sort((a, b) => ordinal(a.name, b.name));
  const revision = {
    commitSha,
    treeSha,
    parentShas: ['c'.repeat(40), 'd'.repeat(40)],
    refs,
  };

  const definitions = [
    ...Array.from({ length: 19 }, (_, index) => ({
      path: 'src/module-' + String(index).padStart(2, '0') + (index === 18 ? '.py' : '.mjs'),
      classification: 'SOURCE',
      language: index === 18 ? 'Python' : 'JavaScript',
    })),
    ...Array.from({ length: 9 }, (_, index) => ({
      path: 'tests/module-' + String(index).padStart(2, '0') + '.test.mjs',
      classification: 'TEST',
      language: 'JavaScript',
    })),
    ...Array.from({ length: 8 }, (_, index) => ({
      path: 'docs/spec-' + String(index).padStart(2, '0') + '.md',
      classification: 'DOC',
      language: 'Markdown',
    })),
    ...Array.from({ length: 16 }, (_, index) => ({
      path: 'config/setting-' + String(index).padStart(2, '0') + '.json',
      classification: 'CONFIG',
      language: 'JSON',
    })),
    ...Array.from({ length: 2 }, (_, index) => ({
      path: 'misc/unknown-' + String(index).padStart(2, '0') + '.asset',
      classification: 'UNKNOWN',
      language: 'Unknown',
    })),
  ];

  const files = definitions.map((entry, index) => {
    const bytes = Buffer.from('synthetic-fixture-file-' + index + '\nline-' + index + '\n', 'utf8');
    const gitHeader = Buffer.from('blob ' + bytes.length + '\0', 'utf8');
    return {
      path: entry.path,
      gitBlobSha: createHash('sha1').update(gitHeader).update(bytes).digest('hex'),
      sha256: sha256(bytes),
      sizeBytes: bytes.length,
      language: entry.language,
      classification: entry.classification,
      mode: '100644',
      lineCount: 2,
    };
  }).sort((a, b) => ordinal(a.path, b.path));

  const counts = Object.create(null);
  const languages = Object.create(null);
  const blobs = new Map();
  let totalBytes = 0;
  let sourceBytes = 0;
  let physicalSourceLines = 0;
  for (const file of files) {
    counts[file.classification] = (counts[file.classification] ?? 0) + 1;
    totalBytes += file.sizeBytes;
    if (file.classification === 'SOURCE') {
      sourceBytes += file.sizeBytes;
      languages[file.language] = (languages[file.language] ?? 0) + 1;
      blobs.set(file.sha256, file.sizeBytes);
      physicalSourceLines += file.lineCount;
    }
  }
  const metrics = {
    fileCount: files.length,
    sourceFiles: counts.SOURCE ?? 0,
    testFiles: counts.TEST ?? 0,
    documentationFiles: counts.DOC ?? 0,
    configurationFiles: counts.CONFIG ?? 0,
    generatedFiles: counts.GENERATED ?? 0,
    dependencyFiles: counts.DEPENDENCY ?? 0,
    binaryFiles: counts.BINARY ?? 0,
    unknownFiles: counts.UNKNOWN ?? 0,
    totalBytes,
    sourceBytes,
    uniqueSourceBlobs: blobs.size,
    uniqueSourceBytes: [...blobs.values()].reduce((sum, size) => sum + size, 0),
    duplicateSourceFiles: (counts.SOURCE ?? 0) - blobs.size,
    physicalSourceLines,
    logicalSourceLines: null,
    testLines: null,
    commentLines: null,
    blankLines: null,
    languageDistribution: Object.fromEntries(
      Object.entries(languages).sort(([a], [b]) => ordinal(a, b)),
    ),
  };
  const manifestSha256 = sha256(Buffer.from(canonicalJson(files)));
  const snapshotCore = {
    schema: '3xtrinity.source-genome/v1',
    repository,
    revision,
    manifestSha256,
    metrics,
  };
  const snapshotId = sha256(Buffer.from(canonicalJson(snapshotCore)));

  return {
    schema: '3xtrinity.source-genome-acquisition-receipt/v1',
    capturedAt: '2026-12-25T00:00:00.000Z',
    repository,
    revision,
    sourceTreeEvidence: {
      providerReturnedCommitTreeSha: false,
      method: 'RECONSTRUCTED_GIT_TREE_FROM_COMPLETE_PROVIDER_TREE_ENTRIES_AND_VERIFIED_BLOB_OBJECTS',
      recursiveTreeEntries: 66,
      directories: 12,
      blobs: 54,
      directoryObjectShaChecks: 12,
      rootTreeShaReconstructed: treeSha,
    },
    refInventory: {
      branchCount: 28,
      tagCount: 0,
      refCount: 28,
      branches: refs.map(ref => ({
        name: ref.name.slice('refs/heads/'.length),
        commitSha: ref.commitSha,
      })).sort((a, b) => ordinal(a.name, b.name)),
      tags: [],
    },
    byteAcquisition: {
      uniqueBlobsFetched: files.length,
      gitBlobHashesVerified: files.length,
      sha256FingerprintsComputed: files.length,
      totalBytes,
      complete: true,
      coverage: 'BYTE_COMPLETE_FOR_MAIN_COMMIT_TREE',
    },
    manifestSha256,
    snapshotId,
    metrics,
    files,
    persistence: {
      status: 'NOT_PERSISTED',
      reason: 'Synthetic non-source fixture; no private paths or source contents are included.',
    },
    authority: {
      runtimeAuthority: 'NONE',
      dispatchAllowed: false,
      executionAllowed: false,
      settlementAllowed: false,
      productionAdmission: 'DENY',
    },
  };
}

async function prepareDatabase(t) {
  const schema = 'test_' + randomUUID().replaceAll('-', '');
  const { poolFor } = await import('./integration/inference-fixture.mjs');
  const pool = poolFor(schema);
  await pool.query('CREATE SCHEMA ' + schema);
  for (const migrationUrl of migrationFiles) {
    await pool.query(await readFile(migrationUrl, 'utf8'));
  }
  t.after(async () => {
    try {
      await pool.query('DROP SCHEMA ' + schema + ' CASCADE');
    } finally {
      await pool.end();
    }
  });
  return { schema, pool, poolFor };
}

test('NEXUS receipt persists 54 file metadata rows, revision ancestry, refs and provenance with independent readback', {
  skip, timeout: 20000,
}, async t => {
  const { schema, pool, poolFor } = await prepareDatabase(t);
  const receipt = makeReceipt();
  const result = await recordSourceGenomeReceipt(pool, receipt);
  assert.equal(result.state, 'RECORDED');
  assert.equal(result.idempotent, false);
  assert.equal(result.fileCount, 54);
  assert.equal(result.rawFileContentsPersisted, false);
  assert.equal(result.runtimeAuthority, 'NONE');
  assert.equal(result.productionAdmission, 'DENY');

  const reader = poolFor(schema);
  const readerClient = await reader.connect();
  let readerTransactionOpen = false;
  try {
    await readerClient.query('BEGIN');
    readerTransactionOpen = true;
    await readerClient.query('SET LOCAL ROLE nexus_source_ledger_reader');
    const header = await readerClient.query(
      'SELECT snapshot_id, commit_sha, tree_sha, parent_shas, refs, manifest_sha256, metrics ' +
      'FROM source_genome_snapshots WHERE snapshot_id=$1',
      [receipt.snapshotId],
    );
    assert.equal(header.rowCount, 1);
    assert.equal(header.rows[0].commit_sha, receipt.revision.commitSha);
    assert.equal(header.rows[0].tree_sha, receipt.revision.treeSha);
    assert.deepEqual(header.rows[0].parent_shas, receipt.revision.parentShas);
    assert.deepEqual(header.rows[0].refs, receipt.revision.refs);
    assert.equal(header.rows[0].manifest_sha256, receipt.manifestSha256);
    assert.equal(header.rows[0].metrics.fileCount, 54);

    const files = await readerClient.query(
      'SELECT count(*)::int AS count, sum(size_bytes)::bigint::text AS bytes ' +
      'FROM source_genome_snapshot_files WHERE snapshot_id=$1',
      [receipt.snapshotId],
    );
    assert.equal(files.rows[0].count, 54);
    assert.equal(Number(files.rows[0].bytes), receipt.metrics.totalBytes);

    const event = await readerClient.query(
      'SELECT payload FROM source_genome_integrity_events WHERE snapshot_id=$1',
      [receipt.snapshotId],
    );
    assert.equal(event.rowCount, 1);
    assert.equal(event.rows[0].payload.sourceTreeEvidence.providerReturnedCommitTreeSha, false);
    assert.equal(event.rows[0].payload.sourceTreeEvidence.rootTreeShaReconstructed, receipt.revision.treeSha);
    assert.equal(event.rows[0].payload.byteAcquisition.gitBlobHashesVerified, 54);
    assert.deepEqual(event.rows[0].payload.refInventory, { branchCount: 28, tagCount: 0, refCount: 28 });
    await readerClient.query('COMMIT');
    readerTransactionOpen = false;
  } finally {
    if (readerTransactionOpen) {
      try { await readerClient.query('ROLLBACK'); } catch { /* preserve test failure */ }
    }
    readerClient.release();
    await reader.end();
  }
});

test('NEXUS receipt re-ingest is idempotent and preserves one header, 54 files and one provenance event', {
  skip, timeout: 20000,
}, async t => {
  const { pool } = await prepareDatabase(t);
  const receipt = makeReceipt();
  const first = await recordSourceGenomeReceipt(pool, receipt);
  const second = await recordSourceGenomeReceipt(pool, receipt);
  assert.equal(first.idempotent, false);
  assert.equal(second.idempotent, true);
  assert.equal(second.snapshotId, first.snapshotId);
  const counts = await pool.query(
    'SELECT ' +
      '(SELECT count(*)::int FROM source_genome_snapshots) AS snapshots, ' +
      '(SELECT count(*)::int FROM source_genome_snapshot_files) AS files, ' +
      '(SELECT count(*)::int FROM source_genome_integrity_events) AS events',
  );
  assert.deepEqual(counts.rows[0], { snapshots: 1, files: 54, events: 1 });
});

test('NEXUS receipt rejects manifest/tree tampering and ledger remains append-only', {
  skip, timeout: 20000,
}, async t => {
  const receipt = makeReceipt();
  const unopenedPool = { connect() { throw new Error('DATABASE_CONNECT_NOT_EXPECTED'); } };
  const alteredManifest = structuredClone(receipt);
  alteredManifest.files[0].sha256 = 'f'.repeat(64);
  await assert.rejects(
    recordSourceGenomeReceipt(unopenedPool, alteredManifest),
    /SOURCE_GENOME_RECEIPT_MANIFEST_SHA_MISMATCH/,
  );
  const alteredTree = structuredClone(receipt);
  alteredTree.sourceTreeEvidence.rootTreeShaReconstructed = '9'.repeat(40);
  await assert.rejects(
    recordSourceGenomeReceipt(unopenedPool, alteredTree),
    /SOURCE_GENOME_RECEIPT_TREE_PROVENANCE_INVALID/,
  );
  const alteredBlobCount = structuredClone(receipt);
  alteredBlobCount.byteAcquisition.uniqueBlobsFetched = 53;
  alteredBlobCount.byteAcquisition.gitBlobHashesVerified = 53;
  await assert.rejects(
    recordSourceGenomeReceipt(unopenedPool, alteredBlobCount),
    /SOURCE_GENOME_RECEIPT_UNIQUE_BLOB_COUNTER_MISMATCH/,
  );

  const { pool } = await prepareDatabase(t);
  const stored = await recordSourceGenomeReceipt(pool, receipt);
  await assert.rejects(
    pool.query('UPDATE source_genome_snapshots SET refs=$1::jsonb WHERE snapshot_id=$2',
      ['[]', stored.snapshotId]),
    error => error.code === '42501' && /SOURCE_GENOME_LEDGER_APPEND_ONLY/.test(error.message),
  );
  await assert.rejects(
    pool.query('DELETE FROM source_genome_snapshot_files WHERE snapshot_id=$1', [stored.snapshotId]),
    error => error.code === '42501' && /SOURCE_GENOME_LEDGER_APPEND_ONLY/.test(error.message),
  );
  await assert.rejects(
    pool.query('TRUNCATE source_genome_integrity_events'),
    error => error.code === '42501' && /SOURCE_GENOME_LEDGER_APPEND_ONLY/.test(error.message),
  );
});


test('NEXUS writer and reader roles have disjoint least-privilege grants', {
  skip, timeout: 20000,
}, async t => {
  const { schema, pool, poolFor } = await prepareDatabase(t);
  const receipt = makeReceipt();
  const stored = await recordSourceGenomeReceipt(pool, receipt);

  const writer = await pool.connect();
  let writerTransactionOpen = false;
  try {
    await writer.query('BEGIN');
    writerTransactionOpen = true;
    await writer.query('SET LOCAL ROLE nexus_source_ledger_writer');
    const header = await writer.query(
      'SELECT snapshot_id FROM source_genome_snapshots WHERE snapshot_id=$1',
      [stored.snapshotId],
    );
    assert.equal(header.rowCount, 1);
    await assert.rejects(
      writer.query('UPDATE source_genome_snapshots SET refs=$1::jsonb WHERE snapshot_id=$2', ['[]', stored.snapshotId]),
      error => error.code === '42501',
    );
    await assert.rejects(
      writer.query('DELETE FROM source_genome_snapshot_files WHERE snapshot_id=$1', [stored.snapshotId]),
      error => error.code === '42501',
    );
    await assert.rejects(
      writer.query('TRUNCATE source_genome_integrity_events'),
      error => error.code === '42501',
    );
    await writer.query('COMMIT');
    writerTransactionOpen = false;
  } finally {
    if (writerTransactionOpen) {
      try { await writer.query('ROLLBACK'); } catch { /* preserve test failure */ }
    }
    writer.release();
  }

  const reader = poolFor(schema);
  const readerClient = await reader.connect();
  let readerTransactionOpen = false;
  try {
    await readerClient.query('BEGIN');
    readerTransactionOpen = true;
    await readerClient.query('SET LOCAL ROLE nexus_source_ledger_reader');
    const readback = await readerClient.query(
      'SELECT count(*)::int AS file_count FROM source_genome_snapshot_files WHERE snapshot_id=$1',
      [stored.snapshotId],
    );
    assert.equal(readback.rows[0].file_count, 54);
    await assert.rejects(
      readerClient.query(
        'INSERT INTO source_genome_snapshots(snapshot_id,schema_version,repository_id,provider,commit_sha,tree_sha,manifest_sha256,metrics,observed_at) ' +
        "VALUES($1,'3xtrinity.source-genome/v1','990001','gitlab',$2,$3,$4,'{}'::jsonb,clock_timestamp())",
        ['f'.repeat(64), 'a'.repeat(40), 'b'.repeat(40), 'c'.repeat(64)],
      ),
      error => error.code === '42501',
    );
    await readerClient.query('COMMIT');
    readerTransactionOpen = false;
  } finally {
    if (readerTransactionOpen) {
      try { await readerClient.query('ROLLBACK'); } catch { /* preserve test failure */ }
    }
    readerClient.release();
    await reader.end();
  }
});
