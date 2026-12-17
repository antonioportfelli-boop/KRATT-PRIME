import { types } from 'node:util';

export const JACKBOT_WORK_PLAN_SCHEMA = 'jackbot-work-plan/v1';
export const JACKBOT_WORK_PLAN_LIMITS = Object.freeze({ tasks: 128, dependenciesPerTask: 32, durationMs: 86_400_000 });
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/;
const RESOURCE_KEYS = ['slots', 'cpuUnits', 'memoryMiB'];
const RESOURCE_MAX = [128, 10_000, 1_048_576];
const DEFAULT_DEMAND = [1, 1, 0];
const STATUSES = new Set(['PENDING', 'DONE', 'BLOCKED', 'ACTIVE']);

function invalid(reason) { throw new TypeError('JACKBOT_PLAN_' + reason); }

function record(value, keys, required, reason) {
  if (!value || typeof value !== 'object' || types.isProxy(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid(reason);
  const result = Object.create(null);
  const actual = Reflect.ownKeys(value);
  if (actual.length > keys.length) invalid(reason);
  for (const key of actual) {
    if (!keys.includes(key)) invalid(reason);
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!d?.enumerable || !Object.hasOwn(d, 'value')) invalid(reason);
    result[key] = d.value;
  }
  if (!required.every(key => Object.hasOwn(result, key))) invalid(reason);
  return result;
}

function list(value, limit, reason) {
  if (!value || types.isProxy(value) || !Array.isArray(value) ||
      value.length > limit || Object.getPrototypeOf(value) !== Array.prototype ||
      Reflect.ownKeys(value).length !== value.length + 1) invalid(reason);
  const result = [];
  for (let i = 0; i < value.length; i++) {
    const d = Object.getOwnPropertyDescriptor(value, i);
    if (!d?.enumerable || !Object.hasOwn(d, 'value')) invalid(reason);
    result.push(d.value);
  }
  return result;
}

function integer(value, low, high, reason) {
  if (!Number.isSafeInteger(value) || value < low || value > high) invalid(reason);
  return value === 0 ? 0 : value;
}

function identifier(value) {
  if (typeof value !== 'string' || !ID.test(value)) invalid('ID_INVALID');
  return value;
}

function resourceVector(value, capacity) {
  const reason = capacity ? 'CAPACITY_INVALID' : 'RESOURCE_INVALID';
  const clean = capacity || value !== undefined ? record(value, RESOURCE_KEYS, capacity ? RESOURCE_KEYS : [], reason) : {};
  return RESOURCE_KEYS.map((key, i) => integer(Object.hasOwn(clean, key) ? clean[key] : DEFAULT_DEMAND[i],
    i === 0 ? 1 : 0, RESOURCE_MAX[i], reason));
}

function parse(input) {
  const options = record(input, ['tasks', 'capacity'], ['tasks', 'capacity'], 'INPUT_INVALID');
  const capacity = resourceVector(options.capacity, true);
  const tasks = new Map();
  for (const raw of list(options.tasks, JACKBOT_WORK_PLAN_LIMITS.tasks, 'TASKS_INVALID')) {
    const t = record(raw, ['id', 'durationMs', 'status', 'dependsOn', 'resources'], ['id', 'durationMs'], 'TASK_INVALID');
    const id = identifier(t.id);
    if (tasks.has(id)) invalid('DUPLICATE_TASK');
    const status = Object.hasOwn(t, 'status') ? t.status : 'PENDING';
    if (!STATUSES.has(status)) invalid('STATUS_INVALID');
    const dependencies = Object.hasOwn(t, 'dependsOn') ?
      list(t.dependsOn, JACKBOT_WORK_PLAN_LIMITS.dependenciesPerTask, 'DEPENDENCIES_INVALID').map(identifier).sort() : [];
    if (new Set(dependencies).size !== dependencies.length) invalid('DUPLICATE_DEPENDENCY');
    tasks.set(id, { id, status, durationMs: integer(t.durationMs, 1, JACKBOT_WORK_PLAN_LIMITS.durationMs, 'DURATION_INVALID'),
      dependencies, demand: resourceVector(t.resources, false) });
  }
  const ids = [...tasks.keys()].sort();
  const dependents = new Map(ids.map(id => [id, []]));
  for (const id of ids) for (const need of tasks.get(id).dependencies) {
    if (tasks.get(id).status === 'DONE' && tasks.get(need)?.status !== 'DONE') invalid('DONE_DEPENDENCY_NOT_DONE');
    if (tasks.get(id).status === 'ACTIVE' && tasks.get(need)?.status !== 'DONE') invalid('ACTIVE_DEPENDENCY_NOT_DONE');
    dependents.get(need)?.push(id);
  }
  // ACTIVE durationMs is a remaining-duration estimate at the planning epoch.
  // Active tasks cannot be dropped or treated as newly launched to make a plan fit.
  const initialActive=ids.filter(id=>tasks.get(id).status==='ACTIVE');
  const occupied=RESOURCE_KEYS.map((_,i)=>initialActive.reduce((sum,id)=>sum+tasks.get(id).demand[i],0));
  if(occupied.some((n,i)=>n>capacity[i]))invalid('ACTIVE_CAPACITY_EXCEEDED');
  return { tasks, ids, capacity, dependents, initialActive, occupied };
}

function cyclesOf(tasks, ids) {
  // Tarjan. Depth is bounded by the task cap; IDs and adjacency iterate in sorted order.
  let nextIndex = 0;
  const index = new Map(), low = new Map(), stack = [], live = new Set(), cycles = new Map();
  function visit(id) {
    index.set(id, nextIndex);
    low.set(id, nextIndex++);
    stack.push(id);
    live.add(id);
    for (const dep of tasks.get(id).dependencies) {
      if (!tasks.has(dep)) continue;
      if (!index.has(dep)) {
        visit(dep);
        low.set(id, Math.min(low.get(id), low.get(dep)));
      } else if (live.has(dep)) low.set(id, Math.min(low.get(id), index.get(dep)));
    }
    if (low.get(id) !== index.get(id)) return;
    const group = [];
    let member;
    do {
      member = stack.pop();
      live.delete(member);
      group.push(member);
    } while (member !== id);
    if (group.length > 1 || tasks.get(id).dependencies.includes(id)) {
      group.sort();
      for (const item of group) cycles.set(item, group);
    }
  }
  for (const id of ids) if (!index.has(id)) visit(id);
  return cycles;
}

function classifyBlockers({ tasks, ids, capacity, dependents }) {
  const cycles = cyclesOf(tasks, ids);
  const causes = new Map(), queue = [];
  for (const id of ids) {
    const task = tasks.get(id);
    if (task.status === 'DONE') {
      if (cycles.has(id)) invalid('DONE_IN_CYCLE');
      continue;
    }
    const entries = [];
    if (task.status === 'BLOCKED') entries.push({ code: 'DECLARED_BLOCKED' });
    const missing = task.dependencies.filter(dep => !tasks.has(dep));
    if (missing.length) entries.push({ code: 'UNKNOWN_DEPENDENCY', taskIds: missing });
    if (cycles.has(id)) entries.push({ code: 'DEPENDENCY_CYCLE', taskIds: cycles.get(id) });
    const over = RESOURCE_KEYS.filter((key, i) => task.demand[i] > capacity[i]);
    if (over.length) entries.push({ code: 'CAPACITY_EXCEEDED', resources: over });
    if (entries.length) {
      causes.set(id, entries);
      queue.push(id);
    }
  }
  const blocked = new Set(queue);
  for (let i = 0; i < queue.length; i++) {
    for (const child of dependents.get(queue[i])) {
      if (blocked.has(child)) continue;
      blocked.add(child);
      queue.push(child);
    }
  }
  const blockers = ids.filter(id => blocked.has(id)).map(taskId => ({
    taskId,
    direct: causes.get(taskId) ?? [],
    blockedBy: tasks.get(taskId).dependencies.filter(dep => blocked.has(dep)),
  }));
  return { blocked, blockers };
}

function compareId(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
function resources(vector) { return Object.fromEntries(RESOURCE_KEYS.map((key, i) => [key, vector[i]])); }

function buildProjection({ ids, tasks, dependents, capacity, initialActive, occupied }, blocked) {
  const planned = ids.filter(id => ['PENDING','ACTIVE'].includes(tasks.get(id).status) && !blocked.has(id));
  const plannedSet = new Set(planned);
  const children = new Map(planned.map(id => [id, dependents.get(id).filter(child => plannedSet.has(child))]));
  const degree = new Map(planned.map(id => [id, tasks.get(id).dependencies.filter(dep => plannedSet.has(dep)).length]));
  const roots = planned.filter(id => degree.get(id) === 0);
  const topology = [...roots], deg = new Map(degree);
  for (let i = 0; i < topology.length; i++) {
    for (const child of children.get(topology[i])) {
      deg.set(child, deg.get(child) - 1);
      if (deg.get(child) === 0) topology.push(child);
    }
  }
  if (topology.length !== planned.length) throw new Error('JACKBOT_PLAN_INVARIANT_TOPOLOGY');

  const bottom = new Map(), successor = new Map();
  for (let i = topology.length - 1; i >= 0; i--) {
    const id = topology[i];
    let candidate = null, longest = 0;
    for (const child of children.get(id)) {
      const tail = bottom.get(child);
      if (tail > longest || (tail === longest && candidate !== null && compareId(child, candidate) < 0)) {
        longest = tail;
        candidate = child;
      }
    }
    bottom.set(id, tasks.get(id).durationMs + longest);
    successor.set(id, candidate);
  }
  const priority = (a, b) => bottom.get(b) - bottom.get(a) || compareId(a, b);
  roots.sort(priority);
  const criticalTaskIds = [];
  for (let id = roots[0] ?? null; id !== null; id = successor.get(id)) criticalTaskIds.push(id);
  const criticalPath = { taskIds: criticalTaskIds, durationMs: bottom.get(roots[0]) ?? 0 };

  // Critical-path-first list scheduling: choose the highest-priority task
  // that fits, then try others at the same event time; never idle merely
  // because the best task cannot currently fit. This isn't an optimality proof.
  const currentReady=roots.filter(id=>tasks.get(id).status==='PENDING');
  const ready=[...currentReady], active=new Map(initialActive.map(id=>[id,tasks.get(id).durationMs])), batches=[];
  const timings=initialActive.map(id=>({taskId:id,startMs:0,finishMs:tasks.get(id).durationMs,resources:resources(tasks.get(id).demand)}));
  const used=[...occupied],peak=[...occupied];
  let time = 0;
  while (ready.length || active.size) {
    const finished = [...active.keys()].filter(id => active.get(id) === time).sort();
    for (const id of finished) {
      active.delete(id);
      tasks.get(id).demand.forEach((units, i) => { used[i] -= units; });
      for (const child of children.get(id)) {
        degree.set(child, degree.get(child) - 1);
        if (degree.get(child) === 0) ready.push(child);
      }
    }
    ready.sort(priority);
    const started = [], deferred = [];
    for (const id of ready) {
      const { durationMs, demand } = tasks.get(id);
      if (!demand.every((units, i) => used[i] + units <= capacity[i])) {
        deferred.push(id);
        continue;
      }
      demand.forEach((units, i) => {
        used[i] += units;
        peak[i] = Math.max(peak[i], used[i]);
      });
      active.set(id, time + durationMs);
      started.push(id);
      timings.push({ taskId: id, startMs: time, finishMs: time + durationMs, resources: resources(demand) });
    }
    if (started.length || finished.length || time===0&&initialActive.length) batches.push({ atMs: time, started, finished, usage: resources(used) });
    ready.splice(0, ready.length, ...deferred);
    if (active.size) time = Math.min(...active.values());
    else if (ready.length) throw new Error('JACKBOT_PLAN_INVARIANT_CAPACITY');
  }
  return { criticalPath, currentReady, projectedMakespanMs: time, timings, batches, peakUsage: resources(peak),
    ...(initialActive.length?{initialActive:[...initialActive]}:{}) };
}

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

/**
 * Read-only analysis, not execution or admission. Status and estimates are
 * supplied assumptions, not independently verified evidence. Blocked tasks
 * are excluded from the scheduled DAG and its critical-path lower bound.
 * ACTIVE tasks reserve resources from epoch zero until estimated completion;
 * their timings are projected remaining windows, not actual start timestamps.
 * A blocker with empty direct causes is blocked transitively by blockedBy.
 */
export function planJackbotWork(input) {
  const references = parse(input);
  const { blocked, blockers } = classifyBlockers(references);
  const projection = buildProjection(references, blocked);
  return freeze({
    schema: JACKBOT_WORK_PLAN_SCHEMA,
    authority: 'NONE',
    dispatchAllowed: false,
    capacity: resources(references.capacity),
    done: references.ids.filter(id => references.tasks.get(id).status === 'DONE'),
    blockers,
    ...projection,
  });
}
