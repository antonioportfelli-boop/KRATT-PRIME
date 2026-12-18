import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {createTrustStore,digest,signStatement} from '../src/sovereign-cia-trust.mjs';
import {KRATT_SCHEMA_VERSION} from '../src/contracts.mjs';
import {CONTRADICTION_KIND,evaluateTypedContradiction as evaluate} from '../src/sovereign-typed-contradiction.mjs';
const now=Date.parse('2026-12-18T00:00:00Z'),tenant='tenant-a',sha='a'.repeat(40),artifact='sha256:'+'b'.repeat(64);
function fixture(revoked=false){
 const keys=[generateKeyPairSync('ed25519'),generateKeyPairSync('ed25519')];
 const sources=['toepaera','rastik'].map((component,i)=>({sourceType:'ci',sourceId:'ci-'+i,component,sourceSha:String(i+1).repeat(40),keyId:'key-'+i}));
 const trust=createTrustStore({revision:1,keys:sources.map((s,i)=>({keyId:s.keyId,component:s.component,tenant,sourceSha:s.sourceSha,publicKeyPem:keys[i].publicKey.export({type:'spki',format:'pem'}),notBefore:now-100000,notAfter:now+100000,revoked:revoked&&i===1}))},{minimumRevision:1});
 const policy={tenant,subject:'repo-a',claimType:'TESTS_PASSED',revision:sha,artifactDigest:artifact,maxAgeMs:60000,minSources:2,sources};
 const queryDigest=digest('typed-evidence-query-v1',policy);
 const host={tenant,now,trust,policyDigest:queryDigest};
 function claim(i,result='VERIFIED',change={}){
  const s=sources[i],record={schema_version:KRATT_SCHEMA_VERSION,evidence_id:'evidence-'+i,subject:policy.subject,claim_type:policy.claimType,source:{source_type:s.sourceType,source_id:s.sourceId,revision:sha},observed_at:new Date(now-2000).toISOString(),verification_method:'ci-run',result,artifact_digest:artifact,metadata:{},...change};
  return signStatement(CONTRADICTION_KIND,{version:CONTRADICTION_KIND,keyId:s.keyId,tenant,issuedAt:now-1000,expiresAt:now+10000,queryDigest,record},keys[i].privateKey);
 }
 return {policy,host,claim,run:statements=>evaluate({policy,host,statements})};
}
test('distinct signed typed sources support a claim but do not establish truth or authority',()=>{const f=fixture(),r=f.run([f.claim(0),f.claim(1)]);assert.equal(r.status,'CONSISTENT_SUPPORT');assert.equal(r.truthEstablished,false);assert.equal(r.admission,'DENY');assert.equal(r.counts.VERIFIED,2);});
test('contradictory signed evidence stays unresolved',()=>{const f=fixture();assert.equal(f.run([f.claim(0),f.claim(1,'REJECTED')]).status,'CONTRADICTORY');});
test('consistent rejection is not an execution decision',()=>{const f=fixture();assert.equal(f.run([f.claim(0,'REJECTED'),f.claim(1,'REJECTED')]).status,'CONSISTENT_REJECTION');});
test('missing and unavailable evidence never become rejection',()=>{const f=fixture();for(const x of [[],[f.claim(0)],[f.claim(0),f.claim(1,'UNAVAILABLE')]])assert.equal(f.run(x).status,'INSUFFICIENT_EVIDENCE');});
test('duplicate and equivocating source are blocked',()=>{const f=fixture();assert.equal(f.run([f.claim(0),f.claim(0)]).reason,'CLAIM_SOURCE_DUPLICATE');assert.equal(f.run([f.claim(0),f.claim(0,'REJECTED')]).reason,'CLAIM_SOURCE_EQUIVOCATION');});
test('different artifact and revision cannot be compared',()=>{const f=fixture();for(const c of [{artifact_digest:'sha256:'+'c'.repeat(64)},{source:{source_type:'ci',source_id:'ci-0',revision:'d'.repeat(40)}}])assert.equal(f.run([f.claim(0,'VERIFIED',c)]).status,'BLOCKED');});
test('stale and future observations are rejected even if signed',()=>{const f=fixture();for(const t of [now-61000,now+1000])assert.equal(f.run([f.claim(0,'VERIFIED',{observed_at:new Date(t).toISOString()})]).status,'BLOCKED');});
test('revoked issuer and changed signature body are rejected',()=>{const f=fixture(true);assert.equal(f.run([f.claim(0),f.claim(1)]).status,'BLOCKED');const g=fixture(),c=g.claim(0);c.body.record.result='REJECTED';assert.equal(g.run([c]).status,'BLOCKED');});
test('untrusted policy substitution is rejected',()=>{const f=fixture();f.policy.minSources=1;assert.equal(f.run([f.claim(0)]).reason,'CLAIM_POLICY_BINDING');});
