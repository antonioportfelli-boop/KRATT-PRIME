import { types } from "node:util";
import { RATE_CAPABILITY, OMEGA_REQUEST_SCHEMA, validateOmegaRequest } from "./contract-rate.mjs";
import { executeGenesis } from "./genesis-rate.mjs";

export const PHASE2_DAG_CAPABILITY = "OMEGA.GENESIS.DAG.001";
export const STATISTICS_CAPABILITY = "OMEGA.GENESIS.MEAN.001";
export const MATRIX_CAPABILITY = "OMEGA.GENESIS.MATRIX.DOT.001";
export const GRAPH_CAPABILITY = "OMEGA.GENESIS.GRAPH.DISTANCE.001";

const MAX_MAGNITUDE = 1e12;
const MAX_NODES = 16;
const MAX_UNITS = 32;
const NODE_ID = /^[A-Za-z][A-Za-z0-9_-]{0,31}(?![\s\S])/;
const version = "kratt.omega-capabilities/v1";
const own = Object.hasOwn;
const deny = code => { throw new TypeError(code); };

function fields(value, keys) {
  if (!value || typeof value !== "object" || types.isProxy(value)) deny("OMEGA_CAP_RECORD");
  const proto = Object.getPrototypeOf(value);
  if ((proto !== Object.prototype && proto !== null) || Reflect.ownKeys(value).length !== keys.length) {
    deny("OMEGA_CAP_FIELDS");
  }
  const copy = Object.create(null);
  for (const key of keys) copy[key] = data(value, key);
  return copy;
}

function data(value, key) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor?.enumerable || !own(descriptor, "value")) deny("OMEGA_CAP_FIELD");
  return descriptor.value;
}

function array(value, max, map, min = 1) {
  if (!value || typeof value !== "object" || types.isProxy(value) || !Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < min || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) {
    deny("OMEGA_CAP_ARRAY");
  }
  return Object.freeze(Array.from({ length: value.length }, (_, i) => map(data(value, String(i)))));
}

function number(value, bound = MAX_MAGNITUDE) {
  if (!Number.isFinite(value) || Math.abs(value) > bound) deny("OMEGA_CAP_NUMBER");
  return value === 0 ? 0 : value;
}

function vertex(value, size) {
  if (!Number.isInteger(value) || value < 0 || value >= size) deny("OMEGA_CAP_VERTEX");
  return value === 0 ? 0 : value;
}

const specs = new Map();
function register(id, units, inputs, outputs, normalize, run) {
  specs.set(id, Object.freeze({
    manifest: Object.freeze({
      capabilityId: id, version, units, deterministic: true,
      inputs: Object.freeze(inputs), outputs: Object.freeze(outputs),
      execution: "IN_PROCESS_PURE", remoteStatus: "NOT_CONNECTED",
    }),
    normalize,
    run,
  }));
}

register(RATE_CAPABILITY, 1, { quantity: "scalar", duration: "scalar" }, { rate: "scalar" },
  input => validateOmegaRequest({
    schema: OMEGA_REQUEST_SCHEMA, taskId: "capability", capabilityId: RATE_CAPABILITY, input,
  }).input,
  input => ({ rate: executeGenesis(input).result }));

register(STATISTICS_CAPABILITY, 2, { values: "vector" }, { mean: "scalar" },
  input => Object.freeze({ values: array(fields(input, ["values"]).values, 32, n => number(n)) }),
  ({ values }) => ({ mean: number(values.reduce((sum, n) => sum + n, 0) / values.length) }));

register(MATRIX_CAPABILITY, 3, { left: "vector", right: "vector" }, { dot: "scalar" }, input => {
  const args = fields(input, ["left", "right"]);
  const vector = value => array(value, 16, n => number(n, 1e6));
  const left = vector(args.left);
  const right = vector(args.right);
  if (left.length !== right.length) deny("OMEGA_CAP_DIMENSION");
  return Object.freeze({ left, right });
}, ({ left, right }) => ({ dot: number(left.reduce((sum, n, i) => sum + n * right[i], 0), 16e12) }));

register(GRAPH_CAPABILITY, 4, { adjacency: "graph", from: "scalar", to: "scalar" }, { distance: "scalar" },
  input => {
    const args = fields(input, ["adjacency", "from", "to"]);
    const rows = array(args.adjacency, 16, row => array(row, 16, n => vertex(n, 16), 0));
    for (const row of rows) if (row.some(n => n >= rows.length) || new Set(row).size !== row.length) {
      deny("OMEGA_CAP_EDGE");
    }
    return Object.freeze({ adjacency: rows, from: vertex(args.from, rows.length), to: vertex(args.to, rows.length) });
  },
  ({ adjacency, from, to }) => {
    const distances = Array(adjacency.length).fill(-1);
    const queue = [from];
    distances[from] = 0;
    for (let head = 0; head < queue.length; head += 1) {
      const current = queue[head];
      if (current === to) break;
      for (const next of adjacency[current]) if (distances[next] === -1) {
        distances[next] = distances[current] + 1;
        queue.push(next);
      }
    }
    return { distance: distances[to] };
  });

const dagManifest = Object.freeze({
  capabilityId: PHASE2_DAG_CAPABILITY, version, deterministic: true,
  execution: "IN_PROCESS_PURE", remoteStatus: "NOT_CONNECTED", maxNodes: MAX_NODES, maxUnits: MAX_UNITS,
  inputs: Object.freeze({ nodes: "capability nodes with literals or scalar refs", output: "node id" }),
  outputs: Object.freeze({ output: "capability result", steps: "ordered capability results" }),
});

export const phase2Capabilities = Object.freeze([...specs.values()].map(s => s.manifest).concat(dagManifest));
const getSpec = id => specs.get(id) ?? deny("OMEGA_CAP_UNKNOWN");
const nodeId = value => typeof value === "string" && NODE_ID.test(value) ? value : deny("OMEGA_DAG_NODE_ID");

function normalizeArg(arg, type) {
  if (!arg || typeof arg !== "object" || types.isProxy(arg)) deny("OMEGA_DAG_ARG");
  if (own(arg, "value")) {
    const { value } = fields(arg, ["value"]);
    const scalar = n => number(n);
    const vector = row => array(row, 32, scalar, 0);
    return Object.freeze({ value: type === "graph" ? array(value, 16, vector) : type === "vector" ? vector(value) : scalar(value) });
  }
  if (type !== "scalar") deny("OMEGA_DAG_REF_TYPE");
  const { node, field } = fields(arg, ["node", "field"]);
  return Object.freeze({ node: nodeId(node), field: nodeId(field) });
}

function normalizeDag(input) {
  const { nodes: raw, output } = fields(input, ["nodes", "output"]);
  const nodes = new Map();
  let units = 1; // scheduler unit plus the sum of the admitted capability costs
  const rawNodes = array(raw, MAX_NODES, node => fields(node, ["id", "capabilityId", "args"]));
  for (const entry of rawNodes) {
    const id = nodeId(entry.id);
    const { manifest } = getSpec(entry.capabilityId);
    units += manifest.units;
    if (units > MAX_UNITS || nodes.has(id)) deny("OMEGA_DAG_BUDGET_OR_DUPLICATE");
    const argNames = Object.keys(manifest.inputs);
    const args = fields(entry.args, argNames);
    const normalizedArgs = Object.freeze(Object.fromEntries(argNames.map(key => [key, normalizeArg(args[key], manifest.inputs[key])])));
    if (argNames.every(key => own(normalizedArgs[key], "value"))) {
      getSpec(entry.capabilityId).normalize(Object.fromEntries(argNames.map(key => [key, normalizedArgs[key].value])));
    }
    nodes.set(id, Object.freeze({ id, capabilityId: manifest.capabilityId, args: normalizedArgs }));
  }
  if (!nodes.has(nodeId(output))) deny("OMEGA_DAG_OUTPUT");
  const visiting = new Set();
  const ordered = new Map();
  function visit(id) {
    if (ordered.has(id)) return;
    if (visiting.has(id)) deny("OMEGA_DAG_CYCLE");
    visiting.add(id);
    const node = nodes.get(id);
    for (const arg of Object.values(node.args)) if (own(arg, "node")) {
      const source = nodes.get(arg.node);
      if (!source || !own(getSpec(source.capabilityId).manifest.outputs, arg.field)) deny("OMEGA_DAG_REFERENCE");
      visit(arg.node);
    }
    visiting.delete(id);
    ordered.set(id, node);
  }
  visit(output);
  if (ordered.size !== nodes.size) deny("OMEGA_DAG_DISCONNECTED");
  return { units, input: Object.freeze({ nodes: Object.freeze([...ordered.values()]), output }) };
}

export function preparePhase2Capability(capabilityId, input) {
  const prepared = capabilityId === PHASE2_DAG_CAPABILITY ? normalizeDag(input) : (() => {
    const spec = getSpec(capabilityId);
    return { units: spec.manifest.units, input: spec.normalize(input) };
  })();
  return Object.freeze({ capabilityId, version, ...prepared });
}

export function executePhase2Capability(capabilityId, input) {
  const prepared = preparePhase2Capability(capabilityId, input);
  let result;
  if (capabilityId !== PHASE2_DAG_CAPABILITY) {
    result = Object.freeze(getSpec(capabilityId).run(prepared.input));
  } else {
    const steps = new Map();
    for (const node of prepared.input.nodes) {
      const spec = getSpec(node.capabilityId);
      const resolved = Object.fromEntries(Object.entries(node.args).map(([key, arg]) =>
        [key, own(arg, "value") ? arg.value : steps.get(arg.node).result[arg.field]]));
      steps.set(node.id, Object.freeze({ id: node.id, capabilityId: node.capabilityId,
        result: Object.freeze(spec.run(spec.normalize(resolved))) }));
    }
    result = Object.freeze({ output: steps.get(prepared.input.output).result, steps: Object.freeze([...steps.values()]) });
  }
  return Object.freeze({ capabilityId, version, result });
}
