import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CIA_VERSION, digest, signStatement, createTrustStore } from '../src/sovereign-cia-trust.mjs';
import { validateFederationManifest, verifyFederationRelease, verifyFederationLink } from '../src/sovereign-crf.mjs';
const candidate=JSON.parse(readFileSync(new URL('../../../architecture/sovereign-crf-candidate.json',import.meta.url),'utf8'));
const now=1797350000000, window={issuedAt:now-1000,expiresAt:now+60000};
const roles=['ARHIDEKT','frame-9','goliath-os'];
const keys=Object.fromEntries(roles.map(r=>[r,generateKeyPairSync('ed25519')]));
const pins={'ARHIDEKT':'a'.repeat(40),'frame-9':candidate.components.find(c=>c.id==='frame-9').candidates[0].sha,'goliath-os':candidate.components.find(c=>c.id==='goliath-os').candidates[0].sha};
const host={tenant:candidate.tenant,minimumRevision:1,rootSourceSha:pins.ARHIDEKT,now,challenge:'b'.repeat(64),
 trust:createTrustStore({revision:1,keys:roles.map(component=>({keyId:'key:'+component,component,tenant:candidate.tenant,sourceSha:pins[component],publicKeyPem:keys[component].publicKey.export({type:'spki',format:'pem'}),notBefore:now-10000,notAfter:now+100000,revoked:false}))},{minimumRevision:1})};
const signed=(kind,role,b)=>signStatement(kind,{version:CIA_VERSION,keyId:'key:'+role,...window,tenant:host.tenant,...b},keys[role].privateKey);
function approval(m){return signed('crf-release-approval','ARHIDEKT',{manifestDigest:digest('crf-release',m),revision:m.revision,decision:'APPROVE_SOURCE_SELECTION'});}
function fixture(){
 const m=structuredClone(candidate);
 for(const role of ['frame-9','goliath-os']){const c=m.components.find(c=>c.id===role);c.selected={...c.candidates[0]};}
 const a=approval(m),o={source:'frame-9',destination:'goliath-os',challenge:host.challenge,receiptDigest:'sha256:'+'c'.repeat(64),manifestDigest:a.body.manifestDigest};
 const h=digest('crf-link-observation',o);
 const s=Object.fromEntries(['source','destination'].map(side=>[side,signed('crf-link-observation',o[side],{role:o[side],observationDigest:h})]));
 return {m,a,o,s};
}
const blocked=r=>{assert.equal(r.status,'BLOCKED');assert.equal(r.admission,'DENY');assert.equal(r.runtimeVerified,false);};
test('CRF observed candidate manifest is valid and entirely unselected',()=>{assert.ok(validateFederationManifest(candidate));assert.ok(candidate.components.every(c=>c.selected===null));blocked(verifyFederationRelease(candidate,null,host));});
test('CRF ambiguous GOLIATH candidates preserved without auto-selection',()=>{assert.equal(candidate.components.find(c=>c.id==='goliath-os').candidates.length,2);});
test('CRF signed partial selection never admits runtime',()=>{const {m,a}=fixture();const r=verifyFederationRelease(m,a,host);assert.equal(r.status,'PARTIAL_SOURCE_APPROVAL');assert.equal(r.unresolved.length,15);assert.equal(r.admission,'DENY');assert.equal(r.runtimeVerified,false);});
test('CRF duplicate component rejected',()=>{const m=structuredClone(candidate);m.components[0]=m.components[1];assert.equal(validateFederationManifest(m),false);});
test('CRF selected source must be observed exact candidate',()=>{const {m}=fixture();m.components[0].selected.sha='f'.repeat(40);assert.equal(validateFederationManifest(m),false);});
test('CRF disallows repository path traversal',()=>{const m=structuredClone(candidate);m.components[0].candidates[0].modulePath='../evil';assert.equal(validateFederationManifest(m),false);});
test('CRF policy cannot enable automatic merge or finance',()=>{for(const change of [{autoMerge:true},{liveFinancialOperations:true},{defaultPolicy:'ALLOW'}])assert.equal(validateFederationManifest({...candidate,...change}),false);});
test('CRF altered manifest invalidates signed selection',()=>{const {m,a}=fixture();m.releaseId='other';blocked(verifyFederationRelease(m,a,host));});
test('CRF stale revision denied',()=>{const {m,a}=fixture();blocked(verifyFederationRelease(m,a,{...host,minimumRevision:2}));});
test('CRF wrong tenant and expired root signature denied',()=>{const {m,a}=fixture();blocked(verifyFederationRelease(m,a,{...host,tenant:'other'}));blocked(verifyFederationRelease(m,a,{...host,now:window.expiresAt}));});
test('CRF two valid endpoint signatures prove observation only',()=>{const {m,a,o,s}=fixture();const r=verifyFederationLink(m,a,o,s,host);assert.equal(r.status,'DUAL_SIGNATURE_PROOF_ONLY');assert.equal(r.admission,'DENY');assert.equal(r.runtimeVerified,false);});
test('CRF substitution of one endpoint signature fails',()=>{const {m,a,o,s}=fixture();s.destination=s.source;blocked(verifyFederationLink(m,a,o,s,host));});
test('CRF wrong challenge and receipt tampering denied',()=>{const {m,a,o,s}=fixture();blocked(verifyFederationLink(m,a,o,s,{...host,challenge:'a'.repeat(64)}));blocked(verifyFederationLink(m,a,{...o,receiptDigest:'sha256:'+'d'.repeat(64)},s,host));});
test('CRF undeclared direction and unselected endpoints denied',()=>{const {m,a,o,s}=fixture();blocked(verifyFederationLink(m,a,{...o,source:'goliath-os',destination:'frame-9'},s,host));const empty=structuredClone(candidate);const aa=approval(empty);blocked(verifyFederationLink(empty,aa,{...o,manifestDigest:aa.body.manifestDigest},s,host));});
