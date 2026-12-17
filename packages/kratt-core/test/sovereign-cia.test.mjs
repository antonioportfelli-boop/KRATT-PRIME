import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrimeStore } from '../src/prime-store.mjs';
import { canonicalTaskDigest } from '../src/policy.mjs';
import { CIA_VERSION, canonical, digest, signStatement, createTrustStore } from '../src/sovereign-cia-trust.mjs';
import { verifyCandidate, reserveCandidate, verifyPeerReceipt } from '../src/sovereign-cia-proof.mjs';

const now=Date.parse('2026-12-15T12:00:00Z');
const roles=['ARHIDEKT','goliath-os','frame-9','kratt-prime','cerberus','toepaera','pandora'];
const keys=Object.fromEntries(roles.map(r=>[r,generateKeyPairSync('ed25519')]));
const pins=Object.fromEntries(roles.map((r,i)=>[r,(i+1).toString(16).repeat(40)]));
const tenant='sandbox-a';
const window={issuedAt:now-1000,expiresAt:now+60000};
const body=(role,fields)=>({version:CIA_VERSION,keyId:'key:'+role,...window,...fields});
const signed=(kind,role,fields)=>signStatement(kind,body(role,fields),keys[role].privateKey);
function snapshot(){
 return {revision:2,keys:roles.map(component=>({keyId:'key:'+component,component,tenant,sourceSha:pins[component],
 publicKeyPem:keys[component].publicKey.export({format:'pem',type:'spki'}),notBefore:now-100000,notAfter:now+100000,revoked:false}))};
}
function fixture(){
 const task={schema_version:'kratt-prime/v0.1',task_id:'task-1',actor:'frame-9',action:'diagnostics.read',
 target:{resource_type:'device',resource_id:'device-1'},constraints:{},required_evidence:[{claim_type:'INTEGRATION_VERIFIED',subject:'device-1',required:true,revision:pins['frame-9']}],
 created_at:new Date(now-1000).toISOString(),requested_authority:[],status:'PENDING'};
 const context={schema_version:'kratt-prime/v0.1',authorities:['diagnostics-reader'],allowed_targets:[task.target],
 policies:[{action:'diagnostics.read',required_authority:'diagnostics-reader',target_types:['device'],side_effect_class:'READ_ONLY'}],
 evaluated_at:new Date(now-1000).toISOString(),expires_at:new Date(now+60000).toISOString(),kill_switch:false};
 const evidence=[{schema_version:'kratt-prime/v0.1',evidence_id:'evidence-1',subject:'device-1',claim_type:'INTEGRATION_VERIFIED',
 source:{source_type:'test',source_id:'fixture',revision:pins['frame-9']},observed_at:new Date(now-1000).toISOString(),
 verification_method:'test',result:'VERIFIED',artifact_digest:null,metadata:{}}];
 const budget={units:2,currency:'compute-unit',reservationId:'budget-1'};
 const scope={tenant,source:'frame-9',destination:'kratt-prime',sourceSha:pins['frame-9'],destinationSha:pins['kratt-prime'],
 taskDigest:canonicalTaskDigest(task),taskId:task.task_id,capability:task.action,nonce:'nonce-1'};
 const root=signed('grant','ARHIDEKT',{...scope,issuer:'ARHIDEKT',subject:'goliath-os',parentDigest:null});
 const delegated=signed('grant','goliath-os',{...scope,issuer:'goliath-os',subject:'frame-9',parentDigest:digest('grant-record',root)});
 const envelope=signed('task','frame-9',{...scope,grantDigest:digest('grant-record',delegated)});
 const envelopeDigest=digest('task-record',envelope);
 const details={cerberus:digest('policy-context',context),toepaera:digest('evidence-set',evidence),pandora:digest('budget',budget)};
 const attestations=Object.fromEntries(Object.entries(details).map(([role,detailDigest])=>[role,signed('attestation:'+role,role,{tenant,envelopeDigest,decision:'APPROVE',detailDigest})]));
 const packet={task,envelope,grants:[root,delegated],attestations,evidence,budget};
 const host={trust:createTrustStore(snapshot(),{minimumRevision:2}),pins:{...pins},tenant,now,context,readOnlyActions:['diagnostics.read'],resourceLimit:3};
 return {packet,host};
}
const check=({packet,host})=>verifyCandidate(JSON.stringify(packet),host);
const denied=f=>{const r=check(f);assert.equal(r.verified,false);assert.equal(r.admission,'DENY');};
test('CIA valid signatures, delegated scope and existing policy; proof only, DENY',()=>{
 const r=check(fixture());assert.equal(r.verified,true);assert.equal(r.admission,'DENY');assert.equal(r.reason,'CIA_PROOF_ONLY');
});
test('CIA canonical order stable and nested contentDigest covered',()=>{
 assert.deepEqual(canonical('task',{b:2,a:1}),canonical('task',{a:1,b:2}));
 assert.notEqual(digest('task',{contentDigest:'x'}),digest('task',{contentDigest:'y'}));
 assert.notEqual(digest('task',{a:1}),digest('grant',{a:1}));
});
test('CIA task payload tamper',()=>{const f=fixture();f.packet.task.target.resource_id='other';denied(f);});
test('CIA wrong destination release pin',()=>{const f=fixture();f.host.pins['kratt-prime']='a'.repeat(40);denied(f);});
test('CIA wrong source release pin',()=>{const f=fixture();f.host.pins['frame-9']='a'.repeat(40);denied(f);});
test('CIA tenant isolation',()=>{const f=fixture();f.host.tenant='other';denied(f);});
test('CIA expiry',()=>{const f=fixture();f.host.now=now+60000;denied(f);});
test('CIA future timestamps',()=>{const f=fixture();f.host.now=now-2000;denied(f);});
test('CIA grant missing',()=>{const f=fixture();f.packet.grants.pop();denied(f);});
test('CIA grant reorder',()=>{const f=fixture();f.packet.grants.reverse();denied(f);});
test('CIA grant escalation with legitimate signing key',()=>{
 const f=fixture(), g=f.packet.grants[1].body;
 f.packet.grants[1]=signStatement('grant',{...g,capability:'admin.write'},keys['goliath-os'].privateKey);denied(f);
});
test('CIA task signed by wrong identity',()=>{
 const f=fixture();f.packet.envelope=signStatement('task',f.packet.envelope.body,keys['kratt-prime'].privateKey);denied(f);
});
test('CIA domain substitution',()=>{
 const f=fixture();f.packet.envelope=signStatement('grant',f.packet.envelope.body,keys['frame-9'].privateKey);denied(f);
});
test('CIA role substitution',()=>{
 const f=fixture();f.packet.attestations.cerberus=f.packet.attestations.toepaera;denied(f);
});
test('CIA evidence mutation',()=>{const f=fixture();f.packet.evidence[0].metadata.forged=true;denied(f);});
test('CIA missing evidence',()=>{const f=fixture();f.packet.evidence=[];denied(f);});
test('CIA budget mutation',()=>{const f=fixture();f.packet.budget.units=1;denied(f);});
test('CIA resource ceiling',()=>{const f=fixture();f.host.resourceLimit=1;denied(f);});
test('CIA host read-only allowlist required',()=>{const f=fixture();f.host.readOnlyActions=[];denied(f);});
test('CIA kill switch',()=>{const f=fixture();f.host.context.kill_switch=true;denied(f);});
test('CIA existing policy denies missing authority even with fresh signed context',()=>{
 const f=fixture();f.host.context.authorities=[];
 const a=f.packet.attestations.cerberus.body;
 f.packet.attestations.cerberus=signStatement('attestation:cerberus',{...a,detailDigest:digest('policy-context',f.host.context)},keys.cerberus.privateKey);
 const r=check(f);assert.equal(r.reason,'CIA_EXISTING_POLICY_DENY');
});
test('CIA revoked key cannot verify',()=>{
 const f=fixture(),s=snapshot();s.keys.find(k=>k.component==='frame-9').revoked=true;
 f.host.trust=createTrustStore(s,{minimumRevision:2});denied(f);
});
test('CIA rollback revision rejected',()=>{assert.throws(()=>createTrustStore(snapshot(),{minimumRevision:3}),/SNAPSHOT_INVALID/);});
test('CIA duplicate key and role key reuse rejected',()=>{
 const s=snapshot();s.keys.push({...s.keys[0]});assert.throws(()=>createTrustStore(s,{minimumRevision:2}),/TRUST_KEY_INVALID/);
 s.keys.pop();s.keys[1].publicKeyPem=s.keys[0].publicKeyPem;assert.throws(()=>createTrustStore(s,{minimumRevision:2}),/KEY_REUSE/);
});
test('CIA invalid algorithm rejected',()=>{
 const s=snapshot();s.keys[0].publicKeyPem=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({type:'spki',format:'pem'});
 assert.throws(()=>createTrustStore(s,{minimumRevision:2}),/ED25519_REQUIRED/);
});
test('CIA malformed and oversized wire fail closed',()=>{
 const {host}=fixture();for(const input of [null,'{','{}',' '.repeat(262145)])assert.equal(verifyCandidate(input,host).verified,false);
});
test('CIA actual PrimeStore restart and replay refusal',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'cia-proof-'));
 try{
  const f=fixture(),path=join(dir,'journal'), input=JSON.stringify(f.packet);
  const r=await reserveCandidate(input,f.host,new PrimeStore({path}));
  assert.equal(r.reservation,'PROOF_RECORDED');assert.equal(r.admission,'DENY');
  const replay=await reserveCandidate(input,f.host,new PrimeStore({path}));assert.equal(replay.reason,'CIA_REPLAY_OR_UNCERTAIN');
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('CIA parallel reservation only one success',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'cia-parallel-'));
 try{
  const f=fixture(),store=new PrimeStore({path:join(dir,'journal')}),input=JSON.stringify(f.packet);
  const results=await Promise.all([reserveCandidate(input,f.host,store),reserveCandidate(input,f.host,store)]);
  assert.equal(results.filter(r=>r.reservation==='PROOF_RECORDED').length,1);assert.ok(results.every(r=>r.admission==='DENY'));
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('CIA uncertain durable write denies',async()=>{
 const f=fixture();const r=await reserveCandidate(JSON.stringify(f.packet),f.host,{put:async()=>({ok:true})});
 assert.equal(r.verified,false);
});
test('CIA signed peer receipt binds result and destination',()=>{
 const f=fixture(),p=check(f),value={status:'ok'};
 const receipt=signed('receipt','kratt-prime',{tenant,envelopeDigest:p.envelopeDigest,resultDigest:digest('result',value)});
 assert.equal(verifyPeerReceipt(JSON.stringify(receipt),p,value,f.host),true);
 assert.equal(verifyPeerReceipt(JSON.stringify(receipt),p,{status:'other'},f.host),false);
 assert.equal(verifyPeerReceipt(JSON.stringify(receipt),{...p,destinationSha:'b'.repeat(40)},value,f.host),false);
});


function scopedFixture(){
 const f=fixture();
 f.host.minimumDelegationRevision=3;
 f.host.delegationPolicy={revision:3,rules:[{
  source:'frame-9',destination:'kratt-prime',capability:'diagnostics.read',
  targetType:'device',targetId:'device-1',maxUnits:2
 }]};
 return f;
}
test('GENOME delegated scope adds host restrictions to existing signed grants',()=>{
 const f=scopedFixture(),r=check(f);
 assert.equal(r.verified,true);
 assert.equal(r.delegationPolicyRevision,3);
 assert.equal(r.delegationPolicyDigest,digest('cia-delegation-policy',f.host.delegationPolicy));
 assert.equal(r.admission,'DENY');
});
test('GENOME valid signatures cannot override target or budget restriction',()=>{
 for(const change of [{targetId:'device-2'},{maxUnits:1},{capability:'other.read'},{source:'goliath-os'}]){
  const f=scopedFixture();Object.assign(f.host.delegationPolicy.rules[0],change);
  assert.equal(check(f).reason,'CIA_DELEGATION_POLICY');
 }
});
test('GENOME strict delegation rejects missing, stale or empty host policy',()=>{
 for(const change of [{revision:2},{rules:[]}]){
  const f=scopedFixture();Object.assign(f.host.delegationPolicy,change);
  assert.equal(check(f).reason,'CIA_DELEGATION_POLICY');
 }
 const f=scopedFixture();delete f.host.delegationPolicy;
 assert.equal(check(f).reason,'CIA_DELEGATION_POLICY');
});
test('GENOME denied delegated scope never reserves a proof',async()=>{
 const f=scopedFixture();f.host.delegationPolicy.rules[0].maxUnits=1;
 const dir=await mkdtemp(join(tmpdir(),'cia-scoped-'));
 try{
  const path=join(dir,'journal'),input=JSON.stringify(f.packet);
  const denied=await reserveCandidate(input,f.host,new PrimeStore({path}));
  assert.equal(denied.reason,'CIA_DELEGATION_POLICY');
  f.host.delegationPolicy.rules[0].maxUnits=2;
  const accepted=await reserveCandidate(input,f.host,new PrimeStore({path}));
  assert.equal(accepted.reservation,'PROOF_RECORDED');
  assert.equal(accepted.admission,'DENY');
 }finally{await rm(dir,{recursive:true,force:true});}
});
