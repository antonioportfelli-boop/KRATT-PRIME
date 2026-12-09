import { types } from "node:util";
import { digestCanonicalRequest } from "../../../kratt-core/src/canonical-request.mjs";

export const RATE_CAPABILITY = "GENESIS.MATH.RATE.001";
export const OMEGA_REQUEST_SCHEMA = "3xt-omega-local-request/v1";
export const OMEGA_RECEIPT_SCHEMA = "3xt-omega-local-receipt/v1";
export const OMEGA_RATE_BOUNDS = Object.freeze({
  maxQuantity: 1e12,
  minDuration: 1e-6,
  maxDuration: 1e12,
  maxRate: 1e18,
});

const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}(?![\s\S])/;
const BASE_REQUEST_FIELDS = ["schema", "taskId", "capabilityId", "input"];
const NORMALIZED_REQUEST_FIELDS = [...BASE_REQUEST_FIELDS, "inputDigest", "requestDigest"];
const RECEIPT_FIELDS = [
  "schema", "taskId", "capabilityId", "inputDigest", "requestDigest",
  "result", "resultDigest", "authority", "dispatchAllowed", "receiptDigest",
];
const boundedDigest = value => digestCanonicalRequest(value, { maxBytes: 2_048 }).digest;

export class OmegaContractError extends TypeError {
  constructor(code) {
    super(code);
    this.name = "OmegaContractError";
    this.code = code;
  }
}

const fail = code => { throw new OmegaContractError(code); };

function readExactRecord(value, fields, errorCode) {
  // Never invoke user getters or ownKeys/getPrototypeOf hooks from a proxy.
  if (!value || typeof value !== "object" || types.isProxy(value)) fail(errorCode);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) fail(errorCode);
  if (Reflect.ownKeys(value).length !== fields.length) fail(errorCode);
  const result = Object.create(null);
  for (const key of fields) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field || !Object.hasOwn(field, "value") || !field.enumerable) fail(errorCode);
    result[key] = field.value;
  }
  return result;
}

function boundedNumber(value, min, max) {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function normalizeInput(input) {
  const { quantity, duration } = readExactRecord(input, ["quantity", "duration"], "OMEGA_INPUT_SHAPE");
  if (!boundedNumber(quantity, 0, OMEGA_RATE_BOUNDS.maxQuantity) ||
      !boundedNumber(duration, OMEGA_RATE_BOUNDS.minDuration, OMEGA_RATE_BOUNDS.maxDuration)) {
    fail("OMEGA_INPUT_RANGE");
  }
  return Object.freeze({ quantity: Object.is(quantity, -0) ? 0 : quantity, duration });
}

function normalizeRequestFields({ schema, taskId, capabilityId, input }) {
  if (schema !== OMEGA_REQUEST_SCHEMA) fail("OMEGA_REQUEST_SCHEMA");
  if (typeof taskId !== "string" || !TASK_ID.test(taskId)) fail("OMEGA_TASK_ID");
  if (capabilityId !== RATE_CAPABILITY) fail("OMEGA_CAPABILITY");
  const immutableInput = normalizeInput(input);
  const body = { schema, taskId, capabilityId, input: immutableInput };
  const inputDigest = boundedDigest(immutableInput);
  return Object.freeze({ ...body, inputDigest, requestDigest: boundedDigest({ ...body, inputDigest }) });
}

/** Validates a strict wire request; copy and digest are never taken from the caller's object. */
export function validateOmegaRequest(request) {
  return normalizeRequestFields(readExactRecord(request, BASE_REQUEST_FIELDS, "OMEGA_REQUEST_SHAPE"));
}

function validateReceiptRequest(request) {
  // A receipt may be built from the normalized object handed to the rate solver,
  // or from the original wire record. In both cases recompute digests.
  if (request && typeof request === "object" && !types.isProxy(request) &&
      Object.getOwnPropertyDescriptor(request, "requestDigest") !== undefined) {
    const candidate = readExactRecord(request, NORMALIZED_REQUEST_FIELDS, "OMEGA_REQUEST_SHAPE");
    const normalized = normalizeRequestFields(candidate);
    if (normalized.inputDigest !== candidate.inputDigest || normalized.requestDigest !== candidate.requestDigest) {
      fail("OMEGA_REQUEST_DIGEST");
    }
    return normalized;
  }
  return validateOmegaRequest(request);
}

function normalizeResult(value) {
  const { rate } = readExactRecord(value, ["rate"], "OMEGA_RESULT_SHAPE");
  if (!boundedNumber(rate, 0, OMEGA_RATE_BOUNDS.maxRate)) fail("OMEGA_RESULT_RANGE");
  return Object.freeze({ rate: Object.is(rate, -0) ? 0 : rate });
}

/**
 * Bind local result metadata to a task and input. Digests are not signatures,
 * permissions, dispatch acknowledgements, or proof that a solver ran.
 */
export function createOmegaReceipt(request, value) {
  const { taskId, capabilityId, inputDigest, requestDigest } = validateReceiptRequest(request);
  const result = normalizeResult(value);
  const body = {
    schema: OMEGA_RECEIPT_SCHEMA, taskId, capabilityId, inputDigest, requestDigest,
    result, resultDigest: boundedDigest(result), authority: "NONE", dispatchAllowed: false,
  };
  return Object.freeze({ ...body, receiptDigest: boundedDigest(body) });
}

/** Verify exact shape and digest binding; this is not issuer authentication. */
export function verifyOmegaReceipt(request, claim) {
  try {
    const record = readExactRecord(claim, RECEIPT_FIELDS, "OMEGA_RECEIPT_SHAPE");
    const expected = createOmegaReceipt(request, record.result);
    return RECEIPT_FIELDS.every(key => key === "result" || record[key] === expected[key]);
  } catch (error) {
    if (!(error instanceof OmegaContractError)) throw error;
    return false;
  }
}
