import { types } from "node:util";
import { digestCanonicalRequest } from "../../../kratt-core/src/canonical-request.mjs";
import { attachEvidenceCardDigest } from "../../../kratt-core/src/evidence-integrity.mjs";
import { FABRIC_EVENT_SCHEMA, validateFabricEvent } from "../../../kratt-core/src/fabric-event.mjs";
import { createJackbotEventStore } from "../jackbot-event-store.mjs";
import { planJackbotWork } from "./jackbot-work-plan.mjs";
import { isOmegaAuthority } from "./phase2-authority.mjs";
import { isOmegaDagCapability, executePhase2Capability, preparePhase2Capability } from "./phase2-capabilities.mjs";

const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}(?![\s\S])/;
const DIGEST = /^sha256:[0-9a-f]{64}(?![\s\S])/;
const COMMIT = /^[0-9a-f]{40}(?![\s\S])/;
const ROW_LIMIT = 512;
const BOUNDARY = Object.freeze({mode:"GOVERNED_LOCAL_PURE_COMPUTE", remoteDispatchAllowed:false,
  financialOperationsAllowed:false, externalAuthorityVerified:false});
const OWNERS = new WeakMap();
const KEY = Object.freeze({account:"omega2-account-v1",reserved:"omega2-reserved-v1",
  claimed:"omega2-claimed-v1",settled:"omega2-settled-v1",released:"omega2-released-v1"});
const WIRE_FIELDS = "schemaVersion taskId correlationId causationId capabilityId input principalId policyVersion resourceLimits deadline idempotencyKey".split(" ");
const digest = value => digestCanonicalRequest(value,{maxBytes:32768}).digest;
const equal = (a,b) => digest(a) === digest(b);
const id = x => typeof x === "string" && ID.test(x);
const units = x => Number.isSafeInteger(x) && x > 0 && x <= 100_000;
const time = x => Number.isSafeInteger(x) && x > 0 && x <= 8.64e15;
const hash = x => typeof x === "string" && DIGEST.test(x);
const fail = code => { throw new Error(code); };
const reply = (status,reason) => Object.freeze({status,reason,...BOUNDARY});
const freeze = value => {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) freeze(v);
    Object.freeze(value);
  }
  return value;
};

function exact(input,fields) {
  if (!input || typeof input !== "object" || types.isProxy(input) ||
      ![null,Object.prototype].includes(Object.getPrototypeOf(input)) ||
      Reflect.ownKeys(input).length !== fields.length) fail("TASK_SHAPE");
  const out = Object.create(null);
  for (const field of fields) {
    const d = Object.getOwnPropertyDescriptor(input,field);
    if (!d?.enumerable || !Object.hasOwn(d,"value")) fail("TASK_SHAPE");
    out[field] = d.value;
  }
  return out;
}

export function prepareOmegaPhase2Task(input) {
  const task = exact(input,WIRE_FIELDS);
  const limits = exact(task.resourceLimits,["computeUnits"]);
  if (task.schemaVersion !== 2 || !["taskId","correlationId","capabilityId","principalId",
    "policyVersion","idempotencyKey"].every(field=>id(task[field])) ||
      (task.causationId !== null && !id(task.causationId)) || !time(task.deadline) ||
      !units(limits.computeUnits)) fail("TASK_SCHEMA");
  const prepared = preparePhase2Capability(task.capabilityId,task.input);
  const wire = freeze({...task,input:prepared.input,resourceLimits:{computeUnits:limits.computeUnits}});
  const inputDigest = digest(wire.input);
  const requestDigest = digest({...wire,inputDigest});
  const requiredCapabilities=isOmegaDagCapability(wire.capabilityId)?
    [...new Set(wire.input.nodes.map(node=>node.capabilityId))].sort():[];
  return freeze({...wire,inputDigest,requestDigest,capabilityVersion:prepared.version,
    units:prepared.units,requiredCapabilities});
}

const address = (account,taskId,stage) => `omega2:${stage}:${digest({account,taskId}).slice(7)}`;
const bindingFor = ({taskId,requestDigest,inputDigest,principalId,capabilityId,policyVersion}) =>
  ({taskId,requestDigest,inputDigest,principalId,capabilityId,policyVersion});
const identityFor = ({reservationId,taskId,requestDigest}) => ({reservationId,taskId,requestDigest});

function evidenceFor(r, outcome, at) {
  const resultDigest = digest(outcome.result);
  const settlement = {reservationId:r.reservationId,accountId:r.accountId,units:r.units,
    status:"COMMITTED",committedAt:at,resultDigest,authorityDigest:r.credentialDigest};
  const body = {schema:"3xt-omega-phase2-receipt/v1",taskId:r.taskId,
    correlationId:r.correlationId,causationId:r.causationId,idempotencyKey:r.idempotencyKey,
    principalId:r.principalId,policyVersion:r.policyVersion,capabilityId:r.capabilityId,
    capabilityVersion:r.capabilityVersion,sourceCommit:r.sourceCommit,inputDigest:r.inputDigest,
    requestDigest:r.requestDigest,authority:{credentialDigest:r.credentialDigest,
      policyDecisionDigest:r.policyDecisionDigest,issuer:r.issuer,keyId:r.keyId,signedCredential:true},
    result:outcome.result,resultDigest,settlement,settlementDigest:digest(settlement),
    planDigest:r.planDigest,
    verification:{method:"CANONICAL_RESULT_AND_DURABLE_BINDINGS",signed:false,level:"DOCUMENTED_ONLY"}};
  const receipt = {...body,receiptDigest:digest(body)};
  const evidence = attachEvidenceCardDigest({schema:"3xt-omega-phase2-evidence/v1",
    receiptDigest:receipt.receiptDigest,sourceCommit:r.sourceCommit,requestDigest:r.requestDigest,
    authorityDigest:r.credentialDigest,settlementDigest:receipt.settlementDigest,
    recordedAt:new Date(at).toISOString(),signed:false});
  return {...identityFor(r),receipt,evidence,settledAt:at};
}

function eventFor(s, sequence) {
  const {receipt,evidence,settledAt} = s;
  const eventId = `omega2:${digest({reservationId:s.reservationId}).slice(7)}`;
  const occurredAt = new Date(settledAt).toISOString();
  const wire = validateFabricEvent({schema_version:FABRIC_EVENT_SCHEMA,event_id:eventId,
    event_type:"omega.governed.calculation.recorded",
    source:{node_id:"kratt-local",agent_id:"governed-local",component:"omega"},
    occurred_at:occurredAt,correlation_id:receipt.correlationId,causation_id:receipt.causationId,
    sequence,payload:{receiptDigest:receipt.receiptDigest,evidenceDigest:evidence.contentDigest,
      resultDigest:receipt.resultDigest}});
  if (!wire.ok) fail("EVENT_SCHEMA");
  return {schemaVersion:"jackbot-event/v1",eventId,provider:"kratt-local",sourceId:"omega-phase2",
    repositoryId:null,eventType:wire.value.event_type,occurredAt,observedAt:occurredAt,receivedAt:occurredAt,
    correlationId:receipt.correlationId,actorRef:null,resourceRef:eventId,
    payloadDigest:digest(wire.value.payload),evidenceRef:evidence.contentDigest,
    sourceUrl:null,classification:"INTERNAL_SUMMARY"};
}

/** This is a dedicated, private PrimeStore journal. One active owner is
 * required. Admission and compute never contact any provider or remote host.
 * The injected authority and clock are local trusted-host configuration. */
export function createOmegaPhase2Runtime({store,authority,accountId,capacityUnits,sourceCommit,
  now=Date.now,enabled=false}={}) {
  if (!store || ["open","readAll","put"].some(method=>typeof store[method]!=="function") ||
      !id(accountId) || !units(capacityUnits) || typeof sourceCommit!=="string" || !COMMIT.test(sourceCommit) ||
      typeof now!=="function" || typeof enabled!=="boolean" ||
      (enabled && !isOmegaAuthority(authority))) fail("GOVERNED_HOST_CONFIGURATION");
  if (OWNERS.has(store)) fail("GOVERNED_STORE_ALREADY_OWNED");
  OWNERS.set(store,true);
  const bus = createJackbotEventStore({store});
  const account = {accountId,capacityUnits,unit:"LOCAL_COMPUTE_UNIT",financial:false};
  const accountAddress = address(accountId,"account","account");
  let tail = Promise.resolve(), pending = 0, uncertain = false;
  const clock = () => {const value=now(); if (!time(value)) fail("GOVERNED_CLOCK_INVALID"); return value;};
  async function scan() {
    const rows = await store.readAll();
    if (!Array.isArray(rows) || rows.length > ROW_LIMIT) fail("GOVERNED_JOURNAL_LIMIT");
    const byId = new Map(), tasks = new Map(), nonces = new Set(), idempotency = new Set(), events = new Map();
    let reservedUnits=0, committedUnits=0;
    for (const row of rows) {
      if (byId.has(row.id)) fail("JOURNAL_DUPLICATE_ID");
      byId.set(row.id,row);
      const v = row.value;
      if (row.key === KEY.account) {
        if (row.id!==accountAddress || row.sequence!==1 || !equal(v,account)) fail("RESOURCE_ACCOUNT_MISMATCH");
      } else {
        if (!byId.has(accountAddress)) fail("RESOURCE_ACCOUNT_MISSING");
        if (row.key === "jackbot-event-v1") {
          if (v?.provider!=="kratt-local" || v.sourceId!=="omega-phase2" ||
              !id(v.eventId) || events.has(v.eventId)) fail("JOURNAL_EVENT_INVALID");
          events.set(v.eventId,v);
          continue;
        }
        if (row.key === KEY.reserved) {
          if (!id(v?.taskId) || !id(v.idempotencyKey) || !hash(v.nonceScope) ||
              !units(v.units) || !time(v.reservedAt) || !time(v.validUntil) || v.reservedAt>=v.validUntil ||
              v.accountId!==accountId || row.id!==address(accountId,v.taskId,"reserved") ||
              v.reservationId!==row.id || !hash(v.planDigest) || tasks.has(v.taskId) || nonces.has(v.nonceScope) ||
              idempotency.has(v.idempotencyKey) || !hash(v.requestDigest)) fail("RESERVATION_CORRUPT");
          tasks.set(v.taskId,{state:"RESERVED",reservation:v}); nonces.add(v.nonceScope);
          idempotency.add(v.idempotencyKey); reservedUnits+=v.units;
          if (reservedUnits+committedUnits>capacityUnits) fail("RESOURCE_BALANCE_CORRUPT");
          continue;
        }
        const task = tasks.get(v?.taskId);
        if (!task || v.reservationId!==task.reservation.reservationId ||
            v.requestDigest!==task.reservation.requestDigest) fail("TRANSITION_BINDING_INVALID");
        const r = task.reservation;
        if (row.key===KEY.claimed && task.state==="RESERVED" &&
            row.id===address(accountId,r.taskId,"claimed") && time(v.claimedAt) &&
            v.claimedAt>=r.reservedAt && v.claimedAt<r.validUntil &&
            v.fence===digest(identityFor(r))) {
          task.state="CLAIMED"; task.claim=v;
        } else if (row.key===KEY.settled && task.state==="CLAIMED" &&
            row.id===address(accountId,r.taskId,"settled") && time(v.settledAt) &&
            v.settledAt>=task.claim.claimedAt && v.settledAt<r.validUntil &&
            equal(v,evidenceFor(r,{result:v.receipt?.result},v.settledAt))) {
          task.state="SETTLED"; task.settled=row; reservedUnits-=r.units; committedUnits+=r.units;
        } else if (row.key===KEY.released && task.state==="RESERVED" &&
            row.id===address(accountId,r.taskId,"released") && time(v.releasedAt) &&
            v.releasedAt>=r.validUntil) {
          task.state="EXPIRED"; reservedUnits-=r.units;
        } else fail("JOURNAL_TRANSITION_CORRUPT");
      }
    }
    let rowDebt=0, matched=0;
    for (const t of tasks.values()) {
      if (t.state==="RESERVED") rowDebt+=3;
      if (t.state==="SETTLED") {
        const expected=eventFor(t.settled.value,t.settled.sequence);
        if (!events.has(expected.eventId)) rowDebt++;
        else {
          if (!equal(events.get(expected.eventId),expected)) fail("JOURNAL_EVENT_BINDING_INVALID");
          matched++;
        }
      }
    }
    if (matched!==events.size || rows.length+rowDebt>ROW_LIMIT) fail("JOURNAL_EVENT_OR_CAPACITY_INVALID");
    return {rows,byId,tasks,nonces,idempotency,events,rowDebt,reservedUnits,committedUnits,
      availableUnits:capacityUnits-reservedUnits-committedUnits};
  }
  async function append(key,rowId,value) {
    const stored=await store.put({key,idempotencyKey:rowId,value});
    if (stored?.ok!==true || stored.duplicate!==false) fail("GOVERNED_WRITE_UNCERTAIN");
    const verified=(await scan()).byId.get(rowId);
    if (!verified || verified.key!==key || verified.sequence!==stored.sequence ||
        !equal(verified.value,value)) fail("GOVERNED_WRITE_NOT_VERIFIED");
    return verified;
  }
  const admit = (task,credential) => authority.verify(credential,bindingFor(task),
    {requiredCapabilities:task.requiredCapabilities});
  async function checkProjections(snapshot) {
    const passive=createJackbotEventStore({store:{open:async()=>{},readAll:async()=>snapshot.rows,
      put:async()=>fail("READ_ONLY")}});
    await passive.open();
  }
  async function inspect(task,credential) {
    if (!enabled) return reply("DENIED","LOCAL_GOVERNANCE_DISABLED");
    if (uncertain) return reply("BLOCKED","REOPEN_JOURNAL_REQUIRED");
    try {
      const grant=admit(task,credential);
      if (grant?.status!=="ALLOW") return reply("DENIED",grant?.reason??"AUTHORITY_DENIED");
      const snapshot=await scan();
      const prior=snapshot.tasks.get(task.taskId);
      if (!prior || prior.reservation.requestDigest!==task.requestDigest) return reply("DENIED","RECORD_NOT_AVAILABLE");
      await checkProjections(snapshot);
      const refreshed=admit(task,credential);
      if (refreshed?.status!=="ALLOW") return reply("DENIED","AUTHORITY_NO_LONGER_VALID");
      if (!prior.settled) return freeze({status:"UNSETTLED",state:prior.state,...BOUNDARY});
      const record=prior.settled;
      const event=eventFor(record.value,record.sequence);
      return freeze({status:"VERIFIED_LOCAL_RECORD",...BOUNDARY,receipt:record.value.receipt,
        evidence:record.value.evidence,projection:snapshot.events.has(event.eventId)?"PUBLISHED":"PENDING"});
    } catch { uncertain=true; return reply("BLOCKED","JOURNAL_VERIFICATION_FAILED"); }
  }
  async function publish(settled) {
    const event=eventFor(settled.value,settled.sequence);
    const published=await bus.append(event);
    if (published.status!=="OK" || !equal(published.event,event)) fail("EVENT_PROJECTION_UNVERIFIED");
    const verified=await scan();
    await checkProjections(verified); // Includes canonical storage key verification.
    if (!verified.events.has(event.eventId)) fail("EVENT_PROJECTION_MISSING");
    return event;
  }
  async function reconcileProjection(task,credential) {
    if (!enabled) return reply("DENIED","LOCAL_GOVERNANCE_DISABLED");
    if (uncertain) return reply("BLOCKED","REOPEN_JOURNAL_REQUIRED");
    try {
      const grant=admit(task,credential);
      if (grant?.status!=="ALLOW") return reply("DENIED",grant?.reason??"AUTHORITY_DENIED");
      const snapshot=await scan();
      const prior=snapshot.tasks.get(task.taskId);
      if (!prior || prior.reservation.requestDigest!==task.requestDigest)
        return reply("DENIED","RECORD_NOT_AVAILABLE");
      if (!prior.settled) return reply("RECOVERY_REQUIRED","NO_VERIFIED_SETTLEMENT");
      const refreshed=admit(task,credential);
      if (refreshed?.status!=="ALLOW") return reply("DENIED","AUTHORITY_NO_LONGER_VALID");
      const event=await publish(prior.settled);
      if (admit(task,credential)?.status!=="ALLOW") return reply("DENIED","AUTHORITY_NO_LONGER_VALID");
      return freeze({status:"RECONCILED_LOCAL_PROJECTION",...BOUNDARY,eventId:event.eventId,
        receiptDigest:prior.settled.value.receipt.receiptDigest});
    } catch { uncertain=true; return reply("BLOCKED","LOCAL_PROJECTION_UNCERTAIN"); }
  }
  async function process(task,credential) {
    if (!enabled) return reply("DENIED","LOCAL_GOVERNANCE_DISABLED");
    if (uncertain) return reply("BLOCKED","REOPEN_JOURNAL_REQUIRED");
    const authorize = () => admit(task,credential);
    try {
      const decision = authorize();
      if (decision?.status!=="ALLOW") return reply("DENIED",decision?.reason??"AUTHORITY_DENIED");
      const validUntil=Math.min(task.deadline,Date.parse(decision.expiresAt));
      if (!time(validUntil) || clock()>=validUntil) return reply("DENIED","AUTHORITY_OR_DEADLINE_EXPIRED");
      if (task.units>task.resourceLimits.computeUnits) return reply("DENIED","TASK_RESOURCE_LIMIT");
      let snapshot=await scan();
      const existing=snapshot.tasks.get(task.taskId);
      if (existing && (existing.reservation.requestDigest!==task.requestDigest ||
          existing.reservation.credentialDigest!==decision.credentialDigest))
        return reply("DENIED","TASK_ID_ALREADY_BOUND");
      if (existing?.state==="CLAIMED") return reply("RECOVERY_REQUIRED","CLAIM_WITHOUT_VERIFIED_RESULT");
      if (existing?.state==="EXPIRED") return reply("DENIED","RESERVATION_EXPIRED");
      let settled=existing?.settled;
      let plan=null;
      if (!settled) {
        if (!existing && (snapshot.nonces.has(decision.nonceScope) ||
            snapshot.idempotency.has(task.idempotencyKey))) return reply("DENIED","REPLAY_DETECTED");
        if (!existing && task.units>snapshot.availableUnits) return reply("DENIED","INSUFFICIENT_RESOURCES");
        if (!existing && snapshot.rows.length+snapshot.rowDebt+(snapshot.byId.has(accountAddress)?4:5)>ROW_LIMIT)
          return reply("BLOCKED","JOURNAL_CAPACITY");
        plan=planJackbotWork({tasks:[{id:"compute",durationMs:1,resources:{slots:1,cpuUnits:task.units,memoryMiB:1}}],
          capacity:{slots:1,cpuUnits:task.units,memoryMiB:1}});
        if (!plan.currentReady.includes("compute")) return reply("BLOCKED","COMPUTE_NOT_READY");
        if (!snapshot.byId.has(accountAddress)) await append(KEY.account,accountAddress,account);
        let r=existing?.reservation;
        if (!r) {
          const reservedAt=clock();
          if (reservedAt>=validUntil) return reply("DENIED","AUTHORITY_OR_DEADLINE_EXPIRED");
          const reservationId=address(accountId,task.taskId,"reserved");
          r={...bindingFor(task),correlationId:task.correlationId,causationId:task.causationId,
            idempotencyKey:task.idempotencyKey,capabilityVersion:task.capabilityVersion,sourceCommit,
            accountId,reservationId,units:task.units,reservedAt,validUntil,planDigest:digest(plan),
            credentialDigest:decision.credentialDigest,policyDecisionDigest:decision.policyDecisionDigest,
            nonceScope:decision.nonceScope,issuer:decision.issuer,keyId:decision.keyId};
          await append(KEY.reserved,reservationId,r);
        }
        if (r.sourceCommit!==sourceCommit || r.planDigest!==digest(plan))
          return reply("BLOCKED","RESERVED_SOURCE_OR_PLAN_CHANGED");
        const currentAdmission=authorize(), claimedAt=clock();
        if (currentAdmission?.status!=="ALLOW" || currentAdmission.credentialDigest!==r.credentialDigest ||
            claimedAt>=r.validUntil) return reply("DENIED","AUTHORITY_NO_LONGER_VALID");
        const claim={...identityFor(r),claimedAt,fence:digest(identityFor(r))};
        await append(KEY.claimed,address(accountId,task.taskId,"claimed"),claim);
        if (typeof store.assertLease==="function") await store.assertLease();
        const finalAdmission=authorize();
        if (finalAdmission?.status!=="ALLOW" || finalAdmission.credentialDigest!==r.credentialDigest ||
            clock()>=r.validUntil) return reply("RECOVERY_REQUIRED","CLAIM_AUTHORITY_NO_LONGER_VALID");
        let result;
        try {
          result=executePhase2Capability(task.capabilityId,task.input);
          if (result.version!==r.capabilityVersion) fail("CAPABILITY_VERSION_CHANGED");
        } catch { return reply("RECOVERY_REQUIRED","CLAIM_WITHOUT_VERIFIED_RESULT"); }
        const at=clock();
        if (at>=r.validUntil || at<claim.claimedAt) return reply("RECOVERY_REQUIRED","CLAIM_OUTSIDE_DEADLINE");
        settled=await append(KEY.settled,address(accountId,task.taskId,"settled"),evidenceFor(r,result,at));
      }
      const event=await publish(settled);
      if (authorize()?.status!=="ALLOW") return reply("DENIED","AUTHORITY_NO_LONGER_VALID");
      return freeze({status:existing?.state==="SETTLED"?"REPLAYED":"COMPLETED",...BOUNDARY,
        receipt:settled.value.receipt,evidence:settled.value.evidence,
        journal:{sequence:settled.sequence,hash:settled.hash,eventId:event.eventId},
        plan:plan?{currentReady:plan.currentReady,estimated:true}:null});
    } catch {
      uncertain=true;
      return reply("BLOCKED","GOVERNED_JOURNAL_OR_WRITE_UNCERTAIN");
    }
  }
  function serial(run) {
    if (pending>=16) return Promise.resolve(reply("BLOCKED","QUEUE_FULL"));
    pending++;
    const next=tail.then(run).finally(()=>{pending--;});
    tail=next.catch(()=>{});
    return next;
  }
  function accept(run,input,credential) {
      let task,pinnedCredential;
      try {
        task=prepareOmegaPhase2Task(input);
        const fields="schema issuer keyId audience policyVersion taskId requestDigest inputDigest principalId capabilityId nonce issuedAt expiresAt signature".split(" ");
        pinnedCredential=Object.freeze(exact(credential,fields));
        if (Object.values(pinnedCredential).some(v=>typeof v!=="string" || v.length>512))
          fail("AUTHORITY_CREDENTIAL_INVALID");
      } catch { return Promise.resolve(reply("DENIED","INVALID_TASK_OR_CREDENTIAL")); }
      return serial(()=>run(task,pinnedCredential));
  }
  return Object.freeze({
    process:(input,credential)=>accept(process,input,credential),
    inspect:(input,credential)=>accept(inspect,input,credential),
    reconcileProjection:(input,credential)=>accept(reconcileProjection,input,credential),
    status() { return serial(async()=>{
      try {
        const v=await scan();
        await checkProjections(v);
        return Object.freeze({status:"OK",...BOUNDARY,accountId,capacityUnits,availableUnits:v.availableUnits,
          reservedUnits:v.reservedUnits,committedUnits:v.committedUnits,taskCount:v.tasks.size,uncertain});
      } catch { uncertain=true; return reply("BLOCKED","JOURNAL_VERIFICATION_FAILED"); }
    }); },
    expireUnclaimed() { return serial(async()=>{
      if (!enabled || uncertain) return reply("BLOCKED","EXPIRY_DISABLED");
      try {
        const snapshot=await scan(), releasedAt=clock();
        const expired=[...snapshot.tasks.values()].filter(t=>t.state==="RESERVED" &&
          t.reservation.validUntil<=releasedAt).slice(0,ROW_LIMIT-snapshot.rows.length);
        for (const {reservation:r} of expired)
          await append(KEY.released,address(accountId,r.taskId,"released"),{...identityFor(r),releasedAt});
        return Object.freeze({status:"OK",released:expired.length,...BOUNDARY});
      } catch { uncertain=true; return reply("BLOCKED","JOURNAL_VERIFICATION_FAILED"); }
    }); }
  });
}
