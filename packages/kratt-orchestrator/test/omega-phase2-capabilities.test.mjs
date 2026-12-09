import assert from "node:assert/strict";
import { test } from "node:test";
import { RATE_CAPABILITY } from "../src/omega/contract-rate.mjs";
import {
  PHASE2_DAG_CAPABILITY, MATRIX_CAPABILITY, GRAPH_CAPABILITY, STATISTICS_CAPABILITY,
  phase2Capabilities, preparePhase2Capability, executePhase2Capability,
} from "../src/omega/phase2-capabilities.mjs";

const literal = value => ({ value });
const ref = (node, field) => ({ node, field });
const node = (id, capabilityId, args) => ({ id, capabilityId, args });
const compose = () => ({ output: "ratio", nodes: [
  node("ratio", RATE_CAPABILITY, { quantity: ref("mean", "mean"), duration: ref("dot", "dot") }),
  node("dot", MATRIX_CAPABILITY, { left: literal([2, 0]), right: literal([1, 17]) }),
  node("mean", STATISTICS_CAPABILITY, { values: literal([80, 88]) }),
] });

test("pinned registry validates, runs, and returns bounded numeric outputs", () => {
  assert.equal(new Set(phase2Capabilities.map(m => m.capabilityId)).size, 11);
  assert.ok(phase2Capabilities.every(m => Object.isFrozen(m) && m.remoteStatus === "NOT_CONNECTED"));
  assert.deepEqual(executePhase2Capability(RATE_CAPABILITY, { quantity: 84, duration: 2 }).result, { rate: 42 });
  assert.deepEqual(executePhase2Capability(GRAPH_CAPABILITY, { adjacency: [[1, 2], [3], [3], []], from: 0, to: 3 }).result, { distance: 2 });
  assert.deepEqual(executePhase2Capability(GRAPH_CAPABILITY, { adjacency: [[], []], from: 0, to: 1 }).result, { distance: -1 });
  assert.throws(() => executePhase2Capability(GRAPH_CAPABILITY, { adjacency: [[1, 1], []], from: 0, to: 1 }), /OMEGA_CAP_EDGE/);
  assert.throws(() => executePhase2Capability(MATRIX_CAPABILITY, { left: [1, 2], right: [1] }), /OMEGA_CAP_DIMENSION/);
  assert.throws(() => executePhase2Capability(STATISTICS_CAPABILITY, { values: [NaN] }), /OMEGA_CAP_NUMBER/);
  assert.throws(() => preparePhase2Capability("SYSTEM.SHELL", {}), /OMEGA_CAP_UNKNOWN/);
});

test("DAG computes 42 using means, dot product and rate; normalizes topological ordering", () => {
  const wire = compose();
  const prepared = preparePhase2Capability(PHASE2_DAG_CAPABILITY, wire);
  assert.equal(prepared.units, 7);
  const result = executePhase2Capability(PHASE2_DAG_CAPABILITY, prepared.input).result;
  assert.deepEqual(result.output, { rate: 42 });
  assert.deepEqual(result.steps.map(s => s.id), ["mean", "dot", "ratio"]);
  wire.nodes.reverse();
  assert.deepEqual(preparePhase2Capability(PHASE2_DAG_CAPABILITY, wire), prepared);
  wire.nodes[0].args.values.value[0] = 7;
  assert.deepEqual(executePhase2Capability(PHASE2_DAG_CAPABILITY, prepared.input).result, result);
  assert.ok(Object.isFrozen(result.steps[0].result));
});

test("DAG rejects cycles, invalid types, forged references, unreachable nodes, and over-budget work", () => {
  const reject = (mutate, pattern) => {
    const wire = compose();
    mutate(wire.nodes);
    assert.throws(() => preparePhase2Capability(PHASE2_DAG_CAPABILITY, wire), pattern);
  };
  reject(nodes => { nodes[0].args.quantity = ref("ratio", "rate"); }, /OMEGA_DAG_CYCLE/);
  reject(nodes => { nodes[0].args.quantity = ref("mean", "constructor"); }, /OMEGA_DAG_REFERENCE/);
  reject(nodes => { nodes[1].args.left = ref("mean", "mean"); }, /OMEGA_DAG_REF_TYPE/);
  reject(nodes => { nodes.push(node("unused", RATE_CAPABILITY, { quantity: literal(1), duration: literal(1) })); }, /OMEGA_DAG_DISCONNECTED/);
  reject(nodes => { nodes.push(nodes[0]); }, /OMEGA_DAG_BUDGET_OR_DUPLICATE/);
  reject(nodes => {
    for (let i = 0; i < 8; i += 1) nodes.push(node("g" + i, GRAPH_CAPABILITY, {
      adjacency: literal([[]]), from: literal(0), to: literal(0),
    }));
  }, /OMEGA_DAG_BUDGET_OR_DUPLICATE/);
});

test("snapshot rejects getters, proxies and sparse arrays without invoking hooks", () => {
  let touches = 0;
  const values = [1];
  Object.defineProperty(values, "0", { enumerable: true, get() { touches++; return 2; } });
  assert.throws(() => preparePhase2Capability(STATISTICS_CAPABILITY, { values }), /OMEGA_CAP_FIELD/);
  assert.throws(() => preparePhase2Capability(STATISTICS_CAPABILITY, {
    values: new Proxy([1], { get() { touches++; } }),
  }), /OMEGA_CAP_ARRAY/);
  assert.throws(() => preparePhase2Capability(STATISTICS_CAPABILITY, { values: Array(2) }), /OMEGA_CAP_ARRAY/);
  assert.equal(touches, 0);
});

test("resolved DAG edges are revalidated before evaluation", () => {
  const wire = compose();
  wire.nodes[1].args.right = literal([0, 0]);
  assert.throws(() => executePhase2Capability(PHASE2_DAG_CAPABILITY, wire), /OMEGA_INPUT_RANGE/);
});
