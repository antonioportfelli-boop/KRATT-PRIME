import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { canonical, createTrustStore, signStatement } from '../src/sovereign-cia-trust.mjs';
import { frame9ObservationEvent } from '../src/frame9-host-bridge.mjs';
import { createObservationWire, verifyObservationWire, W03_VERSION } from '../src/w03-observation-proof.mjs';

const now=Date.parse('2026-12-18T00:00:00Z');
const sourceSha='a'.repeat(40),destinationSha='b'.repeat(40),buildDigest='sha256:'+'c'.repeat(64);
const keys=generateKeyPairSync('ed25519');
const other=generateKeyPairSync('ed25519');
const key={keyId:'producer-key',component:'kratt-prime',tenant:'tenant-a',sourceSha,
 publicKeyPem:keys.publicKey.export({type:'spki',format:'pem'}),notBefore:now-10000,notAfter:now+300000,revoked:false};
const makeTrust=(k=key,revision=2)=>createTrustStore({revision,keys:[k]},{minimumRevision:1});
const meta={version:W03_VERSION,keyId:key.keyId,tenant:key.tenant,sourceSha,destinationSha,buildDigest,
 runtimeInstanceId:'runtime-a',nonce:'nonce-a',issuedAt:now,expiresAt:now+10000};
const host={trust:makeTrust(),pins:{'kratt-prime':sourceSha,'goliath-os':destinationSha},tenant:'tenant-a',
 expectedRuntimeInstanceId:'runtime-a',expectedBuildDigest:buildDigest,minimumTrustRevision:2,now};
const raw={schema_version:1,collected_at:new Date(now-1000).toISOString(),
 agent:{name:'frame9-host-probe',version:'0.1.0',mode:'read-only',root_required:false},
 support:'available',os:{family:'Linux',distribution:'test'},kernel:{name:'Linux',release:'test',architecture:'x86_64'},
 hardware:{product_model:null,cpu_model:null,logical_cpus:4,memory:{total_mib:1024,available_mib:512}},
 runtime:{},kernel_interfaces:{procfs_accessible:true,sysfs_accessible:true},
 privacy:{hostname_included:false,serial_numbers_included:false,mac_addresses_included:false,ip_addresses_included:false}};
const event=frame9ObservationEvent(raw,{eventId:'event-a',correlationId:'correlation-a',nodeId:'node-a',agentId:'agent-a',sequence:1},{now});
const wire=createObservationWire(event,meta,keys.privateKey);
const mutate=fn=>{const w=JSON.parse(wire);fn(w.body);return canonical('w03-wire',w.body).toString();};
const assertDenied=(input=wire,ctx=host)=>{
 const r=verifyObservationWire(input,ctx);assert.equal(r.verified,false);assert.equal(r.admission,'DENY');assert.equal(r.dispatchAllowed,false);
};

test('real FRAME.9 event builder -> CIA signature; proof remains non-authoritative',()=>{
 const r=verifyObservationWire(wire,host);
 assert.equal(r.verified,true);assert.equal(r.admission,'DENY');assert.equal(r.dispatchAllowed,false);
 assert.equal(r.runtimeIdentity,'UNVERIFIED');assert.equal(r.physicalDeviceIdentity,'UNVERIFIED');
 assert.equal(r.replayProtection,'NOT_CONNECTED');assert.equal(r.eventId,'event-a');
});
test('payload mutation',()=>assertDenied(mutate(p=>p.event.payload.logicalCpus=8)));
test('signature mutation',()=>assertDenied(mutate(p=>p.statement.signature='A'.repeat(86))));
test('wrong producer key',()=>assertDenied(createObservationWire(event,meta,other.privateKey)));
test('wrong domain signature',()=>assertDenied(mutate(p=>{p.statement=signStatement('task',p.statement.body,keys.privateKey);})));
test('tenant mismatch',()=>assertDenied(wire,{...host,tenant:'tenant-b'}));
test('source mismatch',()=>assertDenied(wire,{...host,pins:{...host.pins,'kratt-prime':'d'.repeat(40)}}));
test('recipient mismatch',()=>assertDenied(wire,{...host,pins:{...host.pins,'goliath-os':'d'.repeat(40)}}));
test('runtime label mismatch',()=>assertDenied(wire,{...host,expectedRuntimeInstanceId:'runtime-b'}));
test('build label mismatch',()=>assertDenied(wire,{...host,expectedBuildDigest:'sha256:'+'d'.repeat(64)}));
test('expired proof',()=>assertDenied(wire,{...host,now:meta.expiresAt}));
test('future proof',()=>assertDenied(wire,{...host,now:now-1}));
test('revoked key',()=>assertDenied(wire,{...host,trust:makeTrust({...key,revoked:true})}));
test('trust revision rollback',()=>assertDenied(wire,{...host,trust:makeTrust(key,1)}));
test('missing host context',()=>assertDenied(wire,{}));
test('duplicate key or noncanonical wire',()=>{
 assertDenied(wire.replace('"kind":"w03-wire"','"kind":"w03-wire","kind":"w03-wire"'));assertDenied(wire+' ');
});
test('oversized and malformed wire',()=>{assertDenied('x'.repeat(65537));assertDenied('{');});
test('unexpected metadata',()=>assert.throws(()=>createObservationWire(event,{...meta,authority:'ALLOW'},keys.privateKey)));
test('observation cannot request execution',()=>{
 const e=structuredClone(event);e.payload.authority='ALLOW';
 assert.throws(()=>createObservationWire(e,meta,keys.privateKey));
});
test('expired observation cannot be signed',()=>{
 const e=structuredClone(event);e.occurred_at=new Date(now-61000).toISOString();e.payload.snapshot.observedAt=now-61000;
 assert.throws(()=>createObservationWire(e,meta,keys.privateKey));
});
