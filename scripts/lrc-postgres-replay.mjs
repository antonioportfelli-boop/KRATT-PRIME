import assert from 'node:assert/strict';
import pg from 'pg';
import { createPostgresReplayStore } from '../packages/kratt-core/src/sovereign-lrc-postgres.mjs';
const mode=process.argv[2];
if(!['before','after'].includes(mode)||!process.env.LRC_TEST_DATABASE_URL)throw Error('Explicit isolated database and mode required');
const url=new URL(process.env.LRC_TEST_DATABASE_URL);
if(url.hostname!=='127.0.0.1'||url.pathname!=='/lrc_sandbox')throw Error('Only isolated loopback lrc_sandbox database allowed');
const options={connectionString:url.toString(),connectionTimeoutMillis:5000,query_timeout:5000,max:2};
const a=new pg.Pool(options),b=new pg.Pool(options);
const record={idempotencyKey:'uip-challenge-'+'a'.repeat(64),key:'uip-hello-v1',value:{digest:'sha256:'+'b'.repeat(64),expiresAt:1893456000000}};
try{
 const sa=createPostgresReplayStore(a),sb=createPostgresReplayStore(b);
 if(mode==='before'){
  const results=await Promise.all([sa.put(record),sb.put(record)]);
  assert.equal(results.filter(r=>r.duplicate===false).length,1);
  assert.equal(results.filter(r=>r.duplicate===true).length,1);
  await assert.rejects(()=>sa.put({...record,key:'execution'}),/RECORD_INVALID/);
  console.log('LRC_PG_CONCURRENT_RESERVATION_PASS');
 }else{
  assert.equal((await sa.put(record)).duplicate,true);
  const r=await a.query('SELECT hello_digest,expires_at_ms FROM sovereign_lrc_replay_v1 WHERE reservation_id=$1',[record.idempotencyKey]);
  assert.equal(r.rowCount,1);assert.equal(r.rows[0].hello_digest,record.value.digest);
  assert.equal(Number(r.rows[0].expires_at_ms),record.value.expiresAt);
  console.log('LRC_PG_FRESH_PROCESS_REPLAY_PASS');
 }
}finally{await Promise.all([a.end(),b.end()]);}
