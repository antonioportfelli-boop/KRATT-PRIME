import { createPostgresOmegaJournal } from '../../../../kratt-core/src/postgres-omega-journal.mjs';
import { digest,signStatement } from '../../../../kratt-core/src/sovereign-cia-trust.mjs';
import { check,hash,requireThat } from './contracts.mjs';
import { analyze } from './scenarios.mjs';
import { challenge } from './probes.mjs';

export const journalFor=tenant=>'rg:'+hash({tenant}).slice(7);
const kind='relativity-receipt-v1';
export async function appendReceipt(pool,c,key,review,phase,payload){
  requireThat(c.role==='goliath-os'&&review.decision.tenantId===c.tenant&&
    ['evaluation','execution'].includes(phase),'WRITER_SCOPE');
  const {decision,report,authority}=review;
  const body={schemaVersion:1,keyId:c.keyId,tenant:c.tenant,sourceSha:c.pins['goliath-os'],
    decisionId:decision.decisionId,issuedAt:decision.createdAt,expiresAt:report.validityConditions.validUntil,
    phase,reportDigest:hash(report),payload,
    ...(phase==='evaluation'?{decision,report,authority}:{})};
  const value=signStatement(kind,body,key);
  const store=createPostgresOmegaJournal({pool,journalId:journalFor(c.tenant)});
  return store.put({idempotencyKey:decision.decisionId+':'+phase,key:kind,value});
}
// Historical verification uses a trusted snapshot and the original epoch.
// No authorization credential is retained or returned.
export async function readReceipts(pool,{tenant,trust,sourceSha,expectedHead}){
  const rows=await createPostgresOmegaJournal({pool,journalId:journalFor(tenant)}).readAll();
  if(expectedHead)requireThat(rows.at(-1)?.hash===expectedHead,'TRUNCATION');
  const reports=new Map();
  return rows.map(({key,id,value,sequence,hash:entryHash})=>{
    const b=value.body;
    requireThat(key===kind&&b.schemaVersion===1&&b.tenant===tenant&&b.sourceSha===sourceSha&&
      id===b.decisionId+':'+b.phase&&trust.verify(kind,value,{component:'goliath-os',tenant,sourceSha,now:b.issuedAt}),'PROVENANCE');
    if(b.phase==='evaluation'){
      const d=check(b.decision);
      const {biasFindings,...report}=b.report;
      const probes=challenge(d,b.authority,b.issuedAt);
      requireThat(d.decisionId===b.decisionId&&d.tenantId===tenant&&hash(b.report)===b.reportDigest&&
        hash(analyze(d,b.authority,{now:b.issuedAt}))===hash({...report,biasFindings:null})&&!probes.blocking&&
        hash(biasFindings)===hash(probes.findings.map(({name,changedDigest,changed,severity})=>({name,changedDigest,changed,severity}))),
        'REPLAY_MISMATCH');
      reports.set(b.decisionId,b.reportDigest);
    }else requireThat(b.phase==='execution'&&reports.get(b.decisionId)===b.reportDigest,'MISSING_EVALUATION');
    return {sequence,entryHash,receiptDigest:digest(kind,value),body:b,authority:'NONE'};
  });
}
