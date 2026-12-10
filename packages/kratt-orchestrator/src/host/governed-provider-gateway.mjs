import { createOmegaPhase2Runtime, prepareOmegaPhase2Task } from "../omega/phase2-runtime.mjs";
import { createOmegaPhase2PostgresRuntime } from "../omega/phase2-postgres.mjs";
import { createOmegaPhase3Runtime, createOmegaPhase3PostgresRuntime } from "../omega/phase3-attestation.mjs";
import { phase2Capabilities } from "../omega/phase2-capabilities.mjs";
import { projectOmegaExecutionEvidence } from "../continuum/execution-receipt.mjs";
import { types } from "node:util";
import { digestCanonicalRequest } from "../../../kratt-core/src/canonical-request.mjs";
import { listProviderCapabilityRecords } from "../adapters/provider-capability-registry.mjs";
import { createOmegaLocalRuntime, inspectOmegaReceipt } from "../omega/local-runtime.mjs";
import { OMEGA_REQUEST_SCHEMA, RATE_CAPABILITY, validateOmegaRequest, verifyOmegaReceipt } from "../omega/contract-rate.mjs";
import { planJackbotWork } from "../omega/jackbot-work-plan.mjs";

export const GATEWAY_SCHEMA = "3xt-governed-provider-gateway/v1";
export const PLAN_CAPABILITY = "JACKBOT.WORK.PLAN.001";
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const validId = x => typeof x === "string" && ID.test(x);
const digest = value => digestCanonicalRequest(value).digest;
const boundary = Object.freeze({externalDispatchAllowed:false, providerConnected:false,
  financialOperationsAllowed:false, releaseAuthorized:false});
const routes = Object.freeze([
  Object.freeze({providerId:"genesis-local",capabilityId:RATE_CAPABILITY,mode:"OFFLINE_COMPUTE"}),
  Object.freeze({providerId:"jackbot-local",capabilityId:PLAN_CAPABILITY,mode:"READ_ONLY_PLAN"})
]);
const stop = (status,code) => Object.freeze({status,code,...boundary});
function record(value, fields) {
  if (!value || typeof value !== "object" || types.isProxy(value) ||
      ![Object.prototype,null].includes(Object.getPrototypeOf(value)) ||
      Reflect.ownKeys(value).length !== fields.length) throw new TypeError("GATEWAY_RECORD_INVALID");
  const out = Object.create(null);
  for (const key of fields) {
    const d = Object.getOwnPropertyDescriptor(value,key);
    if (!d?.enumerable || !Object.hasOwn(d,"value")) throw new TypeError("GATEWAY_FIELD_INVALID");
    out[key] = d.value;
  }
  return out;
}

// Snapshot untrusted JSON without invoking proxy traps or accessors; bounded
// before canonical hashing. The downstream planner enforces its own schema.
function snapshot(input) {
  let nodes = 0;
  function copy(value,depth) {
    if (++nodes > 10000 || depth > 16) throw new TypeError("GATEWAY_INPUT_LIMIT");
    if (value === null || typeof value === "boolean") return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.length <= 1024) return value;
    if (!value || typeof value !== "object" || types.isProxy(value)) throw new TypeError("GATEWAY_INPUT_INVALID");
    if (Array.isArray(value)) {
      if (value.length > 128 || Reflect.ownKeys(value).length !== value.length+1 ||
          Object.getPrototypeOf(value)!==Array.prototype) throw new TypeError("GATEWAY_ARRAY_INVALID");
      const items = [];
      for (let i=0;i<value.length;i++) {
        const d=Object.getOwnPropertyDescriptor(value,String(i));
        if (!d?.enumerable || !Object.hasOwn(d,"value")) throw new TypeError("GATEWAY_ARRAY_INVALID");
        items.push(copy(d.value,depth+1));
      }
      return Object.freeze(items);
    }
    const keys=Reflect.ownKeys(value);
    if (keys.length>32 || keys.some(k=>typeof k!=="string" || !validId(k) ||
        ["__proto__","constructor","prototype"].includes(k))) throw new TypeError("GATEWAY_KEYS_INVALID");
    const fields=record(value,keys);
    return Object.freeze(Object.fromEntries(keys.map(k=>[k,copy(fields[k],depth+1)])));
  }
  return copy(input,0);
}

export function listGatewayRoutes() {
  const external = listProviderCapabilityRecords().map(p=>Object.freeze({
    providerId:p.providerId, sourceState:p.state, execution:"BLOCKED_BY_GATEWAY_POLICY",
    capabilities:Object.freeze(p.capabilities.map(c=>Object.freeze({
      adapterId:c.adapterId,capabilityId:c.capabilityId,sourceStatus:c.executionStatus
    })))
  }));
  return Object.freeze({local:routes,external:Object.freeze(external),...boundary});
}

/**
 * Developer-operated offline composition only. Host pins principal and journal;
 * the admission callback is a trusted dependency, not an external CERBERUS proof.
 * Existing OMEGA runtime owns local persistence and JACKBOT event projection.
 * One active call per instance; no fallback, automatic retry or external transport.
 */
export function createGovernedProviderGateway({store, principalRef, authorizeLocal,
  enabled=false, computeUnits=0, admissionTimeoutMs=2000}={}) {
  if (!validId(principalRef) || typeof enabled!=="boolean" ||
      !Number.isInteger(admissionTimeoutMs) || admissionTimeoutMs<50 || admissionTimeoutMs>10000 ||
      (enabled && typeof authorizeLocal!=="function")) throw new TypeError("GATEWAY_HOST_REQUIRED");
  const runtime=createOmegaLocalRuntime({store,localMode:enabled,computeUnits});
  let busy=false, blocked=false;
  // Admission port is trusted and read-only; a late decision cannot be reused.
  async function requestGrant(binding) {
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(()=>authorizeLocal(binding)),
        new Promise((_,reject)=>{timer=setTimeout(()=>{blocked=true;reject(new Error("GATEWAY_ADMISSION_TIMEOUT"));},admissionTimeoutMs);})
      ]);
    } finally { clearTimeout(timer); }
  }
  const counters={admitted:0,denied:0,blocked:0,recorded:0,replayed:0,planned:0};
  function result(status,code) {
    counters[status==="DENY"?"denied":"blocked"]++;
    return stop(status,code);
  }
  async function execute(raw) {
    let request,route,wire,plan,binding;
    try {
      const r=record(raw,["schema","taskId","providerId","capabilityId","input"]);
      if (r.schema!==GATEWAY_SCHEMA || ![r.taskId,r.providerId,r.capabilityId].every(validId))
        return result("DENY","GATEWAY_REQUEST_INVALID");
      route=routes.find(x=>x.providerId===r.providerId && x.capabilityId===r.capabilityId);
      if (!route) return result("DENY","GATEWAY_ROUTE_DENIED");
      if (!enabled) return result("DENY","GATEWAY_DISABLED");
      if (blocked) return result("BLOCKED","GATEWAY_REOPEN_REQUIRED");
      if (busy) return result("BLOCKED","GATEWAY_BACKPRESSURE");
      request=Object.freeze({...r,input:snapshot(r.input)});
      // Namespace task identity by authenticated host principal, not caller grants.
      const taskId="gw:"+digest({principalRef,taskId:r.taskId}).slice(7);
      if (route.mode==="OFFLINE_COMPUTE") {
        wire=Object.freeze({schema:OMEGA_REQUEST_SCHEMA,taskId,capabilityId:r.capabilityId,input:request.input});
        validateOmegaRequest(wire);
      } else {
        // Pure, bounded analysis; no journal write or dispatch.
        plan=planJackbotWork(request.input);
      }
      binding=Object.freeze({principalRef,taskId:r.taskId,providerId:r.providerId,
        capabilityId:r.capabilityId,requestDigest:digest({principalRef,request}),mode:route.mode});
    } catch { return result("DENY","GATEWAY_REQUEST_INVALID"); }
    busy=true;
    try {
      let grant;
      try {
        grant=record(await requestGrant(binding),["decision","principalRef","requestDigest","providerId","capabilityId"]);
      } catch { return blocked ? result("BLOCKED","GATEWAY_ADMISSION_TIMEOUT") : result("DENY","GATEWAY_ADMISSION_DENIED"); }
      if (grant.decision!=="ALLOW" || ["principalRef","requestDigest","providerId","capabilityId"].some(k=>grant[k]!==binding[k]))
        return result("DENY","GATEWAY_ADMISSION_DENIED");
      counters.admitted++;
      if (route.mode==="READ_ONLY_PLAN") {
        counters.planned++;
        return Object.freeze({status:"PLANNED",binding,plan,...boundary});
      }
      const out=await runtime.process(wire);
      if (out.status==="DENY") return result("DENY",out.reason);
      if (!["RECORDED","REPLAYED"].includes(out.status)) {
        blocked=true;
        return result("BLOCKED","GATEWAY_LOCAL_OUTCOME_UNCERTAIN");
      }
      const saved=await inspectOmegaReceipt(store,wire);
      if (saved.status!=="VERIFIED_LOCAL_RECORD" || !verifyOmegaReceipt(wire,saved.receipt) ||
          saved.receipt.receiptDigest!==out.receipt.receiptDigest ||
          saved.evidence.contentDigest!==out.evidence.contentDigest) {
        blocked=true;
        return result("BLOCKED","GATEWAY_RECEIPT_UNVERIFIED");
      }
      counters[out.status==="RECORDED"?"recorded":"replayed"]++;
      return Object.freeze({status:out.status,binding,receipt:saved.receipt,evidence:saved.evidence,
        proof:saved.proof,budget:out.budget,...boundary});
    } catch {
      blocked=true;
      return result("BLOCKED","GATEWAY_LOCAL_OUTCOME_UNCERTAIN");
    } finally { busy=false; }
  }
  return Object.freeze({execute,discover:listGatewayRoutes,
    snapshot:()=>Object.freeze({enabled,busy,blocked,counters:Object.freeze({...counters}),...boundary})});
}

/** Phase II composition of the existing Universal Gateway. Legacy v1 remains
 * compatible, but this entry point never falls back to its unsigned runtime.
 * A host owns the journal, local authority and principal; requests own none. */
export const PHASE2_GATEWAY_SCHEMA = "3xt-governed-provider-gateway/v2";
export function createGovernedPhase2Gateway({principalRef,store,pool,authority,accountId,
  capacityUnits,sourceCommit,now=Date.now,enabled=false,lease=null,attestation}={}) {
  if (!validId(principalRef) || typeof enabled!=="boolean" ||
      (store===undefined)===(pool===undefined) || (pool===undefined && lease!==null))
    throw new TypeError("GATEWAY_PHASE2_HOST_REQUIRED");
  const config={authority,accountId,capacityUnits,sourceCommit,now,enabled};
  // Lease and attestation are trusted host configuration, never request fields.
  const runtime=attestation===undefined
    ? (pool===undefined ? createOmegaPhase2Runtime({...config,store}) :
      createOmegaPhase2PostgresRuntime({...config,pool,lease}))
    : (pool===undefined ? createOmegaPhase3Runtime({...config,store,attestation}) :
      createOmegaPhase3PostgresRuntime({...config,pool,lease,attestation}));
  const local=Object.freeze(phase2Capabilities.map(manifest=>Object.freeze({
    providerId:"genesis-local",capabilityId:manifest.capabilityId,
    mode:"SIGNED_LOCAL_COMPUTE",manifest
  })));
  const discover=()=>Object.freeze({...listGatewayRoutes(),local});
  let blocked=false;
  async function invoke(method,raw) {
    if (!enabled) return stop("DENIED","GATEWAY_DISABLED");
    if (blocked) return stop("BLOCKED","GATEWAY_REOPEN_REQUIRED");
    let r;
    try {
      r=record(raw,["schema","providerId","task","credential"]);
      if (r.schema!==PHASE2_GATEWAY_SCHEMA || r.providerId!=="genesis-local")
        return stop("DENIED","GATEWAY_ROUTE_DENIED");
      const prepared=prepareOmegaPhase2Task(r.task);
      if (prepared.principalId!==principalRef ||
          !local.some(x=>x.capabilityId===prepared.capabilityId))
        return stop("DENIED","GATEWAY_PRINCIPAL_OR_CAPABILITY_DENIED");
    } catch { return stop("DENIED","GATEWAY_REQUEST_INVALID"); }
    try {
      // Runtime snapshots request and credential synchronously before queuing.
      if (method==="attest" && typeof runtime.attest!=="function")
        return stop("DENIED","GATEWAY_ATTESTATION_DISABLED");
      const out=await runtime[method](r.task,r.credential);
      if (["COMPLETED","REPLAYED","VERIFIED_LOCAL_RECORD"].includes(out.status)) {
        const continuum=projectOmegaExecutionEvidence(out);
        if (!continuum) {
          blocked=true;
          return stop("BLOCKED","GATEWAY_RECEIPT_UNVERIFIED");
        }
        return Object.freeze({...out,...boundary,continuum});
      }
      return Object.freeze({...out,...boundary});
    } catch {
      blocked=true;
      return stop("BLOCKED","GATEWAY_LOCAL_OUTCOME_UNCERTAIN");
    }
  }
  const submit=raw=>invoke("process",raw);
  const receipt=raw=>invoke("inspect",raw);
  const status=async raw=>{
    const result=await receipt(raw);
    if (result.status==="VERIFIED_LOCAL_RECORD")
      return Object.freeze({status:"SETTLED",projection:result.projection,...boundary});
    return result;
  };
  return Object.freeze({execute:submit,submit,status,receipt,
    reconcile:raw=>invoke("reconcileProjection",raw),
    attest:raw=>invoke("attest",raw),discover});
}
