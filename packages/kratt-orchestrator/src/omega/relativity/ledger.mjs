import { randomUUID } from 'node:crypto';
import { createPostgresOmegaLeaseManager } from '../../../../kratt-core/src/postgres-omega-lease.mjs';
import { createPostgresOmegaJournal } from '../../../../kratt-core/src/postgres-omega-journal.mjs';
import { digest,signStatement } from '../../../../kratt-core/src/sovereign-cia-trust.mjs';
import { check,hash,requireThat } from './contracts.mjs';
import { analyze } from './scenarios.mjs';
import { challenge } from './probes.mjs';

export const journalFor=tenant=>'rg:'+hash({tenant}).slice(7);
const kind='relativity-receipt-v1';
export async function appendReceipt({writer,guard},c,key,review,phase,payload){
  requireThat(c.role==='goliath-os'&&review.decision.tenantId===c.tenant&&
    ['evaluation','execution'].includes(phase),'WRITER_SCOPE');
  const {decision,report,authority}=review;
  const body={schemaVersion:1,keyId:c.keyId,tenant:c.tenant,sourceSha:c.pins['goliath-os'],
    decisionId:decision.decisionId,issuedAt:decision.createdAt,expiresAt:report.validityConditions.validUntil,
    phase,reportDigest:hash(report),payload,
    ...(phase==='evaluation'?{decision,report,authority}:{})};
  const value=signStatement(kind,body,key);
  const journalId=journalFor(c.tenant);
  const manager=createPostgresOmegaLeaseManager({pool:guard,journalId});
  const grant=await manager.acquire({ownerId:randomUUID(),ttlMs:30000});
  requireThat(grant.status==='ACQUIRED','RECEIPT_BUSY');
  try{
    const store=createPostgresOmegaJournal({pool:writer,journalId,lease:grant.lease});
    return await store.put({idempotencyKey:decision.decisionId+':'+phase,key:kind,value});
  }finally{
    requireThat((await manager.release(grant.lease)).status==='RELEASED','RECEIPT_FENCE_UNCERTAIN');
  }
}
// Historical verification uses a trusted snapshot and the original epoch.
// No authorization credential is retained or returned.
export async function readReceipts(pool,{tenant,trust,sourceSha,expectedHead}){
  const rows=await createPostgresOmegaJournal({pool,journalId:journalFor(tenant)}).readAll();
  if(expectedHead!==undefined)requireThat(rows.at(-1)?.hash===expectedHead,'TRUNCATION');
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
      reports.set(b.decisionId,{report:b.reportDigest,binding:b.payload.binding});
    }else requireThat(b.phase==='execution'&&reports.get(b.decisionId)?.report===b.reportDigest&&
      reports.get(b.decisionId)?.binding===b.payload.binding,'MISSING_EVALUATION');
    return {sequence,entryHash,signature:value.signature,receiptDigest:digest(kind,value),body:b,authority:'NONE'};
  });
}
