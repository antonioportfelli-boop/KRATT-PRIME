// Component dependency projection. Never supplies a launch grant.
import {FUNCTION_GRAPH_LIMITS as L} from './function-graph.mjs';
import {exact} from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import {canonical,need} from '../../../kratt-core/src/osrf-review.mjs';

const id=x=>typeof x==='string' && /^[a-z][a-z0-9.-]{0,47}$/.test(x);
const version=x=>typeof x==='string' && /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/.test(x);
const cmp=(a,b)=>a.id<b.id?-1:a.id>b.id?1:0;
export function resolveComponents(nodes,unhealthy=[]){
  need(Array.isArray(nodes)&&nodes.length>0&&nodes.length<=L.maxNodes &&
    Array.isArray(unhealthy)&&unhealthy.length<=nodes.length,'GRAPH_SIZE');
  const byId=new Map(),resolved=[],omitted=[];
  let edges=0;
  for(const row of nodes){
    need(exact(row,['id','version','dependencies'])&&id(row.id)&&version(row.version)&&
      Array.isArray(row.dependencies)&&row.dependencies.length<=L.maxEdges,'NODE');
    need(!byId.has(row.id),'DUPLICATE_COMPONENT');
    byId.set(row.id,row);
  }
  need(unhealthy.every(k=>byId.has(k)),'UNKNOWN_HEALTH');
  for(const row of [...nodes].sort(cmp)){
    const seen=new Set(), deps=[];
    for(const d of row.dependencies){
      need(++edges<=L.maxEdges,'EDGE_LIMIT');
      need(exact(d,['id','version','optional'])&&id(d.id)&&version(d.version)&&typeof d.optional==='boolean','EDGE');
      need(d.id!==row.id,'SELF');
      need(!seen.has(d.id),'DUPLICATE_EDGE');
      seen.add(d.id);
      if(!byId.has(d.id)){
        need(d.optional,'MISSING_DEPENDENCY');
        omitted.push([row.id,d.id]);
      }else{
        need(byId.get(d.id).version===d.version,'VERSION');
        deps.push({...d});
      }
    }
    resolved.push({id:row.id,version:row.version,dependencies:deps.sort(cmp)});
  }
  need(canonical({nodes}).length<=L.maxSerializedBytes,'GRAPH_BYTES');
  const order=[],done=new Set(),failed=new Set(unhealthy),blocked=[];
  for(let depth=1;done.size<resolved.length;depth++){
    need(depth<=16,'GRAPH_DEPTH');
    const ready=resolved.filter(n=>!done.has(n.id)&&n.dependencies.every(d=>done.has(d.id)));
    need(ready.length,'DEPENDENCY_CYCLE');
    for(const n of ready){
      const required=n.dependencies.filter(d=>!d.optional&&failed.has(d.id)).map(d=>d.id);
      if(required.length||failed.has(n.id)){
        blocked.push({id:n.id,required,unhealthy:failed.has(n.id)});
        failed.add(n.id);
      }
      done.add(n.id);order.push(n.id);
    }
  }
  return {resolved,omitted:omitted.sort((a,b)=>cmp({id:a.join('/')},{id:b.join('/')})),blocked,
    start_order:blocked.length?[]:order,stop_order:blocked.length?[]:[...order].reverse(),
    runtime_authority:'NONE',execution_allowed:false,dispatch_allowed:false,launch_allowed:false};
}

// Pure scheduling decision for one engineering step. The caller supplies a recorded clock.
export function scheduleReview(nodes, {unhealthy=[], task, now, deadline, attempt, busy, cancelled}){
  const plan=resolveComponents(nodes,unhealthy);
  need(['describe','health','observe','process','checkpoint','drain','shutdown'].includes(task),'TASK');
  need([now,deadline,attempt,busy].every(n=>Number.isSafeInteger(n)&&n>=0) &&
    typeof cancelled==='boolean'&&deadline<=now+30000,'BUDGET');
  const reason=cancelled?'CANCELLED':now>=deadline?'DEADLINE':busy?'OVERLOADED':
    attempt>=2?'RETRY_EXHAUSTED':plan.blocked.length?'DEPENDENCY':'ELIGIBLE';
  const target=task==='process'?'kratt-prime':'frame-9';
  need(plan.resolved.some(n=>n.id===target),'TARGET');
  return {task,target,reason,now,deadline,attempt,busy,cancelled,unhealthy:[...unhealthy].sort(),
    concurrency:1,backoff_ms:reason==='ELIGIBLE'&&attempt?100:0,execution_allowed:false};
}
