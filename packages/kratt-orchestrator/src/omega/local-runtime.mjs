/**
 * Developer-operated, network-free calculation path. Never mount this as an
 * authorization/dispatch endpoint. The host chooses the budget and journal.
 */
import { digestCanonicalRequest, canonicalizeRequest } from "../../../kratt-core/src/canonical-request.mjs";
import { validateFabricEvent, FABRIC_EVENT_SCHEMA } from "../../../kratt-core/src/fabric-event.mjs";
import { attachEvidenceCardDigest, verifyEvidenceCardDigest } from "../../../kratt-core/src/evidence-integrity.mjs";
import { createJackbotEventStore } from "../jackbot-event-store.mjs";
import { validateOmegaRequest, createOmegaReceipt, verifyOmegaReceipt } from "./contract-rate.mjs";
import { executeGenesis } from "./genesis-rate.mjs";
import { createOmegaTrace } from "./observability.mjs";
import { planJackbotWork } from "./jackbot-work-plan.mjs";

const KEY = "omega-local-calculation-v1";
const EVENT = "omega.calculation.recorded";
const MODE = "OFFLINE_DETERMINISTIC_ONLY";
const MAX_PENDING = 16;
const MAX_ROWS = 1024;
const UNIT = 1;
const MAX_TASK_BUDGET = 32;
const fixedBoundary = Object.freeze({mode: MODE, authority: "NONE", dispatchAllowed: false,
  providerConnected: false, fundsReserved: false});
const stop = (status, reason, trace) => Object.freeze({status, reason, ...fixedBoundary, ...(trace ? {trace} : {})});
const canonicalEqual = (a, b) => canonicalizeRequest(a, {maxBytes:8192}).text ===
  canonicalizeRequest(b, {maxBytes:8192}).text;
const taskAddress = id => `omega:${digestCanonicalRequest({taskId:id}).digest.slice(7)}`;
const safeDate = x => typeof x === "string" && Number.isFinite(Date.parse(x)) && new Date(x).toISOString() === x;

function evidenceFor(request, receipt, recordedAt, provenance) {
  return attachEvidenceCardDigest({schema:"3xt-omega-local-evidence/v1",
    subject:request.capabilityId, inputDigest:request.inputDigest, receiptDigest:receipt.receiptDigest,
    provenance, recordedAt, level:"DOCUMENTED_ONLY", method:"LOCAL_PROCESS_RECEIPT",
    signed:false, releaseAuthorized:false});
}

function assertRecorded(entry, request) {
  if (!entry || entry.key !== KEY || !entry.value || !safeDate(entry.value.recordedAt) ||
      entry.value.units !== UNIT || !entry.value.evidence ||
      verifyEvidenceCardDigest(entry.value.evidence).ok !== true)
    throw new TypeError("OMEGA_JOURNAL_RECORD_INVALID");
  if (entry.value.receipt?.requestDigest !== request.requestDigest) return null;
  const {receipt, evidence, recordedAt} = entry.value;
  if (!verifyOmegaReceipt(request, receipt) || !canonicalEqual(evidence,
      evidenceFor(request, receipt, recordedAt, evidence.provenance)))
    throw new TypeError("OMEGA_JOURNAL_BINDING_INVALID");
  return entry.value;
}

function projectEvent(request, persisted, sequence) {
  const id = taskAddress(request.taskId);
  const event = { schema_version:FABRIC_EVENT_SCHEMA, event_id:id, event_type:EVENT,
    source:{node_id:"kratt-local", agent_id:"local-runtime", component:"omega"},
    occurred_at:persisted.recordedAt, correlation_id:request.taskId, causation_id:null, sequence,
    payload:{inputDigest:request.inputDigest, receiptDigest:persisted.receipt.receiptDigest,
      evidenceDigest:persisted.evidence.contentDigest} };
  const validated = validateFabricEvent(event);
  if (!validated.ok) throw new TypeError("OMEGA_EVENT_INVALID");
  const e = validated.value;
  return { schemaVersion:"jackbot-event/v1", eventId:e.event_id,
    provider:"kratt-local", sourceId:"omega", repositoryId:null,
    eventType:e.event_type, occurredAt:e.occurred_at, observedAt:e.occurred_at, receivedAt:e.occurred_at,
    correlationId:e.correlation_id, actorRef:null, resourceRef:e.event_id,
    payloadDigest:digestCanonicalRequest(e.payload).digest, evidenceRef:e.payload.evidenceDigest,
    sourceUrl:null, classification:"INTERNAL_SUMMARY" };
}

function matchingProjection(rows,event) {
  const entries = rows.filter(row => row.key === "jackbot-event-v1" &&
    row.value?.provider === event.provider && row.value?.sourceId === event.sourceId &&
    row.value?.eventId === event.eventId);
  if (!entries.length) return false;
  if (entries.length !== 1 || !canonicalEqual(event,entries[0].value))
    throw new Error("OMEGA_PROJECTION_CONFLICT");
  return true;
}

async function verifyProjectionStorage(rows,event) {
  if (!matchingProjection(rows,event)) return false;
  // Validate canonical JACKBOT storage identity against the same PrimeStore
  // snapshot. The reconstructed reader cannot write or change the journal.
  const view = createJackbotEventStore({store:{
    async open() {},
    async readAll() { return rows; },
    async put() { throw new Error("OMEGA_READ_ONLY_PROJECTION"); }
  }});
  await view.open();
  return true;
}

/** Passive audit: never adds a projection or retries computation. */
export async function inspectOmegaReceipt(store, input) {
  let request;
  try { request = validateOmegaRequest(input); }
  catch { return stop("DENY","INVALID_REQUEST"); }
  try {
    const rows = await store.readAll();
    if (!Array.isArray(rows) || rows.length > MAX_ROWS) return stop("BLOCKED","LOCAL_JOURNAL_CAPACITY");
    const entry = rows.find(row => row.id === taskAddress(request.taskId));
    if (!entry) return stop("MISSING","LOCAL_RECEIPT_NOT_FOUND");
    const persisted = assertRecorded(entry, request);
    if (!persisted) return stop("DENY","TASK_ID_ALREADY_BOUND");
    if (!await verifyProjectionStorage(rows,projectEvent(request,persisted,entry.sequence)))
      return stop("BLOCKED","LOCAL_PROJECTION_NOT_FOUND");
    return Object.freeze({status:"VERIFIED_LOCAL_RECORD", ...fixedBoundary,
      receipt:persisted.receipt, evidence:persisted.evidence,
      proof:{sequence:entry.sequence, entryHash:entry.hash, signed:false}});
  } catch { return stop("BLOCKED","LOCAL_JOURNAL_VERIFICATION_FAILED"); }
}

/** Single active journal owner. PrimeStore provides the durable append and
 * recovery verification, and JACKBOT stores only the digest projection.
 * Restart after an uncertain write and replay the same request. This is safe
 * solely because the computation is pure, local and unbilled. */
export function createOmegaLocalRuntime({store, localMode = false, computeUnits = 0, now = Date.now} = {}) {
  if (!store || ["open","put","readAll"].some(m => typeof store[m] !== "function") ||
      typeof localMode !== "boolean" || !Number.isSafeInteger(computeUnits) ||
      computeUnits < 0 || computeUnits > MAX_TASK_BUDGET || typeof now !== "function")
    throw new TypeError("OMEGA_LOCAL_HOST_REQUIRED");
  const bus = createJackbotEventStore({store});
  let pending = 0, uncertain = false, tail = Promise.resolve();
  const get = async id => {
    const rows = await store.readAll();
    if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new Error("OMEGA_JOURNAL_LIMIT");
    return {entry:rows.find(row=>row.id === id), count:rows.length};
  };
  async function run(input) {
    const trace = createOmegaTrace();
    const end = (status, reason) => stop(status, reason, trace.seal());
    let request;
    try { request = await trace.measure("CONTRACT", () => validateOmegaRequest(input)); }
    catch { return end("DENY","INVALID_REQUEST"); }

    const admitted = await trace.measure("ADMISSION", () => localMode && !uncertain,
      allowed => allowed ? "PASS" : "DENY");
    if (!admitted) return end(uncertain ? "BLOCKED" : "DENY",
      uncertain ? "REOPEN_JOURNAL_REQUIRED" : "OFFLINE_MODE_DISABLED");

    const affordable = await trace.measure("BUDGET", () => computeUnits >= UNIT, allowed => allowed ? "PASS" : "DENY");
    if (!affordable) return end("DENY","INSUFFICIENT_LOCAL_COMPUTE_UNITS");

    try {
      const id = taskAddress(request.taskId);
      let selected = await trace.measure("JOURNAL", () => get(id));
      const replay = selected.entry !== undefined;
      let persisted;
      if (replay) {
        persisted = await trace.measure("REPLAY", () => assertRecorded(selected.entry, request),
          matched => matched ? "PASS" : "DENY");
        if (!persisted) return end("DENY","TASK_ID_ALREADY_BOUND");
      } else {
        // Two records maximum per task; reserve room before pure computation.
        if (selected.count > MAX_ROWS - 2) return end("BLOCKED","LOCAL_JOURNAL_CAPACITY");
        const projected = await trace.measure("PLAN", () => planJackbotWork({
          tasks:[{id:"compute-rate", durationMs:1, resources:{slots:1,cpuUnits:1,memoryMiB:1}}],
          capacity:{slots:1,cpuUnits:1,memoryMiB:1}
        }));
        if (!projected.currentReady.includes("compute-rate")) return end("BLOCKED","LOCAL_PLAN_NOT_READY");
        let computation;
        try { computation = await trace.measure("COMPUTE", () => executeGenesis(request.input)); }
        catch { return end("DENY","LOCAL_COMPUTATION_REJECTED"); }
        const receipt = createOmegaReceipt(request, {rate:computation.result});
        const recordedAt = new Date(now()).toISOString();
        const evidence = await trace.measure("EVIDENCE", () =>
          evidenceFor(request, receipt, recordedAt, computation.provenance));
        const intended = {receipt, evidence, recordedAt, units:UNIT};
        await trace.measure("LEDGER", async () => {
          const saved = await store.put({idempotencyKey:id,key:KEY,value:intended});
          if (saved?.ok !== true || saved.duplicate !== false) throw new Error("OMEGA_WRITE_UNCERTAIN");
          selected = await get(id);
          if (!assertRecorded(selected.entry, request) || !canonicalEqual(selected.entry.value, intended))
            throw new Error("OMEGA_WRITE_NOT_VERIFIED");
        });
        persisted = selected.entry.value;
      }

      // On crash between the append and event projection, the next owner
      // rebuilds this event from the persisted record instead of recomputing.
      const publication = await trace.measure("ROUTING", async () => {
        const event = projectEvent(request, persisted, selected.entry.sequence);
        const before = await store.readAll();
        if (!Array.isArray(before) || before.length > MAX_ROWS) throw new Error("OMEGA_JOURNAL_LIMIT");
        if (!matchingProjection(before,event) && before.length === MAX_ROWS) return null;
        const delivered = await bus.append(event);
        const rows = await store.readAll();
        if (delivered.status !== "OK" || !await verifyProjectionStorage(rows,event))
          throw new Error("OMEGA_PROJECTION_NOT_VERIFIED");
        return delivered;
      }, result => result ? "PASS" : "BLOCKED");
      if (!publication) return end("BLOCKED","LOCAL_JOURNAL_CAPACITY");
      const outcome = {status:replay ? "REPLAYED" : "RECORDED", ...fixedBoundary,
        receipt: persisted.receipt, evidence:persisted.evidence,
        journal: {sequence:selected.entry.sequence, entryHash:selected.entry.hash,
          projected:publication.status === "OK", projectionDuplicate:publication.duplicate},
        budget: {unit:"LOCAL_OPERATION", units:UNIT, newlyRecorded:!replay, simulated:true},
        trace:trace.seal()};
      return Object.freeze(outcome);
    } catch {
      uncertain = true;
      return end("BLOCKED","LOCAL_JOURNAL_OR_CALCULATION_UNCERTAIN");
    }
  }
  return Object.freeze({
    process(input) {
      if (pending >= MAX_PENDING) return Promise.resolve(stop("BLOCKED","LOCAL_QUEUE_FULL"));
      let pinned;
      try {
        const validated = validateOmegaRequest(input);
        const {schema, taskId, capabilityId, input: data} = validated;
        pinned = Object.freeze({schema,taskId,capabilityId,input:data});
      } catch { return Promise.resolve(stop("DENY","INVALID_REQUEST")); }
      pending++;
      const next = tail.then(() => run(pinned)).finally(() => {pending--;});
      tail = next.catch(() => {});
      return next;
    }
  });
}
