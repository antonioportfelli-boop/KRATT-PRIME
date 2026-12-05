import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PrimeStore} from '../../kratt-core/src/prime-store.mjs';
import {buildSpectrumFrame} from '../../kratt-core/src/audio-spectrum.mjs';
import {createJackbotEventStore} from '../src/jackbot-event-store.mjs';
import {recordImportedSpectrum} from '../src/audio-spectrum-intake.mjs';
const now=Date.parse('2026-12-05T12:00:00Z');
const context={principal:'local-reviewer',sourceId:'audio-local',correlationId:'task-1'};
const fixture=()=>buildSpectrumFrame({frequencyBytes:new Uint8Array(128).fill(42),source:'steel-master',
 capturedAt:new Date(now).toISOString(),sampleRateHz:48000,fftSize:256,minDecibels:-100,maxDecibels:-30});
async function setup(t){
 const dir=await mkdtemp(join(tmpdir(),'w03-spectrum-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const path=join(dir,'events.jsonl');
 const open=()=>createJackbotEventStore({store:new PrimeStore({path})});
 return {path,open};
}
test('W03 audio JACKBOT persists metadata only and recovers identical import',async t=>{
 const {path,open}=await setup(t);const raw=JSON.stringify(fixture());
 let eventStore=open();const opts={context,now:()=>now,authorize:()=>true};
 const a=await recordImportedSpectrum(raw,{...opts,eventStore});assert.equal(a.status,'RECORDED');assert.equal(a.verification,'UNVERIFIED');
 const contents=await readFile(path,'utf8');assert.doesNotMatch(contents,/"bands"|"frequencyBytes"|"pcm"|local-reviewer/);
 eventStore=open();const b=await recordImportedSpectrum(raw,{...opts,eventStore});assert.equal(b.status,'DUPLICATE');assert.equal(b.eventId,a.eventId);
 const page=await eventStore.list({eventType:'audio.spectrum.imported-unverified'});
 assert.equal(page.total,1);assert.equal(page.items[0].actorRef,null);assert.match(page.items[0].evidenceRef,/^unverified:/);
 assert.equal(page.items[0].classification,'PRIVATE_METADATA');
});
test('W03 audio JACKBOT denies by default before persistence and rejects forged fields',async t=>{
 const {open}=await setup(t);const eventStore=open();const raw=JSON.stringify(fixture());
 await assert.rejects(recordImportedSpectrum(raw,{context,eventStore,now:()=>now}),/DENIED/);
 await assert.rejects(recordImportedSpectrum(JSON.stringify({...fixture(),authority:'ALLOW'}),{context,eventStore,now:()=>now,authorize:()=>true}),/INVALID/);
 assert.equal((await eventStore.list()).total,0);
});
test('W03 audio JACKBOT correlation affects identity and policy receives digest',async t=>{
 const {open}=await setup(t);const eventStore=open();const raw=JSON.stringify(fixture());let seen;
 const a=await recordImportedSpectrum(raw,{context,eventStore,now:()=>now,authorize:x=>{seen=x;return true;}});
 assert.equal(seen.operation,'audio.spectrum.metadata.append');assert.equal(seen.principal,'local-reviewer');assert.match(seen.digest,/^[a-f0-9]{64}$/);
 const b=await recordImportedSpectrum(raw,{context:{...context,correlationId:'task-2'},eventStore,now:()=>now,authorize:()=>true});
 assert.notEqual(a.eventId,b.eventId);assert.equal((await eventStore.list()).total,2);
});
test('W03 audio JACKBOT rejects future timestamp and uncertain write',async()=>{
 const raw=JSON.stringify(fixture());const store={append:async()=>({status:'UNKNOWN'})};
 await assert.rejects(recordImportedSpectrum(raw,{context,eventStore:store,now:()=>now-1,authorize:()=>true}),/TIME_INVALID/);
 await assert.rejects(recordImportedSpectrum(raw,{context,eventStore:store,now:()=>now,authorize:()=>true}),/WRITE_UNCONFIRMED/);
});
