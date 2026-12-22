import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveComponents as plan} from '../src/omega/osrf-plan.mjs';
const node=(id,...ds)=>({id,version:'1.0.0',dependencies:ds.map(id=>({id,version:'1.0.0',optional:false}))});
const data=()=>[node('frame'),node('kratt','frame'),node('goliath','kratt')];
test('canonical waves, exact reverse and zero launch grants',()=>{
 const g=data(),p=plan(g);
 assert.equal(JSON.stringify(p),JSON.stringify(plan(g.reverse())));
 assert.deepEqual(p.start_order,['frame','kratt','goliath']);
 assert.deepEqual(p.stop_order,[...p.start_order].reverse());
 assert.equal(p.launch_allowed,false);
});
test('unhealthy propagates and prevents start',()=>{
 const r=plan(data(),['frame']);assert.deepEqual(r.start_order,[]);
 assert.deepEqual(r.blocked.at(-1).required,['kratt']);
});
test('optional missing permitted, present incompatible denied',()=>{
 const n=node('a','b');n.dependencies[0].optional=true;
 assert.deepEqual(plan([n]).omitted,[['a','b']]);
 assert.throws(()=>plan([n,{...node('b'),version:'2.0.0'}]),/VERSION/);
});
for(const [error,graph] of [
 ['MISSING_DEPENDENCY',[node('a','b')]],['DUPLICATE_COMPONENT',[node('a'),node('a')]],
 ['GRAPH_SIZE',[]],['DEPENDENCY_CYCLE',[node('a','b'),node('b','a')]],
 ['DUPLICATE_EDGE',[node('a','b','b'),node('b')]],['SELF',[node('a','a')]],
 ['GRAPH_DEPTH',Array.from({length:17},(_,i)=>i?node('n'+i,'n'+(i-1)):node('n0'))],
 ['GRAPH_SIZE',Array.from({length:65},(_,i)=>node('n'+i))],
 ['EDGE_LIMIT',Array.from({length:17},(_,i)=>node('n'+i,...Array.from({length:i},(_,j)=>'n'+j)))]
])test(error+' '+graph.length,()=>assert.throws(()=>plan(graph),new RegExp(error)));
import {scheduleReview} from '../src/omega/osrf-plan.mjs';
const schedule=extra=>scheduleReview([node('frame-9'),node('kratt-prime','frame-9')],{
 task:'process',now:1,deadline:1000,attempt:0,busy:0,cancelled:false,...extra});
for(const [expected,options] of Object.entries({DEPENDENCY:{unhealthy:['frame-9']},CANCELLED:{cancelled:true},
 DEADLINE:{now:1000},RETRY_EXHAUSTED:{attempt:2},OVERLOADED:{busy:1},ELIGIBLE:{attempt:1}}))
 test(expected,()=>{const d=schedule(options);assert.equal(d.reason,expected);assert.deepEqual(d,schedule(options));assert.ok(!d.execution_allowed)});
test('unknown task denied',()=>assert.throws(()=>schedule({task:'dispatch'}),/TASK/));
