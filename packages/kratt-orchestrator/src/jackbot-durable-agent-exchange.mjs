import { randomUUID } from 'node:crypto';
import { createAgentExchange } from './jackbot-agent-exchange.mjs';

const KEY = 'jackbot-jif1-event';
const fail = code => { throw new Error(code); };
const own = (v,keys) => v && Object.getPrototypeOf(v) === Object.prototype &&
  Reflect.ownKeys(v).length === keys.length && keys.every(k=>Object.hasOwn(v,k));

// Dedicated PrimeStore journal, single writer, trusted local host only.
// Every operation reconstructs the bounded state from verified journal entries.
// Historical replay restores data, not current authorization.
export function createDurableAgentExchange({store, authorize=()=>false, now=Date.now, maxTasks=50}={}) {
  if (!store || typeof store.readAll!=='function' || typeof store.put!=='function') fail('STORE_REQUIRED');
  if (!Number.isSafeInteger(maxTasks) || maxTasks<1 || maxTasks>1000) fail('INVALID_CAPACITY');
  let tail=Promise.resolve();
  const serial = operation => {
    const result=tail.then(operation);
    tail=result.catch(()=>{});
    return result;
  };
  async function recover() {
    const rows=await store.readAll();
    if (!Array.isArray(rows) || rows.length>4*maxTasks) fail('JIF_JOURNAL_LIMIT');
    let replay=true, clock=0, taskId;
    const engine=createAgentExchange({maxTasks, now:()=>clock, newTaskId:()=>taskId,
      authorize:(...args)=>replay || authorize(...args)===true});
    for (const row of rows) {
      const e=row.value;
      if (row.key!==KEY || !own(e,['version','op','principal','taskId','at','payload']) ||
          e.version!==1 || !Number.isSafeInteger(e.at) || typeof e.principal!=='string' ||
          typeof e.taskId!=='string' || !['create','submit'].includes(e.op)) fail('JIF_JOURNAL_INVALID');
      clock=e.at; taskId=e.taskId;
      if (e.op==='create') {
        if (engine.create(e.principal,e.payload).taskId!==e.taskId) fail('JIF_REPLAY_ID');
      } else if (engine.submit(e.principal,e.taskId,e.payload).status!=='RECEIVED') fail('JIF_REPLAY_DUPLICATE');
    }
    replay=false; clock=now();
    if (!Number.isSafeInteger(clock)) fail('INVALID_CLOCK');
    return {engine,clock,setId:value=>{taskId=value;}};
  }
  function mutate(op,principal,taskId,payload) {
    // Clone before queueing; caller cannot change queued data.
    const input=structuredClone(payload);
    return serial(async()=>{
      const {engine,clock,setId}=await recover();
      if(op==='create') {taskId=randomUUID();setId(taskId);}
      const result=op==='create' ? engine.create(principal,input) : engine.submit(principal,taskId,input);
      if (result.status==='DUPLICATE') return result;
      const entry={version:1,op,principal,taskId,at:clock,payload:input};
      const receipt=await store.put({key:KEY,idempotencyKey:randomUUID(),value:entry});
      if(receipt?.ok!==true || receipt.duplicate!==false) fail('JIF_STORE_WRITE_UNCONFIRMED');
      return result;
    });
  }
  return Object.freeze({
    create:(principal,request)=>mutate('create',principal,null,request),
    submit:(principal,taskId,report)=>mutate('submit',principal,taskId,report),
    inbox:(principal,taskId)=>serial(async()=> (await recover()).engine.inbox(principal,taskId)),
    review:(principal,taskId)=>serial(async()=> (await recover()).engine.review(principal,taskId)),
  });
}
