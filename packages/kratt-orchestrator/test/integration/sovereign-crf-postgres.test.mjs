import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { CIA_VERSION,digest,signStatement,createTrustStore } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { createCrfProofStore } from '../../src/omega/sovereign-crf-store.mjs';
const url=process.env.KRATT_INFERENCE_TEST_DATABASE_URL;
test('CRF PostgreSQL durable floor and one-time scoped proof', {skip:!url}, async()=>{
  const admin=new pg.Pool({connectionString:url,max:2});
  const schema='crf_'+randomBytes(8).toString('hex');
  let pool, created=false;
  try {
    assert.equal((await admin.query('SELECT current_database() AS name')).rows[0].name,'kratt_inference_test');
    await admin.query('CREATE SCHEMA '+schema); created=true;
    const open=()=>new pg.Pool({connectionString:url,options:'-c search_path='+schema,max:4});
    pool=open();
    await pool.query(readFileSync(new URL('../../../kratt-core/migrations/0010_crf_proof.sql',import.meta.url),'utf8'));
    const m=JSON.parse(readFileSync(new URL('../../../../architecture/sovereign-crf-candidate.json',import.meta.url),'utf8'));
    const tenant=m.tenant, roles=['ARHIDEKT','frame-9','goliath-os'];
    for(const role of roles.slice(1)){const c=m.components.find(c=>c.id===role);c.selected={...c.candidates[0]};}
    const keys=Object.fromEntries(roles.map(r=>[r,generateKeyPairSync('ed25519')]));
    const pins=Object.fromEntries(roles.map(r=>[r,r==='ARHIDEKT'?'a'.repeat(40):m.components.find(c=>c.id===r).selected.sha]));
    let now=Date.now();
    const trust=createTrustStore({revision:1,keys:roles.map(component=>({component,keyId:'key:'+component,tenant,
      sourceSha:pins[component],publicKeyPem:keys[component].publicKey.export({type:'spki',format:'pem'}),
      notBefore:now-1000,notAfter:now+240000,revoked:false}))},{minimumRevision:1});
    const hostSnapshot=()=>({tenant,minimumRevision:1,rootSourceSha:pins.ARHIDEKT,now,trust});
    const makeStore=()=>createCrfProofStore({pool,tenant,hostSnapshot});
    let store=makeStore();
    const signed=(kind,role,b)=>signStatement(kind,{version:CIA_VERSION,keyId:'key:'+role,tenant,issuedAt:now,expiresAt:now+120000,...b},keys[role].privateKey);
    const approve=x=>signed('crf-release-approval','ARHIDEKT',{manifestDigest:digest('crf-release',x),revision:x.revision,decision:'APPROVE_SOURCE_SELECTION'});
    const a=approve(m);
    const issue=(x=m,b=a)=>store.issue(x,b,'frame-9','goliath-os');
    const makeProof=q=>{
      const o={source:'frame-9',destination:'goliath-os',challenge:q.nonce,receiptDigest:'sha256:'+'c'.repeat(64),manifestDigest:q.manifestDigest};
      const s=Object.fromEntries(['source','destination'].map(side=>[side,signed('crf-link-observation',o[side],{role:o[side],observationDigest:digest('crf-link-observation',o)})]));
      return [o,s];
    };
    const q=await issue(); assert.equal(q.status,'CHALLENGE_ISSUED');
    const [o,s]=makeProof(q);
    await assert.rejects(pool.query('UPDATE crf_challenge SET receipt_digest=$3, observation_digest=$3 WHERE tenant=$1 AND nonce=$2',[tenant,q.nonce,o.receiptDigest]),{code:'23514'});
    assert.equal((await store.consume(m,a,{...o,receiptDigest:'sha256:'+'d'.repeat(64)},s)).status,'BLOCKED');
    const outcomes=await Promise.all([store.consume(m,a,o,s),store.consume(m,a,o,s)]);
    assert.deepEqual(outcomes.map(x=>x.status).sort(),['BLOCKED','DURABLE_DUAL_SIGNATURE_PROOF_ONLY']);
    assert.ok(outcomes.every(x=>x.admission==='DENY'&&!x.runtimeVerified));
    assert.equal(outcomes.find(x=>x.status.startsWith('DURABLE')).receiptVerified,false);
    await pool.end(); pool=open(); store=makeStore();
    assert.equal((await store.consume(m,a,o,s)).status,'BLOCKED');
    const conflicting={...m,releaseId:'conflicting-release'};
    assert.equal((await issue(conflicting,approve(conflicting))).reason,'CRF_RELEASE_CONFLICT');
    const old=await issue(); assert.equal(old.status,'CHALLENGE_ISSUED');
    const next={...m,revision:m.revision+1};
    assert.equal((await issue(next,approve(next))).status,'CHALLENGE_ISSUED');
    assert.equal((await store.consume(m,a,...makeProof(old))).reason,'CRF_RELEASE_CONFLICT');
    assert.equal((await issue()).reason,'CRF_RELEASE_CONFLICT');
    const na=approve(next), expiring=await issue(next,na), ep=makeProof(expiring);
    assert.equal(expiring.status,'CHALLENGE_ISSUED');
    now+=60001;
    assert.equal((await store.consume(next,na,...ep)).reason,'CRF_CHALLENGE');
    assert.equal(Number((await pool.query('SELECT count(*) FROM crf_challenge WHERE consumed_at IS NOT NULL')).rows[0].count),1);
    console.log('CRF_DURABLE_PROOF_CONFIRMED');
  } finally {
    if(pool) await pool.end();
    if(created) await admin.query('DROP SCHEMA '+schema+' CASCADE');
    await admin.end();
  }
});
