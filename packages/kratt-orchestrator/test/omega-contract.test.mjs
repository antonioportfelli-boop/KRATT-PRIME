import assert from "node:assert/strict";
import test from "node:test";
import { digestCanonicalRequest } from "../../kratt-core/src/canonical-request.mjs";
import {
  createOmegaReceipt, OMEGA_RATE_BOUNDS, OMEGA_RECEIPT_SCHEMA, OMEGA_REQUEST_SCHEMA,
  RATE_CAPABILITY, validateOmegaRequest, verifyOmegaReceipt,
} from "../src/omega/contract-rate.mjs";

const raw = (input = { quantity: 7, duration: 2 }) => ({
  schema: OMEGA_REQUEST_SCHEMA, taskId: "task:rate-17", capabilityId: RATE_CAPABILITY, input,
});

test("OMEGA pins an immutable deterministic canonical task and input", () => {
  const original = raw();
  const record = validateOmegaRequest(original);
  const reordered = {
    input: { duration: 2, quantity: 7 }, capabilityId: RATE_CAPABILITY,
    taskId: "task:rate-17", schema: OMEGA_REQUEST_SCHEMA,
  };
  assert.deepEqual(record, validateOmegaRequest(reordered));
  assert.equal(record.inputDigest, digestCanonicalRequest(original.input).digest);
  assert.equal(record.requestDigest, digestCanonicalRequest({
    ...original, inputDigest: record.inputDigest,
  }).digest);
  assert(Object.isFrozen(record));
  assert(Object.isFrozen(record.input));
  original.input.quantity = 2;
  original.taskId = "other";
  assert.equal(record.input.quantity, 7);
  assert.equal(record.taskId, "task:rate-17");
  assert.equal(validateOmegaRequest({ ...raw(), taskId: "other" }).inputDigest, record.inputDigest);
  assert.notEqual(validateOmegaRequest({ ...raw(), taskId: "other" }).requestDigest, record.requestDigest);
});

test("OMEGA constrains rate inputs and normalizes signed zero", () => {
  const input = { quantity: -0, duration: OMEGA_RATE_BOUNDS.minDuration };
  assert(Object.is(validateOmegaRequest(raw(input)).input.quantity, 0));
  assert.deepEqual(validateOmegaRequest(raw(Object.assign(Object.create(null), input))).input, {
    quantity: 0, duration: OMEGA_RATE_BOUNDS.minDuration,
  });
  for (const bad of [
    { quantity: -1, duration: 1 }, { quantity: Infinity, duration: 1 },
    { quantity: 1, duration: 0 }, { quantity: 1, duration: Number.MIN_VALUE },
    { quantity: 1, duration: NaN }, { quantity: "1", duration: 1 },
    { quantity: OMEGA_RATE_BOUNDS.maxQuantity + 1, duration: 1 },
    { quantity: 1, duration: OMEGA_RATE_BOUNDS.maxDuration + 1 },
  ]) assert.throws(() => validateOmegaRequest(raw(bad)), { code: "OMEGA_INPUT_RANGE" });
});

test("OMEGA refuses unknown, hidden, non-data, and exotic request fields", () => {
  let callerRan = false;
  const getter = {
    get quantity() { callerRan = true; return 7; },
    duration: 2,
  };
  const proxy = new Proxy({ quantity: 7, duration: 2 }, {
    ownKeys() { callerRan = true; return []; },
    getPrototypeOf() { callerRan = true; return Object.prototype; },
  });
  const hidden = Object.defineProperty({ duration: 2 }, "quantity", { value: 7 });
  for (const bad of [getter, proxy, hidden, [7, 2],
    Object.create({ quantity: 7, duration: 2 }), { quantity: 7, duration: 2, [Symbol()]: true },
    { quantity: 7, duration: 2, additional: true },
  ]) assert.throws(() => validateOmegaRequest(raw(bad)), { code: "OMEGA_INPUT_SHAPE" });
  assert.throws(() => validateOmegaRequest({ ...raw(), authority: "ADMIN" }), { code: "OMEGA_REQUEST_SHAPE" });
  assert.throws(() => validateOmegaRequest({ ...raw(), schema: "v2" }), { code: "OMEGA_REQUEST_SCHEMA" });
  assert.throws(() => validateOmegaRequest({ ...raw(), capabilityId: "GENESIS.MATH.OTHER.001" }), { code: "OMEGA_CAPABILITY" });
  for (const taskId of ["", "task with space", "task\n", "-task", "x".repeat(129), {}]) {
    assert.throws(() => validateOmegaRequest({ ...raw(), taskId }), { code: "OMEGA_TASK_ID" });
  }
  assert.equal(callerRan, false);
});

test("OMEGA receipts are immutable and bound to the exact request/result without authority", () => {
  const request = validateOmegaRequest(raw());
  const output = { rate: 3.5 };
  const receipt = createOmegaReceipt(request, output);
  assert.deepEqual(createOmegaReceipt(raw(), output), receipt);
  assert.equal(receipt.schema, OMEGA_RECEIPT_SCHEMA);
  assert.equal(receipt.inputDigest, request.inputDigest);
  assert.equal(receipt.requestDigest, request.requestDigest);
  assert.equal(receipt.authority, "NONE");
  assert.equal(receipt.dispatchAllowed, false);
  assert(Object.isFrozen(receipt));
  assert(Object.isFrozen(receipt.result));
  output.rate = 2;
  assert.equal(receipt.result.rate, 3.5);
  assert(verifyOmegaReceipt(raw(), JSON.parse(JSON.stringify(receipt))));
  assert(verifyOmegaReceipt(request, receipt));
  assert(!verifyOmegaReceipt({ ...raw(), taskId: "other" }, receipt));
  assert(!verifyOmegaReceipt(raw({ quantity: 1, duration: 2 }), receipt));
  for (const tamper of [
    { ...receipt, authority: "ALLOW" }, { ...receipt, dispatchAllowed: true },
    { ...receipt, extra: true }, { ...receipt, result: { rate: 4 } },
    { ...receipt, result: { rate: 3.5, extra: true } }, { ...receipt, receiptDigest: receipt.resultDigest },
  ]) assert(!verifyOmegaReceipt(request, tamper));
});

test("OMEGA rederives normalized request digests and refuses invalid result data", () => {
  const normalized = validateOmegaRequest(raw());
  const tamperedRequest = { ...normalized, input: { quantity: 2, duration: 1 } };
  assert.throws(() => createOmegaReceipt(tamperedRequest, { rate: 2 }), { code: "OMEGA_REQUEST_DIGEST" });
  for (const rate of [Infinity, -1, 1e20, null, "7"]) {
    assert.throws(() => createOmegaReceipt(normalized, { rate }), { code: "OMEGA_RESULT_RANGE" });
  }
  assert.throws(() => createOmegaReceipt(raw(), { rate: 3.5, verified: true }), { code: "OMEGA_RESULT_SHAPE" });
  assert.equal(createOmegaReceipt(raw(), { rate: -0 }).result.rate, 0);
});
