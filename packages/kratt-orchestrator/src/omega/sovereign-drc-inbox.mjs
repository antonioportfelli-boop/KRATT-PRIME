import { guardEffect } from './w03-grant-fence.mjs';
import { digest, isDigest, isId } from '../../../kratt-core/src/sovereign-cia-trust.mjs';

/** Transport state only, never authorizes execution or returns a cached result.
 * All calls follow fresh signed GEB preparation; OMEGA is the execution ledger.
 * A transaction failure or lost COMMIT acknowledgement blocks the caller.
 */
export function createDrcInboxOutbox({pool,accountId,verifyReadback,verifyIntake=null}){
 if(!isId(accountId)||!accountId.startsWith('sandbox-')||typeof pool?.connect!=='function'||typeof verifyReadback!=='function')throw Error('DRC_TRANSPORT_STORE_CONFIG');
 async function tx(fn){
  const c=await pool.connect();let uncertain=false;
  try{
   await c.query('BEGIN');await c.query("SET LOCAL lock_timeout = '2s'");
   await c.query("SET LOCAL statement_timeout = '5s'");
   await c.query('SET LOCAL synchronous_commit = on');
   const v=await fn(c);check((await c.query('COMMIT')).command==='COMMIT');return v;
  }catch(e){uncertain=true;try{await c.query('ROLLBACK');}catch{}throw e;}finally{c.release(uncertain);}
 }
 const check=(ok)=>{if(!ok)throw Error('DRC_TRANSPORT_BINDING');};
 // Verifier authority is synchronous and must be exactly true. Promise-like
 // and other truthy values fail closed; rejected promises are consumed.
 function verifiedReadback(...args){
  const verdict=verifyReadback(...args);
  if(verdict!==true){
   if(verdict && typeof verdict.then==='function')void Promise.resolve(verdict).catch(()=>{});
   return false;
  }
  return true;
 }
 async function lock(c,p,wire){
  check(p.status==='PREPARED_ONLY'&&isId(p.task.taskId)&&typeof wire==='string'&&Buffer.byteLength(wire)<=65536);
  const h=digest('drc-inbox-wire',wire);
  const r=(await c.query('SELECT * FROM drc_inbox WHERE account_id=$1 AND task_id=$2 FOR UPDATE',[accountId,p.task.taskId])).rows[0];
  check(r&&r.nonce===p.nonce&&r.wire_digest===h&&r.wire===wire&&Number(r.expires_at)===p.deadline);
  return r;
 }
 return Object.freeze({
  async receive(p,wire,grantDigest){
   return tx(async c=>{
    check(p.status==='PREPARED_ONLY'&&p.deadline>Date.now()&&isId(p.task.taskId));
    await c.query('INSERT INTO drc_inbox(account_id,task_id,nonce,wire_digest,wire,expires_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
     [accountId,p.task.taskId,p.nonce,digest('drc-inbox-wire',wire),wire,p.deadline]);
    const row=await lock(c,p,wire);
    // Keep inbox -> grant lock ordering consistent with ACK and retry.
    // The row is not durable unless these checks and COMMIT all succeed.
    await guardEffect(c,accountId,grantDigest,p.deadline);
    if(verifyIntake!==null)check(await verifyIntake(c,grantDigest,p.task.correlationId)===true);
    check(Date.now()<p.deadline);
    return row.state;
   });
  },
  async settle(p,wire,result){
   return tx(async c=>{
    const row=await lock(c,p,wire);
    const eventId=result.journal?.eventId,receipt=result.bundle?.receipt?.receiptDigest;
    check(['COMPLETED','REPLAYED'].includes(result.status)&&isId(eventId)&&isDigest(receipt)&&
     result.bundle.receipt.taskId===p.task.taskId&&result.bundle.receipt.requestDigest===p.requestDigest);
    const bundleDigest=digest('drc-signed-bundle',result.bundle);
    await c.query('INSERT INTO drc_outbox(account_id,task_id,event_id,receipt_digest,bundle_digest,bundle) VALUES($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT DO NOTHING',
     [accountId,p.task.taskId,eventId,receipt,bundleDigest,JSON.stringify(result.bundle)]);
    const o=(await c.query('SELECT * FROM drc_outbox WHERE account_id=$1 AND task_id=$2 FOR UPDATE',[accountId,p.task.taskId])).rows[0];
    check(o&&o.event_id===eventId&&o.receipt_digest===receipt&&o.bundle_digest===bundleDigest&&digest('drc-signed-bundle',o.bundle)===bundleDigest);
    check((row.state==='DELIVERED')===(o.event_digest!==null));
    if(row.state==='RECEIVED')await c.query("UPDATE drc_inbox SET state='SETTLED' WHERE account_id=$1 AND task_id=$2",[accountId,p.task.taskId]);
    return true;
   });
  },
  async reserveAttempt(p,wire,grantDigest){
   return tx(async c=>{
    const row=await lock(c,p,wire);
    if(row.state==='DELIVERED')return 'RECONCILE';
    check(row.state==='SETTLED');
    await guardEffect(c,accountId,grantDigest,p.deadline);
    const r=await c.query(`UPDATE drc_outbox SET attempts=LEAST(attempts+1,8),dead_letter=(attempts>=8)
      WHERE account_id=$1 AND task_id=$2 AND event_digest IS NULL AND NOT dead_letter RETURNING dead_letter`,[accountId,p.task.taskId]);
    if(r.rowCount===0){
     const prior=await c.query('SELECT 1 FROM drc_outbox WHERE account_id=$1 AND task_id=$2 AND dead_letter',[accountId,p.task.taskId]);
     check(prior.rowCount===1);
     return 'DEAD_LETTER';
    }
    check(r.rowCount===1);
    return r.rows[0].dead_letter?'DEAD_LETTER':'RESERVED';
   });
  },
  async acknowledge(p,wire,event,proof,challenge,grantDigest){
   return tx(async c=>{
    const row=await lock(c,p,wire);
    const o=(await c.query('SELECT * FROM drc_outbox WHERE account_id=$1 AND task_id=$2 FOR UPDATE',[accountId,p.task.taskId])).rows[0];
    check(row.state!=='RECEIVED'&&o&&!o.dead_letter&&o.event_id===event.eventId&&
     o.bundle.evidence.contentDigest===event.evidenceRef&&event.correlationId===p.task.correlationId&&
     digest('drc-signed-bundle',o.bundle)===o.bundle_digest);
    const h=digest('drc-delivered-event',event);
    check(o.event_digest===null||o.event_digest===h);
    check((row.state==='DELIVERED')===(o.event_digest!==null));
    const acceptedAt=Date.now();
    check(acceptedAt<p.deadline&&verifiedReadback(event,proof,challenge,acceptedAt));
    let ack=(await c.query('SELECT * FROM drc_delivery_ack WHERE account_id=$1 AND task_id=$2',[accountId,p.task.taskId])).rows[0];
    if(row.state!=='DELIVERED'){
     check(!ack);
     await c.query('INSERT INTO drc_delivery_ack(account_id,task_id,event_id,event_digest,receipt_digest,proof,accepted_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)',
      [accountId,p.task.taskId,event.eventId,h,o.receipt_digest,JSON.stringify(proof),acceptedAt]);
     await c.query('UPDATE drc_outbox SET event_digest=$3 WHERE account_id=$1 AND task_id=$2',[accountId,p.task.taskId,h]);
     await c.query("UPDATE drc_inbox SET state='DELIVERED' WHERE account_id=$1 AND task_id=$2",[accountId,p.task.taskId]);
     ack=(await c.query('SELECT * FROM drc_delivery_ack WHERE account_id=$1 AND task_id=$2',[accountId,p.task.taskId])).rows[0];
    }
    // Never replace a historical proof with a new one. Historical validity
    // is checked at acceptance time; fresh proof and admission are mandatory.
    const savedAt=Number(ack?.accepted_at);
    check(ack&&ack.event_id===event.eventId&&ack.event_digest===h&&ack.receipt_digest===o.receipt_digest&&
     Number.isSafeInteger(savedAt)&&savedAt<=acceptedAt&&savedAt<p.deadline&&
     verifiedReadback(event,ack.proof,ack.proof?.body?.challenge,savedAt));
    await guardEffect(c,accountId,grantDigest,p.deadline);
    if(verifyIntake!==null)check(await verifyIntake(c,grantDigest,p.task.correlationId)===true);
    check(Date.now()<p.deadline&&verifiedReadback(event,proof,challenge,Date.now()));
    return {proof:ack.proof,acceptedAt:savedAt,receiptDigest:ack.receipt_digest,eventDigest:h};
   });
  }
 });
}
