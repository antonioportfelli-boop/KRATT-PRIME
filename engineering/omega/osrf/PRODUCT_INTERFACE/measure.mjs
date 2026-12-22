// Existing KRATT Observatory projection of a real test operation. No HTTP server.
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {resolve,join} from 'node:path';
import {createOperationEvent,projectOperation,validateOperationTransition,
    runtimeOperationHash,summarizeModules} from './runtime-observatory.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
export function measure(output){
 const root=resolve(import.meta.dirname,'..');
 const id=randomUUID(), events=[];
 const input_ref='RUNTIME_CONFIG/inputs.lock.json';
 let current=null,previous='0'.repeat(64),start=null;
 function note(status,refs=[]){
   const now=new Date().toISOString();
   if(status==='running')start=now;
   const end=['succeeded','failed'].includes(status)?now:null;
   const event=createOperationEvent({schema_version:'kratt-runtime-operation/v1',event_id:randomUUID(),
     event_type:'operation.'+status,operation_id:id,correlation_id:id,module_id:'kratt-prime',
     adapter_id:'frame-9',capability:'osrf-pair-test',capability_state:'partial',status,
     occurred_at:now,started_at:start,finished_at:end,duration_ms:end?Date.parse(end)-Date.parse(start):null,
     input_ref,output_ref:refs.length?'sample/event.json':null,evidence_refs:refs,
     environment:'test',runtime_version:'osrf-1'});
   if(!validateOperationTransition(current,event).ok)throw Error('INVALID_TRANSITION');
   const seq=events.length+1;
   current=projectOperation(event,seq,current);
   const hash=runtimeOperationHash(seq,previous,event);
   events.push({seq,previous,hash,event});previous=hash;
 }
 mkdirSync(output,{mode:0o700});
 note('queued');
 note('running');
 const p=spawnSync('python3',['-I','-B',join(root,'CLI/check.py'),'pair-test','--json','--output',join(output,'sample')],
   {timeout:16000,env:{PATH:process.env.PATH,LANG:'C.UTF-8'},maxBuffer:65536});
 const ok=p.status===0 && JSON.parse(p.stdout).pair==='STOPPED';
 const refs=ok?['producer','event','session','source'].map(k=>{
   const ref='sample/'+k+'.json';
   return {kind:'artifact',ref,digest:'sha256:'+sha(readFileSync(join(output,ref)))};
 }):[];
 note(ok?'succeeded':'failed',refs);
 const result={operation:current,events,summary:summarizeModules([current]),inputs_sha256:sha(readFileSync(join(root,input_ref))),
   native_integration:'BLOCKED',runtime_authority:'NONE',goliath_ack:null};
 writeFileSync(join(output,'operation.json'),JSON.stringify(result,null,2),{mode:0o600,flag:'wx'});
 return result;
}
if(process.argv[1]===import.meta.filename){
 const record=measure(resolve(process.argv[2]));
 console.log(JSON.stringify(record.summary));
 if(record.operation.status!=='succeeded')process.exitCode=2;
}
