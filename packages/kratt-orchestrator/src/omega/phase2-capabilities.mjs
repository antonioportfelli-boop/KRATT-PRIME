import { types } from "node:util";
import { canonicalizeRequest } from "../../../kratt-core/src/canonical-request.mjs";
import { RATE_CAPABILITY, OMEGA_REQUEST_SCHEMA, validateOmegaRequest } from "./contract-rate.mjs";
import { executeGenesis } from "./genesis-rate.mjs";
import { planJackbotWork } from "./jackbot-work-plan.mjs";
import { verifyEvidenceCardDigest } from "../../../kratt-core/src/evidence-integrity.mjs";

export const PHASE2_DAG_CAPABILITY = "OMEGA.GENESIS.DAG.001";
export const PHASE3_TYPED_DAG_CAPABILITY = "OMEGA.GENESIS.DAG.002";
export const isOmegaDagCapability = capabilityId =>
  capabilityId === PHASE2_DAG_CAPABILITY || capabilityId === PHASE3_TYPED_DAG_CAPABILITY;
export const STATISTICS_CAPABILITY = "OMEGA.GENESIS.MEAN.001";
export const MATRIX_CAPABILITY = "OMEGA.GENESIS.MATRIX.DOT.001";
export const GRAPH_CAPABILITY = "OMEGA.GENESIS.GRAPH.DISTANCE.001";
export const DEPENDENCY_CAPABILITY = "OMEGA.GENESIS.DEPENDENCY.PLAN.001";
export const CONSTRAINT_CAPABILITY = "OMEGA.GENESIS.CONSTRAINT.RANGE.001";
export const OPTIMIZATION_CAPABILITY = "OMEGA.GENESIS.OPTIMIZATION.BUDGET.001";
export const TIME_SERIES_CAPABILITY = "OMEGA.GENESIS.TIMESERIES.ROLLING.001";
export const DATA_TRANSFORM_CAPABILITY = "OMEGA.GENESIS.DATA.AFFINE.001";
export const EVIDENCE_CAPABILITY = "OMEGA.GENESIS.EVIDENCE.INTEGRITY.001";

const MAX_MAGNITUDE = 1e12;
const MAX_NODES = 16;
const MAX_UNITS = 32;
const NODE_ID = /^[A-Za-z][A-Za-z0-9_-]{0,31}(?![\s\S])/;
const version = "kratt.omega-capabilities/v1";
const TYPED_VERSION = "kratt.omega-capabilities/v2";
const TYPED_MAX_UNITS = 48;
const TYPED_MAX_FANOUT = 8;
const TYPED_MAX_BYTES = 24_576;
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
function register(id, units, inputs, outputs, normalize, run, limits = null) {
  specs.set(id, Object.freeze({
    manifest: Object.freeze({
      capabilityId: id, version, units, deterministic: true,
      inputs: Object.freeze(inputs), outputs: Object.freeze(outputs),
      execution: "IN_PROCESS_PURE", remoteStatus: "NOT_CONNECTED",
      ...(limits ? { dagEligible: false, limits: Object.freeze(limits) } : {}),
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

const label = value => typeof value === "string" && NODE_ID.test(value) ? value : deny("OMEGA_CAP_ID");
const ascendingId = (a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
function integer(value, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) deny("OMEGA_CAP_INTEGER");
  return value === 0 ? 0 : value;
}
const unique = values => {
  if (new Set(values).size !== values.length) deny("OMEGA_CAP_DUPLICATE");
  return values;
};

register(DEPENDENCY_CAPABILITY, 6, { tasks: "DependencyTask[]" },
  { order: "id[]", criticalPath: "{taskIds:id[],durationMs:integer}" },
  input => {
    const tasks = array(fields(input,["tasks"]).tasks, 16, raw => {
      const {id,dependsOn,durationMs} = fields(raw,["id","dependsOn","durationMs"]);
      return Object.freeze({id:label(id), dependsOn:Object.freeze(unique([...array(dependsOn,8,label,0)]).sort()),
        durationMs:integer(durationMs,1,86_400_000)});
    });
    const ids = new Set(unique(tasks.map(task=>task.id)));
    if (tasks.some(task=>task.dependsOn.some(dep=>!ids.has(dep)))) deny("OMEGA_CAP_UNKNOWN_DEPENDENCY");
    // Validate cycles before admitting resource-consuming work.
    const normalized = Object.freeze({tasks:Object.freeze([...tasks].sort(ascendingId))});
    dependencyPlan(normalized);
    return normalized;
  }, dependencyPlan, { maxTasks:16, maxDependenciesPerTask:8, maxDurationPerTaskMs:86_400_000 });

function dependencyPlan({tasks}) {
  const plan=planJackbotWork({tasks,capacity:{slots:1,cpuUnits:1,memoryMiB:0}});
  if (plan.blockers.length) deny("OMEGA_CAP_DEPENDENCY_BLOCKED");
  return {order:Object.freeze(plan.timings.map(t=>t.taskId)),criticalPath:plan.criticalPath};
}

register(CONSTRAINT_CAPABILITY, 2, { ranges:"ClosedRangePredicate[]" },
  { satisfied:"boolean", failed:"index[]" }, input => {
    const ranges=array(fields(input,["ranges"]).ranges,32,raw=>{
      const r=fields(raw,["value","min","max"]);
      const range={value:number(r.value), min:number(r.min), max:number(r.max)};
      if (range.min>range.max) deny("OMEGA_CAP_RANGE_ORDER");
      return Object.freeze(range);
    });
    return Object.freeze({ranges});
  }, ({ranges})=>{
    const failed=Object.freeze(ranges.flatMap(({value,min,max},i)=>value<min || value>max ? [i] : []));
    return {satisfied:failed.length===0,failed};
  }, {maxPredicates:32,maxMagnitude:MAX_MAGNITUDE,inclusive:true});

register(OPTIMIZATION_CAPABILITY, 5, { budget:"integer", candidates:"ScoredCandidate[]" },
  { feasible:"boolean", selection:"{id,cost,score}|null" }, input=>{
    const {budget,candidates}=fields(input,["budget","candidates"]);
    const options=array(candidates,32,raw=>{
      const c=fields(raw,["id","cost","score"]);
      return Object.freeze({id:label(c.id),cost:integer(c.cost,0,1_000_000),score:number(c.score)});
    });
    unique(options.map(o=>o.id));
    return Object.freeze({budget:integer(budget,0,1_000_000),candidates:Object.freeze([...options].sort(ascendingId))});
  }, ({budget,candidates})=>{
    let selection=null;
    for (const c of candidates) {
      if (c.cost<=budget && (!selection || c.score>selection.score ||
        (c.score===selection.score && c.cost<selection.cost))) selection=c;
    }
    return {feasible:selection!==null,selection};
  }, {maxCandidates:32,maxBudget:1_000_000,maxScoreMagnitude:MAX_MAGNITUDE,
    objective:"max score, then min cost, then ascending ASCII ID"});

register(TIME_SERIES_CAPABILITY, 4, { values:"scalar[]", window:"integer" },
  { means:"scalar[]", min:"scalar", max:"scalar" }, input=>{
    const raw=fields(input,["values","window"]);
    const values=array(raw.values,64,n=>number(n));
    return Object.freeze({values,window:integer(raw.window,1,values.length)});
  }, ({values,window})=>{
    const means=[];
    // Each window sums in input order, avoiding long-series rolling subtraction drift.
    for (let i=0; i<=values.length-window; i++) {
      let sum=0;
      for (let j=0; j<window; j++) sum+=values[i+j];
      means.push(number(sum/window));
    }
    return {means:Object.freeze(means),min:Math.min(...values),max:Math.max(...values)};
  }, {maxValues:64,maxMagnitude:MAX_MAGNITUDE,orderedSamples:true,window:"1..values.length"});

register(DATA_TRANSFORM_CAPABILITY, 3, { values:"scalar[]", scale:"scalar", offset:"scalar" },
  { transformed:"scalar[]" }, input=>{
    const raw=fields(input,["values","scale","offset"]);
    const normalized=Object.freeze({values:array(raw.values,64,n=>number(n)),
      scale:number(raw.scale,1e6),offset:number(raw.offset)});
    transform(normalized); // reject outputs outside the declared envelope at validation
    return normalized;
  }, transform, {maxValues:64,maxMagnitude:MAX_MAGNITUDE,maxScaleMagnitude:1e6});

function transform({values,scale,offset}) {
  return {transformed:Object.freeze(values.map(v=>number(v*scale+offset)))};
}
const digestId = value => typeof value === "string" && /^sha256:[a-f0-9]{64}(?![\s\S])/.test(value)
  ? value : deny("OMEGA_CAP_EVIDENCE_DIGEST");
const commitId = value => typeof value === "string" && /^[a-f0-9]{40}(?![\s\S])/.test(value)
  ? value : deny("OMEGA_CAP_EVIDENCE_SOURCE");
const evidenceFields = ["schema","receiptDigest","sourceCommit","requestDigest","authorityDigest",
  "settlementDigest","recordedAt","signed","contentDigest"];

register(EVIDENCE_CAPABILITY, 3, { card:"OMEGA phase II evidence v1", expected:"EvidenceBindings" },
  { verified:"boolean", method:"LOCAL_HASH_AND_BINDINGS_ONLY", signed:"false" }, input=>{
    const raw=fields(input,["card","expected"]);
    const card=fields(raw.card,evidenceFields);
    const expected=fields(raw.expected,["receiptDigest","requestDigest","sourceCommit"]);
    if (card.schema!=="3xt-omega-phase2-evidence/v1" || card.signed!==false ||
        typeof card.recordedAt!=="string" || card.recordedAt.length!==24) deny("OMEGA_CAP_EVIDENCE_CARD");
    const at=Date.parse(card.recordedAt);
    if (!Number.isFinite(at) || new Date(at).toISOString()!==card.recordedAt) deny("OMEGA_CAP_EVIDENCE_TIME");
    for (const name of ["receiptDigest","requestDigest","authorityDigest","settlementDigest","contentDigest"])
      digestId(card[name]);
    digestId(expected.receiptDigest); digestId(expected.requestDigest);
    commitId(card.sourceCommit); commitId(expected.sourceCommit);
    return Object.freeze({card:Object.freeze(card),expected:Object.freeze(expected)});
  }, ({card,expected})=>({
    verified: verifyEvidenceCardDigest(card).ok &&
      Object.keys(expected).every(key=>expected[key]===card[key]),
    method:"LOCAL_HASH_AND_BINDINGS_ONLY",signed:false,
  }), {cardSchema:"3xt-omega-phase2-evidence/v1",signatureVerification:false,timestampAttestation:false});

const dagManifest = Object.freeze({
  capabilityId: PHASE2_DAG_CAPABILITY, version, deterministic: true,
  execution: "IN_PROCESS_PURE", remoteStatus: "NOT_CONNECTED", maxNodes: MAX_NODES, maxUnits: MAX_UNITS,
  inputs: Object.freeze({ nodes: "capability nodes with literals or scalar refs", output: "node id" }),
  outputs: Object.freeze({ output: "capability result", steps: "ordered capability results" }),
});

export const phase2Capabilities = Object.freeze([...specs.values()].map(s => s.manifest).concat(dagManifest));
export const omegaCapabilities = Object.freeze([...phase2Capabilities,Object.freeze({
  ...dagManifest, capabilityId:PHASE3_TYPED_DAG_CAPABILITY, version:TYPED_VERSION,
  maxUnits:TYPED_MAX_UNITS, maxFanOut:TYPED_MAX_FANOUT, maxBytes:TYPED_MAX_BYTES,
  inputs:Object.freeze({nodes:"nodes with explicit capabilityVersion and maxUnits; typed literals or field references",output:"node id"})
})]);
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

// Typed DAG edges use an explicit closed vocabulary; only vector aliases
// interoperate. The receiving capability still enforces its narrower bounds.
const vectorType = type => type === "vector" || type === "scalar[]";
const compatible = (source, target) => source === target || vectorType(source) && vectorType(target);

function typedValue(type, value) {
  const scalar = n => number(n, 1e18);
  const integer = n => {
    if (!Number.isSafeInteger(n)) deny("OMEGA_DAG_TYPE");
    return n === 0 ? 0 : n;
  };
  const record = (v, shape) => {
    const out=fields(v,Object.keys(shape));
    return Object.freeze(Object.fromEntries(Object.entries(shape).map(([k, read])=>[k,read(out[k])])));
  };
  const ids = v => array(v,16,nodeId,0);
  if (type === "scalar") return scalar(value);
  if (vectorType(type)) return array(value,64,scalar);
  if (type === "integer") return integer(value);
  if (type === "graph") return array(value,16,row=>array(row,16,integer,0));
  if (type === "boolean" && typeof value === "boolean") return value;
  if (type === "id[]") return ids(value);
  if (type === "index[]") return array(value,32,integer,0);
  const option = {id:nodeId,cost:integer,score:scalar};
  if (type === "ScoredCandidate[]") return array(value,32,v=>record(v,option));
  if (type === "{id,cost,score}|null") return value === null ? null : record(value,option);
  if (type === "DependencyTask[]") return array(value,16,v=>record(v,{id:nodeId,dependsOn:ids,durationMs:integer}));
  if (type === "ClosedRangePredicate[]") return array(value,32,v=>record(v,{value:scalar,min:scalar,max:scalar}));
  if (type === "{taskIds:id[],durationMs:integer}") return record(value,{taskIds:ids,durationMs:integer});
  if (type === "EvidenceBindings") return record(value,{receiptDigest:digestId,requestDigest:digestId,sourceCommit:commitId});
  if (type === "OMEGA phase II evidence v1") return record(value,{
    schema:match("3xt-omega-phase2-evidence/v1"),receiptDigest:digestId,sourceCommit:commitId,
    requestDigest:digestId,authorityDigest:digestId,settlementDigest:digestId,
    recordedAt:v=>typeof v==="string" && v.length===24?v:deny("OMEGA_DAG_TYPE"),
    signed:match(false),contentDigest:digestId
  });
  if (type === "LOCAL_HASH_AND_BINDINGS_ONLY") return match(type)(value);
  if (type === "false") return match(false)(value);
  return deny("OMEGA_DAG_TYPE");
}

const match = expected => value => value===expected ? value : deny("OMEGA_DAG_TYPE");
function typedArg(arg,type) {
  if (!arg || typeof arg!=="object" || types.isProxy(arg)) deny("OMEGA_DAG_ARG");
  if (own(arg,"value")) return Object.freeze({value:typedValue(type,fields(arg,["value"]).value)});
  const {node,field}=fields(arg,["node","field"]);
  return Object.freeze({node:nodeId(node),field:nodeId(field)});
}
function typedOutput(result,typesByField) {
  const out=fields(result,Object.keys(typesByField));
  return Object.freeze(Object.fromEntries(Object.entries(typesByField).map(([key,type])=>[key,typedValue(type,out[key])])));
}

function normalizeDag(input, typed=false) {
  const { nodes: raw, output } = fields(input, ["nodes", "output"]);
  const nodes = new Map();
  let units = 1; // scheduler unit plus the sum of the admitted capability costs
  const edges = new Map();
  const rawNodes = array(raw, MAX_NODES, node => fields(node, typed ?
    ["id","capabilityId","capabilityVersion","maxUnits","args"] : ["id","capabilityId","args"]));
  for (const entry of rawNodes) {
    const id = nodeId(entry.id);
    const { manifest } = getSpec(entry.capabilityId);
    if (!typed && manifest.dagEligible === false) deny("OMEGA_DAG_DIRECT_ONLY");
    if (typed && (entry.capabilityVersion!==manifest.version || !Number.isSafeInteger(entry.maxUnits) ||
        entry.maxUnits<manifest.units || entry.maxUnits>TYPED_MAX_UNITS)) deny("OMEGA_DAG_NODE_PIN_OR_BUDGET");
    units += manifest.units;
    if (units > (typed ? TYPED_MAX_UNITS : MAX_UNITS) || nodes.has(id)) deny("OMEGA_DAG_BUDGET_OR_DUPLICATE");
    const argNames = Object.keys(manifest.inputs);
    const args = fields(entry.args, argNames);
    const normalizedArgs = Object.freeze(Object.fromEntries(argNames.map(key => [key, (typed ? typedArg : normalizeArg)(args[key], manifest.inputs[key])])));
    if (argNames.every(key => own(normalizedArgs[key], "value"))) {
      getSpec(entry.capabilityId).normalize(Object.fromEntries(argNames.map(key => [key, normalizedArgs[key].value])));
    }
    nodes.set(id, Object.freeze({ id, capabilityId: manifest.capabilityId,
      ...(typed ? {capabilityVersion:entry.capabilityVersion,maxUnits:entry.maxUnits} : {}),args: normalizedArgs }));
  }
  if (!nodes.has(nodeId(output))) deny("OMEGA_DAG_OUTPUT");
  const visiting = new Set();
  const ordered = new Map();
  function visit(id) {
    if (ordered.has(id)) return;
    if (visiting.has(id)) deny("OMEGA_DAG_CYCLE");
    visiting.add(id);
    const node = nodes.get(id);
    for (const [key,arg] of Object.entries(node.args)) if (own(arg, "node")) {
      const source = nodes.get(arg.node);
      if (!source || !own(getSpec(source.capabilityId).manifest.outputs, arg.field)) deny("OMEGA_DAG_REFERENCE");
      if (typed) {
        if (!compatible(getSpec(source.capabilityId).manifest.outputs[arg.field],
          getSpec(node.capabilityId).manifest.inputs[key])) deny("OMEGA_DAG_EDGE_TYPE");
        const count=(edges.get(arg.node)??0)+1;
        if (count>TYPED_MAX_FANOUT) deny("OMEGA_DAG_FANOUT");
        edges.set(arg.node,count);
      }
      visit(arg.node);
    }
    visiting.delete(id);
    ordered.set(id, node);
  }
  visit(output);
  if (ordered.size !== nodes.size) deny("OMEGA_DAG_DISCONNECTED");
  const normalized=Object.freeze({nodes:Object.freeze([...ordered.values()]),output});
  if (typed) canonicalizeRequest(normalized,{maxBytes:TYPED_MAX_BYTES});
  return {units,input:normalized};
}

export function preparePhase2Capability(capabilityId, input) {
  const typed=capabilityId===PHASE3_TYPED_DAG_CAPABILITY;
  const prepared = isOmegaDagCapability(capabilityId) ? normalizeDag(input,typed) : (() => {
    const spec = getSpec(capabilityId);
    return { units: spec.manifest.units, input: spec.normalize(input) };
  })();
  return Object.freeze({ capabilityId, version:typed?TYPED_VERSION:version, ...prepared });
}

export function executePhase2Capability(capabilityId, input) {
  const prepared = preparePhase2Capability(capabilityId, input);
  let result;
  if (!isOmegaDagCapability(capabilityId)) {
    result = Object.freeze(getSpec(capabilityId).run(prepared.input));
  } else {
    const steps = new Map();
    for (const node of prepared.input.nodes) {
      const spec = getSpec(node.capabilityId);
      const resolved = Object.fromEntries(Object.entries(node.args).map(([key, arg]) =>
        [key, own(arg, "value") ? arg.value : steps.get(arg.node).result[arg.field]]));
      const output=spec.run(spec.normalize(resolved));
      const typed=capabilityId===PHASE3_TYPED_DAG_CAPABILITY;
      steps.set(node.id, Object.freeze({id:node.id,capabilityId:node.capabilityId,
        ...(typed ? {capabilityVersion:node.capabilityVersion,units:spec.manifest.units} : {}),
        result:typed ? typedOutput(output,spec.manifest.outputs) : Object.freeze(output)}));
    }
    result = Object.freeze({ output: steps.get(prepared.input.output).result, steps: Object.freeze([...steps.values()]) });
  }
  if (capabilityId===PHASE3_TYPED_DAG_CAPABILITY)
    canonicalizeRequest(result,{maxBytes:TYPED_MAX_BYTES});
  return Object.freeze({capabilityId,version:prepared.version,result});
}
