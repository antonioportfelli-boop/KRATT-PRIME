import test from 'node:test';
import assert from 'node:assert/strict';
import {digest} from '../../kratt-core/src/sovereign-cia-trust.mjs';
import {createDrcInboxOutbox} from '../src/omega/sovereign-drc-inbox.mjs';

function fixture(verifyReadback,delivered=false){
 const wire='fixture',p={status:'PREPARED_ONLY',task:{taskId:'task-a',correlationId:'corr-a'},nonce:'nonce-a',deadline:Date.now()+60000};
 const event={eventId:'event-a',evidenceRef:'evidence-a',correlationId:'corr-a'};
 const proof={body:{challenge:'challenge-a'}};
 const bundle={evidence:{contentDigest:event.evidenceRef}};
 const h=digest('drc-delivered-event',event);
 const grantDigest=digest('grant-record','fixture');
 const inbox={nonce:p.nonce,wire_digest:digest('drc-inbox-wire',wire),wire,expires_at:p.deadline,state:delivered?'DELIVERED':'SETTLED'};
 const outbox={event_id:event.eventId,bundle,bundle_digest:digest('drc-signed-bundle',bundle),event_digest:delivered?h:null,receipt_digest:digest('receipt','fixture')};
 const ack={event_id:event.eventId,event_digest:h,receipt_digest:outbox.receipt_digest,proof,accepted_at:Date.now()-1};
 const writes=[],commands=[];
 const pool={connect:async()=>({release(){},async query(sql,params){
  commands.push(sql);
  if(sql.startsWith('SELECT * FROM drc_inbox'))return {rows:[inbox]};
  if(sql.startsWith('SELECT * FROM drc_outbox'))return {rows:[outbox]};
  if(sql.startsWith('SELECT * FROM drc_delivery_ack'))return {rows:delivered?[ack]:[]};
  if(sql.startsWith('SELECT pg_advisory_xact_lock'))return {rows:[{}],rowCount:1};
  if(sql.startsWith('SELECT 1 WHERE current_setting'))return {rows:[{}],rowCount:1};
  if(sql==='COMMIT')return {command:'COMMIT',rows:[]};
  if(sql==='ROLLBACK')return {command:'ROLLBACK',rows:[]};
  if(/^(INSERT|UPDATE)/.test(sql))writes.push(sql);
  return {rows:[]};
 }})};
 const store=createDrcInboxOutbox({pool,accountId:'sandbox-test',verifyReadback});
 return {run:()=>store.acknowledge(p,wire,event,proof,'challenge-a',grantDigest),writes,commands,grantDigest};
}
test('RAC rejects non-boolean recipient authority before any delivery write',async()=>{
 for(const verdict of [false,undefined,1,'true',{},Promise.resolve(false),Promise.resolve(true),{then(resolve){resolve(true);}}]){
  const f=fixture(()=>verdict);
  await assert.rejects(f.run(),/DRC_TRANSPORT_BINDING/);
  assert.equal(f.writes.length,0);assert.ok(f.commands.includes('ROLLBACK'));assert.ok(!f.commands.includes('COMMIT'));
 }
});
test('RAC rejects asynchronous verifier rejection without unhandled rejection',async()=>{
 const f=fixture(async()=>{throw Error('unavailable');});
 await assert.rejects(f.run(),/DRC_TRANSPORT_BINDING/);
 assert.equal(f.writes.length,0);
});
test('RAC historical ACK requires explicit true independently of fresh proof',async()=>{
 let calls=0;
 const f=fixture(()=>++calls===1?true:Promise.resolve(true),true);
 await assert.rejects(f.run(),/DRC_TRANSPORT_BINDING/);
 assert.equal(calls,2);assert.equal(f.writes.length,0);assert.ok(f.commands.includes('ROLLBACK'));
});
test('RAC explicit true permits verified historical replay only after grant fence and without duplicate writes',async()=>{
 const f=fixture(()=>true,true);
 const result=await f.run();
 assert.equal(result.proof.body.challenge,'challenge-a');
 assert.equal(f.writes.length,0);
 const lock=f.commands.indexOf('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))');
 const fence=f.commands.findIndex(sql=>sql.startsWith('SELECT 1 WHERE current_setting'));
 const commit=f.commands.indexOf('COMMIT');
 assert.ok(lock>=0&&fence>lock&&commit>fence,'historical ACK must pass the grant fence before COMMIT');
 assert.ok(f.grantDigest.startsWith('sha256:'));
});
