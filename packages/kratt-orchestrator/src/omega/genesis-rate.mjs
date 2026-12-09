// Independent implementation of the mathematical rate-of-change contract.
// No Genesis source is embedded, imported, interpreted, or distributed here.
import { types } from "node:util";

export const genesisRateLimits = Object.freeze({
  minQuantity: 0,
  maxQuantity: 1e12,
  minDuration: 1e-6,
  maxDuration: 1e12,
  maxResult: 1e18,
});

export const genesisRateProvenance = Object.freeze({
  id: "GENESIS.MATH.RATE.001",
  version: "kratt.genesis-rate/v1",
  coverage: "NONNEGATIVE_BOUNDED_CONTRACT_VECTORS",
  sourceRemote: "UNVERIFIED",
  implementation: "INDEPENDENT_MATHEMATICAL_CONTRACT",
});

function readOperands(input) {
  if (input === null || typeof input !== "object" || types.isProxy(input)) {
    throw new TypeError("GENESIS_RATE_RECORD_REQUIRED");
  }
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError("GENESIS_RATE_RECORD_REQUIRED");
  }
  const keys = Reflect.ownKeys(input);
  if (keys.length !== 2 || !keys.includes("quantity") || !keys.includes("duration")) {
    throw new TypeError("GENESIS_RATE_FIELDS_REQUIRED");
  }
  function numericField(key) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value") || !Number.isFinite(descriptor.value)) {
      throw new TypeError("GENESIS_RATE_FINITE_NUMBER_REQUIRED");
    }
    return descriptor.value;
  }
  return [numericField("quantity"), numericField("duration")];
}

// The caller supplies dimensionless or pre-normalized numeric values. This is
// not a units converter, remote Genesis connection, or arbitrary DAG runner.
export function executeGenesis(input) {
  const [quantity, duration] = readOperands(input);
  const limits = genesisRateLimits;
  if (quantity < limits.minQuantity || quantity > limits.maxQuantity ||
      duration < limits.minDuration || duration > limits.maxDuration) {
    throw new RangeError("GENESIS_RATE_OPERAND_OUT_OF_BOUNDS");
  }
  const quotient = quantity / duration;
  if (!Number.isFinite(quotient) || quotient > limits.maxResult ||
      (quantity !== 0 && quotient === 0)) {
    throw new RangeError("GENESIS_RATE_RESULT_OUT_OF_BOUNDS");
  }
  // Canonical JSON has one zero; avoid returning an in-memory negative zero.
  return Object.freeze({
    operation: "rate",
    result: quotient === 0 ? 0 : quotient,
    provenance: genesisRateProvenance,
  });
}
