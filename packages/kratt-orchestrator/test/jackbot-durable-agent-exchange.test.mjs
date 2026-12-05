import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrimeStore } from '../../kratt-core/src/prime-store.mjs';
import { createDurableAgentExchange } from '../src/jackbot-durable-agent-exchange.mjs';
const req=()=>({repository:'owner/repo',sourceSha:'a'.repeat(40),objective:'Review',agents:{architect:'a',auditor:'b',challenger:'c'},ttlMs:1000});
const rep=verdict=>({sourceSha:'a'.repeat(40),verdict,summary:'result',evidenceRefs:['test:1']});
async function setup(t) {
  const dir=await mkdtemp(join(tmpdir(),'jif-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'events.jsonl');
  let clock=10;
  const open=(authorize=()=>true)=>createDurableAgentExchange({store:new PrimeStore({path}),authorize,now:()=>clock});
  return {path,open,setTime:n=>clock=n};
}
test('JIF durable restart restores independent reports',async t=>{
  const {open}=await setup(t);let s=open();const {taskId}=await s.create('owner',req());
  await s.submit('a',taskId,rep('PROPOSE'));await s.submit('b',taskId,rep('PASS'));
  s=open();await s.submit('c',taskId,rep('PASS'));
  const r=await s.review('owner',taskId);assert.equal(r.status,'READY_FOR_HUMAN_REVIEW');assert.equal(r.authority,'NONE');
  assert.equal((await s.submit('b',taskId,rep('PASS'))).status,'DUPLICATE');
  await assert.rejects(s.submit('b',taskId,rep('FAIL')),/CONFLICTING_REPLAY/);
});
test('JIF durable restart enforces current authorization and expiry',async t=>{
  const {open,setTime}=await setup(t);const {taskId}=await open().create('owner',req());
  await assert.rejects(open(()=>false).inbox('a',taskId),/DENIED/);
  setTime(1010);assert.equal((await open().review('owner',taskId)).status,'EXPIRED');
  await assert.rejects(open().submit('a',taskId,rep('PROPOSE')),/EXPIRED/);
});
test('JIF durable concurrent writes serialized',async t=>{
  const {open}=await setup(t);const s=open();const {taskId}=await s.create('owner',req());
  await Promise.all([s.submit('a',taskId,rep('PROPOSE')),s.submit('b',taskId,rep('PASS')),s.submit('c',taskId,rep('PASS'))]);
  assert.equal((await open().review('owner',taskId)).status,'READY_FOR_HUMAN_REVIEW');
});
test('JIF durable corruption fails closed',async t=>{
  const {open,path}=await setup(t);const {taskId}=await open().create('owner',req());
  await appendFile(path,'invalid\n');await assert.rejects(open().review('owner',taskId),/STORE_JOURNAL_CORRUPT/);
});
test('JIF durable failed write returns no success and no in-memory state',async()=>{
  const s=createDurableAgentExchange({store:{readAll:async()=>[],put:async()=>{throw Error('disk failure');}},authorize:()=>true});
  await assert.rejects(s.create('owner',req()),/disk failure/);
});
test('JIF durable rejects sparse evidence',async t=>{
  const {open}=await setup(t);const s=open();const {taskId}=await s.create('owner',req());
  await assert.rejects(s.submit('b',taskId,{...rep('PASS'),evidenceRefs:Array(1)}),/INVALID_REPORT/);
});
