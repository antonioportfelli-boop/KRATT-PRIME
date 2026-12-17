import test from 'node:test';
import assert from 'node:assert/strict';
import { planJackbotWork } from '../src/omega/jackbot-work-plan.mjs';

const capacity={slots:2,cpuUnits:4,memoryMiB:1024};
const task=(id,durationMs,status='PENDING',dependsOn=[],resources={slots:1,cpuUnits:2,memoryMiB:512})=>({id,durationMs,status,dependsOn,resources});
const timing=(p,id)=>p.timings.find(t=>t.taskId===id);
test('GENOME replan retains active resource usage and never re-launches active work',()=>{
 const p=planJackbotWork({capacity,tasks:[task('active',10,'ACTIVE',[],{slots:2,cpuUnits:4,memoryMiB:1024}),task('next',5)]});
 assert.deepEqual(p.initialActive,['active']);
 assert.deepEqual(p.currentReady,['next']);
 assert.deepEqual(p.batches[0],{atMs:0,started:[],finished:[],usage:capacity});
 assert.equal(timing(p,'next').startMs,10);
 assert.equal(p.projectedMakespanMs,15);
 assert.equal(p.dispatchAllowed,false);
 assert.equal(p.batches.flatMap(b=>b.started).includes('active'),false);
});
test('GENOME frees active capacity at estimated completion and preserves DAG dependencies',()=>{
 const p=planJackbotWork({capacity,tasks:[task('a',10,'ACTIVE'),task('b',4),task('c',3,'PENDING',['a'])]});
 assert.equal(timing(p,'b').startMs,0);
 assert.equal(timing(p,'c').startMs,10);
 assert.equal(p.projectedMakespanMs,13);
 assert.deepEqual(p.peakUsage,capacity);
});
test('GENOME refuses already overcommitted capacity rather than dropping running work',()=>{
 assert.throws(()=>planJackbotWork({capacity,tasks:[task('a',10,'ACTIVE'),task('b',10,'ACTIVE'),task('c',10,'ACTIVE')]}),/ACTIVE_CAPACITY_EXCEEDED/);
});
test('GENOME refuses ACTIVE task with unresolved prerequisite',()=>{
 for(const parent of [task('a',10),task('a',10,'BLOCKED'),task('a',10,'ACTIVE')]){
  assert.throws(()=>planJackbotWork({capacity,tasks:[parent,task('b',10,'ACTIVE',['a'])]}),/ACTIVE_DEPENDENCY_NOT_DONE/);
 }
 assert.throws(()=>planJackbotWork({capacity,tasks:[task('b',10,'ACTIVE',['missing'])]}),/ACTIVE_DEPENDENCY_NOT_DONE/);
});
test('GENOME preserves active-only remaining projection and legacy no-active format',()=>{
 const a=planJackbotWork({capacity,tasks:[task('a',7,'ACTIVE')]});
 assert.equal(a.projectedMakespanMs,7);assert.deepEqual(a.currentReady,[]);
 assert.deepEqual(a.batches.at(-1).finished,['a']);
 const legacy=planJackbotWork({capacity,tasks:[task('a',7)]});
 assert.equal(Object.hasOwn(legacy,'initialActive'),false);assert.equal(legacy.projectedMakespanMs,7);
 console.log('GENOME_ACTIVE_RESOURCE_REPLANNING_CONFIRMED');
});
