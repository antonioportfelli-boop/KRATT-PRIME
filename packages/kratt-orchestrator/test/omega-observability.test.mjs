import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createOmegaTrace, OMEGA_TRACE_MAX_STAGES } from '../src/omega/observability.mjs';

test('OMEGA records elapsed in-process observations without retaining callback data', async () => {
  const trace = createOmegaTrace();
  const payload = { user: 'private-principal', secret: 'private-material' };
  assert.equal(await trace.measure('INTAKE', async () => {
    await delay(5);
    return payload;
  }), payload);
  assert.deepEqual(await trace.measure('ADMISSION', () => ['sample'], () => 'DENY'), ['sample']);
  await trace.measure('EVIDENCE', () => null, async () => 'BLOCKED');
  const receipt = trace.seal();
  assert.equal(receipt.schema, 'kratt.omega.observability.v1');
  assert.equal(receipt.scope, 'OFFLINE_PROCESS');
  assert.deepEqual(receipt.stages.map(({ stage, outcome }) => [stage, outcome]), [
    ['INTAKE', 'PASS'], ['ADMISSION', 'DENY'], ['EVIDENCE', 'BLOCKED'],
  ]);
  assert.ok(receipt.stages[0].durationNs >= 1_000_000);
  assert.ok(receipt.stages.every(({ durationNs }) => Number.isSafeInteger(durationNs) && durationNs >= 0));
  assert.ok(receipt.elapsedNs >= receipt.stages.reduce((sum, { durationNs }) => sum + durationNs, 0));
  assert.deepEqual(receipt.counts, { PASS: 1, DENY: 1, BLOCKED: 1, FAILED: 0 });
  assert.doesNotMatch(JSON.stringify(receipt), /private|sample/);
  assert.equal(trace.seal(), receipt);
  assert.throws(() => receipt.stages.push({}), TypeError);
  assert.throws(() => { receipt.stages[0].outcome = 'PASS'; }, TypeError);
  assert.throws(() => { receipt.counts.PASS++; }, TypeError);
  await assert.rejects(trace.measure('INTAKE', () => undefined), /OMEGA_TRACE_SEALED/);
});

test('OMEGA rejects untyped input before invocation and records sanitized failures', async () => {
  const trace = createOmegaTrace();
  let invoked = 0;
  for (const stage of ['private-label', '__proto__', { stage: 'INTAKE' }, null]) {
    await assert.rejects(trace.measure(stage, () => { invoked++; }), /^Error: OMEGA_TRACE_INVALID_STAGE$/);
  }
  assert.equal(invoked, 0);
  await assert.rejects(trace.measure('INTAKE', () => { throw new Error('raw private error'); }),
    /^Error: OMEGA_TRACE_OPERATION_FAILED$/);
  await assert.rejects(trace.measure('POLICY', () => undefined, () => 'private-verdict'),
    /^Error: OMEGA_TRACE_INVALID_OUTCOME$/);
  await assert.rejects(trace.measure('EVIDENCE', () => undefined, async () => { throw new Error('raw private error'); }),
    /^Error: OMEGA_TRACE_CLASSIFICATION_FAILED$/);
  const receipt = trace.seal();
  assert.deepEqual(receipt.stages.map(({ outcome }) => outcome), ['FAILED', 'FAILED', 'FAILED']);
  assert.doesNotMatch(JSON.stringify(receipt), /private/);
});

test('OMEGA trace cannot seal or start a second stage while in flight and caps observations', async () => {
  const trace = createOmegaTrace();
  let resolve;
  const result = trace.measure('INTAKE', () => new Promise((r) => { resolve = r; }));
  assert.throws(trace.seal, /OMEGA_TRACE_BUSY/);
  await assert.rejects(trace.measure('POLICY', () => assert.fail('should not run')), /OMEGA_TRACE_BUSY/);
  resolve('ok');
  assert.equal(await result, 'ok');
  for (let n = 1; n < OMEGA_TRACE_MAX_STAGES; n++) {
    await trace.measure('REPLAY', () => null, () => 'DENY');
  }
  await assert.rejects(trace.measure('FINALIZE', () => assert.fail('should not run')), /OMEGA_TRACE_LIMIT/);
  const receipt = trace.seal();
  assert.equal(receipt.stages.length, OMEGA_TRACE_MAX_STAGES);
  assert.equal(receipt.counts.DENY, OMEGA_TRACE_MAX_STAGES - 1);
  assert.ok(Buffer.byteLength(JSON.stringify(receipt)) < 4096);
});
