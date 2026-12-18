import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fork } from 'node:child_process';
import { fixture } from '../../kratt-core/test/tw4-fixture.mjs';
import { digest } from '../../kratt-core/src/sovereign-cia-trust.mjs';
import { NONCE_KIND, createPostgresNonceLedger } from '../../kratt-core/src/sovereign-nonce-ledger.mjs';
import { APPROVAL_KIND, createRuntimeAuthorization } from '../../kratt-core/src/sovereign-runtime-authorization.mjs';

const db = process.env.KRATT_INFERENCE_TEST_DATABASE_URL;
const pg = (name,fn) => test(name,{skip:db ? false : 'requires a disposable loopback PostgreSQL database'},fn);
const attempt = digest('tw4-test-attempt','same');
const key = f => ({tenant:f.host.tenant,nonceId:f.request.nonce.body.nonceId});
const ledger = f => createPostgresNonceLedger(f.host);
const status = async (promise,expected) => assert.equal((await promise).status,expected);

async function setup(t) {
  const {poolFor} = await import('./integration/inference-fixture.mjs');
  const schema = 'test_'+randomUUID().replaceAll('-','');
  const pool = poolFor(schema);
  t.after(async()=>{
    try { await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE'); }
    finally { await pool.end(); }
  });
  await pool.query('CREATE SCHEMA '+schema);
  for (const name of ['0010_crf_proof','0011_crf_verified_evidence','0012_crf_evidence_roles','0013_sovereign_nonce']) {
    await pool.query(await readFile(new URL('../../kratt-core/migrations/'+name+'.sql',import.meta.url),'utf8'));
  }
  const f = await fixture();
  f.host.pool = pool;
  return {...f,schema,pool};
}

async function bind(f) {
  const l = ledger(f);
  await status(l.issue(f.request.nonce),'ISSUED');
  await status(l.bind(f.request.nonce),'BOUND');
  return l;
}

function child(f) {
  return new Promise((resolve,reject)=>{
    const worker = fork(new URL('./integration/tw4-nonce-worker.mjs',import.meta.url),[],{
      env:{KRATT_INFERENCE_TEST_DATABASE_URL:db},timeout:15000,execArgv:[]
    });
    let result;
    worker.once('error',reject);
    worker.once('message',value=>{ result=value; });
    worker.once('exit',code=>code === 0 && result ? resolve(result) : reject(Error('WORKER_FAILED')));
    worker.send({schema:f.schema,snapshot:f.snapshot,tenant:f.host.tenant,rootSourceSha:f.host.rootSourceSha,
      nonce:f.request.nonce,attempt});
  });
}

pg('TW4 atomic consume across 24 contenders, duplicate request and terminal SQL mutation denial',async t=>{
  const f = await setup(t);
  const l = await bind(f);
  const n = f.request.nonce;
  await status(l.issue(n),'DENY');
  for (const changes of [{requestId:'other'},{nonceId:'other',challenge:'9'.repeat(64)},
    {nonceId:'other',requestId:'other'}]) {
    await status(l.issue(f.root(NONCE_KIND,{...n.body,...changes})),'DENY');
  }
  const outcomes = await Promise.all(Array.from({length:24},()=>ledger(f).consume(n,attempt)));
  assert.equal(outcomes.filter(r=>r.status === 'CONSUMED').length,1);
  assert.equal(outcomes.filter(r=>r.reason === 'REPLAY_OR_STALE').length,23);
  await status(l.inspect(key(f)),'CONSUMED');
  await status(l.revoke(key(f)),'DENY');
  for (const sql of ["UPDATE sovereign_nonce SET state='BOUND',consumed_ms=NULL,execution_digest=NULL",
    'DELETE FROM sovereign_nonce','TRUNCATE sovereign_nonce']) await assert.rejects(f.pool.query(sql),{code:'42501'});
  console.log('TW4_POSTGRES_CONCURRENCY_CONFIRMED contenders=24 consumed=1');
});

pg('TW4 persistent replay denial after a consuming process exits and a new process reconnects',async t=>{
  const f = await setup(t);
  const l = await bind(f);
  assert.equal(await child(f),'CONSUMED');
  assert.equal(await child(f),'DENY');
  await status(l.inspect(key(f)),'CONSUMED');
  console.log('TW4_PROCESS_RESTART_CONFIRMED');
});

pg('TW4 signed nonce cannot be switched to another tenant, challenge, request, issuer, operation or digest',async t=>{
  const f = await setup(t);
  const l = ledger(f), n = f.request.nonce;
  await status(l.issue(n),'ISSUED');
  await status(l.consume(n,attempt),'DENY');
  await status(l.bind(n),'BOUND');
  const other = digest('test','other');
  for (const [field,value] of Object.entries({tenant:'other',requestId:'new',nonceId:'new',challenge:'7'.repeat(64),
    operation:'production',manifestDigest:other,policyDigest:other,evidenceDigest:other,trustRevision:3,
    issuedAt:n.body.issuedAt+1,expiresAt:n.body.expiresAt-1})) {
    await status(l.consume(f.root(NONCE_KIND,{...n.body,[field]:value}),attempt),'DENY');
  }
  await status(l.consume(f.executor(NONCE_KIND,n.body),attempt),'DENY');
  await status(l.inspect({...key(f),tenant:'other'}),'DENY');
  await status(l.revoke({...key(f),tenant:'other'}),'DENY');
  await status(l.revoke(key(f)),'REVOKED');
  await status(l.consume(n,attempt),'DENY');
  await status(l.inspect(key(f)),'REVOKED');
});

pg('TW4 expiry is checked after lock wait and stale issuance is rejected',async t=>{
  const f = await setup(t);
  const l = ledger(f);
  const body = f.request.nonce.body;
  const expired = f.root(NONCE_KIND,{...body,expiresAt:Date.now()-1});
  await status(l.issue(expired),'DENY');
  const short = f.root(NONCE_KIND,{...body,expiresAt:Date.now()+800});
  await status(l.issue(short),'ISSUED');
  await status(l.bind(short),'BOUND');
  await status(l.expire(key(f)),'DENY');
  const blocker = await f.pool.connect();
  try {
    await blocker.query('BEGIN');
    await blocker.query('SELECT * FROM sovereign_nonce FOR UPDATE');
    const pending = l.consume(short,attempt);
    await blocker.query('SELECT pg_sleep(1)');
    await blocker.query('COMMIT');
    await status(pending,'DENY');
    await status(l.inspect(key(f)),'EXPIRED');
  } finally { blocker.release(true); }
});

pg('TW4 deferred database failure rolls back consumption at COMMIT',async t=>{
  const f = await setup(t);
  const l = await bind(f);
  await f.pool.query(`CREATE FUNCTION abort_consume() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'CONTROLLED_TEST_ABORT'; END $$;
    CREATE CONSTRAINT TRIGGER on_commit_abort AFTER UPDATE ON sovereign_nonce
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION abort_consume()`);
  const r = await l.consume(f.request.nonce,attempt);
  assert.equal(r.status,'DENY');
  assert.equal(r.reason,'COMMIT_UNCONFIRMED');
  await status(l.inspect(key(f)),'BOUND');
  await f.pool.query('DROP TRIGGER on_commit_abort ON sovereign_nonce');
  await status(l.consume(f.request.nonce,attempt),'CONSUMED');
});

pg('TW4 lost COMMIT acknowledgement fails closed even when PostgreSQL persisted consumption',async t=>{
  const f = await setup(t);
  const l = await bind(f);
  const pool = {async connect(){
    const client = await f.pool.connect();
    return {release:bad=>client.release(bad),async query(sql,params){
      const r = await client.query(sql,params);
      if (sql === 'COMMIT') throw Error('simulated lost acknowledgement');
      return r;
    }};
  }};
  const r = await createPostgresNonceLedger({...f.host,pool}).consume(f.request.nonce,attempt);
  assert.equal(r.status,'DENY');
  assert.equal(r.reason,'COMMIT_UNCONFIRMED');
  await status(l.inspect(key(f)),'CONSUMED');
  await status(l.consume(f.request.nonce,attempt),'DENY');
});

pg('TW4 runtime sandbox requires separate live approval, rejects replay and a second nonce for the same attempt',async t=>{
  const f = await setup(t);
  const gate = createRuntimeAuthorization(f.host);
  await status(gate.eligible(f.request),'DENY');
  const l = await bind(f);
  await status(gate.eligible(f.request),'AUTHORIZATION_ELIGIBLE');
  for (const grant of [undefined,true,f.request.engineering.approval,
    ...[{requestId:'wrong'},{challenge:'0'.repeat(64)},{nonceId:'wrong'},{attestationDigest:attempt},
      {operation:'production'},{decision:'APPROVE'},{expiresAt:Date.now()-1}]
      .map(changes=>f.root(APPROVAL_KIND,{...f.grant.body,...changes}))]) {
    await status(gate.authorize(f.request,grant),'DENY');
  }
  await status(l.inspect(key(f)),'BOUND');
  const results = await Promise.all([1,2].map(()=>gate.authorize(f.request,f.grant)));
  assert.deepEqual(results.map(r=>r.status).sort(),['AUTHORIZED','DENY']);
  assert.ok(results.every(r=>r.productionAdmission === 'DENY' && r.runtimeVerified === false));
  await status(gate.authorize(f.request,f.grant),'DENY');
  const second = await fixture('kratt-prime',{nonceId:'new',requestId:'new',challenge:'2'.repeat(64)});
  second.host.pool = f.pool;
  const secondLedger = await bind(second);
  await status(createRuntimeAuthorization(second.host).authorize(second.request,second.grant),'DENY');
  await status(secondLedger.inspect(key(second)),'BOUND');
  console.log('TW4_SANDBOX_AUTHORIZATION_CONFIRMED production=DENY');
});
