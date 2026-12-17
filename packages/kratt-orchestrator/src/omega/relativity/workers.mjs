import {Worker,workerData,parentPort,isMainThread} from 'node:worker_threads';
import {analyze} from './scenarios.mjs';
import {hash,requireThat,AssuranceError} from './contracts.mjs';

// Separate workers for independent analyses only. No credentials, network
// clients, policies from scenario parameters or user-provided worker source.
if(!isMainThread&&workerData?.type==='relativity.batch.v1'){
  const {decision,host,now}=workerData.job;
  try{parentPort.postMessage({report:analyze(decision,host,{now})});}
  catch(e){parentPort.postMessage({code:e.code??'ANALYSIS_FAILED'});}
}
export async function runBatch(jobs,{parallelism=2,timeoutMs=5000,signal}={}){
  requireThat(Array.isArray(jobs)&&jobs.length<=16&&Number.isInteger(parallelism)&&parallelism>=1&&parallelism<=4&&
    Number.isInteger(timeoutMs)&&timeoutMs>=1&&timeoutMs<=10000,'BATCH_LIMIT');
  const active=new Set(),results=[],deadline=performance.now()+timeoutMs;
  let next=0,stopped=false;
  const batch=jobs.map(input=>{
    hash(input);
    const {decision,host,now}=structuredClone(input);
    requireThat(Number.isSafeInteger(now),'CLOCK');
    return {decision,host:{principal:host.principal,tenant:host.tenant,policyDigest:host.policyDigest,pins:host.pins},now};
  });
  async function lane(){
    while(next<batch.length&&!stopped){
      const i=next++,ms=deadline-performance.now();
      requireThat(!signal?.aborted&&ms>0,'CANCELLED_OR_DEADLINE');
      const worker=new Worker(new URL(import.meta.url),{env:{},execArgv:[],workerData:{type:'relativity.batch.v1',job:batch[i]},
        resourceLimits:{maxOldGenerationSizeMb:64,maxYoungGenerationSizeMb:8}});
      active.add(worker);
      let timer,abort;
      try{
        results[i]=await new Promise((resolve,reject)=>{
          abort=()=>reject(new AssuranceError('CANCELLED_OR_DEADLINE'));
          signal?.addEventListener('abort',abort,{once:true});
          timer=setTimeout(abort,ms);
          worker.once('error',reject);
          worker.once('exit',()=>reject(new AssuranceError('WORKER_EXIT')));
          worker.once('message',r=>r.report?resolve(r.report):reject(new AssuranceError(r.code)));
        });
      }finally{
        clearTimeout(timer);signal?.removeEventListener('abort',abort);
        await worker.terminate();active.delete(worker);
      }
    }
  }
  try{await Promise.all(Array.from({length:Math.min(batch.length,parallelism)},lane));return results;}
  finally{stopped=true;await Promise.all([...active].map(w=>w.terminate()));}
}
