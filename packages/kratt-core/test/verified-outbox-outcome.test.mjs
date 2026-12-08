import test from 'node:test';
import assert from 'node:assert/strict';
import { KRATT_SCHEMA_VERSION } from '../src/contracts.mjs';
import { computeEvidenceCardDigest } from '../src/evidence-integrity.mjs';
import { canonicalTaskDigest } from '../src/policy.mjs';
import { VERIFIED_OUTBOX_OUTCOME_SCHEMA, createVerifiedOutboxOutcomeVerifier } from '../src/verified-outbox-outcome.mjs';

const sha = digit => 'sha256:' + digit.repeat(64);
const fixture = () => {
  const task = { schema_version: KRATT_SCHEMA_VERSION, task_id: 'task:1', actor: 'principal:1',
    action: 'inference:proposal', target: { resource_type: 'ai-model', resource_id: 'fixture-model' },
    constraints: { provider: 'fixture-provider', inputDigest: sha('a') }, required_evidence: [],
    requested_authority: [], created_at: '2026-12-07T12:00:00Z', status: 'PENDING' };
  const taskDigest = canonicalTaskDigest(task);
  const expected = { outboxId: 'outbox:1', principalRef: task.actor, provider: 'fixture-provider',
    leaseRef: sha('c'), correlationId: 'correlation:1',
    idempotencyKey: 'kratt:' + task.task_id + ':' + taskDigest.slice(7),
    requestDigest: task.constraints.inputDigest, responseDigest: sha('b') };
  const candidate = { schemaVersion: VERIFIED_OUTBOX_OUTCOME_SCHEMA,
    bindingDigest: computeEvidenceCardDigest({ ...expected, schemaVersion: VERIFIED_OUTBOX_OUTCOME_SCHEMA,
      taskId: task.task_id, operation: task.action, taskDigest }), evidenceId: 'evidence:1', evidenceDigest: sha('d') };
  return { task, expected, candidate };
};

test('verified outcome adapter returns immutable metadata only after its configured verifier confirms evidence', async () => {
  const input = fixture();
  const original = { ...input.candidate };
  const verify = createVerifiedOutboxOutcomeVerifier({ verifyEvidence: async ({ binding, proof }) => {
    assert.ok(Object.isFrozen(binding) && Object.isFrozen(proof));
    assert.equal(computeEvidenceCardDigest(binding), original.bindingDigest);
    assert.deepEqual(proof, original);
    assert.equal(Object.hasOwn(binding, 'leaseToken'), false);
    assert.equal(Object.hasOwn(binding, 'payload'), false);
    await Promise.resolve();
    input.candidate.evidenceId = 'untrusted:mutation';
    return true;
  } });
  const receipt = await verify(input);
  assert.deepEqual(receipt, { ok: true, bindingDigest: original.bindingDigest,
    evidenceId: original.evidenceId, verificationDigest: computeEvidenceCardDigest(original) });
  assert.ok(Object.isFrozen(receipt));
  assert.deepEqual(await verify({ ...fixture(), candidate: Object.fromEntries(Object.entries(original).reverse()) }), receipt);
});

test('stale references and conflicting outcomes are denied before independent verification', async () => {
  let calls = 0;
  const verify = createVerifiedOutboxOutcomeVerifier({ verifyEvidence: () => { calls++; return true; } });
  for (const key of ['leaseRef', 'responseDigest', 'outboxId', 'correlationId']) {
    const input = fixture();
    input.expected[key] = key.endsWith('Ref') || key.endsWith('Digest') ? sha('0') : 'different:1';
    assert.equal((await verify(input)).code, 'OUTCOME_BINDING_MISMATCH');
  }
  const input = fixture();
  input.task.action = 'inference:other';
  assert.equal((await verify(input)).code, 'OUTCOME_EXPECTATION_INVALID');
  assert.equal(calls, 0);
});

test('unverified, cancelled, mismatched-authority or malformed outcome proofs fail closed', async () => {
  const input = fixture();
  assert.throws(() => createVerifiedOutboxOutcomeVerifier(), /OUTCOME_VERIFIER_REQUIRED/);
  for (const result of [false, { verified: true }, undefined]) {
    const verify = createVerifiedOutboxOutcomeVerifier({ verifyEvidence: () => result });
    assert.equal((await verify(input)).code, 'OUTCOME_EVIDENCE_UNVERIFIED');
  }
  const down = createVerifiedOutboxOutcomeVerifier({ verifyEvidence: () => { throw Error('private detail'); } });
  assert.deepEqual(await down(input), { ok: false, code: 'OUTCOME_VERIFICATION_FAILED' });
  const verify = createVerifiedOutboxOutcomeVerifier({ verifyEvidence: () => assert.fail('unexpected verifier') });
  assert.equal((await verify({ ...input, expected: { ...input.expected, principalRef: 'other' } })).code, 'OUTCOME_EXPECTATION_INVALID');
  assert.equal((await verify({ ...input, expected: { ...input.expected, requestDigest: sha('0') } })).code, 'OUTCOME_EXPECTATION_INVALID');
  assert.equal((await verify({ ...input, task: { ...input.task, status: 'CANCELLED' } })).code, 'OUTCOME_TASK_INVALID');
  assert.equal((await verify({ ...input, verifyEvidence: () => true })).code, 'OUTCOME_INPUT_INVALID');
});

test('proxy, accessor and unmodeled proof data never reach the verifier', async () => {
  const input = fixture();
  const verify = createVerifiedOutboxOutcomeVerifier({ verifyEvidence: () => assert.fail('verifier invoked') });
  const getter = Object.defineProperty({ ...input.candidate }, 'evidenceId', {
    enumerable: true, get: () => assert.fail('accessor invoked'),
  });
  for (const candidate of [getter, new Proxy(input.candidate, { ownKeys: () => { throw Error('proxy invoked'); } }),
    { ...input.candidate, [Symbol('extra')]: true }, { ...input.candidate, rawResponse: 'unmodeled' }]) {
    assert.equal((await verify({ ...input, candidate })).code, 'OUTCOME_PROOF_INVALID');
  }
});
