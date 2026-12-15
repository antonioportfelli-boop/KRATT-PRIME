import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { preflight, REQUIRED, LINKS } from '../src/sovereign-release-preflight.mjs';
const load = () => JSON.parse(readFileSync(new URL('../../../architecture/sovereign-release-candidate.json', import.meta.url), 'utf8'));
const has = (r,code) => [...r.errors,...r.blockers].some(x=>x.code===code);
test('proposed registry contains all identities and directed communication edges, but admits nothing',()=>{
 const m=load(), r=preflight(m);
 assert.equal(REQUIRED.length,17); assert.equal(LINKS.length,33);
 assert.equal(m.components.length,17); assert.equal(m.links.length,33);
 assert.equal(r.errors.length,0); assert.equal(r.blockers.length,67);
 assert.equal(r.verdict,'BLOCKED'); assert.equal(r.admission,'DENY');
});
test('duplicate identity denied',()=>{const m=load();m.components.push(m.components[0]);assert.ok(has(preflight(m),'DUPLICATE_COMPONENT'));});
test('missing identity denied',()=>{const m=load();m.components.pop();assert.ok(has(preflight(m),'MISSING_COMPONENT'));});
test('unknown identity denied',()=>{const m=load();m.components[0].id='unknown';assert.ok(has(preflight(m),'UNKNOWN_COMPONENT'));});
test('self authorization denied',()=>{const m=load();m.components[1].selfAuthorization=true;assert.ok(has(preflight(m),'SELF_AUTHORIZATION'));});
test('authority spoof denied',()=>{const m=load();m.components[1].supervisor='ARHIDEKT';assert.ok(has(preflight(m),'INVALID_SUPERVISOR'));});
test('policy cannot enable auto merge or live finance',()=>{const m=load();m.autoMerge=true;m.liveFinancialOperations=true;assert.ok(has(preflight(m),'UNSAFE_POLICY'));});
test('cycle in hard dependencies denied, reciprocal communication is allowed',()=>{const m=load();m.components[0].hardDependencies=['cerberus'];m.components[1].hardDependencies=['goliath-os'];assert.ok(has(preflight(m),'HARD_DEPENDENCY_CYCLE'));});
test('self dependency denied',()=>{const m=load();m.components[0].hardDependencies=['goliath-os'];assert.ok(has(preflight(m),'HARD_DEPENDENCY_CYCLE'));});
test('unknown dependency denied',()=>{const m=load();m.components[0].hardDependencies=['missing'];assert.ok(has(preflight(m),'UNKNOWN_DEPENDENCY'));});
test('missing directed edge denied',()=>{const m=load();m.links.pop();assert.ok(has(preflight(m),'MISSING_LINK'));});
test('duplicate edge denied',()=>{const m=load();m.links.push(m.links[0]);assert.ok(has(preflight(m),'DUPLICATE_LINK'));});
test('undeclared edge denied',()=>{const m=load();m.links.push({from:'steel',to:'omega',evidence:null});assert.ok(has(preflight(m),'UNDECLARED_LINK'));});
test('malformed source pin denied',()=>{const m=load();m.components[0].source={repository:'github.com/a/b',sha:'main',version:'1',approvalRef:'x'};assert.ok(has(preflight(m),'INVALID_SOURCE_PIN'));});
test('well formed but unauthenticated evidence never admits execution',()=>{
 const m=load(), l=m.links[0];
 for(const c of m.components){c.source={repository:'github.com/a/b',sha:'a'.repeat(40),version:'1',approvalRef:'unverified'};c.runtimeBinding={transportRef:'test',identityRef:'test'};}
 for(const x of m.links)x.evidence={sourceSha:'a'.repeat(40),targetSha:'a'.repeat(40),receiptRef:'unverified',verifierRef:'unverified'};
 const r=preflight(m); assert.equal(r.errors.length,0);assert.equal(r.blockers.length,33);assert.equal(r.admission,'DENY');assert.ok(has(r,'INDEPENDENT_EVIDENCE_VERIFICATION_REQUIRED'));
 l.evidence.targetSha='b'.repeat(40);assert.ok(has(preflight(m),'STALE_EVIDENCE_PIN'));
});
test('null and malformed input return DENY without throwing',()=>{for(const x of [null,{},[],{schemaVersion:1,components:[null],links:[null]}])assert.equal(preflight(x).admission,'DENY');});
