import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {digest} from '../../kratt-core/src/sovereign-cia-trust.mjs';
import {authorizeIntakeVerdict,authorizeIntakeRoute} from '../src/omega/w03-intake.mjs';

const cases=[
 ['resolved false',async()=>false,false],['resolved true',async()=>true,true],
 ['rejection',async()=>{throw Error('unavailable');},false],
 ['synchronous false',()=>false,false],['synchronous true',()=>true,true],
 ['truthy object',()=>({status:'APPROVED'}),false],['truthy string',()=> 'true',false],
 ['undefined',()=>undefined,false],['resolved object',async()=>({approved:true}),false],
 ['null',()=>null,false],['number',()=>1,false],['array',()=>[],false],
 ['throw',()=>{throw Error('unavailable');},false]
];
for(const [name,input,expected] of cases){
 test('W03 intake verdict: '+name,async()=>assert.equal(await authorizeIntakeVerdict(input),expected));
}
test('W03 unresolved schedule cannot advance its caller',async()=>{
 let complete;
 const pending=new Promise(resolve=>{complete=resolve;});
 let advanced=false;
 const checked=authorizeIntakeVerdict(()=>pending).then(ok=>{if(ok)advanced=true;return ok;});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(advanced,false);
 complete(false);
 assert.equal(await checked,false);
});
test('W03 role routes decisions through awaited checks before durable admission and successful completion',async()=>{
 const src=await readFile(new URL('../src/omega/sovereign-drc-roles.mjs',import.meta.url),'utf8');
 const section=src.slice(src.indexOf("async function handle"),src.indexOf("if(peer!=='goliath-os')return denied();"));
 const schedule=section.indexOf("if(!await authorizeIntakeVerdict(()=>intake.schedule(prepared,grant,attestations)))return denied();");
 const reconcile=section.indexOf("if(!await authorizeIntakeVerdict(()=>intake.reconcile(prepared,result,event.event,durableAck)))return blocked();");
 assert.ok(schedule>=0 && schedule<section.indexOf('await transportStore.receive(prepared,wire,grantDigest)'));
 const audit=section.indexOf("appendReceipt(reviewPools,c,key,review,'execution'");
 assert.ok(audit>=0 && audit<reconcile);
 assert.ok(reconcile<section.indexOf('return {...result,event:event.event'));
 assert.equal(section.match(/!await authorizeIntakeVerdict\(\(\)=>intake\.ready\(/g)?.length,2);
});

test('W03 authority does not invoke a custom thenable',async()=>{
 let invoked=false;
 assert.equal(await authorizeIntakeVerdict(()=>({then(resolve){invoked=true;resolve(true);}})),false);
 assert.equal(invoked,false);
 assert.equal(await authorizeIntakeVerdict(()=>({get then(){throw Error('not a verdict');}})),false);
});

for(const label of ['unchanged','withdrawn','superseded','unavailable']){
 test('W03 route refreshes durable authority after the decision: '+label,async()=>{
  const original={body:{eventDigest:'same-event'},recordDigest:digest('test-record','confirmed')};
  let complete,entered,reads=0;
  const pending=new Promise(resolve=>{complete=resolve;});
  const started=new Promise(resolve=>{entered=resolve;});
  const get=async()=>{
   if(++reads===1)return original;
   if(label==='unchanged')return structuredClone(original);
   if(label==='superseded')return {...original,recordDigest:digest('test-record','different')};
   if(label==='unavailable')throw Error('database unavailable');
   return false;
  };
  const result=authorizeIntakeRoute(get,async receipt=>{
   receipt.eventDigest='local-copy-only';
   entered();
   return pending;
  });
  await started;
  assert.equal(reads,1);
  complete(true);
  assert.equal(await result,label==='unchanged');
  assert.equal(reads,2);
  assert.equal(original.body.eventDigest,'same-event');
 });
}

test('W03 unverified record identity cannot be used for a route decision',async()=>{
 let called=false;
 assert.equal(await authorizeIntakeRoute(async()=>({body:{}}),()=>{called=true;return true;}),false);
 assert.equal(called,false);
});

test('W03 denied route does not refresh or proceed',async()=>{
 let reads=0;
 assert.equal(await authorizeIntakeRoute(async()=>{
  reads++;return {body:{},recordDigest:digest('test-record','confirmed')};
 },async()=>false),false);
 assert.equal(reads,1);
});
