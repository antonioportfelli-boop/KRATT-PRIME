import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { realpath,readFile,stat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { poolFor } from './inference-fixture.mjs';
import { gebFixture } from '../fixtures/sovereign-geb.mjs';
import { createGebSandbox } from '../../src/omega/sovereign-geb.mjs';
import { createPostgresOmegaLeaseManager } from '../../../kratt-core/src/postgres-omega-lease.mjs';
import { createPostgresOmegaJournal } from '../../../kratt-core/src/postgres-omega-journal.mjs';
import { createJackbotEventStore } from '../../src/jackbot-event-store.mjs';
const migrations=await Promise.all(['0005_omega_postgres_journal.sql','0006_omega_execution_lease.sql'].map(n=>readFile(new URL('../../../kratt-core/migrations/'+n,import.meta.url),'utf8')));
const localData=process.env.W03_EPHEMERAL_PGDATA;
const skip=process.env.KRATT_INFERENCE_TEST_DATABASE_URL?false:'disposable database not configured';
const lifecycle=['omega2-account-v1','omega2-reserved-v1','omega2-claimed-v1','omega2-settled-v1','jackbot-event-v1'];
async function fixture(t){
 const f=gebFixture(),schema='test_'+randomUUID().replaceAll('-','');
 const pools=new Set();
 function connection(){const p=poolFor(schema);pools.add(p);return p;}
 async function close(p){if(pools.delete(p))await p.end();}
 const pool=connection();
 t.after(async()=>{const cleanup=connection();try{await cleanup.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');}finally{await Promise.all([...pools].map(close));}});
 await pool.query('CREATE SCHEMA '+schema);
 for(const migration of migrations)await pool.query(migration);
 await pool.query('INSERT INTO omega_journal_heads(journal_id,lease_required) VALUES($1,true)',[f.accountId]);
 const manager=(p=pool)=>createPostgresOmegaLeaseManager({pool:p,journalId:f.accountId});
 async function acquire(p=pool){const a=await manager(p).acquire({ownerId:randomUUID(),ttlMs:60000});assert.equal(a.status,'ACQUIRED');return a.lease;}
 const bridge=(r,lease,p=pool,overrides={})=>createGebSandbox({host:r.host,pool:p,lease,authority:f.authority,
  capacityUnits:1,attestation:f.attestation,verifierIdentity:f.verifierIdentity,...overrides});
 const journal=(p=pool)=>createPostgresOmegaJournal({pool:p,journalId:f.accountId});
 return {...f,pool,connection,close,manager,acquire,bridge,journal};
}
test('GEB PostgreSQL full signed rate, resource settlement, JACKBOT event and signed evidence replay', {skip},async t=>{
 const f=await fixture(t),r=f.request(),lease=await f.acquire(),b=f.bridge(r,lease);
 const first=await b.submit(r.wire());
 assert.equal(first.status,'COMPLETED',JSON.stringify(first));
 assert.deepEqual(first.bundle.receipt.result,{rate:42});
 assert.equal(first.verification.status,'VERIFIED_LOCAL_RECOMPUTATION');
 assert.equal(first.financialOperationsAllowed,false);
 assert.equal(first.remoteDispatchAllowed,false);
 const before=await f.journal().readAll();
 assert.deepEqual(before.map(x=>x.key),lifecycle);
 assert.equal((await b.status()).committedUnits,1);
 assert.equal((await createJackbotEventStore({store:f.journal()}).list({limit:10})).total,1);
 assert.equal((await f.manager().release(lease)).status,'RELEASED');
 const other=f.connection(),next=await f.acquire(other);
 assert.ok(BigInt(next.fence)>BigInt(lease.fence));
 const replay=await f.bridge(r,next,other).submit(r.wire());
 assert.equal(replay.status,'REPLAYED',JSON.stringify(replay));
 assert.deepEqual(replay.bundle,first.bundle);
 assert.deepEqual(await f.journal(other).readAll(),before);
});
test('GEB PostgreSQL invalid independent grant causes zero journal writes', {skip},async t=>{
 const f=await fixture(t),r=f.request(),b=f.bridge(r,await f.acquire());
 const bad={...r.credential,signature:'A'.repeat(86)};
 assert.equal((await b.submit(r.wire({credential:bad}))).status,'DENIED');
 assert.equal((await b.submit(r.wire({credential:{...r.credential,nonce:'b'.repeat(64)}}))).status,'DENIED');
 assert.equal((await b.submit(r.wire({credential:null}))).status,'DENIED');
 assert.equal((await f.journal().readAll()).length,0);
});
test('GEB PostgreSQL shorter CIA attestation cannot be extended by OMEGA grant', {skip},async t=>{
 const f=await fixture(t),r=f.request('rate-1',{attestExpiry:f.now+100});
 assert.equal((await f.bridge(r,await f.acquire()).submit(r.wire())).reason,'GEB_OMEGA_GRANT_BINDING');
 assert.equal((await f.journal().readAll()).length,0);
});
test('GEB PostgreSQL changed task, reused nonce and exhausted budget cannot create second settlement', {skip},async t=>{
 const f=await fixture(t),r=f.request(),lease=await f.acquire();
 assert.equal((await f.bridge(r,lease).submit(r.wire())).status,'COMPLETED');
 const changed=f.request('rate-1',{quantity:100});
 assert.equal((await f.bridge(changed,lease).submit(changed.wire())).reason,'TASK_ID_ALREADY_BOUND');
 const reused=f.request('rate-2',{challenge:r.prepared.nonce});
 assert.equal((await f.bridge(reused,lease).submit(reused.wire())).reason,'REPLAY_DETECTED');
 const next=f.request('rate-3');
 assert.equal((await f.bridge(next,lease).submit(next.wire())).reason,'INSUFFICIENT_RESOURCES');
 assert.deepEqual((await f.journal().readAll()).map(x=>x.key),lifecycle);
});
test('GEB PostgreSQL stale fence cannot append new settlement', {skip},async t=>{
 const f=await fixture(t),r=f.request(),lease=await f.acquire();
 assert.equal((await f.manager().release(lease)).status,'RELEASED');
 const next=await f.acquire();
 assert.ok(BigInt(next.fence)>BigInt(lease.fence));
 const old=await f.bridge(r,lease).submit(r.wire());
 assert.equal(old.status,'BLOCKED');
 assert.equal((await f.journal().readAll()).length,0);
});
test('GEB PostgreSQL post-COMMIT lost acknowledgement recovers same result without resettling', {skip},async t=>{
 const f=await fixture(t),r=f.request(),lease=await f.acquire();
 let lost=false;
 const faultPool={query:(...a)=>f.pool.query(...a),async connect(){
  const c=await f.pool.connect();let settlement=false;
  return {release:(...a)=>c.release(...a),async query(sql,bindings){
   const command=typeof sql==='string'?sql:sql.text;
   if((bindings??sql.values??[]).includes('omega2-settled-v1'))settlement=true;
   const result=await c.query(sql,bindings);
   if(settlement&&!lost&&/^COMMIT\b/i.test(command.trim())){lost=true;throw Error('fault after real commit');}
   return result;
  }};
 }};
 const first=await f.bridge(r,lease,faultPool).submit(r.wire());
 assert.equal(lost,true);assert.equal(first.status,'BLOCKED');assert.equal(first.bundle,undefined);
 assert.deepEqual((await f.journal().readAll()).map(x=>x.key),lifecycle.slice(0,4));
 assert.equal((await f.manager().release(lease)).status,'RELEASED');
 const p=f.connection(),next=await f.acquire(p);
 const replay=await f.bridge(r,next,p).submit(r.wire());
 assert.equal(replay.status,'REPLAYED',JSON.stringify(replay));assert.deepEqual(replay.bundle.receipt.result,{rate:42});
 assert.deepEqual((await f.journal(p).readAll()).map(x=>x.key),lifecycle);
});
test('GEB PostgreSQL independent evidence verifier wrong key blocks returned result', {skip},async t=>{
 const f=await fixture(t),r=f.request(),lease=await f.acquire();
 const other=gebFixture();
 const b=f.bridge(r,lease,f.pool,{verifierIdentity:other.verifierIdentity});
 const outcome=await b.submit(r.wire());
 assert.equal(outcome.reason,'GEB_SETTLED_EVIDENCE_UNVERIFIED');assert.equal(outcome.bundle,undefined);
 assert.deepEqual((await f.journal().readAll()).map(x=>x.key),lifecycle);
});
test('GEB PostgreSQL actual database service restart preserves receipt and event', {skip:skip||(!process.env.GEB_CI_POSTGRES_CONTAINER&&!localData?'CI service restart not configured':false),timeout:120000},async t=>{
 const f=await fixture(t),r=f.request(),lease=await f.acquire();
 const first=await f.bridge(r,lease).submit(r.wire());assert.equal(first.status,'COMPLETED',JSON.stringify(first));
 const before=await f.journal().readAll();
 const start=(await f.pool.query('SELECT pg_postmaster_start_time() AS started')).rows[0].started;
 assert.equal((await f.manager().release(lease)).status,'RELEASED');
 const container=process.env.GEB_CI_POSTGRES_CONTAINER;
 if(container){
  await f.close(f.pool);
  assert.match(container,/^[a-f0-9]{64}$/);
  execFileSync('docker',['restart',container],{timeout:60000,stdio:'pipe'});
 }else{
  // Only an explicitly marked, owned, private test cluster with the same live data directory.
  assert.equal(await realpath(localData),localData);
  assert.match(localData,/\/pg\.[A-Za-z0-9]{6}$/);
  const st=await stat(localData);
  assert.ok(st.isDirectory()&&st.uid===process.getuid()&&(st.mode&0o077)===0);
  assert.equal((await f.pool.query('SHOW data_directory')).rows[0].data_directory,localData);
  assert.equal(await readFile(localData+'/W03_DISPOSABLE','utf8'),'kratt_inference_test');
  await f.close(f.pool);
  execFileSync('pg_ctl',['restart','-D',localData,'-m','fast','-w','-l',localData+'/server.log'],{timeout:60000,stdio:'pipe'});
 }
 const p=f.connection();let started;
 for(let i=0;i<40;i++){try{started=(await p.query('SELECT pg_postmaster_start_time() AS started')).rows[0].started;break;}catch{await sleep(500);}}
 assert.ok(started);assert.ok(started.getTime()>start.getTime());
 const next=await f.acquire(p),result=await f.bridge(r,next,p).submit(r.wire());
 assert.equal(result.status,'REPLAYED',JSON.stringify(result));assert.deepEqual(result.bundle,first.bundle);
 assert.deepEqual(await f.journal(p).readAll(),before);
 console.log('GEB_POSTGRES_RESTART_CONFIRMED postmaster changed; signed receipt and 5 journal entries preserved');
});
