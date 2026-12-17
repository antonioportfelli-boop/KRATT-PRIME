import { digestCanonicalRequest } from '../../../../kratt-core/src/canonical-request.mjs';
import { exact } from '../../../../kratt-core/src/sovereign-cia-trust.mjs';

export class AssuranceError extends TypeError {
  constructor(code){ super(code); this.code=code; }
}
export function requireThat(ok,code){ if(!ok) throw new AssuranceError(code); }
export const hash=value=>digestCanonicalRequest(value,{maxBytes:65536}).digest;
export const version='relativity/v1';
export const kinds='OBSERVED_FACT DERIVED_FACT ASSUMPTION HYPOTHESIS ESTIMATE PREFERENCE INTERPRETATION PREDICTION POLICY_CONSTRAINT UNKNOWN DISPUTED'.split(' ');
export const lenses='ARCHITECTURE SECURITY PERFORMANCE RELIABILITY RESOURCE_EFFICIENCY MAINTAINABILITY COMMERCIAL_VALUE USER_REQUIREMENTS EVIDENCE_QUALITY OPERATIONAL_RISK'.split(' ');
const obj=properties=>({type:'object',additionalProperties:false,required:Object.keys(properties),properties});
const list=(items,maxItems=24,minItems=0)=>({type:'array',items,maxItems,minItems});
const choice=(...values)=>({enum:values});
const integer=(maximum=Number.MAX_SAFE_INTEGER,minimum=0)=>({type:'integer',minimum,maximum});
const id={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$'};
const sha={type:'string',pattern:'^sha256:[a-f0-9]{64}$'};
const flag={type:'boolean'}, time=integer(), score=integer(10000);
const weights=list(score,3,3);
const action=obj({id,scope:choice('omega.sandbox.rate','simulation'),payloadDigest:sha,
  units:integer(1000000,1),memoryMiB:integer(1e8),latencyMs:integer(1e8),provider:id,
  security:score,utilities:weights});
const claim=obj({id,kind:choice(...kinds),subject:id,predicate:id,value:id,
  dependencies:list(id),references:list(id),critical:flag});
const evidence=obj({id,source:id,origin:id,revision:id,claimId:id,assertionDigest:sha,
  stance:choice('SUPPORTS','CONTRADICTS'),artifactDigest:sha,observedAt:time,sourceUpdatedAt:time,
  issuedAt:time,validFrom:time,reviewAfter:time,validUntil:time});
const context=obj({version:id,technical:id,environmental:id,organizational:id,tenant:id,task:id,
  userObjective:id,modelCapability:id,hardwareCapability:id,availableMiB:integer(1e8),
  deadlineMs:integer(1e8),providers:list(id,12),securityLevel:score,temporal:time});
const perspective=obj({id:choice(...lenses),weights,objectives:list(id,3,3),minSecurity:score,
  criteria:id,limitations:id});
const policy=obj({version:id,tenant:id,principal:id,scope:choice('omega.sandbox.rate','simulation'),
  minSecurity:score,maxUnits:integer(1e6,1),minOrigins:integer(16,1),validUntil:time,
  privacy:choice('MINIMIZED'),environment:choice('SANDBOX'),finance:choice(false)});
const fields={schemaVersion:choice(version),traceId:id,tenantId:id,principalId:id,taskId:id,
  candidateAction:action,alternativeActions:list(action,12),evidenceReferences:list(evidence,32),
  factualClaims:list(claim,24,1),assumptions:list(claim),hypotheses:list(claim),unresolvedUnknowns:list(claim),
  context,perspectives:list(perspective,10,1),objectives:list(id,3,3),
  preferenceWeights:choiceOr(weights,choice(null)),modelIdentity:id,algorithmVersion:choice('weighted-v1','minimax-v1'),
  policySnapshot:policy,uncertainty:obj({state:choice('UNKNOWN','BOUNDED','DISPUTED'),reason:id}),
  resourceBudget:obj({units:integer(1e6,1),maxScenarios:integer(64,1),maxMs:integer(5000,1)}),
  createdAt:time,validUntil:time};
function choiceOr(...anyOf){return {anyOf};}
export const envelopeSchema=obj({...fields,inputDigest:sha,decisionId:id});
export const definitions={DecisionEnvelope:envelopeSchema,ClaimEnvelope:claim,EvidenceReference:evidence,
  ContextEnvelope:context,PolicySnapshot:policy,PerspectiveEnvelope:perspective,Action:action,
  UncertaintyDescriptor:fields.uncertainty,PreferenceWeights:weights,Identifier:id,Digest:sha};
export function validate(s,v){
  if(s.enum) return s.enum.includes(v);
  if(s.anyOf) return s.anyOf.some(item=>validate(item,v));
  if(s.type==='object') return exact(v,s.required)&&s.required.every(k=>validate(s.properties[k],v[k]));
  if(s.type==='array') return Array.isArray(v)&&v.length<=s.maxItems&&v.length>=s.minItems&&v.every(x=>validate(s.items,x));
  if(s.type==='integer') return Number.isSafeInteger(v)&&v>=s.minimum&&v<=s.maximum;
  if(s.type==='string') return typeof v==='string'&&new RegExp(s.pattern).test(v);
  return s.type==='boolean'&&typeof v==='boolean';
}
export const claims=d=>[...d.factualClaims,...d.assumptions,...d.hypotheses,...d.unresolvedUnknowns];
export const actions=d=>[d.candidateAction,...d.alternativeActions];
export const unique=xs=>new Set(xs).size===xs.length;
export const positive=w=>validate(weights,w)&&w.some(n=>n>0);
export function seal(input){
  const inputDigest=hash(input);
  const d={...structuredClone(input),inputDigest,decisionId:'rg-'+inputDigest.slice(7)};
  check(d);
  return d;
}
export function check(d){
  hash(d);
  requireThat(validate(envelopeSchema,d),'ENVELOPE');
  const {inputDigest,decisionId,...input}=d;
  requireThat(hash(input)===inputDigest&&decisionId==='rg-'+inputDigest.slice(7),'DIGEST');
  const c=claims(d), e=d.evidenceReferences;
  requireThat([c,e,actions(d),d.perspectives].every(g=>unique(g.map(x=>x.id)))&&unique(d.objectives)
    &&unique(d.context.providers)&&c.length<=48,'DUPLICATE_OR_LIMIT');
  requireThat(d.factualClaims.every(x=>['OBSERVED_FACT','DERIVED_FACT'].includes(x.kind))&&
    d.factualClaims.some(x=>x.critical)&&d.assumptions.every(x=>x.kind==='ASSUMPTION')&&
    d.hypotheses.every(x=>['HYPOTHESIS','ESTIMATE','PREFERENCE','INTERPRETATION','PREDICTION','POLICY_CONSTRAINT'].includes(x.kind))&&
    d.unresolvedUnknowns.every(x=>['UNKNOWN','DISPUTED'].includes(x.kind)),'CLAIM_KIND');
  requireThat(c.every(x=>unique(x.dependencies)&&unique(x.references)&&x.dependencies.every(k=>c.some(y=>y.id===k))
    &&x.references.every(k=>e.some(y=>y.id===k&&y.claimId===x.id)))&&
    e.every(x=>c.some(y=>y.id===x.claimId&&y.references.includes(x.id))&&
    x.sourceUpdatedAt<=x.observedAt&&x.observedAt<=x.issuedAt&&x.issuedAt<=x.validFrom&&
    x.validFrom<=x.reviewAfter&&x.reviewAfter<=x.validUntil&&x.validFrom<x.validUntil),'EVIDENCE_LINK');
  requireThat(d.perspectives.every(p=>positive(p.weights)&&hash(p.objectives)===hash(d.objectives))&&
    (d.preferenceWeights===null||positive(d.preferenceWeights)),'WEIGHTS');
  requireThat(d.createdAt<d.validUntil&&d.context.temporal<=d.createdAt,'TIME');
  return d;
}
export function parseEnvelope(raw){
  requireThat(typeof raw==='string'&&Buffer.byteLength(raw)<=65536,'WIRE_SIZE');
  let d;
  try { d=JSON.parse(raw); } catch { throw new AssuranceError('JSON'); }
  requireThat(digestCanonicalRequest(d).canonical.text===raw,'NONCANONICAL');
  return check(d);
}
function freezeSchema(node){
  if(node&&typeof node==='object'&&!Object.isFrozen(node)){
    Object.values(node).forEach(freezeSchema);
    Object.freeze(node);
  }
}
freezeSchema(definitions);
freezeSchema(lenses);
freezeSchema(kinds);
