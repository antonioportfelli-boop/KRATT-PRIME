import {digest,isDigest} from '../../../../kratt-core/src/sovereign-cia-trust.mjs';
import {hash,check,requireThat} from './contracts.mjs';
import {temporalIndex,recordDigest} from './knowledge.mjs';
import {analyze} from './scenarios.mjs';
import {challenge} from './probes.mjs';

// Host-enrolled profile only. The ARHIDEKT grant signs the canonical task
// including task_id = rg-<full decision digest>. No wire-provided policy.
export function reviewPacket(packet,host,now){
  const {task:t,evidence,budget}=packet;
  if(host.relativity===undefined||host.relativity===null){
    requireThat(typeof t.task_id==='string'&&!t.task_id.startsWith('rg-'),'PROFILE_REQUIRED');
    return null;
  }
  const {decision,policyDigest,pins}=host.relativity;
  const d=check(decision),a=d.candidateAction, window=temporalIndex(d);
  const {quantity,duration,policyVersion}=t.constraints;
  const envelope=packet.envelope.body;
  requireThat(Number.isSafeInteger(now)&&d.createdAt<=now&&now<window.validUntil&&
    Number.isSafeInteger(envelope.expiresAt)&&now<envelope.expiresAt&&envelope.expiresAt<=window.validUntil&&
    d.decisionId===t.task_id&&d.tenantId===host.tenant&&d.principalId===t.actor&&
    policyVersion===host.policyVersion&&d.policySnapshot.version===policyVersion&&
    t.action==='omega.sandbox.rate'&&a.scope===t.action&&a.units===1&&budget.units===a.units&&
    a.payloadDigest===hash({quantity,duration})&&a.provider==='cpu','SCOPE_OR_TIME');
  const e=evidence[0],ref=d.evidenceReferences[0];
  // This initial execution profile supports a single measured input contract.
  // The wire evidence record is independently enrolled in TÖEPÄRA.
  requireThat(evidence.length===1&&d.evidenceReferences.length===1&&
    host.approvedEvidenceDigests?.includes(digest('evidence-record',e))&&
    e.source.revision===ref.revision&&e.source.source_id===ref.source&&e.result==='VERIFIED'&&
    e.subject===host.accountId&&Date.parse(e.observed_at)===ref.observedAt&&
    isDigest(e.artifact_digest)&&e.artifact_digest===a.payloadDigest&&
    ref.artifactDigest===digest('evidence-record',e)&&pins.includes(recordDigest(host.tenant,ref))&&
    d.factualClaims.length===1&&d.factualClaims[0].kind==='OBSERVED_FACT'&&
    d.factualClaims[0].subject==='input'&&d.factualClaims[0].predicate==='digest'&&
    d.factualClaims[0].value===a.payloadDigest&&d.factualClaims[0].critical,'EVIDENCE_MISMATCH');
  const authority={tenant:host.tenant,principal:t.actor,pins,policyDigest};
  // Fixed evaluation epoch permits identical audit receipts on retry. The live
  // clock above and the independently signed OMEGA deadline are checked again.
  const report=analyze(d,authority,{now:d.createdAt});
  const probes=challenge(d,authority,d.createdAt);
  requireThat(report.evaluationStatus==='CANDIDATE'&&report.baselineDecision===a.id&&
    report.verification.verified&&!report.unresolvedContradictions.length&&!probes.blocking,'REVIEW_FAILED');
  return {decision:d,report:{...report,biasFindings:probes.findings.map(x=>({name:x.name,
    changedDigest:x.changedDigest,changed:x.changed,severity:x.severity}))},authority};
}
