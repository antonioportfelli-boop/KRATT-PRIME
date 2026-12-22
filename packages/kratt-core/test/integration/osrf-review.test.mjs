import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {processObservation,canonical,principal} from '../../src/osrf-review.mjs';
const read=name=>readFileSync(process.env.OSRF_SAMPLE+'/'+name+'.json');
const raw=read('producer'),event=read('event'),m=JSON.parse(raw);
const cfg={peer:principal,hostId:m.host_id,tenant:'local',instance:m.host_id.slice(5),now:Date.parse(m.observed_at)};
const go=(bytes,overrides)=>processObservation(bytes,{...cfg,...overrides});
test('process preserves exact event, host is not a principal',()=>{
 assert.deepEqual(go(raw).wire,event);
 assert.equal(event.includes(m.host_id),false);
 assert.equal(go(raw).binding.dispatchAllowed,false);
});
for(const [k,v] of Object.entries({tenant:'foreign',peer:m.host_id,instance:'0'.repeat(32),hostId:'bad-slot'}))
 test('reject '+k,()=>assert.throws(()=>go(raw,{[k]:v}),/IDENTITY/));
for(const [k,v] of Object.entries({expired:60001,future:-1}))
 test(k,()=>assert.throws(()=>go(raw,{now:cfg.now+v}),/STALE/));
for(const [k,v] of Object.entries({platform:'windows',authority:'ADMIN',execution_started:true,route:'*',probe_version:'0.1.9'}))
 test('reject '+k,()=>assert.throws(()=>go(canonical({...m,[k]:v}))));
for(const [k,v] of Object.entries({duplicate:Buffer.concat([Buffer.from('{"host_id":"x",'),raw.subarray(1)]),
 utf8:Buffer.from([0xff]),oversize:Buffer.alloc(32769),truncated:raw.subarray(0,50)}))
 test('wire '+k,()=>assert.throws(()=>go(v)));
