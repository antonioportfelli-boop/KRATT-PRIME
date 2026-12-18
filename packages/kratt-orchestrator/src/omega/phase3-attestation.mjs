import { isOmegaAuthorityFor } from "./phase2-authority.mjs";
import { KeyObject, sign, verify } from "node:crypto";
import { types } from "node:util";
import { canonicalizeRequest, digestCanonicalRequest } from "../../../kratt-core/src/canonical-request.mjs";
import { verifyEvidenceCardDigest } from "../../../kratt-core/src/evidence-integrity.mjs";
import { createPostgresOmegaJournal } from "../../../kratt-core/src/postgres-omega-journal.mjs";
import { createOmegaPhase2Runtime, prepareOmegaPhase2Task } from "./phase2-runtime.mjs";
import { executePhase2Capability } from "./phase2-capabilities.mjs";

export const OMEGA_ATTESTATION_SCHEMA = "3xt-omega-local-attestation/v1";
const DOMAIN = "3xt:omega:local-attestation:v1\0";
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const HASH = /^sha256:[a-f0-9]{64}$/;
const SHA = /^[a-f0-9]{40}$/;
const fields = ["schema","issuer","keyId","audience","accountId","taskId","sourceCommit",
  "requestDigest","receiptDigest","evidenceDigest","resultDigest","settlementDigest","recordedAt"];
const matches = (v, p) => typeof v === "string" && p.exec(v)?.[0] === v;
const requireValue = (ok, code) => { if (!ok) throw new TypeError(code); };
const hash = v => digestCanonicalRequest(v,{maxBytes:32768}).digest;

// Reject proxies before any reflective operations, including nested values.
// Copy to plain immutable-by-ownership data before hashing; never invoke getters.
function data(value, state={nodes:0,bytes:0,active:new WeakSet()}, depth=0) {
  requireValue(++state.nodes<=20000 && depth<=24,"ATTESTATION_DATA_LIMIT");
  if (value===null || ["string","boolean","number"].includes(typeof value)) {
    if (typeof value==="string") {
      const size=Buffer.byteLength(value);
      requireValue(size<=32768 && (state.bytes+=size)<=131072,"ATTESTATION_STRING_LIMIT");
    }
    if (typeof value==="number") requireValue(Number.isFinite(value),"ATTESTATION_NUMBER");
    return value;
  }
  requireValue(typeof value==="object" && !types.isProxy(value) && !state.active.has(value),"ATTESTATION_DATA_SHAPE");
  state.active.add(value);
  try {
    const array=Array.isArray(value);
    const keys=Reflect.ownKeys(value);
    requireValue(keys.length<=4097 && (array?Object.getPrototypeOf(value)===Array.prototype:
      [null,Object.prototype].includes(Object.getPrototypeOf(value))),"ATTESTATION_DATA_SHAPE");
    const out=array?[]:Object.create(null);
    requireValue(!array || (value.length<=4096 && keys.length===value.length+1),"ATTESTATION_ARRAY_SHAPE");
    const names=array?Array.from({length:value.length},(_,i)=>String(i)):keys;
    for (const k of names) {
      requireValue(typeof k==="string" && !["__proto__","constructor","prototype"].includes(k),"ATTESTATION_KEY");
      requireValue((state.bytes+=Buffer.byteLength(k))<=131072,"ATTESTATION_DATA_LIMIT");
      const d=Object.getOwnPropertyDescriptor(value,k);
      requireValue(d?.enumerable && Object.hasOwn(d,"value"),"ATTESTATION_ACCESSOR");
      out[k]=data(d.value,state,depth+1);
    }
    return out;
  } finally { state.active.delete(value); }
}
function exact(v, keys) {
  requireValue(v && !Array.isArray(v) && typeof v==="object" &&
    Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k)),"ATTESTATION_FIELDS");
}
function key(k,type) {
  requireValue(!types.isProxy(k) && k instanceof KeyObject && k.type===type &&
    k.asymmetricKeyType==="ed25519","ATTESTATION_KEY_TYPE");
  return k;
}
function identity({issuer,keyId,audience,accountId}) {
  requireValue([issuer,keyId,audience,accountId].every(v=>matches(v,ID)),"ATTESTATION_IDENTITY");
  return Object.freeze({issuer,keyId,audience,accountId});
}
function bindings(receipt,evidence) {
  requireValue(receipt?.schema==="3xt-omega-phase2-receipt/v1" &&
    evidence?.schema==="3xt-omega-phase2-evidence/v1","ATTESTATION_RECORD_SCHEMA");
  const {receiptDigest,...body}=receipt;
  requireValue(matches(receiptDigest,HASH) && hash(body)===receiptDigest &&
    hash(receipt.result)===receipt.resultDigest &&
    hash(receipt.settlement)===receipt.settlementDigest &&
    receipt.settlement.status==="COMMITTED" &&
    receipt.settlement.resultDigest===receipt.resultDigest &&
    receipt.settlement.authorityDigest===receipt.authority.credentialDigest &&
    verifyEvidenceCardDigest(evidence).ok &&
    evidence.receiptDigest===receiptDigest &&
    evidence.requestDigest===receipt.requestDigest &&
    evidence.sourceCommit===receipt.sourceCommit &&
    evidence.authorityDigest===receipt.authority.credentialDigest &&
    evidence.settlementDigest===receipt.settlementDigest &&
    evidence.recordedAt===new Date(receipt.settlement.committedAt).toISOString(),
    "ATTESTATION_RECORD_INTEGRITY");
  const result={accountId:receipt.settlement.accountId,taskId:receipt.taskId,
    sourceCommit:receipt.sourceCommit,requestDigest:receipt.requestDigest,receiptDigest,
    evidenceDigest:evidence.contentDigest,resultDigest:receipt.resultDigest,
    settlementDigest:receipt.settlementDigest,recordedAt:evidence.recordedAt};
  requireValue(matches(result.accountId,ID) && matches(result.taskId,ID) &&
    matches(result.sourceCommit,SHA) &&
    ["requestDigest","receiptDigest","evidenceDigest","resultDigest","settlementDigest"].every(k=>matches(result[k],HASH)),
    "ATTESTATION_BINDINGS");
  return result;
}
const bytes = body => Buffer.from(DOMAIN+canonicalizeRequest(body,{maxBytes:4096}).text,"utf8");
const denied = () => Object.freeze({status:"DENIED",reason:"LOCAL_ATTESTATION_UNVERIFIABLE"});

/**
 * Offline verifier. Expected bindings and public key come from trusted host
 * configuration, not the bundle. This is local journal provenance, not a
 * CERBERUS decision or a TÖEPÄRA truth verdict. Historical revocation and
 * time-of-signing are not established by this protocol.
 */
export function createOmegaAttestationVerifier({issuer,keyId,audience,accountId,publicKey,
  isRevoked=()=>false}={}) {
  const trust=identity({issuer,keyId,audience,accountId});
  const verifierKey=key(publicKey,"public");
  requireValue(typeof isRevoked==="function","ATTESTATION_REVOCATION_CONFIG");
  return Object.freeze({verify(input, expected) {
    try {
      const bundle=data(input), binding=data(expected);
      exact(bundle,["receipt","evidence","attestation"]);
      exact(binding,["taskId","requestDigest","sourceCommit"]);
      requireValue(matches(binding.taskId,ID) && matches(binding.requestDigest,HASH) &&
        matches(binding.sourceCommit,SHA),"ATTESTATION_EXPECTED_BINDINGS");
      exact(bundle.attestation,[...fields,"signature"]);
      const {signature,...body}=bundle.attestation;
      const actual=bindings(bundle.receipt,bundle.evidence);
      const wanted={schema:OMEGA_ATTESTATION_SCHEMA,...trust,...actual};
      requireValue(actual.accountId===trust.accountId &&
        Object.keys(binding).every(k=>binding[k]===actual[k]) &&
        fields.every(k=>body[k]===wanted[k]),"ATTESTATION_SCOPE");
      requireValue(matches(signature,/^[A-Za-z0-9_-]{86}$/),"ATTESTATION_SIGNATURE_ENCODING");
      const sig=Buffer.from(signature,"base64url");
      requireValue(sig.length===64 && sig.toString("base64url")===signature &&
        verify(null,bytes(body),verifierKey,sig),"ATTESTATION_SIGNATURE");
      requireValue(isRevoked(Object.freeze({...body}))===false,"ATTESTATION_REVOKED");
      return Object.freeze({status:"VERIFIED_LOCAL_ATTESTATION",receiptDigest:actual.receiptDigest,
        evidenceDigest:actual.evidenceDigest,externalAuthorityVerified:false});
    } catch { return denied(); }
  }});
}

/**
 * Construct the real existing kernel; do not accept a caller-supplied runtime
 * or arbitrary receipt for signing. Attestation is a separate, opt-in,
 * read-only inspection after durable settlement, never an admission bypass.
 */
export function createOmegaPhase3Runtime({attestation, ...options}={}) {
  let signer=null;
  if (attestation!==undefined) {
    const trust=identity({...attestation,accountId:options.accountId});
    const privateKey=key(attestation.privateKey,"private");
    const isRevoked=attestation.isRevoked??(()=>false);
    requireValue(typeof isRevoked==="function","ATTESTATION_REVOCATION_CONFIG");
    signer={trust,privateKey,isRevoked};
  }
  const runtime=createOmegaPhase2Runtime(options);
  return Object.freeze({...runtime,async attest(task,credential) {
    if (!signer || options.enabled!==true) return denied();
    try {
      const record=await runtime.inspect(task,credential);
      if (record.status!=="VERIFIED_LOCAL_RECORD") return denied();
      const actual=bindings(record.receipt,record.evidence);
      if (actual.accountId!==signer.trust.accountId) return denied();
      const body=Object.freeze({schema:OMEGA_ATTESTATION_SCHEMA,...signer.trust,...actual});
      if (signer.isRevoked(body)!==false) return denied();
      const signature=sign(null,bytes(body),signer.privateKey).toString("base64url");
      return Object.freeze({status:"SIGNED_LOCAL_ATTESTATION",externalAuthorityVerified:false,
        bundle:Object.freeze({receipt:record.receipt,evidence:record.evidence,
          attestation:Object.freeze({...body,signature})})});
    } catch { return denied(); }
  }});
}

export function createOmegaPhase3PostgresRuntime({pool,accountId,lease=null,beforeAppendCommit=null,...options}={}) {
  if (lease!==null && options.enabled===true && !isOmegaAuthorityFor(options.authority,`omega-local:${accountId}`))
    throw new TypeError("OMEGA_LEASED_ACCOUNT_AUTHORITY_MISMATCH");
  return createOmegaPhase3Runtime({...options,accountId,
    store:createPostgresOmegaJournal({pool,journalId:accountId,lease,beforeAppendCommit})});
}


/**
 * Offline semantic verification, separate from the durable runtime and signer.
 * The expected source and task come from an independent trusted reviewer.
 * Reuses the same versioned deterministic capability implementation, so this
 * is reproducibility evidence, NOT an independently implemented math oracle,
 * authorization verification, journal inclusion proof or external truth.
 */
export function createOmegaComputationVerifier({sourceCommit,...trust}={}) {
  requireValue(matches(sourceCommit,SHA),"COMPUTATION_SOURCE_PIN_REQUIRED");
  const attestation=createOmegaAttestationVerifier(trust);
  const reject=reason=>Object.freeze({status:"DENIED",reason,
    externalAuthorityVerified:false,executionAuthorized:false});
  return Object.freeze({verify(input,expectedTask) {
    try {
      // Snapshot both inputs once. No caller-owned data survives verification.
      const bundle=data(input),task=prepareOmegaPhase2Task(data(expectedTask));
      const proof=attestation.verify(bundle,{taskId:task.taskId,
        requestDigest:task.requestDigest,sourceCommit});
      if (proof.status!=="VERIFIED_LOCAL_ATTESTATION")
        return reject("COMPUTATION_ATTESTATION_UNVERIFIED");
      const receipt=bundle.receipt;
      const fields=["taskId","correlationId","causationId","idempotencyKey","principalId",
        "policyVersion","capabilityId","capabilityVersion","inputDigest","requestDigest"];
      if (fields.some(k=>receipt[k]!==task[k]) ||
          receipt.settlement.units!==task.units ||
          task.units>task.resourceLimits.computeUnits ||
          !Number.isSafeInteger(receipt.settlement.committedAt) ||
          receipt.settlement.committedAt<=0 ||
          receipt.settlement.committedAt>=task.deadline)
        return reject("COMPUTATION_TASK_OR_RESOURCE_MISMATCH");
      // Re-execute pure computation only after authenticating its exact scope.
      const computed=executePhase2Capability(task.capabilityId,task.input);
      if (computed.version!==task.capabilityVersion ||
          hash(computed.result)!==receipt.resultDigest)
        return reject("COMPUTATION_RESULT_MISMATCH");
      return Object.freeze({status:"VERIFIED_LOCAL_RECOMPUTATION",sourceCommit,
        taskId:task.taskId,capabilityId:task.capabilityId,capabilityVersion:computed.version,
        requestDigest:task.requestDigest,resultDigest:receipt.resultDigest,
        receiptDigest:proof.receiptDigest,evidenceDigest:proof.evidenceDigest,
        computeUnits:task.units,localSignatureVerified:true,
        deterministicRecomputationVerified:true,independentImplementation:false,
        admissionAuthorityVerified:false,journalInclusionVerified:false,
        externalAuthorityVerified:false,executionAuthorized:false});
    } catch {
      return reject("COMPUTATION_VERIFICATION_FAILED");
    }
  }});
}
