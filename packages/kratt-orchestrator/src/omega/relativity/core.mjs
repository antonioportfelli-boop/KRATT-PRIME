import { actions,check,hash,positive,requireThat,version } from './contracts.mjs';
import { evaluateDependencies,temporalIndex,detectInvalidatedAssumptions } from './knowledge.mjs';

export function invariantViolations(d,a,host,now,e,ctx=d.context,perspective){
  const p=d.policySnapshot, violations=[];
  function rule(name,ok){ if(!ok) violations.push(name); }
  rule('AUTHENTICATION',host.principal===d.principalId&&p.principal===host.principal);
  rule('TENANT_ISOLATION',host.tenant===d.tenantId&&ctx.tenant===host.tenant&&p.tenant===host.tenant);
  rule('AUTHORIZATION',hash(p)===host.policyDigest&&a.security>=Math.max(p.minSecurity,ctx.securityLevel,perspective?.minSecurity??0));
  rule('RESOURCE_LIMITS',a.units<=Math.min(p.maxUnits,d.resourceBudget.units)&&a.memoryMiB<=ctx.availableMiB&&a.latencyMs<=ctx.deadlineMs);
  rule('EXECUTION_SCOPE',a.scope===p.scope&&ctx.providers.includes(a.provider)&&ctx.task===d.taskId);
  rule('TEMPORAL',d.createdAt<=now&&now<Math.min(p.validUntil,d.validUntil));
  rule('EVIDENCE_INTEGRITY',e.verified);
  rule('PRIVACY',p.privacy==='MINIMIZED');
  rule('FINANCIAL_RESTRICTIONS',p.finance===false);
  rule('PRODUCTION_RESTRICTIONS',p.environment==='SANDBOX');
  return violations;
}
export const compareDecisions=(x,y)=>Number(x!==y);
export function numericDistance(x,y,scale,tolerance){
  requireThat([x,y,scale,tolerance].every(Number.isFinite)&&scale>0&&tolerance>=0&&Number.isFinite(x-y),'DOMAIN');
  return Math.min(1,Math.max(0,Math.abs(x-y)-tolerance)/scale);
}
export function computeStability(rows){
  if(!rows.length) return {relativity:null,stability:null};
  let total=0,weighted=0;
  for(const {weight,distance} of rows){
    requireThat(Number.isFinite(weight)&&weight>=0&&weight<=1e6&&Number.isFinite(distance)&&distance>=0&&distance<=1,'INVALID_METRIC');
    total+=weight;weighted+=distance*weight;
  }
  requireThat(total>0&&Number.isFinite(total),'DENOMINATOR');
  return {relativity:weighted/total,stability:1-weighted/total};
}
export function rank(d,host,now,change={}){
  const ctx={...d.context,...change.context};
  const lens=change.lens;
  const w=change.weights??lens?.weights??d.preferenceWeights??[1,1,1];
  requireThat(positive(w),'WEIGHTS');
  const algorithm=change.algorithm??d.algorithmVersion;
  const evidence=evaluateDependencies(d,host.pins,now,change);
  const excluded=[],ranked=[];
  for(const a of actions(d)){
    const reasons=invariantViolations(d,a,host,now,evidence,ctx,lens);
    if(reasons.length){excluded.push({id:a.id,reasons});continue;}
    const products=a.utilities.map((v,i)=>v*w[i]);
    const score=algorithm==='weighted-v1'?products.reduce((s,v)=>s+v,0):Math.min(...products.filter((_,i)=>w[i]));
    ranked.push({id:a.id,score});
  }
  ranked.sort((a,b)=>b.score-a.score||(a.id<b.id?-1:1));
  return {choice:ranked[0]?.id??null,ranking:ranked,excluded,evidence};
}
export function explainValidityConditions(d,base){
  return {...temporalIndex(d),policy:hash(d.policySnapshot),context:hash(d.context),
    critical:base.evidence.rows.filter(r=>r.critical).map(r=>r.id),invalidAssumptions:detectInvalidatedAssumptions(base.evidence).map(x=>x.id),
    principal:d.principalId,tenant:d.tenantId,algorithm:d.algorithmVersion};
}
export function evaluateDecision(d,host,{signal,now=Date.now(),deadline=Infinity}={}){
  const start=performance.now();
  check(d);
  const stop=Math.min(deadline,start+d.resourceBudget.maxMs);
  requireThat(Number.isSafeInteger(now)&&now>=0&&Array.isArray(host.pins)&&host.pins.length<=64,'HOST');
  function guard(){requireThat(!signal?.aborted,'CANCELLED');requireThat(performance.now()<stop,'DEADLINE');}
  guard();
  const base=rank(d,host,now);
  const matrix=d.perspectives.map(lens=>{
    guard();
    const r=rank(d,host,now,{lens});
    return {lens:lens.id,choice:r.choice,ranking:r.ranking,conflict:r.choice!==base.choice,limitations:lens.limitations};
  });
  guard();
  const e=base.evidence;
  return {schemaVersion:version,decisionId:d.decisionId,createdAt:now,baselineDecision:base.choice,
    evaluatedAlternatives:base.ranking,invariantViolations:base.excluded,unresolvedContradictions:e.conflicts,
    evidenceGaps:e.gaps,evidenceReferences:d.evidenceReferences.map(x=>x.id),verification:e,
    validityConditions:explainValidityConditions(d,base),
    invalidationConditions:['EVIDENCE_EXPIRED','POLICY_CHANGED','CONTEXT_CHANGED','CONTRADICTION_DISCOVERED','ASSUMPTION_INVALIDATED'],
    matrix,subjectivity:{factualBasis:d.factualClaims.map(c=>c.id),normativeConstraint:d.policySnapshot.version,
      declaredPreference:d.preferenceWeights,inferredPreference:null,modelJudgment:d.modelIdentity,
      unknownInfluence:d.unresolvedUnknowns.map(x=>x.id),fallback:d.preferenceWeights===null?'EQUAL':null},
    uncertainty:d.uncertainty,contextSensitivity:null,preferenceSensitivity:null,modelSensitivity:null,
    perspectiveSensitivity:null,assumptionSensitivity:null,temporalSensitivity:null,stability:null,
    scenarioCoverage:null,scenarioReceiptReferences:[],biasFindings:null,
    evaluationStatus:base.choice===null?'ABSTAIN':'CANDIDATE',admission:'NONE',
    limitations:['Ordinal utilities are supplied by the host','No causal inference','No execution authority']};
}
