import { X509Certificate } from 'node:crypto';
import { types } from 'node:util';
import { digest, signStatement, isDigest } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { createPostgresNonceLedger, NONCE_KIND } from '../../../kratt-core/src/sovereign-nonce-ledger.mjs';
import { verifyNativeObservation } from '../../../kratt-core/src/w03-host.mjs';
import { enrollNative } from './w03-enrollment.mjs';

// An async decision is not authorization until its resolved value is true.
export async function authorizeIntakeVerdict(decide){
 try{
  const verdict=decide();
  return verdict===true||(types.isPromise(verdict)&&(await verdict)===true);
 }catch{return false;}
}

// The route decision applies only to the independently verified receipt it
// saw. The second verification does not replace OMEGA's transaction fence.
export async function authorizeIntakeRoute(readConfirmed,route){
 try{
  const verified=await readConfirmed();
  if(!verified)return false;
  const {body,recordDigest}=verified;
  if(!isDigest(recordDigest))return false;
  if(!await authorizeIntakeVerdict(()=>route(structuredClone(body),Date.now())))return false;
  const current=await readConfirmed();
  return !!current&&current.recordDigest===recordDigest;
 }catch{return false;}
}

export function createNativeIntake({c,trust,key,pool,adapters}){
 const {native:n,tenant}=c;
 const ctx=enrollNative(c,trust);
 const me=n.pins['goliath-os'],sender=n.pins['kratt-prime'];
 const b=n.nonce.body;
 if(ctx.correlationId!==c.nativeCorrelation||me.workloadId!==c.tls.workloadId||
  me.leafFingerprint!==new X509Certificate(c.tls.cert).fingerprint256||
  !c.peers.some(p=>p.role==='kratt-prime'&&p.fingerprint===sender.leafFingerprint&&p.workloadId===sender.workloadId)||
  ['review','route','reconcile','schedule'].some(k=>typeof adapters[k]!=='function'))throw Error('W03_INTAKE_CONFIG');
 const ledger=createPostgresNonceLedger({pool,tenant,trust,rootSourceSha:c.pins.ARHIDEKT});
 const deny=()=>({status:'DENIED',admission:'DENY'});
 async function accept(input){
  try{
   const now=Date.now();
   const {event,proof}=verifyNativeObservation(input,{...enrollNative(c,trust,now),now});
   const review=adapters.review(event,ctx.metadata,now);
   if(review.status!=='STRUCTURALLY_ACCEPTED'||review.authority!=='NONE'||review.dispatchAllowed!==false||
     review.correlationId!==b.requestId||review.eventId!==b.nonceId||review.audit.outcome!=='SUCCESS')return deny();
   const receipt=signStatement('w03-intake',{version:'w03-intake/v1',keyId:c.keyId,issuedAt:now,
    expiresAt:Math.min(proof.expiresAt,b.expiresAt,...Object.values(n.approvals).map(x=>x.body.expiresAt)),
    authority:'NONE',tenant,challenge:b.challenge,grantDigest:n.grantDigest,correlationId:b.requestId,
    eventDigest:proof.observationDigest,manifestDigest:b.manifestDigest,
    hostDigest:input.hostPacket.proof.body.payloadDigest,auditDigest:digest('w03-audit',review.audit),
    capability:review.metrics.logicalCpus>0?'CPU_DETECTED':'UNKNOWN'},key);
   const result=await ledger.consumeObservation(n.nonce,receipt,receipt.body.expiresAt);
   if(result.status!=='CONSUMED')return result.reason==='REPLAY_OR_STALE'?{...deny(),reason:'NONCE_SPENT_OR_STALE'}:deny();
   return {status:'OBSERVED',admission:'DENY',receipt};
  }catch{return deny();}
 }
 async function ready(grant,correlationId){
  return authorizeIntakeRoute(()=>confirmedIntakeRecord(c,trust,pool,grant,correlationId),
   (receipt,now)=>adapters.route(receipt,now));
 }
 return Object.freeze({accept,ready,schedule:adapters.schedule,reconcile:adapters.reconcile});
}

export async function confirmedIntake(c,trust,pool,grant,correlationId){
 const record=await confirmedIntakeRecord(c,trust,pool,grant,correlationId);
 return record?record.body:false;
}

async function confirmedIntakeRecord(c,trust,pool,grant,correlationId){
 const {native:n,tenant}=c;
 const b=n.nonce.body,me=n.pins['goliath-os'];
  try{
   if(grant!==n.grantDigest||correlationId!==b.requestId)return false;
   const row=(await pool.query(`SELECT n.execution_digest,r.receipt FROM sovereign_nonce n
    JOIN w03_intake_receipt r USING(tenant,nonce_id)
    WHERE n.tenant=$1 AND n.nonce_id=$2 AND n.binding=$3 AND n.state='CONSUMED'`,
    [tenant,b.nonceId,digest(NONCE_KIND,b)])).rows[0];
   const receipt=row?.receipt,r=receipt?.body;
   const now=Date.now();
   enrollNative(c,trust,now);
   return r?.version==='w03-intake/v1'&&r.authority==='NONE'&&r.tenant===tenant&&r.challenge===b.challenge&&
    r.grantDigest===grant&&r.correlationId===correlationId&&r.manifestDigest===b.manifestDigest&&
    isDigest(r.auditDigest)&&row.execution_digest===digest('w03-intake-record',receipt)&&
    trust.verify('w03-intake',receipt,{tenant,component:'goliath-os',sourceSha:me.commitSha,now})&&
    r.capability==='CPU_DETECTED'?{body:r,recordDigest:row.execution_digest}:false;
  }catch{return false;}
 }
