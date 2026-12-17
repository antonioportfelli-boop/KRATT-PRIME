import test from 'node:test';
import assert from 'node:assert/strict';
import { gebFixture } from './fixtures/sovereign-geb.mjs';
import { prepareGebTask, createGebSandbox } from '../src/omega/sovereign-geb.mjs';
import { canonical } from '../../kratt-core/src/sovereign-cia-trust.mjs';
const check=r=>prepareGebTask(r.hello,r.candidate,r.host);
test('GEB signed UIP CIA and task map to existing OMEGA request',()=>{
 const r=gebFixture().request();
 assert.equal(r.prepared.status,'PREPARED_ONLY');
 assert.deepEqual(r.prepared.task.input,{quantity:84,duration:2});
 assert.equal(r.credential.requestDigest,r.prepared.requestDigest);
 assert.equal(r.credential.nonce,r.prepared.nonce);
});
test('GEB stable task identity across changed challenges and changed payload',()=>{
 const f=gebFixture(), a=f.request(), b=f.request('rate-1',{quantity:100});
 assert.equal(a.prepared.task.taskId,b.prepared.task.taskId);
 assert.notEqual(a.prepared.requestDigest,b.prepared.requestDigest);
});
test('GEB proof expiry is bounded by earliest attestation',()=>{
 const f=gebFixture(),r=f.request('rate-1',{attestExpiry:f.now+100});
 assert.equal(r.prepared.deadline,f.now+100);
});
test('GEB no implicit enable',()=>{const r=gebFixture().request();r.host.enabled=false;assert.equal(check(r).status,'DENIED');});
test('GEB account and tenant binding',()=>{const r=gebFixture().request();r.host.accountId='sandbox-other';assert.equal(check(r).status,'DENIED');});
test('GEB wrong OMEGA release pin',()=>{const r=gebFixture().request();r.host.sourceCommit='a'.repeat(40);assert.equal(check(r).status,'DENIED');});
test('GEB signed unsupported action denied',()=>{assert.equal(gebFixture().request('rate-1',{action:'external.write'}).prepared.status,'DENIED');});
test('GEB signed budget overflow denied',()=>{assert.equal(gebFixture().request('rate-1',{units:2}).prepared.status,'DENIED');});
test('GEB invalid math input denied before execution',()=>{assert.equal(gebFixture().request('rate-1',{duration:0}).prepared.status,'DENIED');});
test('GEB host stop gate denies',()=>{const r=gebFixture().request();r.host.context.kill_switch=true;assert.equal(check(r).status,'DENIED');});
test('GEB stale challenge denied',()=>{const r=gebFixture().request();r.host.uip.expected.challenge='a'.repeat(64);assert.equal(check(r).status,'DENIED');});
test('GEB signed task cannot be edited',()=>{const r=gebFixture().request();r.packet.task.constraints.quantity=100;r.candidate=canonical('geb-candidate',r.packet).toString();assert.equal(check(r).status,'DENIED');});
test('GEB altered PANDORA reservation denied',()=>{const r=gebFixture().request();r.packet.budget.reservationId='other';r.candidate=canonical('geb-candidate',r.packet).toString();assert.equal(check(r).status,'DENIED');});
test('GEB duplicate key and noncanonical candidate rejected',()=>{const r=gebFixture().request();r.candidate=' '+r.candidate;assert.equal(check(r).status,'DENIED');});
test('GEB no lease or authority injection from untrusted data',()=>{const f=gebFixture(),r=f.request();assert.throws(()=>createGebSandbox({host:r.host,authority:{verify:()=>({status:'ALLOW'})},capacityUnits:1}),/GEB_SANDBOX_CONFIG/);assert.throws(()=>createGebSandbox({host:r.host,authority:f.authority,capacityUnits:1}),/OMEGA_LEASE_BINDING_INVALID/);});

test('GENOME GEB honors host delegation restriction before OMEGA preparation',()=>{
 const r=gebFixture().request();
 r.host.minimumDelegationRevision=2;
 r.host.delegationPolicy={revision:2,rules:[{
  source:'goliath-os',destination:'kratt-prime',capability:r.packet.task.action,
  targetType:r.packet.task.target.resource_type,targetId:r.packet.task.target.resource_id,maxUnits:1
 }]};
 assert.equal(check(r).status,'PREPARED_ONLY');
 r.host.delegationPolicy.rules[0].targetId='sandbox-other';
 assert.equal(check(r).status,'DENIED');
 r.host.delegationPolicy.rules=[];
 assert.equal(check(r).status,'DENIED');
});
