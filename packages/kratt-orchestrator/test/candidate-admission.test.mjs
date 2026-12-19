import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { readFile, appendFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { createPostgresNonceLedger } from '../../kratt-core/src/sovereign-nonce-ledger.mjs';
import { digest, createTrustStore } from '../../kratt-core/src/sovereign-cia-trust.mjs';
import { makeFixture } from './integration/candidate-fixture.mjs';
import { createCandidateAdmission, APPROVAL } from '../src/omega/candidate-admission.mjs';
import { POLICY, NO_RUNTIME, TESTS } from '../src/omega/candidate-evidence.mjs';

const db = process.env.KRATT_INFERENCE_TEST_DATABASE_URL;
const pg = (name,fn)=>test(name,{skip:db ? false : 'requires disposable PostgreSQL'},fn);
const noRights = result => {
  for (const [k,v] of Object.entries(NO_RUNTIME)) assert.equal(result[k],v);
  return result;
};
const denied = async result => assert.equal(noRights(await result).status,'DENY');

test('candidate joins current CRF, graph, workflow and independent signed evidence without execution',async t=>{
  const f = await makeFixture(t), api = createCandidateAdmission(f.host);
  const v = noRights(await api.verify(f.candidate));
  assert.equal(v.status,'CANDIDATE_VALID');
  assert.equal(v.evidence,'EVIDENCE_VALID');
  assert.deepEqual((await api.verify(f.candidate)).binding,v.binding);
  await denied(api.verify({...f.candidate,verified:true}));
  await denied(api.admit(f.candidate));
  const m = JSON.parse(f.candidate.manifestJson);
  for (const change of [{tenantIdentity:'other'},{candidateVersion:2},{policyDigest:m.graphDigest},
    {registrySnapshotDigest:m.policyDigest},{dependencyManifestDigest:m.policyDigest},
    {testEvidenceReferences:[m.policyDigest]},{buildEvidenceReferences:[m.policyDigest]}]) {
    await denied(api.verify({...f.candidate,manifestJson:JSON.stringify({...m,...change})}));
  }
});

test('rejects substitutions of report, counts, signed roles, provider tree, archive and local module',async t=>{
  const f = await makeFixture(t), api = createCandidateAdmission(f.host);
  const {independent:e,archive,ciPolicy,crf} = f.data;
  const mutate = async (obj,key,value)=>{
    const original = obj[key];
    obj[key] = value;
    try { await denied(api.verify(f.candidate)); } finally { obj[key] = original; }
  };
  for (const field of ['skipped','failed','cancelled','passed']) await mutate(e.report.suites[0],field,1);
  await mutate(e.report,'jobId','1000');
  await mutate(e,'bytes',Buffer.from('other build'));
  await mutate(e,'test',f.executor(TESTS,e.test.body));
  await mutate(e,'test',e.build);
  await mutate(e,'build',null);
  await mutate(archive,'artifact',Buffer.from('other archive'));
  await mutate(ciPolicy,'sourceTree','1'.repeat(40));
  await mutate(ciPolicy.ciPin,'executionAttempt','3');
  await mutate(crf,'identityStatement',null);
  assert.equal((await api.verify(f.candidate)).status,'CANDIDATE_VALID');
  await appendFile(crf.checkout+'/source.mjs','// changed');
  await denied(api.verify(f.candidate));
});

test('rechecks authority after asynchronous evidence retrieval',async t=>{
  const f = await makeFixture(t);
  f.host.readIndependentEvidence = async ()=>{
    f.data.p.registryRevision++;
    return f.data.independent;
  };
  await denied(createCandidateAdmission(f.host).verify(f.candidate));
});

async function setup(t,runWorkers=false) {
  const {poolFor} = await import('./integration/inference-fixture.mjs');
  const f = await makeFixture(t,undefined,runWorkers);
  const schema = 'test_'+randomBytes(16).toString('hex');
  const admin = poolFor(schema);
  const roles = [], pools = [];
  await admin.query('CREATE SCHEMA '+schema);
  t.after(async()=>{
    await Promise.all(pools.map(p=>p.end()));
    try {
      await admin.query('DROP SCHEMA '+schema+' CASCADE');
      for (const role of roles) await admin.query('DROP ROLE '+role);
    } finally { await admin.end(); }
  });
  for (const file of ['0005_omega_postgres_journal','0010_crf_proof','0011_crf_verified_evidence','0012_crf_evidence_roles',
    '0013_sovereign_nonce','0022_candidate_admission','0023_candidate_omega']) {
    await admin.query(await readFile(new URL('../../kratt-core/migrations/'+file+'.sql',import.meta.url),'utf8'));
  }
  async function writer(tenant,access='proof_writer') {
    const role = 'atc_'+randomBytes(8).toString('hex'), password = randomBytes(22).toString('hex');
    await admin.query("CREATE ROLE "+role+" LOGIN PASSWORD '"+password+"'");
    roles.push(role);
    await admin.query("SELECT crf_bind_evidence_login($1::regrole,$2,$3)",[role,tenant,access]);
    if (access==='verifier') {
      await admin.query('GRANT SELECT ON candidate_ledger,candidate_epoch,candidate_admission_policy,candidate_admission,sovereign_nonce,omega_journal_entries,omega_journal_heads,candidate_omega_outbox,candidate_receipt_signature TO '+role);
    } else {
      await admin.query('GRANT SELECT, INSERT, UPDATE(state,consumed_ms,execution_digest) ON sovereign_nonce TO '+role);
      await admin.query('GRANT SELECT, INSERT ON candidate_admission TO '+role);
      await admin.query('GRANT SELECT, UPDATE(lock_guard) ON candidate_admission_policy TO '+role);
      await admin.query('GRANT SELECT ON candidate_ledger TO '+role);
      await admin.query('GRANT SELECT, UPDATE(lock_guard) ON candidate_epoch TO '+role);
      await admin.query('GRANT SELECT, UPDATE(sequence,hash) ON omega_journal_heads TO '+role);
      await admin.query('GRANT SELECT,INSERT ON omega_journal_entries,candidate_omega_outbox,candidate_receipt_signature TO '+role);
    }
    const url = new URL(db);
    url.username = role; url.password = password;
    const {Pool} = await import('pg');
    const pool = new Pool({connectionString:url.href,options:'-c search_path='+schema});
    pools.push(pool);
    return {pool,url:url.href};
  }
  const p = f.data.p;
  await admin.query(`INSERT INTO candidate_admission_policy
    (tenant,revision,policy_digest,registry_revision,registry_digest,trust_revision)
    VALUES ($1,$2,$3,$4,$5,$6)`,[p.tenant,p.revision,digest(POLICY,p),p.registryRevision,p.registryDigest,p.trustRevision]);
  await admin.query('INSERT INTO omega_journal_heads(journal_id) VALUES($1)',[p.assurance.ledgerId]);
  await admin.query('INSERT INTO candidate_ledger VALUES($1,$2)',[p.tenant,p.assurance.ledgerId]);
  await admin.query('INSERT INTO candidate_epoch(tenant,epoch,boot,checkpoint_digest) VALUES($1,1,pg_postmaster_start_time(),$2)',
    [p.tenant,digest('candidate-ledger-checkpoint-v1',f.data.checkpoint)]);
  const {pool,url} = await writer(p.tenant);
  f.host.pool = pool;
  const api = createCandidateAdmission(f.host), ledger = createPostgresNonceLedger(f.host);
  const v = await api.verify(f.candidate);
  assert.equal(v.status,'CANDIDATE_VALID');
  async function bind(change) {
    const grant = f.grant(v.binding,change);
    assert.equal((await ledger.issue(grant.nonce)).status,'ISSUED');
    assert.equal((await ledger.bind(grant.nonce)).status,'BOUND');
    return grant;
  }
  const status = async g => (await ledger.inspect({tenant:p.tenant,nonceId:g.nonce.body.nonceId})).status;
  const count = async ()=> (await pool.query('SELECT * FROM candidate_admission')).rowCount;
  const admit = g => api.admit(f.candidate,g.nonce,g.approval);
  const worker = (mode,g)=>new Promise((resolve,reject)=>{
    const child = fork(new URL('./integration/candidate-worker.mjs',import.meta.url),[],{
      serialization:'advanced',timeout:20000,execArgv:[],env:{PATH:process.env.PATH,KRATT_INFERENCE_TEST_DATABASE_URL:url}});
    let response;
    child.once('error',reject);
    child.once('message',r=>{ response=r; });
    child.once('exit',code=>resolve({code,response}));
    child.send({mode,schema,data:f.data,candidate:f.candidate,...g});
  });
  return {...f,admin,api,ledger,bind,status,count,admit,worker,writer,pool,schema,roles,pools,url};
}

pg('ATC scope, policy, trust, independent grant, revocation and terminal replay fences',async t=>{
  const f = await setup(t);
  const other = digest('other','unapproved');
  for (const change of [{manifestDigest:other},{policyDigest:other},{operation:'sandbox.verify'},{evidenceDigest:other}]) {
    const g = await f.bind(change);
    await denied(f.admit(g));
    assert.equal(await f.status(g),'BOUND');
  }
  const g = await f.bind(), h = await f.bind();
  await denied(f.admit({...g,approval:h.approval}));
  await denied(f.admit({...g,approval:f.executor(APPROVAL,g.approval.body)}));
  await denied(f.admit({...g,approval:f.root(APPROVAL,{...g.approval.body,tenant:'other'})}));
  await denied(f.admit({...g,approval:f.root(APPROVAL,{...g.approval.body,decision:'APPROVE_RUNTIME'})}));
  assert.equal((await f.ledger.consume(g.nonce,other)).status,'DENY');
  const key = {tenant:f.host.tenant,nonceId:g.nonce.body.nonceId};
  assert.equal((await f.ledger.revoke(key)).status,'REVOKED');
  await denied(f.admit(g));
  assert.equal(await f.status(g),'REVOKED');
  assert.equal(await f.count(),0);
  await f.admin.query('UPDATE candidate_admission_policy SET revision=revision+1, policy_digest=$1',[other]);
  await denied(f.admit(h));
  assert.equal(await f.status(h),'BOUND');
  await assert.rejects(f.admin.query('UPDATE candidate_admission_policy SET revision=1'),{code:'42501'});
});

pg('ATC concurrent independent processes admit once, isolate tenants and preserve immutable receipt',async t=>{
  const f = await setup(t), g = await f.bind();
  const results = await Promise.all(Array.from({length:4},()=>f.worker('race',g)));
  assert.ok(results.every(x=>x.code===0));
  const accepted = results.filter(x=>x.response.status==='CANDIDATE_ADMITTED');
  assert.equal(accepted.length,1);
  assert.equal(results.filter(x=>x.response.status==='DENY').length,3);
  assert.equal(await f.count(),1);
  assert.equal(await f.status(g),'CONSUMED');
  const {receipt,receiptDigest} = noRights(accepted[0].response);
  noRights(receipt);
  assert.equal(receiptDigest,digest(receipt.schema,receipt));
  await denied(f.admit(g));
  const second = await f.bind();
  await denied(f.admit(second));
  assert.equal(await f.status(second),'BOUND');
  await denied(f.api.recover(second.nonce,second.approval));
  const other = await f.writer('tenant-b');
  assert.equal((await other.pool.query('SELECT * FROM candidate_admission')).rowCount,0);
  assert.equal((await other.pool.query('SELECT * FROM candidate_admission_policy')).rowCount,0);
  await assert.rejects(f.pool.query('UPDATE candidate_admission_policy SET revision=9'),{code:'42501'});
  await assert.rejects(f.admin.query('TRUNCATE candidate_admission'),{code:'0A000'});
  for (const q of ['DELETE FROM candidate_admission','TRUNCATE candidate_admission CASCADE',
    "UPDATE candidate_admission SET receipt='{}'"]) await assert.rejects(f.admin.query(q),{code:'42501'});
  assert.equal(await f.count(),1);
  console.log('ATC_POSTGRES_RACE contenders=4 admitted=1 records=1');
});

pg('ATC pre-commit crash rolls back, post-commit crash recovers from another process',async t=>{
  const f = await setup(t), g = await f.bind();
  assert.equal((await f.worker('before',g)).code,71);
  assert.equal(await f.status(g),'BOUND');
  assert.equal(await f.count(),0);
  assert.equal((await f.worker('after',g)).code,72);
  const read = await f.worker('recover',g);
  assert.equal(read.code,0);
  assert.equal(noRights(read.response).status,'RECOVERED_HISTORY');
  const again = await f.api.recover(g.nonce,g.approval);
  assert.deepEqual(again,read.response);
  assert.equal(await f.status(g),'CONSUMED');
  await denied(f.admit(g));
  await denied(f.api.recover(g.nonce,{...g.approval,signature:'changed'}));
  assert.equal(await f.count(),1);
  console.log('ATC_CRASH_RECOVERY before=rollback after=historical records=1');
});

pg('ATC lost COMMIT return discards connection, reads back once and never repeats the write',async t=>{
  const f = await setup(t), g = await f.bind();
  let writes = 0;
  f.host.pool = {query:(...args)=>f.pool.query(...args),connect:async()=>{
    const db = await f.pool.connect();
    return {release:discard=>db.release(discard),async query(sql,...args) {
      const result = await db.query(sql,...args);
      if (sql==='COMMIT') { writes++; throw Error('SIMULATED_RESPONSE_LOSS'); }
      return result;
    }};
  }};
  const result = await f.admit(g);
  assert.equal(noRights(result).status,'RECOVERED_HISTORY');
  assert.deepEqual(result,await f.api.recover(g.nonce,g.approval));
  await denied(f.admit(g));
  assert.equal(writes,1);
  assert.equal(await f.count(),1);
});

pg('ATC expiry and revocation during lock waits fail closed',async t=>{
  const f = await setup(t);
  for (const revoke of [true,false]) {
    const g = await f.bind(revoke ? {} : {expiresAt:Date.now()+850});
    const blocker = await f.admin.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT * FROM sovereign_nonce WHERE nonce_id=$1 FOR UPDATE',[g.nonce.body.nonceId]);
      const pending = f.admit(g);
      if (revoke) await blocker.query("UPDATE sovereign_nonce SET state='REVOKED' WHERE nonce_id=$1",[g.nonce.body.nonceId]);
      else await blocker.query('SELECT pg_sleep(1)');
      await blocker.query('COMMIT');
      await denied(pending);
    } finally { blocker.release(true); }
    assert.equal(await f.count(),0);
  }
});

test('registry requirements outside the supported evidence profile cannot be silently ignored',async t=>{
  const f = await makeFixture(t,['source','unavailable-review']);
  await denied(createCandidateAdmission(f.host).verify(f.candidate));
});

pg('ATC deferred COMMIT failure cannot leave a receipt or consume the nonce',async t=>{
  const f = await setup(t), g = await f.bind();
  await f.admin.query(`CREATE FUNCTION refuse_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'TEST_DEFERRED_ROLLBACK'; END $$;
    CREATE CONSTRAINT TRIGGER refuse_insert AFTER INSERT ON candidate_admission
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION refuse_receipt()`);
  const result = await f.admit(g);
  assert.equal(result.status,'DENY');
  assert.equal(result.reason,'COMMIT_UNCONFIRMED');
  assert.equal(result.outcome,'ADMISSION_ABORTED');
  assert.equal(await f.status(g),'BOUND');
  assert.equal(await f.count(),0);
  await denied(f.api.recover(g.nonce,g.approval));
});

pg('ATC current registry floor rotates while admission waits and rejects the previous revision',async t=>{
  const f = await setup(t), g = await f.bind();
  const blocker = await f.admin.connect();
  try {
    await blocker.query('BEGIN');
    await blocker.query(`UPDATE candidate_admission_policy SET revision=revision+1,registry_revision=registry_revision+1,
      policy_digest=$1,registry_digest=$2`,[digest('p','new'),digest('r','new')]);
    const pending = f.admit(g);
    await blocker.query('SELECT pg_sleep(0.25)');
    await blocker.query('COMMIT');
    await denied(pending);
  } finally { blocker.release(true); }
  assert.equal(await f.count(),0);
  assert.equal(await f.status(g),'BOUND');
});

pg('G004-INV-06 challenge display requires a bound nonce and an independent human key',async t=>{
  const f=await setup(t), g=await f.bind();
  const review=await f.api.review(f.candidate,g.nonce);
  assert.equal(review.status,'HUMAN_APPROVAL_PENDING');
  assert.equal(review.nonceDigest,g.approval.body.nonceDigest);
  assert.equal(review.tupleDigest,digest('candidate-trust-tuple-v1',review.tuple));
  assert.equal(review.approval,undefined);
  assert.equal(await f.count(),0);
  await denied(f.admit({...g,approval:f.root(APPROVAL,g.approval.body)}));
  await denied(f.admit({...g,approval:f.human(APPROVAL,{...g.approval.body,tenant:'other'})}));
  await denied(f.admit({...g,approval:f.human(APPROVAL,{...g.approval.body,decision:'DISPATCH'})}));
  assert.equal(await f.status(g),'BOUND');
});

pg('G004-INV-07 database rejects orphan consumption and preserves other operations',async t=>{
  const f=await setup(t),g=await f.bind();
  const hash=digest('test',1);
  await assert.rejects(f.pool.query("UPDATE sovereign_nonce SET state='CONSUMED',consumed_ms=issued_ms,execution_digest=$1 WHERE nonce_id=$2",
    [hash,g.nonce.body.nonceId]),{code:'23514'});
  assert.equal(await f.status(g),'BOUND');
  await assert.rejects(f.admin.query("UPDATE sovereign_nonce SET purpose='other'"),{code:'42501'});
  const h=await f.bind({operation:'sandbox.verify'});
  assert.equal((await f.ledger.consume(h.nonce,hash)).status,'CONSUMED');
  assert.equal(await f.count(),0);
});

pg('G004-INV-08 unknown COMMIT and failed readback stay uncertain until authoritative recovery',async t=>{
  const f=await setup(t), g=await f.bind();
  let commits=0;
  f.host.pool={query:async()=>{throw Error('NO_PRIMARY');},connect:async()=>{
    const db=await f.pool.connect();
    return {release:d=>db.release(d),async query(sql,...args){
      const result=await db.query(sql,...args);
      if(sql==='COMMIT'){ commits++; throw Error('FAULT_AFTER_COMMIT'); }
      return result;
    }};
  }};
  assert.equal((await f.admit(g)).outcome,'RECOVERY_REQUIRED');
  assert.equal(commits,1);
  f.host.pool=f.pool;
  assert.equal((await f.api.recover(g.nonce,g.approval)).outcome,'RECOVERED_HISTORY');
  assert.equal(await f.count(),1);
});

pg('G004-INV-09 same fingerprint retrieves history after expiry and conflicting operation is denied',async t=>{
  const f=await setup(t),g=await f.bind({expiresAt:Date.now()+1600});
  const submit=(c,n=g.nonce,a=g.approval)=>f.api.submit(c,n,a);
  assert.equal((await submit(f.candidate)).outcome,'ADMISSION_COMMITTED');
  await f.admin.query('SELECT pg_sleep(1.7)');
  assert.equal((await submit(f.candidate)).outcome,'RECOVERED_HISTORY');
  assert.equal((await submit({...f.candidate,estimateJson:'{}'})).reason,'IDEMPOTENCY_CONFLICT');
  const other=f.grant((await f.api.verify(f.candidate)).binding,{nonceId:g.nonce.body.nonceId});
  assert.equal((await submit(f.candidate,other.nonce,other.approval)).reason,'NONCE_ALREADY_CONSUMED');
  assert.equal(await f.count(),1);
});

pg('G004-INV-12 transaction cuts roll back nonce, head, event, receipt and outbox together',async t=>{
  const f=await setup(t),g=await f.bind();
  for (const cut of ['INSERT INTO omega_journal_entries','UPDATE omega_journal_heads','UPDATE sovereign_nonce','INSERT INTO candidate_admission','COMMIT']) {
    let hit=false;
    f.host.pool={connect:async()=>{
      const c=await f.pool.connect();
      return {release:d=>c.release(d),async query(sql,...args){
        if(sql==='COMMIT'){hit=true;throw Error('INJECT_BEFORE_COMMIT');}
        const result=await c.query(sql,...args);
        if (sql.trim().startsWith(cut)) {hit=true; throw Error('INJECT_AFTER_WRITE');}
        return result;
      }};
    }};
    const r=await f.admit(g);
    assert.ok(hit,cut);
    assert.equal(r.outcome,cut==='COMMIT'?'RECOVERY_REQUIRED':'ADMISSION_ABORTED',cut);
    assert.equal(await f.status(g),'BOUND');
    for (const table of ['candidate_admission','candidate_omega_outbox','omega_journal_entries','candidate_receipt_signature'])
      assert.equal((await f.pool.query('SELECT * FROM '+table)).rowCount,0);
    assert.equal((await f.pool.query('SELECT sequence FROM omega_journal_heads')).rows[0].sequence,0);
  }
});

pg('G004-INV-13 quarantined boot and missing epoch cannot admit',async t=>{
  const f=await setup(t),g=await f.bind();
  await f.admin.query("UPDATE candidate_epoch SET boot=boot-interval '1 second'");
  const boot=await f.admit(g);
  assert.equal(boot.status,'DENY');
  assert.equal(boot.reason,'POLICY_OR_NONCE');
  await f.admin.query('DELETE FROM candidate_epoch');
  await denied(f.admit(g));
  assert.equal(await f.status(g),'BOUND');
  await assert.rejects(f.pool.query('UPDATE candidate_epoch SET boot=pg_postmaster_start_time()'),{code:'42501'});
});

pg('G004-INV-14 trust rotation ordered before a waiting admission defeats stale caches',async t=>{
  const f=await setup(t),g=await f.bind();
  const c=await f.admin.connect();
  try {
    await c.query('BEGIN');
    await c.query('UPDATE candidate_admission_policy SET revision=revision+1,trust_revision=trust_revision+1,policy_digest=$1',
      [digest('rotation','v2')]);
    const request=f.admit(g);
    await c.query('SELECT pg_sleep(0.25)');
    await c.query('COMMIT');
    await denied(request);
  } finally { c.release(true); }
  assert.equal(await f.status(g),'BOUND');
});

import { createCandidateReceiptService,SIGNATURE } from '../src/omega/candidate-receipt.mjs';

async function receiptFixture(f) {
  const {pool:reader,url}=await f.writer(f.host.tenant,'verifier');
  const archive={...f.host,issuerSourceSha:f.data.p.assurance.issuerSourceSha};
  const options={reader,writer:f.pool,archive,current:f.host,issue:body=>
    f.issuer(SIGNATURE,{...body,issuedAt:Date.now(),expiresAt:Date.now()+90000})};
  return {reader,url,options,...createCandidateReceiptService(options)};
}

pg('G004-INV-10/11/15/16 committed signature, separate read-only process and revocation history',async t=>{
  const f=await setup(t,true), g=await f.bind(), service=await receiptFixture(f);
  const proof={...g,candidate:f.candidate};
  let calls=0;
  const unavailable=createCandidateReceiptService({...service.options,issue:()=>{ calls++; throw Error('offline'); }});
  assert.equal((await unavailable.finalize(digest('provisional',1),proof)).status,'UNVERIFIED');
  assert.equal(calls,0);
  const r=await f.admit(g);
  assert.equal(r.receiptState,'COMMITTED_RECEIPT_PENDING');
  const hash=r.receiptDigest;
  assert.equal((await unavailable.finalize(hash,proof)).status,'UNVERIFIED');
  assert.equal(calls,1);
  assert.equal((await service.verify(hash,proof)).status,'COMMITTED_RECEIPT_PENDING');
  await assert.rejects(service.reader.query('UPDATE omega_journal_heads SET sequence=0'),{code:'42501'});
  const forged=createCandidateReceiptService({...service.options,issue:body=>({
    ...service.options.issue(body),signature:'invalid'})});
  assert.equal((await forged.finalize(hash,proof)).status,'UNVERIFIED');
  assert.equal((await f.pool.query('SELECT * FROM candidate_receipt_signature')).rowCount,0);
  const signed=await Promise.all([service.finalize(hash,proof),service.finalize(hash,proof)]);
  for(const result of signed) {
    assert.equal(noRights(result).status,'COMMITTED_RECEIPT_VERIFIED');
    assert.equal(result.currentTrustValidity,true);
    assert.equal(result.currentEligibility,false);
  }
  assert.deepEqual(signed[0].signature,signed[1].signature);
  assert.equal((await service.verify(hash,{...proof,approval:{...g.approval,signature:'invalid'}})).status,'UNVERIFIED');
  const independent=await new Promise((resolve,reject)=>{
    const child=fork(new URL('./integration/candidate-verifier.mjs',import.meta.url),[],{
      serialization:'advanced',timeout:20000,execArgv:[],env:{PATH:process.env.PATH,KRATT_INFERENCE_TEST_DATABASE_URL:service.url}});
    let result;
    child.once('error',reject);
    child.once('message',r=>{result=r;});
    child.once('exit',code=>code===0?resolve(result):reject(Error('VERIFIER_EXIT')));
    child.send({schema:f.schema,data:f.data,hash,proof});
  });
  assert.deepEqual(independent,signed[0]);
  const original=f.host.trust;
  for(const keyId of ['human-fixture','genesis-witness','rastik-witness','root','receipt-fixture','toepaera-witness']) {
    const snapshot=structuredClone(f.data.snapshot);
    snapshot.keys.find(k=>k.keyId===keyId).revoked=true;
    f.host.trust=createTrustStore(snapshot,{minimumRevision:4});
    const revoked=await service.verify(hash,proof);
    assert.equal(revoked.historicalAdmissionValidity,true,keyId);
    assert.equal(revoked.currentTrustValidity,false,keyId);
  }
  f.host.trust=original;
  await f.admin.query('UPDATE candidate_admission_policy SET revision=revision+1,trust_revision=trust_revision+1,policy_digest=$1',
    [digest('rotate','revoked')]);
  const after=await service.verify(hash,proof);
  assert.equal(after.historicalAdmissionValidity,true);
  assert.equal(after.currentTrustValidity,false);
  assert.equal(after.currentEligibility,false);
  const other=await f.writer('different','verifier');
  for(const table of ['candidate_admission','sovereign_nonce','omega_journal_entries','candidate_omega_outbox','candidate_receipt_signature']) {
    assert.equal((await f.pool.query('SELECT * FROM '+table)).rowCount,1);
    assert.equal((await other.pool.query('SELECT * FROM '+table)).rowCount,0);
  }
  assert.equal((await f.pool.query('SELECT * FROM candidate_omega_outbox WHERE dispatch_allowed')).rowCount,0);
  console.log('G004_SYNTHETIC_SINGLETON admission=1 consumed=1 event=1 outbox=1 payload=1 finalized=1 dispatch=0');
});

pg('G004-INV-13 stale or absent external checkpoint cannot silently resume admission',async t=>{
  const f=await setup(t), g=await f.bind();
  const cp=f.data.checkpoint;
  for (const tamper of [null,{...cp,signature:'x'},{...cp,body:{...cp.body,epoch:2}}]) {
    f.host.readCheckpoint=()=>tamper;
    await denied(f.admit(g));
  }
  f.host.readCheckpoint=()=>cp;
  f.host.minimumEpoch=2;
  await denied(f.admit(g));
  assert.equal(await f.status(g),'BOUND');
  f.host.minimumEpoch=1;
  const {fenceCheckpoint}=await import('../src/omega/candidate-checkpoint.mjs');
  const fakeHead={query:async (sql,...args)=>sql.includes('SELECT sequence,hash') ?
    {rows:[{sequence:0,hash:'f'.repeat(64)}]} : f.pool.query(sql,...args)};
  await assert.rejects(fenceCheckpoint(fakeHead,cp,{epoch:'1',checkpoint_digest:digest('candidate-ledger-checkpoint-v1',cp)},
    f.host,f.data.p.assurance.ledgerId,Date.now()),/CHECKPOINT_UNVERIFIED/);
  const result=await f.admit(g);
  assert.equal(result.outcome,'ADMISSION_COMMITTED');
  await assert.rejects(fenceCheckpoint(f.pool,cp,{epoch:'1',checkpoint_digest:result.receipt.checkpointDigest},
    f.host,f.data.p.assurance.ledgerId,Date.now()),/CHECKPOINT_UNVERIFIED/);
});

pg('G004-INV-08 primary terminates the connection before COMMIT and aborts all effects',async t=>{
  const f=await setup(t),g=await f.bind();
  let killed=false;
  f.host.pool={connect:async()=>{
    const c=await f.pool.connect();
    c.on('error',()=>{});
    return {release:d=>c.release(d),async query(sql,...args){
      const result=await c.query(sql,...args);
      if (sql.startsWith('INSERT INTO candidate_admission')) {
        const kill=await f.admin.query('SELECT pg_terminate_backend($1,3000) AS done',[c.processID]);
        killed=kill.rows[0].done;
      }
      return result;
    }};
  }};
  const r=await f.admit(g);
  assert.equal(killed,true);
  assert.equal(r.status,'DENY');
  assert.equal(await f.count(),0);
  assert.equal(await f.status(g),'BOUND');
});

for (const contenders of [2,8,32]) pg('G004-INV-11 competing submissions '+contenders,async t=>{
  const f=await setup(t),g=await f.bind();
  const started=performance.now(), cpu=process.cpuUsage();
  const times=[];
  const results=await Promise.all(Array.from({length:contenders},async()=>{
    const start=performance.now();
    const r=await f.api.submit(f.candidate,g.nonce,g.approval);
    times.push(performance.now()-start);
    return r;
  }));
  assert.equal(results.filter(r=>r.outcome==='ADMISSION_COMMITTED').length,1);
  assert.equal(results.filter(r=>r.outcome==='RECOVERED_HISTORY').length,contenders-1);
  assert.equal(new Set(results.map(r=>r.receiptDigest)).size,1);
  assert.equal(await f.count(),1);
  console.log('G004_RACE '+JSON.stringify({contenders,poolMax:f.pool.options.max,elapsedMs:performance.now()-started,
    cpuMicroseconds:process.cpuUsage(cpu),peakRssKiB:process.resourceUsage().maxRSS,timesMs:times}));
});

pg('G004 migration refuses outstanding legacy nonces and upgrades after explicit revocation',async t=>{
  const {poolFor}=await import('./integration/inference-fixture.mjs');
  const schema='test_'+randomBytes(16).toString('hex');
  const pool=poolFor(schema);
  const db=await pool.connect();
  const apply=async file=>db.query(await readFile(new URL('../../kratt-core/migrations/'+file+'.sql',import.meta.url),'utf8'));
  try {
    await db.query('CREATE SCHEMA '+schema);
    for(const file of ['0005_omega_postgres_journal','0010_crf_proof','0011_crf_verified_evidence',
      '0012_crf_evidence_roles','0013_sovereign_nonce','0022_candidate_admission']) await apply(file);
    await db.query("INSERT INTO sovereign_nonce(tenant,nonce_id,request_id,challenge,binding,issued_ms,expires_ms,state) VALUES ('legacy','n','r',repeat('a',64),$1,1,2,'ISSUED')",[digest('legacy',1)]);
    await assert.rejects(apply('0023_candidate_omega'),/DRAIN_LEGACY_PENDING_GRANTS/);
    await db.query('ROLLBACK');
    await db.query("UPDATE sovereign_nonce SET state='REVOKED'");
    await apply('0023_candidate_omega');
    assert.equal((await db.query('SELECT state FROM sovereign_nonce')).rows[0].state,'REVOKED');
    assert.equal((await db.query('SELECT * FROM candidate_epoch')).rowCount,0);
  } finally {
    db.release(true);
    try { await pool.query('DROP SCHEMA '+schema+' CASCADE'); } finally { await pool.end(); }
  }
});

test('G004 admission unavailable cannot be reported as a rollback',async t=>{
  const f=await makeFixture(t);
  f.host.pool={connect:async()=>{throw Error('offline');}};
  const api=createCandidateAdmission(f.host);
  const g=f.grant((await api.verify(f.candidate)).binding);
  assert.equal((await api.submit(f.candidate,g.nonce,g.approval)).outcome,'ADMISSION_UNAVAILABLE');
});
