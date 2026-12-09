import assert from "node:assert/strict";
import { test } from "node:test";
import {
  executeGenesis, genesisRateLimits, genesisRateProvenance,
} from "../src/omega/genesis-rate.mjs";

test("Genesis rate agrees with the four known arithmetic vectors", () => {
  for (const [quantity, duration, result] of [[12, 3, 4], [4, 2, 2], [400, 2, 200], [270, 8, 33.75]]) {
    assert.equal(executeGenesis({ quantity, duration }).result, result);
  }
});

test("Genesis rate is deterministic across the bounded nonnegative vector domain", () => {
  for (let quantity = 0; quantity <= 200; quantity++) {
    const duration = quantity + 1;
    const out = executeGenesis({ quantity, duration });
    const tolerance = Number.EPSILON * Math.max(1, Math.abs(quantity));
    assert.ok(Math.abs(out.result * duration - quantity) <= tolerance);
    assert.equal(out.operation, "rate");
    assert.deepEqual(out, JSON.parse(JSON.stringify(out)));
  }
  assert.equal(executeGenesis({ quantity: -0, duration: 100 }).result, 0);
});

test("Genesis output carries immutable implementation provenance without claiming a live integration", () => {
  const out = executeGenesis({ quantity: 1, duration: 1 });
  assert.equal(out.provenance, genesisRateProvenance);
  assert.equal(out.provenance.version, "kratt.genesis-rate/v1");
  assert.equal(out.provenance.sourceRemote, "UNVERIFIED");
  assert.equal(out.provenance.implementation, "INDEPENDENT_MATHEMATICAL_CONTRACT");
  assert.ok(Object.isFrozen(out) && Object.isFrozen(out.provenance) && Object.isFrozen(genesisRateLimits));
});

test("Genesis rejects unbounded, non-finite, coercible, and ambiguous inputs", () => {
  const { minDuration, maxDuration, maxQuantity, maxResult } = genesisRateLimits;
  for (const quantity of [null, true, "2", 1n, NaN, Infinity, -Infinity]) {
    assert.throws(() => executeGenesis({ quantity, duration: 1 }), /FINITE_NUMBER_REQUIRED/);
  }
  for (const duration of [0, -0, -1, minDuration / 2, maxDuration * 2]) {
    assert.throws(() => executeGenesis({ quantity: 2, duration }), /OPERAND_OUT_OF_BOUNDS/);
  }
  assert.throws(() => executeGenesis({ quantity: maxQuantity * 2, duration: 1 }), /OPERAND_OUT_OF_BOUNDS/);
  assert.throws(() => executeGenesis({ quantity: -1, duration: 1 }), /OPERAND_OUT_OF_BOUNDS/);
  assert.throws(() => executeGenesis({ quantity: Number.MIN_VALUE, duration: maxDuration }), /RESULT_OUT_OF_BOUNDS/);
  assert.equal(executeGenesis({ quantity: maxQuantity, duration: maxDuration }).result, 1);
  assert.equal(executeGenesis({ quantity: maxQuantity, duration: minDuration }).result, maxResult);
});

test("Genesis rejects accessors, proxies, overly broad records, and inherited fields without invoking payload", () => {
  let invoked = 0;
  const accessor = { duration: 1, get quantity() { invoked++; return 2; } };
  const proxy = new Proxy({ quantity: 2, duration: 1 }, {
    getPrototypeOf: () => { invoked++; return null; },
    ownKeys: () => { invoked++; return []; },
  });
  for (const input of [null, [], () => {}, proxy, Object.create({ quantity: 1, duration: 2 })]) {
    assert.throws(() => executeGenesis(input), /RECORD_REQUIRED/);
  }
  for (const input of [
    { quantity: 2 }, { quantity: 2, duration: 1, operation: "rate" },
    { quantity: 2, duration: 1, [Symbol("extra")]: 1 },
  ]) assert.throws(() => executeGenesis(input), /FIELDS_REQUIRED/);
  assert.throws(() => executeGenesis(accessor), /FINITE_NUMBER_REQUIRED/);
  assert.equal(invoked, 0);
  const nullRecord = Object.assign(Object.create(null), { quantity: 0.25, duration: 2 });
  assert.equal(executeGenesis(nullRecord).result, 0.125);
});
