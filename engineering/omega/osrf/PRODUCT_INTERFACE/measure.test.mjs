import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {measure} from './measure.mjs';
import {validateOperationTransition,runtimeOperationHash,projectOperation} from './runtime-observatory.mjs';
const output=process.env.OSRF_DIAGNOSTICS;
test('real session enters the KRATT Observatory without claiming supervisor readiness',()=>{
 const r=measure(output);
 assert.deepEqual(r.events.map(x=>x.event.status),['queued','running','succeeded']);
 let prev=null,hash='0'.repeat(64);
 for(const row of r.events){
   assert.equal(row.previous,hash);
   assert.ok(validateOperationTransition(prev,row.event).ok);
   hash=runtimeOperationHash(row.seq,hash,row.event);
   assert.equal(hash,row.hash);
   prev=projectOperation(row.event,row.seq,prev);
 }
 assert.equal(r.goliath_ack,null);
 assert.equal(validateOperationTransition(prev,r.events[1].event).ok,false);
 assert.equal(validateOperationTransition(null,r.events[2].event).ok,false);
 for(const item of prev.evidence_refs)assert.equal(item.digest,'sha256:'+createHash('sha256').update(readFileSync(join(output,item.ref))).digest('hex'));
});
