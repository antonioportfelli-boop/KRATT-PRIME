import { createHash, randomUUID } from 'node:crypto';

const roles = ['architect', 'auditor', 'challenger'];
const sha = /^[a-f0-9]{40}$/;
const id = /^[a-zA-Z0-9._:-]{1,128}$/;
const repo = /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/;
const fail = code => { throw new Error(code); };
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const exact = (v, keys) => v && Object.getPrototypeOf(v) === Object.prototype &&
  Reflect.ownKeys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
const bounded = (v,n) => typeof v === 'string' && v.trim().length > 0 && v.length <= n;
const copy = v => structuredClone(v);

// Trusted host supplies principal and synchronous authorization. No HTTP exposure.
export function createAgentExchange({ authorize = () => false, now = Date.now, maxTasks = 50, newTaskId = randomUUID } = {}) {
  if (!Number.isSafeInteger(maxTasks) || maxTasks < 1 || maxTasks > 1000) fail('INVALID_CAPACITY');
  const tasks = new Map(), journal = [];
  const gate = (principal, action, target) => {
    if (typeof principal !== 'string' || !id.test(principal) ||
        authorize(principal, action, copy(target)) !== true) fail('DENIED');
  };
  const time = () => { const t = now(); if (!Number.isSafeInteger(t)) fail('INVALID_CLOCK'); return t; };
  const record = (event, taskId, digest) => {
    const row = { sequence: journal.length + 1, previous: journal.at(-1)?.hash ?? null, event, taskId, digest };
    journal.push({ ...row, hash: hash(row) });
  };
  const get = taskId => tasks.get(taskId) ?? fail('UNKNOWN_TASK');
  function create(principal, request) {
    if (!exact(request,['repository','sourceSha','objective','agents','ttlMs']) ||
        typeof request.repository !== 'string' || !repo.test(request.repository) || request.repository.length > 200 ||
        typeof request.sourceSha !== 'string' || !sha.test(request.sourceSha) || !bounded(request.objective,4000) ||
        !exact(request.agents,roles) || !roles.every(r => typeof request.agents[r] === 'string' && id.test(request.agents[r])) ||
        new Set(Object.values(request.agents)).size !== 3 ||
        !Number.isSafeInteger(request.ttlMs) || request.ttlMs < 1 || request.ttlMs > 86400000) fail('INVALID_REQUEST');
    gate(principal,'create',request);
    if (tasks.size >= maxTasks) fail('CAPACITY');
    const taskId = newTaskId(), expiresAt = time() + request.ttlMs;
    if (typeof taskId !== 'string' || !id.test(taskId) || tasks.has(taskId) || !Number.isSafeInteger(expiresAt)) fail('INVALID_TASK_ID_OR_TIME');
    const task = { taskId, owner: principal, ...copy(request), expiresAt, reports: {} };
    tasks.set(taskId,task); record('CREATED',taskId,hash(request));
    return {taskId,expiresAt,authority:'NONE'};
  }
  function inbox(principal, taskId) {
    const t = get(taskId);
    gate(principal,'inbox',{taskId,repository:t.repository,sourceSha:t.sourceSha});
    const role = roles.find(r => t.agents[r] === principal);
    if (!role || time() >= t.expiresAt) fail('DENIED_OR_EXPIRED');
    return copy({taskId,role,repository:t.repository,sourceSha:t.sourceSha,objective:t.objective,expiresAt:t.expiresAt});
  }
  function submit(principal, taskId, report) {
    const work = inbox(principal,taskId), t = get(taskId);
    gate(principal,'submit',work);
    if (!exact(report,['sourceSha','verdict','summary','evidenceRefs']) ||
        report.sourceSha !== work.sourceSha || !bounded(report.summary,8000) ||
        !['PROPOSE','PASS','FAIL','INSUFFICIENT_EVIDENCE'].includes(report.verdict) ||
        !Array.isArray(report.evidenceRefs) || report.evidenceRefs.length > 20 ||
        ![...report.evidenceRefs].every(v => bounded(v,512)) ||
        (report.verdict === 'PASS' && (!report.evidenceRefs.length || work.role === 'architect')) ||
        (work.role !== 'architect' && report.verdict === 'PROPOSE')) fail('INVALID_REPORT');
    const normalized = {sourceSha:report.sourceSha,verdict:report.verdict,summary:report.summary,evidenceRefs:[...report.evidenceRefs]};
    const digest = hash(normalized), old = t.reports[work.role];
    if (old) { if (old.digest !== digest) fail('CONFLICTING_REPLAY'); return {status:'DUPLICATE',digest}; }
    t.reports[work.role] = {digest,report:normalized}; record('REPORT',taskId,digest);
    return {status:'RECEIVED',digest};
  }
  function review(principal,taskId) {
    const t = get(taskId); gate(principal,'review',{taskId,repository:t.repository,sourceSha:t.sourceSha});
    if (principal !== t.owner) fail('DENIED');
    const verdicts = roles.map(r => t.reports[r]?.report.verdict);
    const status = time() >= t.expiresAt ? 'EXPIRED' :
      verdicts.some(v => v === 'FAIL' || v === 'INSUFFICIENT_EVIDENCE') ? 'REQUIRES_REVIEW' :
      verdicts[0] === 'PROPOSE' && verdicts[1] === 'PASS' && verdicts[2] === 'PASS' ? 'READY_FOR_HUMAN_REVIEW' : 'PENDING';
    return copy({taskId,status,reports:t.reports,authority:'NONE',externalWrites:false,evidenceVerification:'NOT_RUN'});
  }
  return Object.freeze({create,inbox,submit,review});
}
