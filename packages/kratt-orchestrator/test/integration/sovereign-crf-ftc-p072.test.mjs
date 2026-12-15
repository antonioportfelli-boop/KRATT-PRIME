import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { createCrfProofStore } from '../../src/omega/sovereign-crf-store.mjs';
import { createPostgresOmegaJournal, createPostgresOmegaJournalReader } from '../../../kratt-core/src/postgres-omega-journal.mjs';
import { createOmegaPhase3Runtime } from '../../src/omega/phase3-attestation.mjs';
import { digest } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { gebFixture } from '../fixtures/sovereign-geb.mjs';

const url=process.env.KRATT_INFERENCE_TEST_DATABASE_URL;
test('FTC P0.7.2 commits only source-bound receipt and OMEGA journal evidence',{skip:!url},async()=>{
  const admin=new pg.Pool({connectionString:url,max:3});
  const schema='ftc_'+randomBytes(8).toString('hex');
  let pool,created=false,activeGebHost=null;
  try {
    assert.equal((await admin.query('SELECT current_database() AS name')).rows[0].name,'kratt_inference_test');
    await admin.query('CREATE SCHEMA '+schema); created=true;
    const open=()=>new pg.Pool({connectionString:url,options:'-c search_path='+schema,max:6});
    pool=open();
    await pool.query(readFileSync(new URL('../../../kratt-core/migrations/0005_omega_postgres_journal.sql',import.meta.url),'utf8'));
    await pool.query(readFileSync(new URL('../../../kratt-core/migrations/0010_crf_proof.sql',import.meta.url),'utf8'));
    await pool.query(readFileSync(new URL('../../../kratt-core/migrations/0011_crf_verified_evidence.sql',import.meta.url),'utf8'));

    const f=gebFixture(),tenant=f.tenant;
    const manifest=JSON.parse(readFileSync(new URL('../../../../architecture/sovereign-crf-candidate.json',import.meta.url),'utf8'));
    manifest.tenant=tenant;
    manifest.releaseId='ftc-p072-integration';
    for(const role of ['goliath-os','kratt-prime']){
      const component=manifest.components.find(x=>x.id===role);
      component.candidates[0].sha=f.pins[role];
      component.selected={...component.candidates[0]};
    }
    const verifierIdentity={...f.verifierIdentity,isRevoked:()=>false};
    const hostSnapshot=()=>({
      tenant,minimumRevision:1,rootSourceSha:f.pins.ARHIDEKT,now:f.now,trust:f.trust,
      gebHost:activeGebHost,verifierIdentity
    });
    const accountId=f.accountId;
    const journal=createPostgresOmegaJournal({pool,journalId:accountId});
    await pool.query('INSERT INTO omega_journal_heads(journal_id,sequence,hash) VALUES($1,0,$2)',
      [accountId,'0'.repeat(64)]);
    const journalReader=createPostgresOmegaJournalReader({pool,journalId:accountId});
    const proofStore=createCrfProofStore({pool,tenant,hostSnapshot,journalReader,journalId:accountId});
    const approval=f.signed('crf-release-approval','ARHIDEKT',{
      tenant,manifestDigest:digest('crf-release',manifest),revision:manifest.revision,decision:'APPROVE_SOURCE_SELECTION'
    });
    const challenge=await proofStore.issue(manifest,approval,'goliath-os','kratt-prime');
    assert.equal(challenge.status,'CHALLENGE_ISSUED');

    const request=f.request('ftc-task-1',{challenge:challenge.nonce});
    activeGebHost=request.host;
    const omega=createOmegaPhase3Runtime({
      store:journal,authority:f.authority,accountId:f.accountId,capacityUnits:1,
      sourceCommit:f.sourceCommit,now:()=>f.now,enabled:true,attestation:f.attestation
    });
    const execution=await omega.process(request.prepared.task,request.credential);
    assert.equal(execution.status,'COMPLETED',JSON.stringify(execution));
    const signed=await omega.attest(request.prepared.task,request.credential);
    assert.equal(signed.status,'SIGNED_LOCAL_ATTESTATION');

    const observation={
      source:'goliath-os',destination:'kratt-prime',challenge:challenge.nonce,
      receiptDigest:execution.receipt.receiptDigest,manifestDigest:approval.body.manifestDigest
    };
    const observationDigest=digest('crf-link-observation',observation);
    const statements=Object.fromEntries(['source','destination'].map(side=>{
      const role=observation[side];
      return [side,f.signed('crf-link-observation',role,{tenant,role,observationDigest})];
    }));
    const receiptInput={hello:request.hello,candidate:request.candidate,bundle:signed.bundle,observation};
    const outcome=await proofStore.consumeVerifiedEvidence(manifest,approval,observation,statements,receiptInput);
    assert.equal(outcome.status,'CRF_VERIFIED_EVIDENCE_COMMITTED',JSON.stringify(outcome));
    assert.equal(outcome.receiptVerified,true);
    assert.equal(outcome.journalInclusionVerified,true);
    assert.equal(outcome.nonceConsumed,true);
    assert.equal(outcome.admission,'DENY');
    assert.equal(outcome.runtimeVerified,false);
    assert.equal((await pool.query('SELECT count(*) FROM crf_verified_evidence WHERE tenant=$1',[tenant])).rows[0].count,'1');
    assert.equal((await pool.query('SELECT count(*) FROM crf_challenge WHERE tenant=$1 AND consumed_at IS NOT NULL',[tenant])).rows[0].count,'1');

    const replay=await proofStore.consumeVerifiedEvidence(manifest,approval,observation,statements,receiptInput);
    assert.equal(replay.status,'BLOCKED');
    assert.equal((await pool.query('SELECT count(*) FROM crf_verified_evidence WHERE tenant=$1',[tenant])).rows[0].count,'1');
    console.log('CRF_FEDERATED_TRUST_CHAIN_CONFIRMED');
  } finally {
    if(pool) await pool.end();
    if(created) await admin.query('DROP SCHEMA '+schema+' CASCADE');
    await admin.end();
  }
});
