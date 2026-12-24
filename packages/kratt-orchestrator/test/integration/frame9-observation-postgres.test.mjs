import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { poolFor } from './inference-fixture.mjs';
import { createPostgresOmegaJournal } from '../../../kratt-core/src/postgres-omega-journal.mjs';
import { createPostgresOmegaLeaseManager } from '../../../kratt-core/src/postgres-omega-lease.mjs';
import {
  createFrame9HostObservationEnvelope,
  recordFrame9HostObservation,
  verifyFrame9HostObservationEnvelope,
} from '../../src/nexus/frame9-host-observation-v1.mjs';

const MIGRATIONS = await Promise.all([
  '0005_omega_postgres_journal.sql',
  '0006_omega_execution_lease.sql',
].map(name => readFile(new URL(`../../../kratt-core/migrations/${name}`, import.meta.url), 'utf8')));
const skip = process.env.KRATT_INFERENCE_TEST_DATABASE_URL
  ? false : 'disposable PostgreSQL 17 test database required';
const JOURNAL_ID = 'frame9-observation-ledger';
const TTL_MS = 30_000;

const expectedProducer = Object.freeze({
  provider: 'github',
  repositoryId: '1408364881',
  fullName: 'antonioportfelli-boop/FRAME.9',
  commitSha: '0c0b08211bcb992de39fb378e06d92e757ed6a83',
  treeSha: '15160e30902eef6252098656573179c301eaebd7',
  manifestSha256: 'a'.repeat(64),
});
const canonical = value => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
};
const sha256 = value => createHash('sha256').update(value, 'utf8').digest('hex');

function signedSourceObservation(sourceKeys, observedAt) {
  const unsigned = {
    schema: 'frame-source-genome-observation/v1',
    component: 'FRAME.9',
    observationType: 'LOCAL_SOURCE_GENOME_MATCH',
    ...expectedProducer,
    observedAt,
    workspaceClean: true,
    runtimeAuthority: 'NONE',
    dispatchAllowed: false,
    executionAllowed: false,
    settlementAllowed: false,
    productionAdmission: 'DENY',
  };
  const body = { ...unsigned, evidenceDigest: sha256(canonical(unsigned)) };
  return {
    body,
    signature: sign(null, Buffer.from(canonical(body)), sourceKeys.privateKey).toString('base64url'),
  };
}

function fixtureEnvelope(now) {
  const sourceKeys = generateKeyPairSync('ed25519');
  const hostKeys = generateKeyPairSync('ed25519');
  const correlationId = 'frame9-ci-correlation-' + randomBytes(8).toString('hex');
  const sourceEvidence = signedSourceObservation(sourceKeys, now);
  const hostObservation = {
    schemaVersion: 'frame9-host-observation/v1',
    platform: 'linux',
    architecture: 'x86_64',
    logicalCpus: 8,
    totalMemoryMiB: 8192,
    availableMemoryMiB: 4096,
    procfsAccessible: true,
    sysfsAccessible: true,
    observedAt: now,
  };
  const envelope = createFrame9HostObservationEnvelope({
    producer: expectedProducer,
    issuer: 'frame9-host-agent',
    keyId: 'frame9-host-key-ephemeral',
    correlationId,
    nonce: randomBytes(32).toString('base64url'),
    observedAt: now,
    hostObservation,
    sourceEvidence,
    privateKey: hostKeys.privateKey,
  });
  const trust = {
    expectedProducer,
    sourcePublicKey: sourceKeys.publicKey,
    trustedHostKeys: [{
      issuer: 'frame9-host-agent',
      keyId: 'frame9-host-key-ephemeral',
      publicKey: hostKeys.publicKey,
    }],
    now,
    maxAgeMs: 60_000,
  };
  return { envelope, trust };
}

async function database(t) {
  const schema = 'test_' + randomBytes(16).toString('hex');
  const writerPool = poolFor(schema);
  const readerPool = poolFor(schema);
  t.after(async () => {
    try {
      await readerPool.end();
      await writerPool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    } finally {
      await writerPool.end();
    }
  });
  await writerPool.query('CREATE SCHEMA ' + schema);
  for (const migration of MIGRATIONS) await writerPool.query(migration);
  await writerPool.query(
    'INSERT INTO omega_journal_heads(journal_id,lease_required) VALUES($1,true)',
    [JOURNAL_ID],
  );
  const manager = createPostgresOmegaLeaseManager({ pool: writerPool, journalId: JOURNAL_ID });
  const acquired = await manager.acquire({ ownerId: 'frame9-worker-1', ttlMs: TTL_MS });
  assert.equal(acquired.status, 'ACQUIRED', JSON.stringify(acquired));
  const writer = createPostgresOmegaJournal({
    pool: writerPool, journalId: JOURNAL_ID, lease: acquired.lease,
  });
  await writer.open();
  const reader = createPostgresOmegaJournal({ pool: readerPool, journalId: JOURNAL_ID });
  return { writer, reader };
}

test('signed FRAME.9 source and host evidence persists in OMEGA and verifies after independent reopen', {
  skip, timeout: 20_000,
}, async t => {
  const now = Date.now();
  const { envelope, trust } = fixtureEnvelope(now);
  const { writer, reader } = await database(t);

  const verified = verifyFrame9HostObservationEnvelope({ envelope, ...trust });
  assert.equal(verified.valid, true, verified.errors.join('; '));
  assert.equal(verified.authority.runtimeAuthority, 'NONE');
  assert.equal(verified.authority.productionAdmission, 'DENY');

  const recorded = await recordFrame9HostObservation(writer, envelope, trust);
  assert.equal(recorded.state, 'RECORDED');
  assert.equal(recorded.dispatchAllowed, false);
  assert.equal(recorded.productionAdmission, 'DENY');

  const rows = await reader.readAll();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].key, 'frame9-host-observation-v1');
  assert.equal(rows[0].value.replayKey, verified.replayKey);
  assert.deepEqual(rows[0].value.envelope, envelope);

  const afterRestart = verifyFrame9HostObservationEnvelope({
    envelope: rows[0].value.envelope,
    ...trust,
    now: Date.now(),
  });
  assert.equal(afterRestart.valid, true, afterRestart.errors.join('; '));
});

test('same FRAME.9 nonce, producer and correlation cannot be recorded twice', {
  skip, timeout: 20_000,
}, async t => {
  const now = Date.now();
  const { envelope, trust } = fixtureEnvelope(now);
  const { writer, reader } = await database(t);

  await recordFrame9HostObservation(writer, envelope, trust);
  await assert.rejects(
    recordFrame9HostObservation(writer, envelope, { ...trust, now: Date.now() }),
    /FRAME9_OBSERVATION_REPLAY/,
  );
  assert.equal((await reader.readAll()).length, 1);
});

test('tampered metrics and authority elevation fail before any OMEGA append', {
  skip, timeout: 20_000,
}, async t => {
  const now = Date.now();
  const { envelope, trust } = fixtureEnvelope(now);
  const { writer, reader } = await database(t);
  const tampered = {
    ...envelope,
    body: {
      ...envelope.body,
      hostObservation: { ...envelope.body.hostObservation, logicalCpus: 64 },
      dispatchAllowed: true,
      productionAdmission: 'ALLOW',
    },
  };
  const result = verifyFrame9HostObservationEnvelope({ envelope: tampered, ...trust });
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes('FRAME9_AUTHORITY_BOUNDARY_INVALID'));
  await assert.rejects(recordFrame9HostObservation(writer, tampered, trust), /FRAME9_OBSERVATION_INVALID/);
  assert.equal((await reader.readAll()).length, 0);
});

test('stale host evidence and untrusted host signing keys fail closed', {
  skip, timeout: 20_000,
}, async t => {
  const now = Date.now();
  const { envelope, trust } = fixtureEnvelope(now - 120_000);
  const stale = verifyFrame9HostObservationEnvelope({
    envelope, ...trust, now, maxAgeMs: 60_000,
  });
  assert.equal(stale.valid, false);
  assert.ok(stale.errors.includes('FRAME9_OBSERVATION_STALE'));

  const otherHostKey = generateKeyPairSync('ed25519');
  const wrongTrust = {
    ...trust,
    now: now - 120_000,
    trustedHostKeys: [{
      issuer: 'frame9-host-agent',
      keyId: 'frame9-host-key-ephemeral',
      publicKey: otherHostKey.publicKey,
    }],
  };
  const wrongKey = verifyFrame9HostObservationEnvelope({ envelope, ...wrongTrust });
  assert.equal(wrongKey.valid, false);
  assert.ok(wrongKey.errors.includes('FRAME9_HOST_SIGNATURE_INVALID'));
});
