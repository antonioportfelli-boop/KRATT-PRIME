import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { recordSourceGenomeSnapshot } from '../src/nexus/source-genome-ledger-v20.mjs';

const skip = !process.env.KRATT_INFERENCE_TEST_DATABASE_URL && 'disposable PostgreSQL 17 test database required';
const migrationFiles = [
  new URL('../../kratt-core/migrations/0024_source_genome_ledger_v20.sql', import.meta.url),
  new URL('../../kratt-core/migrations/0025_source_genome_revision_refs_v20.sql', import.meta.url),
];
const repository = {
  provider: 'github',
  repositoryId: 1440426380,
  ownerId: 301587961,
  fullName: 'antonioportfelli-boop/KRATT-PRIME',
  canonicalUrl: 'https://github.com/antonioportfelli-boop/KRATT-PRIME',
  visibility: 'public',
  defaultBranch: 'main',
};
const revision = {
  commitSha: 'a'.repeat(40),
  treeSha: 'b'.repeat(40),
  parentShas: ['c'.repeat(40)],
  refs: [
    { name: 'refs/heads/main', commitSha: 'a'.repeat(40) },
    { name: 'refs/tags/v20.8.0', commitSha: 'c'.repeat(40) },
  ],
};
const files = [
  { path: 'src/nexus/source-genome.mjs', bytes: Buffer.from('export const sourceGenome = true;\\n'),
    language: 'JavaScript', classification: 'SOURCE', mode: '100644' },
  { path: 'test/source-genome.test.mjs', bytes: Buffer.from('test("source genome", () => {});\\n'),
    language: 'JavaScript', classification: 'TEST', mode: '100644' },
];

test('NEXUS migrations persist immutable source revision ancestry, refs, files and event', {
  skip, timeout: 20000,
}, async t => {
  const { poolFor } = await import('./integration/inference-fixture.mjs');
  const schema = 'test_' + randomUUID().replaceAll('-', '');
  const pool = poolFor(schema);
  t.after(async () => {
    try { await pool.query('DROP SCHEMA ' + schema + ' CASCADE'); }
    finally { await pool.end(); }
  });

  await pool.query('CREATE SCHEMA ' + schema);
  for (const migrationUrl of migrationFiles) {
    const sql = await readFile(migrationUrl, 'utf8');
    await pool.query(sql);
  }

  const columns = await pool.query(
    "SELECT column_name FROM information_schema.columns " +
    "WHERE table_schema=$1 AND table_name='source_genome_snapshots' ORDER BY ordinal_position",
    [schema],
  );
  const names = new Set(columns.rows.map(row => row.column_name));
  assert.ok(names.has('parent_shas'));
  assert.ok(names.has('refs'));

  const first = await recordSourceGenomeSnapshot(pool, { repository, revision, files });
  assert.equal(first.state, 'RECORDED');
  assert.equal(first.fileCount, 2);

  const stored = await pool.query(
    'SELECT parent_shas, refs FROM source_genome_snapshots WHERE snapshot_id=$1',
    [first.snapshotId],
  );
  assert.deepEqual(stored.rows[0].parent_shas, revision.parentShas);
  assert.deepEqual(stored.rows[0].refs, revision.refs);

  const repeat = await recordSourceGenomeSnapshot(pool, { repository, revision, files });
  assert.equal(repeat.state, 'RECORDED');
  assert.equal(repeat.idempotent, true);
  assert.equal(repeat.snapshotId, first.snapshotId);

  await assert.rejects(
    pool.query('UPDATE source_genome_snapshots SET refs=\'[]\'::jsonb WHERE snapshot_id=$1', [first.snapshotId]),
    error => error.code === '42501' && /SOURCE_GENOME_LEDGER_APPEND_ONLY/.test(error.message),
  );
  await assert.rejects(
    pool.query('DELETE FROM source_genome_snapshot_files WHERE snapshot_id=$1', [first.snapshotId]),
    error => error.code === '42501' && /SOURCE_GENOME_LEDGER_APPEND_ONLY/.test(error.message),
  );
  await assert.rejects(
    pool.query('TRUNCATE source_genome_integrity_events'),
    error => error.code === '42501' && /SOURCE_GENOME_LEDGER_APPEND_ONLY/.test(error.message),
  );

  const final = await pool.query(
    'SELECT count(*)::int AS snapshots FROM source_genome_snapshots'
  );
  assert.equal(final.rows[0].snapshots, 1);
});


test('NEXUS serializes concurrent duplicate snapshot recording without duplicate custody rows', {
  skip, timeout: 20000,
}, async t => {
  const { poolFor } = await import('./integration/inference-fixture.mjs');
  const schema = 'test_' + randomUUID().replaceAll('-', '');
  const pool = poolFor(schema);
  t.after(async () => {
    try { await pool.query('DROP SCHEMA ' + schema + ' CASCADE'); }
    finally { await pool.end(); }
  });

  await pool.query('CREATE SCHEMA ' + schema);
  for (const migrationUrl of migrationFiles) {
    await pool.query(await readFile(migrationUrl, 'utf8'));
  }

  const concurrentRevision = {
    commitSha: 'd'.repeat(40),
    treeSha: 'e'.repeat(40),
    parentShas: ['c'.repeat(40)],
    refs: [{ name: 'refs/heads/main', commitSha: 'd'.repeat(40) }],
  };
  const input = { repository, revision: concurrentRevision, files };
  const results = await Promise.all([
    recordSourceGenomeSnapshot(pool, input),
    recordSourceGenomeSnapshot(pool, input),
  ]);

  assert.deepEqual(results.map(result => result.state), ['RECORDED', 'RECORDED']);
  assert.deepEqual(
    results.map(result => result.idempotent).sort(),
    [false, true],
    'exactly one transaction must create the snapshot and the other must observe it',
  );
  assert.equal(results[0].snapshotId, results[1].snapshotId);

  const counts = await pool.query(
    'SELECT ' +
      '(SELECT count(*)::int FROM source_genome_snapshots) AS snapshots, ' +
      '(SELECT count(*)::int FROM source_genome_snapshot_files) AS files, ' +
      '(SELECT count(*)::int FROM source_genome_integrity_events) AS events',
  );
  assert.deepEqual(counts.rows[0], { snapshots: 1, files: 2, events: 1 });
});
