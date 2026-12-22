// Dedicated disposable cluster only. The test does not issue a GOLIATH ACK.
import {Pool} from 'pg';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createPostgresOmegaJournal as journal} from '../../src/postgres-omega-journal.mjs';
import {createPostgresOmegaLeaseManager as leases} from '../../src/postgres-omega-lease.mjs';
import {hash,processObservation,principal} from '../../src/osrf-review.mjs';

const url=new URL(process.env.KRATT_INFERENCE_TEST_DATABASE_URL);
assert.equal(url.protocol,'postgresql:');
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.pathname,'/kratt_inference_test');
assert.equal(url.search,'');
assert.equal(url.username,'omega');
const pool=new Pool({connectionString:url.href,options:'-c search_path=osrf_test',max:4,connectionTimeoutMillis:2000});
const base={pool,journalId:'local-w03-review'};
const read=n=>readFileSync(process.env.OSRF_SAMPLE+'/'+n+'.json');
const raw=read('producer'), event=read('event'), m=JSON.parse(raw);
const review=processObservation(raw,{peer:principal,instance:m.host_id.slice(5),hostId:m.host_id,
 tenant:'local',now:Date.parse(m.observed_at)});
assert.deepEqual(review.wire,event);
const source=JSON.parse(read('source')).components;
const record={idempotencyKey:review.binding.event_id,key:'osrf-review-v1',
 value:{...review.binding,source,wire:event.toString('base64')}};
const manager=leases(base);
const stage=process.env.OSRF_STAGE;
const crash=process.env.OSRF_CRASH;
assert.ok(['write','recover'].includes(stage));
assert.ok(!crash||['before','after'].includes(crash));
if(crash){
 const lease=JSON.parse(process.env.OSRF_LEASE);
 const die=()=>process.kill(process.pid,'SIGKILL');
 await journal({...base,lease,beforeAppendCommit:crash==='before'?die:null}).put(record);
 die();
}else{
 const killWriter=(point,lease)=>{
  const p=spawnSync(process.execPath,[import.meta.filename],{timeout:6000,
    env:{...process.env,OSRF_CRASH:point,OSRF_LEASE:JSON.stringify(lease)}});
  assert.equal(p.signal,'SIGKILL');
 };
 test('local review journal '+stage,async t=>{
  t.after(()=>pool.end());
  const settings=await pool.query("SELECT current_setting('server_version_num') v, current_setting('fsync') sync, current_setting('synchronous_commit') sc");
  assert.deepEqual(settings.rows[0],{v:'170012',sync:'on',sc:'on'});
  if(stage==='write'){
   await pool.query('CREATE SCHEMA osrf_test');
   for(const n of ['0005_omega_postgres_journal','0006_omega_execution_lease'])
    await pool.query(readFileSync(new URL('../../migrations/'+n+'.sql',import.meta.url),'utf8'));
   await pool.query('INSERT INTO omega_journal_heads(journal_id,lease_required) VALUES($1,true)',[base.journalId]);
   const {lease}=await manager.acquire({ownerId:'initial',ttlMs:30000});
   await t.test('SIGKILL before commit rolls back',async()=>{
    killWriter('before',lease);
    assert.deepEqual(await journal(base).readAll(),[]);
   });
   await t.test('SIGKILL after commit leaves one recoverable outcome',async()=>{
    killWriter('after',lease);
    const rows=await journal(base).readAll();
    assert.equal(rows.length,1);assert.deepEqual(rows[0].value,record.value);
    console.log('stored seq=1 journal_sha256='+rows[0].hash);
   });
   assert.equal((await manager.release(lease)).status,'RELEASED');
  }else{
   assert.equal(stage,'recover');
   const {lease}=await manager.acquire({ownerId:'next',ttlMs:30000});
   assert.equal(lease.fence,'2');
   const store=()=>journal({...base,lease});
   await t.test('after database restart verify exact wire and reject stale writer',async()=>{
    const [entry]=await store().readAll();
    assert.deepEqual(entry.value,record.value);
    assert.equal(hash(Buffer.from(entry.value.wire,'base64')),review.binding.event_sha256);
    console.log('restored seq=1 journal_sha256='+entry.hash);
    await assert.rejects(journal({...base,lease:{...lease,ownerId:'initial',fence:'1'}}).put(record),/STALE_FENCE/);
   });
   await t.test('four concurrent replays return duplicate without a new write',async()=>{
    const results=await Promise.all(Array.from({length:4},()=>store().put(record)));
    assert.ok(results.every(x=>x.ok&&x.duplicate));
    assert.equal((await store().readAll()).length,1);
   });
   await t.test('payload and source substitution denied',async()=>{
    for(const delta of [{wire:'substitution'},{source:[]},{contract:'v2'}])
     await assert.rejects(store().put({...record,value:{...record.value,...delta}}),/DUPLICATE_CONFLICT/);
    assert.equal((await store().readAll()).length,1);
   });
   await t.test('four first deliveries race in a fresh test journal',async()=>{
    const race={pool,journalId:'race-w03-review'};
    await pool.query('INSERT INTO omega_journal_heads(journal_id,lease_required) VALUES($1,true)',[race.journalId]);
    const {lease:token}=await leases(race).acquire({ownerId:'race',ttlMs:30000});
    const results=await Promise.all(Array.from({length:4},()=>journal({...race,lease:token}).put(record)));
    assert.equal(results.filter(r=>r.ok && !r.duplicate).length,1);
    assert.equal(results.filter(r=>r.ok && r.duplicate).length,3);
    assert.equal((await journal(race).readAll()).length,1);
   });
   const ref=await pool.query('SELECT xmin::text AS txid, sequence, hash FROM omega_journal_entries WHERE journal_id=$1',[base.journalId]);
   console.log('transaction='+JSON.stringify(ref.rows[0]));
   await t.test('journal corruption blocks readback',async()=>{
    await pool.query("UPDATE omega_journal_entries SET value='{}' WHERE journal_id=$1",[base.journalId]);
    await assert.rejects(store().readAll(),/INTEGRITY/);
   });
  }
 });
}
