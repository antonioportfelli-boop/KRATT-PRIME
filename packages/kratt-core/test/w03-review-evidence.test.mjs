import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkReviewPair } from '../src/w03-review-evidence.mjs';

const encode = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const instant = ms => new Date(ms).toISOString();
const now = Date.now();
function fixture(change = () => {}) {
  const sources = { frame: '1'.repeat(40), frameTree: '2'.repeat(40), kratt: '3'.repeat(40),
    krattTree: '4'.repeat(40), goliath: '5'.repeat(40), goliathTree: '6'.repeat(40), node: 'v22.24.0' };
  const ids = { projectId: 86121543, pipelineId: 101, jobId: 202 };
  const provider = { ...ids, name: 'w03_native_checkout_probe', status: 'success', pipelineStatus: 'success',
    commit: sources.goliath, pipelineCommit: sources.goliath, allowFailure: false, startedAt: instant(now - 5000),
    finishedAt: instant(now - 1000), expiresAt: instant(now + 60000) };
  const cliOnly = { cliCommit: '7'.repeat(40), packageSha256: '8'.repeat(64) };
  const source = { ...sources, schemaVersion: 'goliath-w03-review-test/v1', schema: 'frame9.host-capability-manifest/v1',
    observedAt: instant(now - 4000), probeInput: 'SOURCE', cliCommit: null, packageSha256: null,
    deliveries: 3, created: 1, concurrentReplays: 2, journalRecords: 1,
    afterPartialAppend: 'REPLAYED', corruptCompleteRecord: 'BLOCKED',
    wrongSource: 'REJECTED', noncanonical: 'REJECTED', transport: 'TLSv1.3 LOOPBACK', credentials: 'TEST_ONLY',
    wrongHostId: 'REJECTED', missingCertificate: 'REJECTED', unregisteredLeaf: 'REJECTED',
    unsupportedOperation: 'REJECTED', elevatedAuthority: 'REJECTED', conflict: 'REJECTED',
    first: 'ACKNOWLEDGED', afterProcessRestart: 'REPLAYED', sameReceipt: true,
    journalBytesUnchanged: true, eventAndReceiptDigestsChecked: true, receiptDigest: 'a'.repeat(64),
    verification: 'STRUCTURAL_ONLY_UNVERIFIED', authority: 'NONE', dispatchAllowed: false,
    admission: 'DENY', execution: 'NOT_RUN', settlement: 'NOT_RUN' };
  const cli = { ...source, ...cliOnly, probeInput: 'REBUILT_CLI', observedAt: instant(now - 2000),
    receiptDigest: 'b'.repeat(64) };
  const pins = { ...sources, ...ids, ...cliOnly, frameId: 1408364881, krattId: 1440426380 };
  // Re-pin after the mutation so negative tests exercise semantics as well as hashes.
  change({ provider, source, cli, pins });
  const expected = encode({ ...pins, sourceSha256: hash(encode(source)),
    cliSha256: hash(encode(cli)), providerSha256: hash(encode(provider)) });
  return [{ expected, provider: encode(provider), source: encode(source), cli: encode(cli) },
    { now, excludedJobIds: [], expectedSha256: hash(expected) }];
}

test('paired evidence produces only a frozen, non-authorizing projection', () => {
  const a = checkReviewPair(...fixture());
  assert.equal(a.status, 'STRUCTURAL_PAIR_MATCH');
  assert.equal(a.pairDigest, checkReviewPair(...fixture()).pairDigest);
  assert.notEqual(a.sourceReceipt, a.cliReceipt);
  assert.equal(a.authority, 'NONE');
  assert.equal(a.providerAuthenticated, false);
  assert.equal(a.admission, 'DENY');
  assert.equal(a.dispatchAllowed, false);
  assert.equal(a.executionStarted, false);
  assert.ok(Object.isFrozen(a));
});

test('reject commit, tree, project, CLI, node and workflow substitutions', () => {
  for (const [part, patches] of Object.entries({
    pins: { frameId: 1, krattId: 2, projectId: 3, node: 'v20.0.0' },
    cli: { cliCommit: 'a'.repeat(40), packageSha256: 'b'.repeat(64), probeInput: 'SOURCE', node: 22 },
    source: { frame: 'f'.repeat(40), krattTree: 'a'.repeat(40), goliath: null, cliCommit: '7'.repeat(40) },
    provider: { jobId: 303, pipelineId: 1, name: 'other', projectId: 123, commit: 'a'.repeat(40),
      pipelineCommit: 'c'.repeat(40), status: 'running', pipelineStatus: 'failed', allowFailure: true },
  })) for (const [key, value] of Object.entries(patches)) {
    assert.throws(() => checkReviewPair(...fixture(parts => { parts[part][key] = value; })), /W03_REVIEW_/);
  }
});

test('both summaries require all safety, rejection and durability checks', () => {
  const invalid = { journalRecords: 2, created: 2, concurrentReplays: 1, deliveries: 5,
    sameReceipt: 1, afterProcessRestart: 'ACKNOWLEDGED', verification: 'VERIFIED', credentials: 'REAL',
    corruptCompleteRecord: 'REPAIRED', wrongSource: 'OK', authority: 'EXECUTE', dispatchAllowed: true,
    admission: 'ALLOW', execution: 'RUN', settlement: 'DONE', eventAndReceiptDigestsChecked: false };
  for (const mode of ['source', 'cli']) for (const [key, value] of Object.entries(invalid)) {
    assert.throws(() => checkReviewPair(...fixture(parts => { parts[mode][key] = value; })), /CONTROLS/);
  }
  assert.throws(() => checkReviewPair(...fixture(({ cli }) => { delete cli.conflict; })), /SCHEMA/);
  assert.throws(() => checkReviewPair(...fixture(({ source }) => { source.privateField = true; })), /SCHEMA/);
  assert.throws(() => checkReviewPair(...fixture(({ cli, source }) => { cli.receiptDigest = source.receiptDigest; })), /REUSED_RECEIPT/);
});

test('check observation order, provider window, expiration and an explicit job exclusion', () => {
  const [files, policy] = fixture();
  for (const t of [now - 1001, now + 60000, now + 60001]) {
    assert.throws(() => checkReviewPair(files, { ...policy, now: t }), /WINDOW/);
  }
  assert.throws(() => checkReviewPair(files, { ...policy, excludedJobIds: [202] }), /EXCLUDED/);
  assert.throws(() => checkReviewPair(...fixture(({ cli, source }) => { cli.observedAt = source.observedAt; })), /WINDOW/);
  assert.throws(() => checkReviewPair(...fixture(({ provider }) => { provider.finishedAt = instant(now - 3000); })), /WINDOW/);
  assert.throws(() => checkReviewPair(...fixture(({ cli }) => { cli.observedAt = '2026-02-30T12:00:00.000Z'; })), /TIME/);
});

test('reject swapped, ambiguously encoded, unpinned and oversized bytes', () => {
  const [files, policy] = fixture();
  assert.throws(() => checkReviewPair(files, { ...policy, expectedSha256: '0'.repeat(64) }), /PINS/);
  assert.throws(() => checkReviewPair({ ...files, cli: files.source }, policy), /BYTES/);
  for (const cli of [Buffer.from('{"id":1,"id":2}\n'), Buffer.from([255]), Buffer.alloc(16385),
    Buffer.concat([files.cli, Buffer.from('\n')]), Buffer.from('{"private":"not-for-errors"')]) {
    assert.throws(() => checkReviewPair({ ...files, cli }, policy), /^Error: W03_REVIEW_(LIMIT|ENCODING)$/);
  }
});

test('offline CLI denies a symlink, local exclusion and malformed input without echo', t => {
  const dir = mkdtempSync(join(tmpdir(), 'w03-pair-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [files, policy] = fixture();
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(dir, name), bytes);
  const script = fileURLToPath(new URL('../../../scripts/check-w03-review-pair.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [script, policy.expectedSha256, 'expected',
    'provider', 'source', ...args], { cwd: dir, env: {}, encoding: 'utf8', timeout: 5000 });
  assert.equal(JSON.parse(run('cli').stdout).status, 'STRUCTURAL_PAIR_MATCH');
  symlinkSync('cli', join(dir, 'link'));
  writeFileSync(join(dir, 'malformed'), '{"private":"do-not-echo"');
  for (const args of [['link'], ['cli', '202'], ['malformed'], ['cli', '-3']]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^W03_REVIEW_[A-Z_]+\n$/);
  }
});
