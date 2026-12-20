/** Offline comparison only. Never emits a signed statement or an admission input. */
import { createHash } from 'node:crypto';
import { digest, exact, isSha, isTime } from './sovereign-cia-trust.mjs';

export const MAX_REVIEW_BYTES = 16384;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const block = reason => { throw new Error('W03_REVIEW_' + reason); };

function parse(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_REVIEW_BYTES) block('LIMIT');
  try {
    const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const value = JSON.parse(raw);
    // Compare the producer's exact two-space JSON with a single trailing LF.
    // Reject duplicate keys, alternate numbers, BOMs and trailing data.
    if (JSON.stringify(value, null, 2) + '\n' === raw) return value;
  } catch { /* Do not reflect attacker-controlled JSON fragments. */ }
  block('ENCODING');
}

function time(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)) block('TIME');
  const ms = Date.parse(value);
  if (!isTime(ms) || new Date(ms).toISOString() !== value) block('TIME');
  return ms;
}

const revisions = ['frame', 'frameTree', 'kratt', 'krattTree', 'goliath', 'goliathTree'];
const hashes = ['packageSha256', 'sourceSha256', 'cliSha256', 'providerSha256'];
const jobKeys = ['projectId', 'pipelineId', 'jobId'];
const controls = Object.freeze({
  schemaVersion: 'goliath-w03-review-test/v1', schema: 'frame9.host-capability-manifest/v1',
  transport: 'TLSv1.3 LOOPBACK', credentials: 'TEST_ONLY',
  wrongHostId: 'REJECTED', missingCertificate: 'REJECTED', unregisteredLeaf: 'REJECTED',
  unsupportedOperation: 'REJECTED', elevatedAuthority: 'REJECTED', conflict: 'REJECTED',
  wrongSource: 'REJECTED', noncanonical: 'REJECTED',
  deliveries: 3, created: 1, concurrentReplays: 2, journalRecords: 1,
  first: 'ACKNOWLEDGED', afterProcessRestart: 'REPLAYED', afterPartialAppend: 'REPLAYED',
  corruptCompleteRecord: 'BLOCKED', sameReceipt: true, journalBytesUnchanged: true,
  eventAndReceiptDigestsChecked: true, verification: 'STRUCTURAL_ONLY_UNVERIFIED',
  authority: 'NONE', dispatchAllowed: false, admission: 'DENY', execution: 'NOT_RUN', settlement: 'NOT_RUN',
});

function checkReport(report, pins, cli) {
  if (!exact(report, [...Object.keys(controls), ...revisions, 'node', 'observedAt', 'probeInput',
    'cliCommit', 'packageSha256', 'receiptDigest'])) block('SCHEMA');
  if (!Object.entries(controls).every(([key, value]) => report[key] === value)) block('CONTROLS');
  if (!revisions.every(key => report[key] === pins[key]) || report.node !== pins.node ||
      report.probeInput !== (cli ? 'REBUILT_CLI' : 'SOURCE') ||
      report.cliCommit !== (cli ? pins.cliCommit : null) ||
      report.packageSha256 !== (cli ? pins.packageSha256 : null) ||
      !isHash(report.receiptDigest)) block('BINDING');
  return time(report.observedAt);
}

/**
 * The caller owns the pin digest, time and local exclusion list. The four
 * documents are untrusted bytes. A match does not authenticate their author.
 */
export function checkReviewPair(input, policy) {
  if (!exact(input, ['expected', 'provider', 'source', 'cli']) ||
      !exact(policy, ['expectedSha256', 'now', 'excludedJobIds']) ||
      !isTime(policy.now) || !isHash(policy.expectedSha256) ||
      !Array.isArray(policy.excludedJobIds) || policy.excludedJobIds.length > 1024 ||
      !policy.excludedJobIds.every(positive)) block('POLICY');
  const pins = parse(input.expected);
  if (hash(input.expected) !== policy.expectedSha256 ||
      !exact(pins, [...revisions, ...hashes, ...jobKeys, 'frameId', 'krattId', 'cliCommit', 'node']) ||
      ![...revisions, 'cliCommit'].every(key => isSha(pins[key])) ||
      !hashes.every(key => isHash(pins[key])) || !jobKeys.every(key => positive(pins[key])) ||
      pins.frameId !== 1408364881 || pins.krattId !== 1440426380 || pins.projectId !== 86121543 ||
      typeof pins.node !== 'string' || !/^v22\.\d+\.\d+$/.test(pins.node)) block('PINS');
  if (policy.excludedJobIds.includes(pins.jobId)) block('EXCLUDED');
  const job = parse(input.provider), source = parse(input.source), cli = parse(input.cli);
  if (['source', 'cli', 'provider'].some(key => hash(input[key]) !== pins[key + 'Sha256'])) block('BYTES');
  if (!exact(job, [...jobKeys, 'name', 'status', 'pipelineStatus', 'commit', 'pipelineCommit',
    'allowFailure', 'startedAt', 'finishedAt', 'expiresAt']) ||
      !jobKeys.every(key => job[key] === pins[key]) || job.name !== 'w03_native_checkout_probe' ||
      job.status !== 'success' || job.pipelineStatus !== 'success' || job.allowFailure !== false ||
      job.commit !== pins.goliath || job.pipelineCommit !== pins.goliath) block('JOB');
  const start = time(job.startedAt), finish = time(job.finishedAt), expiry = time(job.expiresAt);
  const first = checkReport(source, pins, false), second = checkReport(cli, pins, true);
  if (!(start <= first && first < second && second <= finish && finish <= policy.now &&
        policy.now < expiry)) block('WINDOW');
  if (source.receiptDigest === cli.receiptDigest) block('REUSED_RECEIPT');
  return Object.freeze({
    status: 'STRUCTURAL_PAIR_MATCH', pairDigest: digest('w03-review-pair', pins),
    jobId: job.jobId, pipelineId: job.pipelineId, expiresAt: job.expiresAt,
    sourceReceipt: source.receiptDigest, cliReceipt: cli.receiptDigest,
    providerAuthenticated: false, verification: controls.verification,
    authority: 'NONE', admission: 'DENY', dispatchAllowed: false, executionStarted: false,
  });
}
