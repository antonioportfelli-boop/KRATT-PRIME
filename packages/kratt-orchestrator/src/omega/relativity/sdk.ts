/** Public types for the v1 JS runtime. Times are integer Unix milliseconds. */
export type WeightVector = readonly [number, number, number];
export type EvidenceState = 'SUPPORTED'|'PARTIALLY_SUPPORTED'|'INSUFFICIENT'|'EXPIRED'|'CONTRADICTED'|'UNVERIFIED';
export type ClaimKind = 'OBSERVED_FACT'|'DERIVED_FACT'|'ASSUMPTION'|'HYPOTHESIS'|'ESTIMATE'|'PREFERENCE'|
  'INTERPRETATION'|'PREDICTION'|'POLICY_CONSTRAINT'|'UNKNOWN'|'DISPUTED';
export interface ClaimEnvelope {
  id:string; kind:ClaimKind; subject:string; predicate:string; value:string;
  dependencies:string[]; references:string[]; critical:boolean;
}
export type AssumptionEnvelope=ClaimEnvelope & {kind:'ASSUMPTION'};
export interface EvidenceReference {
  id:string; source:string; origin:string; revision:string; claimId:string;
  assertionDigest:string; artifactDigest:string; stance:'SUPPORTS'|'CONTRADICTS';
  observedAt:number; sourceUpdatedAt:number; issuedAt:number; validFrom:number; reviewAfter:number; validUntil:number;
}
export interface ContextEnvelope {
  version:string; technical:string; environmental:string; organizational:string; tenant:string; task:string;
  userObjective:string; modelCapability:string; hardwareCapability:string; availableMiB:number;
  deadlineMs:number; providers:string[]; securityLevel:number; temporal:number;
}
export interface PerspectiveEnvelope {
  id:string; objectives:string[]; weights:WeightVector; minSecurity:number; criteria:string; limitations:string;
}
export interface Action {
  id:string; scope:'simulation'|'omega.sandbox.rate'; payloadDigest:string; units:number;
  memoryMiB:number; latencyMs:number; provider:string; security:number; utilities:WeightVector;
}
export interface PolicySnapshot {
  version:string; tenant:string; principal:string; scope:Action['scope']; minSecurity:number;
  maxUnits:number; minOrigins:number; validUntil:number; privacy:'MINIMIZED'; environment:'SANDBOX'; finance:false;
}
export interface DecisionEnvelope {
  schemaVersion:'relativity/v1'; decisionId:string; traceId:string; tenantId:string; principalId:string; taskId:string;
  candidateAction:Action; alternativeActions:Action[]; evidenceReferences:EvidenceReference[];
  factualClaims:ClaimEnvelope[]; assumptions:AssumptionEnvelope[]; hypotheses:ClaimEnvelope[]; unresolvedUnknowns:ClaimEnvelope[];
  context:ContextEnvelope; perspectives:PerspectiveEnvelope[]; objectives:string[]; preferenceWeights:WeightVector|null;
  modelIdentity:string; algorithmVersion:'weighted-v1'|'minimax-v1'; inputDigest:string; policySnapshot:PolicySnapshot;
  uncertainty:{state:'UNKNOWN'|'BOUNDED'|'DISPUTED'; reason:string};
  resourceBudget:{units:number; maxScenarios:number; maxMs:number}; createdAt:number; validUntil:number;
}
export interface AnalysisHost { principal:string; tenant:string; policyDigest:string; pins:string[] }
export interface RelativityReport {
  schemaVersion:'relativity/v1'; decisionId:string; baselineDecision:string|null;
  evaluationStatus:'ABSTAIN'|'CANDIDATE'|'INSUFFICIENT_COVERAGE'; admission:'NONE'; createdAt:number;
  stability:number|null; contextSensitivity:number|null; preferenceSensitivity:number|null;
  modelSensitivity:number|null; perspectiveSensitivity:number|null; temporalSensitivity:number|null;
  assumptionSensitivity:number|null; scenarioReceiptReferences:string[];
  scenarioCoverage:{planned:number; evaluated:number; fraction:number|null}|null;
  invariantViolations:{id:string;reasons:string[]}[]; evidenceReferences:string[];
  verification:{verified:boolean;rows:{id:string;state:EvidenceState}[]};
  evaluatedAlternatives:{id:string;score:number}[]; limitations:string[];
  unresolvedContradictions:unknown[]; evidenceGaps:unknown[]; biasFindings:unknown[]|null;
  validityConditions:Record<string,unknown>; invalidationConditions:string[];
}
export interface AnalysisSDK {
  parseEnvelope(raw:string):DecisionEnvelope;
  seal(input:Omit<DecisionEnvelope,'inputDigest'|'decisionId'>):DecisionEnvelope;
  analyze(d:DecisionEnvelope,host:AnalysisHost,opts:{now:number;signal?:AbortSignal}):RelativityReport;
}
export function analyzeCanonical(sdk:AnalysisSDK,raw:string,host:AnalysisHost,now:number):RelativityReport {
  return sdk.analyze(sdk.parseEnvelope(raw),host,{now});
}
