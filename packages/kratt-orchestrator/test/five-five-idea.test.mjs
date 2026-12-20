import assert from 'node:assert/strict';
import test from 'node:test';
import { IDEA_SCHEMA, objectiveMath, assessIdeaEstimates, replayIdeaEstimate, projectIdeaWork, compareIdeaObjectives }
  from '../src/omega/five-five-idea.mjs';

const q = (value, unit) => ({value, unit});
const metric = (delta = {}) => ({goalAlignment: 1, reliability: 0.99, timeMs: 100,
  resources: 10, complexity: 10, ...delta});
const candidate = (id, delta) => ({id, metrics: metric(delta)});
const scenario = (candidates = [], weights = {timeMs: 1, resources: 1, complexity: 1}) => ({
  schema: IDEA_SCHEMA,
  objective: {id: 'sandbox-throughput', version: 1, weights, minimumGoalAlignment: 0.8,
    minimumReliability: 0.95, maximumCosts: {timeMs: 200, resources: 100, complexity: 100}},
  baseline: metric(),
  candidates,
});
const assess = data => assessIdeaEstimates(JSON.stringify(data));

test('forward, inverse, throughput and resource calculation', () => {
  assert.deepEqual(objectiveMath('achievement', q(4,'objective/s'), q(21,'s')), q(84,'objective'));
  assert.deepEqual(objectiveMath('timeRequired', q(84,'objective'), q(4,'objective/s')), q(21,'s'));
  assert.deepEqual(objectiveMath('throughput', q(84,'objective'), q(2,'s')), q(42,'objective/s'));
  assert.deepEqual(objectiveMath('resourceRequired', q(84,'objective'), q(4,'objective/resource')), q(21,'resource'));
  assert.deepEqual(objectiveMath('resourceEfficiency', q(84,'objective'), q(4,'resource')), q(21,'objective/resource'));
});
test('forward/inverse round-trip across deterministic grid', () => {
  for (let v=1; v<20; v++) for (let t=1; t<20; t++) {
    const s = objectiveMath('achievement',q(v,'objective/s'),q(t,'s'));
    assert.deepEqual(objectiveMath('timeRequired',s,q(v,'objective/s')), q(t,'s'));
  }
});
test('reject zero divisor, NaN, Infinity and negative duration', () => {
  for(const v of [0,NaN,Infinity,-1]) assert.throws(() =>
    objectiveMath('throughput',q(84,'objective'),q(v,'s')), /NUMBER/);
});
test('reject mixed units and coercion', () => {
  assert.throws(() => objectiveMath('throughput',q(84,'objective'),q(1,'ms')), /UNIT/);
  assert.throws(() => objectiveMath('throughput',q('84','objective'),q(1,'s')), /NUMBER/);
});
test('speedup, absolute/relative savings and break-even', () => {
  assert.deepEqual(objectiveMath('speedup',q(100,'s'),q(25,'s')),q(4,'ratio'));
  assert.deepEqual(objectiveMath('timeSaving',q(100,'s'),q(25,'s')),q(75,'s'));
  assert.deepEqual(objectiveMath('relativeTimeSaving',q(100,'s'),q(25,'s')),q(0.75,'ratio'));
  assert.deepEqual(objectiveMath('breakEvenRuns',q(101,'cost'),q(25,'cost/run')),q(5,'run'));
  for(const n of [0,-2])assert.deepEqual(objectiveMath('breakEvenRuns',q(100,'cost'),q(n,'cost/run')),q(null,'run'));
  assert.throws(() => objectiveMath('breakEvenRuns',q(1e12,'cost'),q(1e-12,'cost/run')), /RUN_COUNT_RANGE/);
});
test('break-even respects decimal boundaries without snapping nearby values', () => {
  const runs = (cost, savings) => objectiveMath('breakEvenRuns', q(cost, 'cost'), q(savings, 'cost/run')).value;
  assert.equal(runs(0.14, 0.01), 14);
  assert.equal(runs(0.14000000000000004, 0.01), 15);
  assert.equal(runs(7e-12, 1e-12), 7);
  assert.equal(runs(Number.MIN_VALUE, 1e12), 1);
  assert.equal(runs(0, 1e-12), 0);
  assert.equal(runs(900719925474.0991, 1e-4), Number.MAX_SAFE_INTEGER);
  assert.throws(() => runs(900719925474.0992, 1e-4), /RUN_COUNT_RANGE/);
  assert.throws(() => runs(1, 1e-13), /NUMBER/);
});
test('Amdahl bound for fixed fraction and worker limit', () => {
  assert.equal(objectiveMath('amdahl',q(0,'ratio'),q(32,'worker')).value,1);
  assert.equal(objectiveMath('amdahl',q(0.5,'ratio'),q(2,'worker')).value,4/3);
  assert.throws(() => objectiveMath('amdahl',q(0.5,'ratio'),q(129,'worker')), /NUMBER/);
});
test('baseline-normalized score is monotonic in latency', () => {
  const out=assess(scenario([candidate('fast',{timeMs:25}),candidate('medium',{timeMs:50})]));
  assert.deepEqual(out.paretoFrontier, ['fast']);
  assert.deepEqual(out.evaluated.map(x=>x.score), [0.99,3.96,1.98]);
});
test('objective weights can reverse preference across Pareto alternatives', () => {
  const a=candidate('fast',{timeMs:20,resources:20}), b=candidate('lean',{timeMs:110,resources:1});
  assert.equal(assess(scenario([a,b], {timeMs:2,resources:0,complexity:0})).suggestion,'fast');
  assert.equal(assess(scenario([a,b], {timeMs:0,resources:2,complexity:0})).suggestion,'lean');
});
test('estimated hard limits cannot be compensated by scores', () => {
  const out=assess(scenario([candidate('unreliable',{timeMs:1,reliability:0.8})]));
  assert.equal(out.evaluated.find(x=>x.id==='unreliable').score,null);
  assert.equal(out.suggestion,'BASELINE_NO_CHANGE');
});
test('deterministic tie and stable receipt under input reordering', () => {
  const a=candidate('a',{timeMs:5}), z=candidate('z',{timeMs:5});
  const one=assess(scenario([z,a])), two=assess(scenario([a,z]));
  assert.equal(one.suggestion,'a');
  assert.equal(one.receiptDigest,two.receiptDigest);
});
test('no improvement preserves baseline, including equal-score alternatives', () => {
  assert.equal(assess(scenario([candidate('a',{})])).suggestion,'BASELINE_NO_CHANGE');
  assert.equal(assess(scenario([candidate('a',{timeMs:50})],{timeMs:0,complexity:0,resources:0})).suggestion,'BASELINE_NO_CHANGE');
});
test('bounded input rejects excess options and duplicate or reserved IDs', () => {
  for(const cs of [Array.from({length:33},(_,i)=>candidate('c'+i,{})),
    [candidate('a',{}),candidate('a',{})], [candidate('BASELINE_NO_CHANGE',{})]]) {
    assert.throws(() => assess(scenario(cs)), /FIVE_FIVE_/);
  }
});
test('estimate cannot claim authority or verified measurement', () => {
  const input=scenario([candidate('fast',{timeMs:5})]);
  assert.throws(() => assess({...input, verified:true}), /SCHEMA/);
  assert.throws(() => assess({...input,candidates:[{...input.candidates[0],authorized:true}]}), /CANDIDATE/);
  const out=assess(input);
  assert.equal(out.status,'INSUFFICIENT_VERIFIED_EVIDENCE');
  assert.equal(out.authority,'NONE');
  assert.equal(out.dispatchAllowed,false);
  assert.equal(out.selectedCandidate,null);
});
test('receipt replay rejects modified metrics or digest', () => {
  const input=scenario();
  const result=assess(input);
  assert.equal(replayIdeaEstimate(JSON.stringify(input),result.receiptDigest),true);
  assert.equal(replayIdeaEstimate(JSON.stringify({...input,baseline:metric({timeMs:25})}),result.receiptDigest),false);
  assert.equal(replayIdeaEstimate(JSON.stringify(input),'not-a-digest'),false);
});
test('JACKBOT critical path and cycle semantics are reused without dispatch', () => {
  const capacity={slots:2,cpuUnits:2,memoryMiB:0};
  const project = tasks => projectIdeaWork(JSON.stringify({capacity,tasks}));
  const ok=project([{id:'a',durationMs:3},{id:'b',durationMs:5,dependsOn:['a']},{id:'c',durationMs:6}]);
  assert.deepEqual(ok.criticalPath,{taskIds:['a','b'],durationMs:8});
  assert.equal(ok.dispatchAllowed,false);
  const cycle=project([{id:'a',durationMs:1,dependsOn:['b']},{id:'b',durationMs:1,dependsOn:['a']}]);
  assert.equal(cycle.criticalPath.durationMs,0);
  assert.equal(cycle.blockers.length,2);
  assert.ok(cycle.blockers.every(b=>b.direct.some(x=>x.code==='DEPENDENCY_CYCLE')));
});

test('RELATIVITY: a faster, costlier plan flips when resources dominate', () => {
  const estimate=scenario([candidate('fast',{timeMs:20,resources:20}),candidate('lean',{timeMs:110,resources:1})],
    {timeMs:2,resources:0,complexity:0});
  const alternative={id:'resources',objective:{...estimate.objective,weights:{timeMs:0,resources:2,complexity:0}}};
  const reference={id:'time',objective:estimate.objective};
  const run=counterfactuals=>compareIdeaObjectives(JSON.stringify({estimate,counterfactuals}));
  const result=run([alternative,reference]);
  assert.equal(result.baselineSuggestion,'fast');
  assert.deepEqual(result.contexts.map(x=>x.suggestion),['lean','fast']);
  assert.equal(result.stability,0.5);
  assert.equal(result.status,'CONTEXT_SENSITIVE');
  assert.equal(result.receiptDigest,run([reference,alternative]).receiptDigest);
  assert.equal(result.authority,'NONE');
  assert.equal(result.dispatchAllowed,false);
});
test('RELATIVITY: infeasible scenarios are reported, never counted as stable', () => {
  const estimate=scenario();
  const impossible={id:'impossible',objective:{...estimate.objective,maximumCosts:{timeMs:1,resources:1,complexity:1}}};
  const same={id:'same',objective:estimate.objective};
  const run=counterfactuals=>compareIdeaObjectives(JSON.stringify({estimate,counterfactuals}));
  const mixed=run([same,impossible]);
  assert.equal(mixed.stability,1);
  assert.equal(mixed.noEstimatedOption,1);
  assert.equal(mixed.comparable,1);
  assert.equal(mixed.status,'CONSTRAINT_SENSITIVE');
  assert.equal(run([same]).status,'STABLE');
  assert.equal(run([impossible]).status,'UNRESOLVED');
  const withoutBase=compareIdeaObjectives(JSON.stringify({estimate:{...estimate,objective:impossible.objective},counterfactuals:[same]}));
  assert.equal(withoutBase.stability,null);
  assert.equal(withoutBase.comparable,0);
});
test('RELATIVITY: bounded, unique contexts, same objective, no claim of evidence', () => {
  const estimate=scenario();
  const item={id:'same',objective:estimate.objective};
  const run=counterfactuals=>compareIdeaObjectives(JSON.stringify({estimate,counterfactuals}));
  assert.throws(()=>run(Array(17).fill(item)),/COUNTERFACTUALS/);
  assert.throws(()=>run([item,item]),/COUNTERFACTUAL/);
  assert.throws(()=>run([{...item,verified:true}]),/COUNTERFACTUAL/);
  assert.throws(()=>run([{...item,objective:{...item.objective,version:2}}]),/OBJECTIVE_SCOPE/);
});

test('RELATIVITY: empty baseline counts as an evaluated context with no suggestion', () => {
  const good = scenario();
  const empty = {...good, objective: {...good.objective, maximumCosts:{timeMs:1,resources:1,complexity:1}}};
  const evaluate = (...counterfactuals) => compareIdeaObjectives(JSON.stringify({estimate:empty,counterfactuals}));
  const mixed = evaluate({id:'feasible',objective:good.objective});
  assert.equal(mixed.metric, 'DISCRETE_SUGGESTION_ID_MATCH');
  assert.equal(mixed.schema, "kratt-five-five-sensitivity/v2");
  assert.equal(mixed.noEstimatedOption, 1);
  assert.equal(mixed.evaluated, 1); // Historical field remains counterfactual-only.
  assert.equal(mixed.comparable, 0);
  assert.equal(mixed.stability, null);
  assert.equal(mixed.status, 'UNRESOLVED');
  const allEmpty = evaluate({id:'infeasible',objective:empty.objective});
  assert.equal(allEmpty.noEstimatedOption, 2);
  assert.equal(allEmpty.status, 'UNRESOLVED');
  assert.throws(() => evaluate(), /COUNTERFACTUALS/);
  assert.throws(() => evaluate({id:'other',objective:{...good.objective,id:'unrelated'}}), /OBJECTIVE_SCOPE/);
  assert.throws(() => compareIdeaObjectives(new Proxy({}, {get(){throw new Error('unexpected getter');}})), /INPUT_SIZE/);
});
