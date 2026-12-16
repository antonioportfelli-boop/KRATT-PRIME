import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyNativeCheckout } from '../src/sovereign-nrf-checkout.mjs';

function fixture(t){
  const directory=mkdtempSync(join(tmpdir(),'nrf-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-C',directory,...args],{stdio:['ignore','pipe','pipe']}).toString().trim();
  const expectedOrigin='https://github.com/example/project.git';
  git('init','-q');git('config','user.name','NRF test');git('config','user.email','nrf@example.invalid');
  git('remote','add','origin',expectedOrigin);
  writeFileSync(join(directory,'source.txt'),'source\n');
  writeFileSync(join(directory,'.gitignore'),'ignored.txt\n');
  git('add','.');git('commit','-qm','fixture');
  return {directory,expectedOrigin,expectedCommit:git('rev-parse','HEAD'),git};
}
const verify=(f,overrides={})=>verifyNativeCheckout({...f,...overrides});
test('exact tracked checkout is verified without granting runtime or provider authority',t=>{
  const f=fixture(t),r=verify(f);
  assert.equal(r.checkoutVerified,true);assert.equal(r.trackedFileCount,2);
  assert.equal(r.providerAuthenticated,false);assert.equal(r.runtimeVerified,false);assert.equal(r.admission,'DENY');
});
test('wrong commit and remote are blocked',t=>{
  const f=fixture(t);
  assert.equal(verify(f,{expectedCommit:'a'.repeat(40)}).reason,'NRF_COMMIT');
  assert.equal(verify(f,{expectedOrigin:'https://github.com/example/other.git'}).reason,'NRF_ORIGIN');
});
test('tracked changes hidden by assume-unchanged still fail byte verification',t=>{
  const f=fixture(t);f.git('update-index','--assume-unchanged','source.txt');
  writeFileSync(join(f.directory,'source.txt'),'tampered\n');
  assert.equal(verify(f).reason,'NRF_BLOB_MISMATCH');
});
test('ignored and ordinary extra files fail closed',t=>{
  const f=fixture(t);
  for(const name of ['ignored.txt','extra.txt']){
    const path=join(f.directory,name);writeFileSync(path,'extra');
    assert.equal(verify(f).reason,'NRF_EXTRA_FILE');rmSync(path);
  }
});
test('missing tracked file and symlink substitution fail closed',t=>{
  const f=fixture(t),path=join(f.directory,'source.txt');rmSync(path);
  assert.equal(verify(f).reason,'NRF_MISSING_FILE');symlinkSync('.gitignore',path);
  assert.equal(verify(f).reason,'NRF_SYMLINK');
});
