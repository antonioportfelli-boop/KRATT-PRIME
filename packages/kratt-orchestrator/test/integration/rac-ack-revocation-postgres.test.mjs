import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {digest,signStatement,createTrustStore} from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import {createDrcInboxOutbox} from '../../src/omega/sovereign-drc-inbox.mjs';
import {persistDrcRevocation} from '../../src/omega/sovereign-drc-revocation.mjs';
import {poolFor} from './inference-fixture.mjs';

const skip=!process.env.KRATT_INFERENCE_TEST_DATABASE_URL&&'disposable PostgreSQL required';
const sql=await Promise.all(['0009_drc_transport','0019_drc_signed_ack','0020_drc_grant_revocation'].map(name=>
 readFile(new URL('../../../kratt-core/migrations/'+name+'.sql',import.meta.url),'utf8')));
const accountId='sandbox-rac',grantDigest=digest('grant-record','rac-fixture');
const deferred=()=>Promise.withResolvers();

async function fixture(t){
 const schema='test_'+randomUUID().replaceAll('-','');
 const pg=poolFor(schema);
 t.after(async()=>{try{await pg.query('DROP SCHEMA '+schema+' CASCADE');}finally{await pg.end();}});
 await pg.query('CREATE SCHEMA '+schema);
 for(const migration of sql)await pg.query(migration);
 const wire='sealed-wire',deadline=Date.now()+60000;
 const p={status:'PREPARED_ONLY',nonce:'nonce-rac',deadline,requestDigest:digest('request','rac'),
  task:{taskId:'task-rac',correlationId:'corr-rac'}};
 const event={eventId:'event-rac',evidenceRef:digest('evidence','rac'),correlationId:p.task.correlationId};
 const bundle={receipt:{taskId:p.task.taskId,requestDigest:p.requestDigest,receiptDigest:digest('receipt','rac')},
  evidence:{contentDigest:event.evidenceRef}};
 const pair=generateKeyPairSync('ed25519'), tenant='rac-test',sourceSha='a'.repeat(40),keyId='ack-key';
 const trust=createTrustStore({revision:1,keys:[{keyId,component:'jackbot',tenant,sourceSha,
  notBefore:Date.now()-10000,notAfter:deadline,revoked:false,publicKeyPem:pair.publicKey.export({format:'pem',type:'spki'})}]},{minimumRevision:1});
 const proof=signStatement('drc-jackbot-readback-v1',{keyId,tenant,accountId,challenge:'challenge-rac',
  eventDigest:digest('drc-delivered-event',event),issuedAt:Date.now()-1000,expiresAt:deadline},pair.privateKey);
 const verifyReadback=(e,s,challenge,now)=>s?.body?.challenge===challenge&&s?.body?.accountId===accountId&&
  s?.body?.eventDigest===digest('drc-delivered-event',e)&&
  trust.verify('drc-jackbot-readback-v1',s,{component:'jackbot',tenant,sourceSha,now});
 const store=pool=>createDrcInboxOutbox({pool,accountId,verifyReadback});
 await store(pg).receive(p,wire,grantDigest);
 await store(pg).settle(p,wire,{status:'COMPLETED',journal:{eventId:event.eventId},bundle});
 const ack=(db=pg,override=proof,grant=grantDigest)=>store(db).acknowledge(p,wire,event,override,proof.body.challenge,grant);
 const revoke=(db=pg,grant=grantDigest)=>persistDrcRevocation({pool:db,accountId,grantDigest:grant,
  statement:{fixture:true},verify:()=>true}); // role signature path is separately tested in the DRC process suite
 const read=async ()=>(await pg.query(`SELECT i.state,o.event_digest,
  (SELECT count(*)::int FROM drc_delivery_ack) AS acks,
  (SELECT count(*)::int FROM drc_grant_revocation) AS revocations
  FROM drc_inbox i JOIN drc_outbox o USING(account_id,task_id)`)).rows[0];
 return {pg,ack,revoke,read};
}

function watch(pool,{hold,ready}={}){
 const pid=deferred();
 return {pid:pid.promise,db:{async connect(){
  const c=await pool.connect();pid.resolve(c.processID);
  return {release:x=>c.release(x),async query(sql,args){
   const result=await c.query(sql,args);
   if(hold&&sql.startsWith('SELECT pg_advisory_xact_lock')){ready.resolve();await hold.promise;}
   return result;
  }};
 }}};
}

async function waitForAdvisory(pg,pid){
 for(let i=0;i<100;i++){
  const r=await pg.query("SELECT 1 FROM pg_locks WHERE pid=$1 AND locktype='advisory' AND NOT granted",[pid]);
  if(r.rowCount===1)return;
  await sleep(8);
 }
 assert.fail('Second transaction never waited for the grant fence');
}

for(const first of ['revocation','acknowledgement']){
 test(`RAC PostgreSQL grant fence: ${first} obtains the lock first`,{skip,timeout:15000},async t=>{
  const f=await fixture(t),hold=deferred(),ready=deferred();
  const a=watch(f.pg,{hold,ready}),b=watch(f.pg);
  const revocationWins=first==='revocation';
  const winner=(revocationWins?f.revoke(a.db):f.ack(a.db));
  let loser;
  try{
   await Promise.race([ready.promise,winner.then(()=>assert.fail('first writer did not take grant lock'))]);
   loser=revocationWins?assert.rejects(f.ack(b.db),/DRC_GRANT_INACTIVE/):f.revoke(b.db);
   void loser.catch(()=>{});
   await waitForAdvisory(f.pg,await b.pid);
   assert.deepEqual(await f.read(),{state:'SETTLED',event_digest:null,acks:0,revocations:0});
  }finally{hold.resolve();await Promise.allSettled([winner,loser]);}
  await winner;await loser;
  const after=await f.read();
  assert.equal(after.revocations,1);
  assert.equal(after.state,revocationWins?'SETTLED':'DELIVERED');
  assert.equal(after.acks,revocationWins?0:1);
  await assert.rejects(f.ack(),/DRC_GRANT_INACTIVE/);
  assert.deepEqual(await f.read(),after);
 });
}

test('RAC PostgreSQL invalid ACK and unavailable revocation authority do not mutate transport state',{skip,timeout:15000},async t=>{
 const f=await fixture(t);
 const initial=await f.read();
 await assert.rejects(f.ack(undefined,{body:{challenge:'challenge-rac'},signature:'untrusted'}),/DRC_TRANSPORT_BINDING/);
 assert.deepEqual(await f.read(),initial);
 await f.pg.query('ALTER TABLE drc_grant_revocation RENAME TO unavailable_registry');
 await assert.rejects(f.ack(),{code:'42P01'});
 await f.pg.query('ALTER TABLE unavailable_registry RENAME TO drc_grant_revocation');
 assert.deepEqual(await f.read(),initial);
 await f.revoke(undefined,digest('grant-record','other-grant'));
 await f.ack();
 assert.equal((await f.read()).acks,1);
 console.log('RAC_PG_ACK_REVOCATION_CONFIRMED');
});

test('RAC PostgreSQL lost COMMIT reply preserves one authenticated ACK and rechecks revocation',{skip,timeout:15000},async t=>{
 const f=await fixture(t);
 const connection={async connect(){
  const c=await f.pg.connect();
  return {release:bad=>c.release(bad),async query(sql,args){
   const result=await c.query(sql,args);
   if(sql==='COMMIT'){assert.equal(result.command,'COMMIT');throw Error('TEST_COMMIT_REPLY_LOST');}
   return result;
  }};
 }};
 await assert.rejects(f.ack(connection),/TEST_COMMIT_REPLY_LOST/);
 const delivered=await f.read();
 assert.equal(delivered.state,'DELIVERED');
 assert.equal(delivered.acks,1);
 const newPool={connect:()=>f.pg.connect()};
 const original=await f.ack(newPool);
 assert.equal(original.eventDigest,delivered.event_digest);
 assert.deepEqual(await f.read(),delivered);
 await f.revoke();
 await assert.rejects(f.ack(newPool),/DRC_GRANT_INACTIVE/);
 assert.deepEqual(await f.read(),{...delivered,revocations:1});
});
