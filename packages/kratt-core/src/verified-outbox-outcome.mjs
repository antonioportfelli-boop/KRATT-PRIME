import { types } from 'node:util';
import { validateTaskEnvelope } from './contracts.mjs';
import { computeEvidenceCardDigest } from './evidence-integrity.mjs';
import { canonicalTaskDigest } from './policy.mjs';

export const VERIFIED_OUTBOX_OUTCOME_SCHEMA = 'kratt-verified-outbox-outcome/v1';
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const identifier = value => typeof value === 'string' && ID.test(value);
const digest = value => typeof value === 'string' && DIGEST.test(value);
const deny = code => Object.freeze({ ok: false, code });
const expectedKeys = Object.freeze(['outboxId', 'principalRef', 'provider', 'leaseRef', 'correlationId',
  'idempotencyKey', 'requestDigest', 'responseDigest']);
const proofKeys = Object.freeze(['schemaVersion', 'bindingDigest', 'evidenceId', 'evidenceDigest']);

function exactRecord(value, keys) {
  if (!value || typeof value !== 'object' || types.isProxy(value)) return null;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return null;
  if (Reflect.ownKeys(value).length !== keys.length) return null;
  const entries = [];
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) return null;
    entries.push([key, descriptor.value]);
  }
  return Object.freeze(Object.fromEntries(entries));
}

/**
 * Server-owned metadata-only contract. Supply the independently configured
 * verifier once. Expected is trusted lease/task and observed result metadata,
 * not values copied from a candidate. Pass only an opaque lease fingerprint,
 * never a raw lease token, credential or raw provider payload.
 *
 * This function proves neither lease liveness nor a durable completion. A
 * trusted store still must recheck task/lease/cancellation and commit atomically.
 */
export function createVerifiedOutboxOutcomeVerifier({ verifyEvidence } = {}) {
  if (typeof verifyEvidence !== 'function') throw new TypeError('OUTCOME_VERIFIER_REQUIRED');

  return async function verifyOutboxOutcome(input) {
    try {
      const args = exactRecord(input, ['task', 'expected', 'candidate']);
      if (!args) return deny('OUTCOME_INPUT_INVALID');
      const checked = validateTaskEnvelope(args.task);
      if (!checked.ok || checked.value.status !== 'PENDING') return deny('OUTCOME_TASK_INVALID');
      const task = checked.value;
      const taskDigest = canonicalTaskDigest(task);
      const expected = exactRecord(args.expected, expectedKeys);
      if (!expected || !digest(taskDigest) || !identifier(expected.outboxId) ||
          !identifier(expected.correlationId) || !identifier(expected.provider) ||
          expected.provider !== task.constraints.provider || expected.principalRef !== task.actor ||
          !digest(expected.leaseRef) || !digest(expected.requestDigest) || !digest(expected.responseDigest) ||
          expected.requestDigest !== task.constraints.inputDigest ||
          expected.idempotencyKey !== 'kratt:' + task.task_id + ':' + taskDigest.slice(7)) {
        return deny('OUTCOME_EXPECTATION_INVALID');
      }
      const proof = exactRecord(args.candidate, proofKeys);
      if (!proof || proof.schemaVersion !== VERIFIED_OUTBOX_OUTCOME_SCHEMA || !digest(proof.bindingDigest) ||
          !identifier(proof.evidenceId) || !digest(proof.evidenceDigest)) return deny('OUTCOME_PROOF_INVALID');
      const binding = Object.freeze({
        schemaVersion: VERIFIED_OUTBOX_OUTCOME_SCHEMA, taskId: task.task_id,
        operation: task.action, taskDigest, ...expected,
      });
      if (computeEvidenceCardDigest(binding) !== proof.bindingDigest) return deny('OUTCOME_BINDING_MISMATCH');
      if (await verifyEvidence(Object.freeze({ binding, proof })) !== true) return deny('OUTCOME_EVIDENCE_UNVERIFIED');
      return Object.freeze({
        ok: true, evidenceId: proof.evidenceId, bindingDigest: proof.bindingDigest,
        verificationDigest: computeEvidenceCardDigest(proof),
      });
    } catch {
      return deny('OUTCOME_VERIFICATION_FAILED');
    }
  };
}
