import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { normalizeFrame9Snapshot, frame9ObservationEvent, readFrame9HostSnapshot, readFrame9HostEvent } from '../src/frame9-host-bridge.mjs';
import { proposeComputeRoute } from '../src/hardware-capabilities.mjs';
const now=Date.parse('2026-12-05T12:00:00Z');
const token='a'.repeat(32);
const fixture=()=>({schema_version:1,collected_at:'2026-12-05T12:00:00.000000+00:00',
 agent:{name:'frame9-host-probe',version:'0.1.0',mode:'read-only',root_required:false},support:'available',
 os:{family:'Linux',distribution:{id:'fixture',pretty_name:'Fixture',version_id:'1'}},
 kernel:{name:'Linux',release:'6.0',architecture:'x86_64'},
 hardware:{product_model:'private model',cpu_model:'private cpu',logical_cpus:8,memory:{total_mib:8192,available_mib:4096}},
 runtime:{python:'3.12',uptime_seconds:42},kernel_interfaces:{procfs_accessible:true,sysfs_accessible:true},
 privacy:{hostname_included:false,serial_numbers_included:false,mac_addresses_included:false,ip_addresses_included:false}});
test('W03 minimized FRAME9 projection cannot grant compute execution',()=>{
 const r=normalizeFrame9Snapshot(fixture(),{now});
 assert.equal(r.logicalCpus,8);assert.equal(r.totalMemoryMiB,8192);
 assert.equal(r.verification,'UNVERIFIED');assert.equal(r.authority,'NONE');
 assert.equal(r.snapshot.devices[0].state,'DETECTED');assert.deepEqual(r.snapshot.devices[0].backends,[]);
 assert.equal(proposeComputeRoute({snapshot:r.snapshot,stage:'DECODE',allowedBackends:['CPU'],requireLocal:true}).proposal.state,'BLOCKED');
 assert.doesNotMatch(JSON.stringify(r),/private model|private cpu|Fixture/);
});
test('W03 missing data stays null and empty',()=>{
 const f=fixture();f.hardware.logical_cpus=null;f.hardware.memory.available_mib=null;
 const r=normalizeFrame9Snapshot(f,{now});assert.equal(r.availableMemoryMiB,null);assert.deepEqual(r.snapshot.devices,[]);
});
test('W03 rejects private and unsupported input',()=>{
 const f=fixture();f.privacy.hostname_included=true;
 assert.throws(()=>normalizeFrame9Snapshot(f,{now}),/PRIVACY/);
 const g=fixture();g.support='unsupported_os';assert.throws(()=>normalizeFrame9Snapshot(g,{now}),/UNSUPPORTED/);
 const h=fixture();h.hostname='private';assert.throws(()=>normalizeFrame9Snapshot(h,{now}),/SCHEMA/);
});
test('W03 rejects stale and invalid observations',()=>{
 const f=fixture();assert.throws(()=>normalizeFrame9Snapshot(f,{now:now+60001}),/STALE/);
 assert.throws(()=>normalizeFrame9Snapshot(f,{now:now-1}),/STALE/);
 f.hardware.memory.available_mib=9000;assert.throws(()=>normalizeFrame9Snapshot(f,{now}),/METRICS/);
});
test('W03 existing fabric event preserves correlation and lacks authority',()=>{
 const r=frame9ObservationEvent(fixture(),{eventId:'obs-1',correlationId:'task-1',nodeId:'local-node',agentId:'host-agent',sequence:1},{now});
 assert.equal(r.event_type,'frame9.host.observed');assert.equal(r.correlation_id,'task-1');
 assert.equal(r.payload.authority,'NONE');assert.equal(r.payload.verification,'UNVERIFIED');
 assert.equal(Object.isFrozen(r.payload),true);
});
async function withServer(t,handler){
 const s=http.createServer(handler);await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve);});
 t.after(()=>new Promise(resolve=>s.close(resolve)));return s.address().port;
}
test('W03 local HTTP transport requires opt-in and sends fixed authenticated GET',async t=>{
 let requests=0;
 const port=await withServer(t,(req,res)=>{requests++;
 assert.equal(req.method,'GET');assert.equal(req.url,'/v1/snapshot');assert.equal(req.headers.authorization,'Bearer '+token);
 res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(fixture()));});
 await assert.rejects(readFrame9HostSnapshot({token,port,now:()=>now}),/DENIED/);
 assert.equal(requests,0);
 const r=await readFrame9HostSnapshot({token,port,now:()=>now,authorize:()=>true});assert.equal(r.logicalCpus,8);assert.equal(requests,1);
});
test('W03 rejects redirect and excessive response',async t=>{
 const redirect=await withServer(t,(_req,res)=>{res.writeHead(302,{Location:'http://127.0.0.1:1/'});res.end();});
 await assert.rejects(readFrame9HostSnapshot({token,port:redirect,authorize:()=>true}),/HTTP_REJECTED/);
 const large=await withServer(t,(_req,res)=>{res.writeHead(200,{'Content-Type':'application/json'});res.end('x'.repeat(70000));});
 await assert.rejects(readFrame9HostSnapshot({token,port:large,authorize:()=>true}),/RESPONSE_LIMIT/);
});

test('W03 authenticated probe response becomes a fabric event without re-reading raw data',async t=>{
 let requests=0;
 const port=await withServer(t,(req,res)=>{requests++;assert.equal(req.url,'/v1/snapshot');
 res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(fixture()));});
 const metadata={eventId:'obs-1',correlationId:'task-1',nodeId:'local-node',agentId:'host-agent',sequence:1};
 const options={token,port,now:()=>now,authorize:()=>true};
 await assert.rejects(readFrame9HostEvent(options,{...metadata,sequence:0}),/METADATA/);assert.equal(requests,0);
 await assert.rejects(readFrame9HostEvent({...options,authorize:()=>false},metadata),/DENIED/);assert.equal(requests,0);
 const event=await readFrame9HostEvent(options,metadata);
 assert.deepEqual(event,frame9ObservationEvent(fixture(),metadata,{now}));assert.equal(requests,1);
 assert.equal(event.payload.authority,'NONE');assert.equal(event.payload.verification,'UNVERIFIED');
});
