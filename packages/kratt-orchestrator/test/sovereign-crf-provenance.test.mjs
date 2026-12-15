import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, unlinkSync, rmSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectCrfCheckout } from '../src/omega/sovereign-crf-checkout.mjs';
import { verifyCrfGebReceipt } from '../src/omega/sovereign-crf-receipt.mjs';
import { gebFixture } from './fixtures/sovereign-geb.mjs';
import { PrimeStore } from '../../kratt-core/src/prime-store.mjs';
import { createOmegaPhase3Runtime } from '../src/omega/phase3-attestation.mjs';

test('CRF actual Git checkout verifies bytes, not index or remote label alone',t=>{
 const root=mkdtempSync(join(tmpdir(),'crf-checkout-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
 git('init','-q');git('config','user.email','test@example.invalid');git('config','user.name','CRF test');
 git('remote','add','origin','https://github.com/example/native.git');
 mkdirSync(join(root,'src'));const file=join(root,'src','main.mjs');writeFileSync(file,'export const value=42;\n');
 git('add','.');git('commit','-qm','fixture');
 const pin={repository:'github.com/example/native',sha:git('rev-parse','HEAD').trim(),modulePath:'src'};
 const inspect=()=>inspectCrfCheckout(root,pin);
 const good=inspect();assert.equal(good.status,'LOCAL_CHECKOUT_MATCH');assert.equal(good.remoteAuthenticated,false);assert.equal(good.runtimeVerified,false);
 assert.equal(inspectCrfCheckout(root,{...pin,sha:'a'.repeat(40)}).status,'BLOCKED');
 assert.equal(inspectCrfCheckout(root,{...pin,modulePath:'absent'}).status,'BLOCKED');
 git('update-index','--assume-unchanged','src/main.mjs');
 writeFileSync(file,'export const value=43;\n');assert.equal(inspect().status,'BLOCKED');
 writeFileSync(file,'export const value=42;\n');assert.equal(inspect().status,'LOCAL_CHECKOUT_MATCH');
 writeFileSync(join(root,'extra'),'unexpected');assert.equal(inspect().status,'BLOCKED');unlinkSync(join(root,'extra'));
 git('remote','set-url','origin','https://gitlab.com/example/native.git');assert.equal(inspect().status,'BLOCKED');
 // Restore origin before testing metadata-specific rejection.
 git('remote','set-url','origin','https://github.com/example/native.git');
 // Untracked external config cannot be imported from a local include.
 const externalConfig=join(root+'-external-config');
 writeFileSync(externalConfig,'[core]\\n\\tfsmonitor = true\\n');
 git('config','--local','include.path',externalConfig);
 assert.equal(inspect().status,'BLOCKED');
 git('config','--local','--unset','include.path');
 unlinkSync(externalConfig);
 // Alternate object stores and shallow metadata are not accepted as a source snapshot.
 mkdirSync(join(root,'.git','objects','info'),{recursive:true});
 writeFileSync(join(root,'.git','objects','info','alternates'),'../other-objects\\n');
 assert.equal(inspect().status,'BLOCKED');
 unlinkSync(join(root,'.git','objects','info','alternates'));
 // A hard-linked tracked file can change through an external path after inspection.
 const outside=join(root+'-hardlink-source');
 writeFileSync(outside,'export const value=42;\\n');
 unlinkSync(file);linkSync(outside,file);
 assert.equal(inspect().status,'BLOCKED');
 unlinkSync(file);writeFileSync(file,'export const value=42;\\n');unlinkSync(outside);
 assert.equal(inspect().status,'LOCAL_CHECKOUT_MATCH');
 console.log('FTC_IMMUTABLE_CHECKOUT_HARDENING_CONFIRMED');
});

test('CRF verifies real signed OMEGA receipt for challenge-bound GEB request only',async t=>{
 const root=mkdtempSync(join(tmpdir(),'crf-receipt-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const f=gebFixture(),r=f.request();
 const runtime=createOmegaPhase3Runtime({store:new PrimeStore({path:join(root,'journal.jsonl')}),accountId:f.accountId,
  sourceCommit:f.sourceCommit,capacityUnits:1,enabled:true,now:()=>f.now,authority:f.authority,attestation:f.attestation});
 const result=await runtime.process(r.prepared.task,r.credential);assert.equal(result.status,'COMPLETED',JSON.stringify(result));
 const signed=await runtime.attest(r.prepared.task,r.credential);assert.equal(signed.status,'SIGNED_LOCAL_ATTESTATION');
 const input={hello:r.hello,candidate:r.candidate,bundle:signed.bundle,observation:{source:'goliath-os',destination:'kratt-prime',
  challenge:r.prepared.nonce,receiptDigest:result.receipt.receiptDigest}};
 const host={gebHost:r.host,verifierIdentity:{...f.verifierIdentity,isRevoked:()=>false}};
 const proof=verifyCrfGebReceipt(input,host);assert.equal(proof.status,'CRF_GEB_RECEIPT_VERIFIED_ONLY');assert.equal(proof.receiptVerified,true);
 assert.equal(proof.admission,'DENY');assert.equal(proof.runtimeVerified,false);
 for(const change of [{challenge:'a'.repeat(64)},{receiptDigest:'sha256:'+'b'.repeat(64)},{destination:'omega'}])
  assert.equal(verifyCrfGebReceipt({...input,observation:{...input.observation,...change}},host).status,'BLOCKED');
 const bad=structuredClone(signed.bundle);bad.receipt.result.rate=43;
 assert.equal(verifyCrfGebReceipt({...input,bundle:bad},host).status,'BLOCKED');
 assert.equal(verifyCrfGebReceipt(input,{...host,verifierIdentity:{...f.verifierIdentity,isRevoked:()=>true}}).status,'BLOCKED');
 assert.equal(verifyCrfGebReceipt(input,{...host,verifierIdentity:f.verifierIdentity}).status,'BLOCKED');
});
