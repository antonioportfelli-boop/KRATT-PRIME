import {createHash} from "node:crypto";
import {types} from "node:util";

export const VERSION = "nexus.operation/v1";
const ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,191}$/;
export const REVISION = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const SHA256 = /^[a-f0-9]{64}$/;
const DENIED_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const FIELDS = Object.freeze(["operation_id","tenant_id","actor_id","provider_id","target_resource_id","capability",
  "contract_version","correlation_id","causation_id","idempotency_key","payload_digest","policy_digest",
  "authorization_reference","source_revision","issued_at","expires_at"]);
const IDENTITIES = FIELDS.filter(key=>!["contract_version","payload_digest","policy_digest","source_revision","issued_at","expires_at","causation_id"].includes(key));

function ownRecord(value) {
  if (value === null || typeof value !== "object" || types.isProxy(value) || Array.isArray(value) ||
      ![null,Object.prototype].includes(Object.getPrototypeOf(value))) throw new TypeError("NEXUS_RECORD_INVALID");
  const keys = Reflect.ownKeys(value);
  if (keys.length>64 || keys.some(k=>typeof k!=="string" || k.length>192 || DENIED_KEYS.has(k))) {
    throw new TypeError("NEXUS_KEYS_INVALID");
  }
  return keys.sort().map(key=>{
    const d=Object.getOwnPropertyDescriptor(value,key);
    if (!d?.enumerable || !("value" in d)) throw new TypeError("NEXUS_FIELD_INVALID");
    return [key,d.value];
  });
}

/** Bounded, deterministic JSON. No user serialization hooks or getters run. */
export function canonicalJson(value) {
  let nodes=0, bytes=0;
  const seen=new Set();
  function normalize(input,depth) {
    if (++nodes>1024 || depth>12) throw new RangeError("NEXUS_SIZE_LIMIT");
    if (input===null || typeof input==="boolean") return input;
    if (typeof input==="string") {
      bytes+=Buffer.byteLength(input);
      if (bytes>24_576) throw new RangeError("NEXUS_SIZE_LIMIT");
      return input;
    }
    if (typeof input==="number" && Number.isSafeInteger(input) && !Object.is(input,-0)) return input;
    if (typeof input!=="object" || types.isProxy(input) || seen.has(input)) throw new TypeError("NEXUS_VALUE_INVALID");
    seen.add(input);
    let output;
    if (Array.isArray(input)) {
      if (input.length>128 || Reflect.ownKeys(input).length!==input.length+1) throw new TypeError("NEXUS_ARRAY_INVALID");
      output=Array.from({length:input.length},(_,i)=>{
        const d=Object.getOwnPropertyDescriptor(input,String(i));
        if (!d?.enumerable || !("value" in d)) throw new TypeError("NEXUS_ARRAY_INVALID");
        return normalize(d.value,depth+1);
      });
    } else {
      output=Object.create(null);
      for (const [k,v] of ownRecord(input)) output[k]=normalize(v,depth+1);
    }
    seen.delete(input);
    return output;
  }
  const json=JSON.stringify(normalize(value,0));
  if (Buffer.byteLength(json)>32_768) throw new RangeError("NEXUS_SIZE_LIMIT");
  return json;
}

export const digest = value => createHash("sha256").update(canonicalJson(value)).digest("hex");

export function validateOperation(value, payload, now=Date.now()) {
  const values=ownRecord(value);
  const op=Object.fromEntries(values);
  if (values.length!==FIELDS.length || !FIELDS.every(k=>Object.hasOwn(op,k))) throw new TypeError("NEXUS_OPERATION_SHAPE");
  if (op.contract_version!==VERSION) throw new TypeError("NEXUS_VERSION_UNSUPPORTED");
  if (!IDENTITIES.every(k=>typeof op[k]==="string" && ID.test(op[k])) ||
      !(op.causation_id===null || typeof op.causation_id==="string" && ID.test(op.causation_id))) {
    throw new TypeError("NEXUS_IDENTITY_INVALID");
  }
  if (![op.payload_digest,op.policy_digest].every(x=>typeof x==="string" && SHA256.test(x)) ||
      typeof op.source_revision!=="string" || !REVISION.test(op.source_revision)) throw new TypeError("NEXUS_DIGEST_INVALID");
  if (![now,op.issued_at,op.expires_at].every(Number.isSafeInteger) ||
      op.issued_at<0 || op.issued_at>now || op.expires_at<=now || op.expires_at-op.issued_at>300_000) {
    throw new TypeError("NEXUS_OPERATION_EXPIRED");
  }
  if (digest(payload)!==op.payload_digest) throw new TypeError("NEXUS_PAYLOAD_MISMATCH");
  return Object.freeze({operation:Object.freeze(op),operationDigest:digest(op)});
}
