// CPU-only revalidation of preserved native bytes at the recorded clock.
import {readFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {processObservation,principal,hash} from '../../src/osrf-review.mjs';
const raw=readFileSync(process.argv[2]+'/producer.json');
const event=readFileSync(process.argv[2]+'/event.json');
const m=JSON.parse(raw);
const cfg={peer:principal,hostId:m.host_id,tenant:'local',instance:m.host_id.slice(5),now:Date.parse(m.observed_at)};
const rows=[];
for(const count of [100,1000,10000]){
 const lat=[],start=performance.now(),cpu=process.cpuUsage(),before=process.resourceUsage();
 for(let i=0;i<count;i++){
   const t=performance.now();
   if(!processObservation(raw,cfg).wire.equals(event))throw Error('EVENT_MISMATCH');
   lat.push((performance.now()-t)*1000);
 }
 const ms=performance.now()-start,delta=process.cpuUsage(cpu),after=process.resourceUsage();
 lat.sort((a,b)=>a-b);
 const q=p=>lat[Math.ceil(count*p)-1];
 rows.push({count,elapsed_ms:ms,per_second:count*1000/ms,p50_us:q(.50),p95_us:q(.95),p99_us:q(.99),max_us:q(1),
 cpu_ms:(delta.user+delta.system)/1000,process_peak_rss_KiB:after.maxRSS,fs_output_blocks:after.fsWrite-before.fsWrite,
 queue_depth:0,in_flight:1,disk_growth:null,recovery_ms:null});
}
console.log(JSON.stringify({scope:'same native sample, historical clock, CPU and byte equality only, no transport or database',raw_sha256:hash(raw),event_sha256:hash(event),rows},null,2));
