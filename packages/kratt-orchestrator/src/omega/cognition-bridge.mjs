import { canonicalizeRequest,digestCanonicalRequest } from "../../../kratt-core/src/canonical-request.mjs";
import { prepareOmegaPhase2Task } from "../omega/phase2-runtime.mjs";
import { omegaCapabilities } from "../omega/phase2-capabilities.mjs";
import { createOmegaAttestationVerifier } from "../omega/phase3-attestation.mjs";

const MAX=65536;
const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const SHA=/^[a-f0-9]{40}$/;
const digest=v=>digestCanonicalRequest(v,{maxBytes:MAX}).digest;
const snapshot=v=>JSON.parse(canonicalizeRequest(v,{maxBytes:MAX}).text);
const exact=(v,keys)=>{if(!v||typeof v!=="object"||Array.isArray(v)||
  Object.keys(v).length!==keys.length||!keys.every(k=>Object.hasOwn(v,k)))throw Error("COGNITION_SHAPE");return v;};
const match=(v,re)=>typeof v==="string"&&re.exec(v)?.[0]===v;
const freeze=v=>{if(v&&typeof v==="object"){for(const x of Object.values(v))freeze(x);Object.freeze(v);}return v;};
const integer=(v,min,max)=>{if(!Number.isSafeInteger(v)||v<min||v>max)throw Error("COGNITION_LIMIT");return v;};
const reject=()=>Object.freeze({status:"DENIED",canAuthorize:false});
const schema="3xt-omega-cognition-plan/v1";
const byId=(a,b)=>a.candidateId<b.candidateId?-1:a.candidateId>b.candidateId?1:0;

/**
 * Read-only proposal and evidence bridge. Candidate priority is a supplied
 * preference, NOT inferred intelligence or a verified score. No dispatch,
 * credentials, external calls, reservations, policy decisions or money.
 * Canonical task preparation is delegated to the actual OMEGA kernel.
 * Trust pins and evidence public key are host configuration.
 */
export function createOmegaCognitionBridge({sourceCommit,principalId,policyVersion,
  allowedCapabilities,maxComputeUnits,trust}={}) {
  if(!match(sourceCommit,SHA)||!match(principalId,ID)||!match(policyVersion,ID))
    throw Error("COGNITION_HOST_CONFIG");
  integer(maxComputeUnits,1,100000);
  const ids=snapshot(allowedCapabilities);
  const known=new Set(omegaCapabilities.map(m=>m.capabilityId));
  if(!Array.isArray(ids)||ids.length<1||ids.length>known.size||
    ids.some(id=>!known.has(id))||new Set(ids).size!==ids.length)throw Error("COGNITION_HOST_SCOPE");
  const scope=new Set(ids);
  const verifier=createOmegaAttestationVerifier(trust);
  const scopeDigest=digest({sourceCommit,principalId,policyVersion,maxComputeUnits,allowedCapabilities:[...scope].sort()});
  function compile(input){
    const {candidates}=exact(snapshot(input),["candidates"]);
    if(!Array.isArray(candidates)||candidates.length<1||candidates.length>16)throw Error("COGNITION_CANDIDATES");
    const seen=new Set(),requests=new Set(),taskIds=new Set(),idempotencyKeys=new Set();
    const entries=candidates.map(candidate=>{
      const {candidateId,priority,task}=exact(candidate,["candidateId","priority","task"]);
      if(!match(candidateId,ID)||seen.has(candidateId))throw Error("COGNITION_DUPLICATE");
      seen.add(candidateId);integer(priority,0,1000);
      const prepared=prepareOmegaPhase2Task(task);
      if(prepared.principalId!==principalId||prepared.policyVersion!==policyVersion||
        !scope.has(prepared.capabilityId)||prepared.requiredCapabilities.some(id=>!scope.has(id)))
        throw Error("COGNITION_SCOPE");
      if(requests.has(prepared.requestDigest)||taskIds.has(prepared.taskId)||idempotencyKeys.has(prepared.idempotencyKey))
        throw Error("COGNITION_DUPLICATE_TASK");
      requests.add(prepared.requestDigest);taskIds.add(prepared.taskId);idempotencyKeys.add(prepared.idempotencyKey);
      if(prepared.units>task.resourceLimits.computeUnits||task.resourceLimits.computeUnits>maxComputeUnits)
        throw Error("COGNITION_BUDGET");
      return {candidateId,priority,task,requestDigest:prepared.requestDigest,requiredUnits:prepared.units,
        capabilityVersion:prepared.capabilityVersion,requiredCapabilities:prepared.requiredCapabilities};
    }).sort(byId);
    // Alternative proposals, not a batch: exactly one recommendation.
    const [selected]=[...entries].sort((a,b)=>b.priority-a.priority||a.requiredUnits-b.requiredUnits||byId(a,b));
    const body={schema,sourceCommit,scopeDigest,candidates:entries,selectedCandidateId:selected.candidateId,
      selectionRule:"EXPLICIT_PRIORITY_THEN_REQUIRED_UNITS_THEN_ID",canAuthorize:false};
    return freeze({...body,planDigest:digest(body)});
  }
  function validatePlan(plan){
    const p=exact(snapshot(plan),["schema","sourceCommit","scopeDigest","candidates","selectedCandidateId",
      "selectionRule","canAuthorize","planDigest"]);
    const actual=compile({candidates:p.candidates.map(({candidateId,priority,task})=>({candidateId,priority,task}))});
    if(digest(p)!==digest(actual))throw Error("COGNITION_PLAN_MISMATCH");
    return actual;
  }
  return Object.freeze({
    propose(input){try{return Object.freeze({status:"PROPOSED_NOT_AUTHORIZED",plan:compile(input),canAuthorize:false});}
      catch{return reject();}},
    inspect(plan){try{const p=validatePlan(plan);return Object.freeze({status:"VERIFIED_LOCAL_PROPOSAL",
      planDigest:p.planDigest,selectedCandidateId:p.selectedCandidateId,canAuthorize:false});}catch{return reject();}},
    observe(plan,bundle){
      try{
        const p=validatePlan(plan);
        const selected=p.candidates.find(x=>x.candidateId===p.selectedCandidateId);
        const expected={taskId:selected.task.taskId,requestDigest:selected.requestDigest,sourceCommit};
        const verified=verifier.verify(bundle,expected);
        if(verified.status!=="VERIFIED_LOCAL_ATTESTATION")return reject();
        const body={schema:"3xt-omega-cognition-observation/v1",planDigest:p.planDigest,
          candidateId:selected.candidateId,requestDigest:selected.requestDigest,
          receiptDigest:verified.receiptDigest,evidenceDigest:verified.evidenceDigest,
          level:"VERIFIED_LOCAL_ATTESTATION",canAuthorize:false,externalAuthorityVerified:false};
        return freeze({status:"OBSERVED",...body,observationDigest:digest(body)});
      }catch{return reject();}
    }
  });
}
