import { PrimeStore } from "../../../kratt-core/src/prime-store.mjs";
import { canonicalizeRequest, digestCanonicalRequest } from "../../../kratt-core/src/canonical-request.mjs";
import { createOmegaAttestationVerifier } from "../omega/phase3-attestation.mjs";
import { projectOmegaExecutionEvidence } from "./execution-receipt.mjs";

const KEY="omega-execution-evidence-v1";
const MAX=256;
const copy=v=>JSON.parse(canonicalizeRequest(v,{maxBytes:131072}).text);
const same=(a,b)=>canonicalizeRequest(a,{maxBytes:131072}).text===canonicalizeRequest(b,{maxBytes:131072}).text;
const requireValue=(ok,code)=>{if(!ok)throw Error(code);};
const rowId=expected=>"omega-evidence:"+digestCanonicalRequest({taskId:expected.taskId}).digest.slice(7);

/** Dedicated, single-account archive. Host supplies trusted public key and
 * accepted source commits. No signing keys or credentials are persisted. */
export function createOmegaExecutionArchive({path,trust,sourceCommits}={}) {
  requireValue(Array.isArray(sourceCommits)&&sourceCommits.length>0&&sourceCommits.length<=64&&
    sourceCommits.every(s=>typeof s==="string"&&/^[a-f0-9]{40}$/.test(s)),"ARCHIVE_SOURCE_PINS");
  const pins=new Set(sourceCommits);
  const verifier=createOmegaAttestationVerifier(trust);
  const store=new PrimeStore({path});
  let tail=Promise.resolve(),poisoned=false;
  function validate(bundle,expected) {
    requireValue(pins.has(expected?.sourceCommit),"ARCHIVE_SOURCE_DENIED");
    requireValue(verifier.verify(bundle,expected).status==="VERIFIED_LOCAL_ATTESTATION","ARCHIVE_SIGNATURE");
    const reference=projectOmegaExecutionEvidence({status:"VERIFIED_LOCAL_RECORD",
      receipt:bundle.receipt,evidence:bundle.evidence});
    requireValue(reference!==null,"ARCHIVE_RECEIPT");
    return {expected,bundle,reference};
  }
  async function load() {
    const rows=await store.readAll();
    requireValue(rows.length<=MAX,"ARCHIVE_CAPACITY");
    const result=new Map();
    for(const row of rows) {
      const value=copy(row.value);
      requireValue(row.key===KEY&&row.id===rowId(value.expected)&&!result.has(row.id),"ARCHIVE_ROW");
      requireValue(same(value,validate(value.bundle,value.expected)),"ARCHIVE_BINDINGS");
      result.set(row.id,value);
    }
    return result;
  }
  function serial(fn) {
    const next=tail.then(async()=>{
      if(poisoned)return {status:"BLOCKED",reason:"ARCHIVE_REOPEN_REQUIRED"};
      try{return await fn();}
      catch{poisoned=true;return {status:"BLOCKED",reason:"ARCHIVE_VERIFICATION_OR_WRITE_UNCERTAIN"};}
    });
    tail=next.catch(()=>{});return next;
  }
  function append(bundle,expected) {
    let value;
    try{value=validate(copy(bundle),copy(expected));}
    catch{return Promise.resolve({status:"DENIED",reason:"ARCHIVE_UNVERIFIED_INPUT"});}
    return serial(async()=>{
      const before=await load(),id=rowId(value.expected),prior=before.get(id);
      if(prior) {
        if(!same(prior,value))return {status:"DENIED",reason:"ARCHIVE_TASK_CONFLICT"};
        return {status:"REPLAYED",reference:prior.reference};
      }
      if(before.size>=MAX)return {status:"BLOCKED",reason:"ARCHIVE_CAPACITY"};
      const out=await store.put({key:KEY,idempotencyKey:id,value});
      requireValue(out.ok===true&&out.duplicate===false,"ARCHIVE_WRITE");
      const after=await load();
      requireValue(after.has(id)&&same(after.get(id),value),"ARCHIVE_READBACK");
      return {status:"ARCHIVED",reference:value.reference};
    });
  }
  function read(expected) {
    let input;
    try{input=copy(expected);requireValue(Object.keys(input).length===3&&
      typeof input.taskId==="string"&&typeof input.requestDigest==="string"&&pins.has(input.sourceCommit),"ARCHIVE_BINDING");}
    catch{return Promise.resolve({status:"DENIED",reason:"ARCHIVE_UNVERIFIED_INPUT"});}
    return serial(async()=>{
      const value=(await load()).get(rowId(input));
      if(!value||!same(value.expected,input))return {status:"DENIED",reason:"ARCHIVE_RECORD_NOT_AVAILABLE"};
      return {status:"VERIFIED_ARCHIVED_RECORD",...copy(value)};
    });
  }
  return Object.freeze({append,read});
}
