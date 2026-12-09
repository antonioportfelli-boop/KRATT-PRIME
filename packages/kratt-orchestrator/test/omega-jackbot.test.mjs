import assert from 'node:assert/strict';
import test from 'node:test';
import { JACKBOT_WORK_PLAN_LIMITS, JACKBOT_WORK_PLAN_SCHEMA, planJackbotWork } from '../src/omega/jackbot-work-plan.mjs';

const capacity = { slots: 3, cpuUnits: 3, memoryMiB: 8 };
const ask = (tasks, limits = capacity) => planJackbotWork({ tasks, capacity: limits });
const task = (id, durationMs = 1, more = {}) => ({ id, durationMs, ...more });

test('critical-path-first plan backfills safely and projects timed readiness with resource contention', () => {
  const plan = ask([
    task('E', 1, { dependsOn: ['D', 'C'] }),
    task('A', 4, { resources: { cpuUnits: 2, memoryMiB: 4 } }),
    task('B', 3), task('F', 2),
    task('D', 2, { dependsOn: ['B'] }),
    task('C', 5, { dependsOn: ['A'], resources: { cpuUnits: 3, memoryMiB: 8 } }),
  ]);
  assert.equal(plan.schema, JACKBOT_WORK_PLAN_SCHEMA);
  assert.equal(plan.authority, 'NONE');
  assert.equal(plan.dispatchAllowed, false);
  assert.deepEqual(plan.criticalPath, { taskIds: ['A', 'C', 'E'], durationMs: 10 });
  assert.deepEqual(plan.currentReady, ['A', 'B', 'F']);
  assert.equal(plan.projectedMakespanMs, 12);
  assert.deepEqual(plan.batches.map(x => [x.atMs, x.started, x.finished]), [
    [0, ['A', 'B'], []],
    [3, ['D'], ['B']],
    [4, ['F'], ['A']],
    [5, [], ['D']],
    [6, ['C'], ['F']],
    [11, ['E'], ['C']],
    [12, [], ['E']],
  ]);
  assert.deepEqual(plan.peakUsage, { slots: 2, cpuUnits: 3, memoryMiB: 8 });
  assert.equal(plan.timings.find(x => x.taskId === 'C').startMs, 6);
  assert.deepEqual(plan.blockers, []);
});

test('missing, explicit, cyclic and over-capacity root blockers propagate only to dependents', () => {
  const plan = ask([
    task('a', 1, { dependsOn: ['b'] }), task('b', 1, { dependsOn: ['a'] }),
    task('c', 1, { dependsOn: ['b'] }),
    task('d', 1, { dependsOn: ['missing'] }),
    task('e', 1, { status: 'BLOCKED' }),
    task('f', 1, { resources: { slots: 4, memoryMiB: 10 } }),
    task('g', 1, { dependsOn: ['f', 'e', 'c', 'd'] }),
    task('h', 7, { dependsOn: ['past'] }), task('past', 8, { status: 'DONE' }),
    task('self', 1, { dependsOn: ['self'] }),
  ]);
  assert.deepEqual(plan.blockers, [
    { taskId: 'a', direct: [{ code: 'DEPENDENCY_CYCLE', taskIds: ['a', 'b'] }], blockedBy: ['b'] },
    { taskId: 'b', direct: [{ code: 'DEPENDENCY_CYCLE', taskIds: ['a', 'b'] }], blockedBy: ['a'] },
    { taskId: 'c', direct: [], blockedBy: ['b'] },
    { taskId: 'd', direct: [{ code: 'UNKNOWN_DEPENDENCY', taskIds: ['missing'] }], blockedBy: [] },
    { taskId: 'e', direct: [{ code: 'DECLARED_BLOCKED' }], blockedBy: [] },
    { taskId: 'f', direct: [{ code: 'CAPACITY_EXCEEDED', resources: ['slots', 'memoryMiB'] }], blockedBy: [] },
    { taskId: 'g', direct: [], blockedBy: ['c', 'd', 'e', 'f'] },
    { taskId: 'self', direct: [{ code: 'DEPENDENCY_CYCLE', taskIds: ['self'] }], blockedBy: ['self'] },
  ]);
  assert.deepEqual(plan.done, ['past']);
  assert.deepEqual(plan.criticalPath, { taskIds: ['h'], durationMs: 7 });
  assert.deepEqual(plan.timings.map(x => x.taskId), ['h']);
});

test('capacity dimensions are independently constrained and an all-blocked plan has no artificial work', () => {
  const plan = ask([task('b', 2, { resources: { cpuUnits: 0, memoryMiB: 2 } }),
    task('a', 2, { resources: { cpuUnits: 0, memoryMiB: 2 } })], { slots: 4, cpuUnits: 0, memoryMiB: 3 });
  assert.deepEqual(plan.batches.map(x => [x.atMs, x.started]), [[0, ['a']], [2, ['b']], [4, []]]);
  assert.deepEqual(plan.criticalPath, { taskIds: ['a'], durationMs: 2 });
  const blocked = ask([task('a', 1, { resources: { memoryMiB: 10 } })]);
  assert.deepEqual(blocked.criticalPath, { taskIds: [], durationMs: 0 });
  assert.deepEqual(blocked.batches, []);
  assert.equal(blocked.projectedMakespanMs, 0);
  assert.equal(ask([]).projectedMakespanMs, 0);
});

test('a plan is stable under permutations, immutable and separate from caller objects', () => {
  const input = [task('z', 2, { dependsOn: ['a', 'B'], resources: { slots: 2 } }), task('a', 3), task('B', 3)];
  const first = ask(input);
  assert.deepEqual(first, ask([input[2], input[1], { ...input[0], dependsOn: ['B', 'a'] }]));
  assert.deepEqual(first.criticalPath, { taskIds: ['B', 'z'], durationMs: 5 });
  assert.throws(() => { first.batches[0].started[0] = 'replacement'; }, TypeError);
  assert.throws(() => { first.timings[0].resources.slots = 0; }, TypeError);
  assert.deepEqual(input[0].dependsOn, ['a', 'B']);
  assert.deepEqual(input[0].resources, { slots: 2 });
});

test('contract rejects malformed or ambiguous data before any accessor or proxy trap executes', () => {
  const fail = (fn, code) => assert.throws(fn, { name: 'TypeError', message: new RegExp(code + '$') });
  fail(() => ask([task('same'), task('same')]), 'DUPLICATE_TASK');
  fail(() => ask([task('a', 1, { dependsOn: ['b', 'b'] })]), 'DUPLICATE_DEPENDENCY');
  fail(() => ask([task('Bad Space')]), 'ID_INVALID');
  fail(() => ask([task('a', NaN)]), 'DURATION_INVALID');
  fail(() => ask([task('a', JACKBOT_WORK_PLAN_LIMITS.durationMs + 1)]), 'DURATION_INVALID');
  fail(() => ask([task('a', 1, { status: 'RUNNING' })]), 'STATUS_INVALID');
  fail(() => ask([task('a', 1, { dependsOn: ['b'], status: 'DONE' }), task('b')]), 'DONE_DEPENDENCY_NOT_DONE');
  fail(() => ask([task('a', 1, { dependsOn: ['b'], status: 'DONE' }),
    task('b', 1, { dependsOn: ['a'], status: 'DONE' })]), 'DONE_IN_CYCLE');
  fail(() => ask([task('ok')], { slots: 1, cpuUnits: 1 }), 'CAPACITY_INVALID');
  fail(() => ask([task('ok', 1, { resources: { cpuUnits: -1 } })]), 'RESOURCE_INVALID');
  fail(() => ask(Array(JACKBOT_WORK_PLAN_LIMITS.tasks + 1).fill(task('oversized'))), 'TASKS_INVALID');
  fail(() => ask([task('over', 1, { dependsOn: Array.from({ length: 33 }, (_, n) => 'e' + n) })]), 'DEPENDENCIES_INVALID');
  fail(() => ask(Array(1)), 'TASKS_INVALID');
  let touched = false;
  const explosive = () => { touched = true; throw new Error('did not expect accessor execution'); };
  const arr = [];
  Object.defineProperty(arr, '0', { get: explosive, enumerable: true });
  fail(() => ask(arr), 'TASKS_INVALID');
  fail(() => ask([Object.defineProperty(task('ok'), 'durationMs', { get: explosive })]), 'TASK_INVALID');
  fail(() => ask(new Proxy([], { get: explosive, ownKeys: explosive })), 'TASKS_INVALID');
  fail(() => ask([new Proxy(task('ok'), { ownKeys: explosive, getPrototypeOf: explosive })]), 'TASK_INVALID');
  assert.equal(touched, false);
});

test('maximum-size DAG covers every activity, precedence, and capacity invariant independently', () => {
  const size = JACKBOT_WORK_PLAN_LIMITS.tasks;
  const tasks = Array.from({ length: size }, (_, i) => task('t' + String(i).padStart(3, '0'), 1 + i % 7, {
    dependsOn: i < 17 ? [] : ['t' + String(i - 17).padStart(3, '0'), 't' + String(i - 11).padStart(3, '0')],
    resources: { slots: 1 + i % 2, cpuUnits: 1 + i % 4, memoryMiB: 1 + i % 8 },
  }));
  const limit = { slots: 7, cpuUnits: 13, memoryMiB: 27 };
  const plan = ask(tasks.toReversed(), limit);
  assert.equal(plan.timings.length, size);
  assert.equal(new Set(plan.timings.map(t => t.taskId)).size, size);
  const times = new Map(plan.timings.map(t => [t.taskId, t]));
  for (const task of tasks) {
    const time = times.get(task.id);
    assert.equal(time.finishMs - time.startMs, task.durationMs);
    for (const dep of task.dependsOn) assert.ok(times.get(dep).finishMs <= time.startMs);
  }
  for (const batch of plan.batches) {
    const active = plan.timings.filter(x => x.startMs <= batch.atMs && x.finishMs > batch.atMs);
    for (const [key, max] of Object.entries(limit)) {
      assert.equal(batch.usage[key], active.reduce((sum, x) => sum + x.resources[key], 0));
      assert.ok(batch.usage[key] <= max);
    }
  }
  assert.equal(plan.projectedMakespanMs, Math.max(...Array.from(times.values(), t => t.finishMs)));
  assert.ok(plan.projectedMakespanMs >= plan.criticalPath.durationMs);
  assert.deepEqual(plan, ask(tasks, limit));
});
