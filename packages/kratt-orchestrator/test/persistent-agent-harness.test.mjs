import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm,readFile,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PrimeStore } from '../../kratt-core/src/prime-store.mjs';
import { digest } from '../../kratt-core/src/sovereign-cia-trust.mjs';
import { createPersistentAgentHarness } from '../src/persistent-agent-harness.mjs';

const clock=Date.parse('2026-12-17T00:00:00Z');
const session={tenant:'tenant-a',sessionId:'session-1',goalDigest:digest('goal','example'),createdAt:clock-10000};
const approved=digest('proof','fixture-proof');
const checkpoint=(revision,state='RUNNING')=>({revision,state,observedAt:clock-1000+revision,
 taskDigest:digest('task','fixture'),planDigest:digest('plan','fixture'),evidenceDigest:approved});
async function fixture(t){
 const dir=await mkdtemp(join(tmpdir(),'harness-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const path=join(dir,'journal.jsonl');
 const create=(options={})=>createPersistentAgentHarness({store:new PrimeStore({path}),session,
  verifyCheckpoint:cp=>cp.evidenceDigest===approved,now:()=>clock,...options});
 return {path,create};
}
test('GENOME harness reconstructs checkpoint after independent process restart',async t=>{
 const f=await fixture(t),owner=f.create();
 assert.equal((await owner.resume()).state,'PENDING');
 assert.equal((await owner.checkpoint(checkpoint(1))).state,'RUNNING');
 const mod=new URL('../src/persistent-agent-harness.mjs',import.meta.url).href;
 const storeMod=new URL('../../kratt-core/src/prime-store.mjs',import.meta.url).href;
 const script='import {createPersistentAgentHarness} from '+JSON.stringify(mod)+';import {PrimeStore} from '+JSON.stringify(storeMod)+';'+
  'const [path,session,proof,clock]=process.argv.slice(1);const h=createPersistentAgentHarness({store:new PrimeStore({path}),session:JSON.parse(session),verifyCheckpoint:c=>c.evidenceDigest===proof,now:()=>Number(clock)});console.log(JSON.stringify(await h.resume()));';
 const result=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',script,f.path,JSON.stringify(session),approved,String(clock)],{encoding:'utf8',timeout:10000}));
 assert.equal(result.revision,1);assert.equal(result.state,'RUNNING');
 assert.equal(result.requiresFreshAdmission,true);assert.equal(result.dispatchAllowed,false);assert.equal(result.admission,'DENY');
 assert.equal((await f.create().checkpoint(checkpoint(2,'SUCCEEDED'))).state,'SUCCEEDED');
 assert.equal((await f.create().resume()).revision,2);
 console.log('GENOME_PERSISTENT_HARNESS_RESTART_CONFIRMED');
});
test('GENOME refuses unverified checkpoint without persistence and rechecks on replay',async t=>{
 const f=await fixture(t),h=f.create();
 assert.equal((await h.checkpoint({...checkpoint(1),evidenceDigest:digest('proof','unapproved')})).reason,'HARNESS_EVIDENCE_REFUSED');
 assert.equal((await h.resume()).revision,0);
 assert.equal((await h.checkpoint(checkpoint(1))).revision,1);
 assert.equal((await f.create({verifyCheckpoint:()=>false}).resume()).status,'BLOCKED');
});
test('GENOME stale concurrent checkpoint cannot overwrite first accepted revision',async t=>{
 const f=await fixture(t),h=f.create();
 const results=await Promise.all([h.checkpoint(checkpoint(1)),h.checkpoint(checkpoint(1))]);
 assert.equal(results.filter(r=>r.status==='CHECKPOINT_REVIEW_ONLY').length,1);
 assert.equal(results.filter(r=>r.reason==='HARNESS_STALE_REVISION').length,1);
 assert.equal((await f.create().resume()).revision,1);
});
test('GENOME blocks cross-tenant recovery and corrupt journal',async t=>{
 const f=await fixture(t);
 await f.create().checkpoint(checkpoint(1));
 assert.equal((await f.create({session:{...session,tenant:'tenant-b'}}).resume()).status,'BLOCKED');
 const raw=await readFile(f.path,'utf8');
 await writeFile(f.path,raw.replace('RUNNING','FAILED'));
 const h=f.create();assert.equal((await h.resume()).status,'BLOCKED');
 assert.equal((await h.resume()).reason,'HARNESS_REOPEN_REQUIRED');
});
test('GENOME refuses illegal transitions and invalid trusted clock',async t=>{
 const f=await fixture(t);
 assert.equal((await f.create().checkpoint(checkpoint(1,'SUCCEEDED'))).status,'BLOCKED');
 assert.equal((await f.create({now:()=>NaN}).checkpoint(checkpoint(1))).status,'BLOCKED');
 assert.equal((await f.create().resume()).revision,0);
});
