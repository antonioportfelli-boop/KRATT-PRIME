import { createSaga, transitionSaga } from '../../kratt-core/src/saga.mjs';
import { digest, exact, isId, isDigest, isTime } from '../../kratt-core/src/sovereign-cia-trust.mjs';

const KIND='genome-agent-checkpoint-v1';
const MAX=128;
const blocked=reason=>Object.freeze({status:'BLOCKED',reason,dispatchAllowed:false,requiresFreshAdmission:true,admission:'DENY'});
const SESSION=['tenant','sessionId','goalDigest','createdAt'];
const EVENT=['revision','state','observedAt','taskDigest','planDigest','evidenceDigest'];
const allowedState=new Set(['RUNNING','COMPENSATING','SUCCEEDED','FAILED','CANCELLED']);
const eventValid=e=>exact(e,EVENT)&&Number.isSafeInteger(e.revision)&&e.revision>=1&&e.revision<=MAX&&
 allowedState.has(e.state)&&isTime(e.observedAt)&&e.observedAt>0&&e.observedAt<=8640000000000000&&
 [e.taskDigest,e.planDigest,e.evidenceDigest].every(isDigest);

/** Dedicated host-owned PrimeStore-shaped journal per session. This persists
 * checkpoint references, never prompt contents, credentials or model actions.
 * A resumed session is a review-only projection; no automatic continuation.
 * A production multi-owner host must use the existing fenced PostgreSQL journal,
 * a tenant-bound journal identity and its own authoritative admission gate.
 */
export function createPersistentAgentHarness({store,session,verifyCheckpoint,now=Date.now}={}){
 if(typeof store?.readAll!=='function'||typeof store?.put!=='function'||
  !exact(session,SESSION)||!isId(session.tenant)||!isId(session.sessionId)||!isDigest(session.goalDigest)||
  !isTime(session.createdAt)||session.createdAt<=0||session.createdAt>8640000000000000||
  typeof verifyCheckpoint!=='function'||typeof now!=='function')throw TypeError('HARNESS_CONFIG');
 const spec=Object.freeze({...session}),sessionDigest=digest('agent-session-v1',spec);
 const entryId=revision=>'harness:'+digest('agent-checkpoint-id',{sessionDigest,revision}).slice(7);
 let tail=Promise.resolve(),uncertain=false;
 function serial(fn){
  const next=tail.then(async()=>{if(uncertain)return blocked('HARNESS_REOPEN_REQUIRED');
   try{return await fn();}catch{uncertain=true;return blocked('HARNESS_JOURNAL_OR_VERIFIER_UNAVAILABLE');}});
  tail=next.catch(()=>{});return next;
 }
 function apply(saga,checkpoint){
  const clock=now();
  if(!isTime(clock)||clock<=0||!eventValid(checkpoint)||checkpoint.revision!==saga.version+1||
   checkpoint.observedAt<Date.parse(saga.updatedAt)||checkpoint.observedAt>clock)throw Error('HARNESS_CHECKPOINT_ORDER');
  const moved=transitionSaga(saga,checkpoint.state,{id:entryId(checkpoint.revision),
   at:new Date(checkpoint.observedAt).toISOString(),taskDigest:checkpoint.taskDigest,
   planDigest:checkpoint.planDigest,evidenceDigest:checkpoint.evidenceDigest});
  if(!moved.ok)throw Error('HARNESS_STATE_TRANSITION');
  return moved.value;
 }
 async function replay(){
  const rows=await store.readAll();
  if(!Array.isArray(rows)||rows.length>MAX)throw Error('HARNESS_JOURNAL_LIMIT');
  let saga=createSaga({id:sessionDigest,goal:spec.goalDigest,createdAt:new Date(spec.createdAt).toISOString()});
  for(const [index,row] of rows.entries()){
   const v=row.value;
   if(row.sequence!==index+1||row.key!==KIND||row.id!==entryId(index+1)||
    !exact(v,['sessionDigest','checkpoint'])||v.sessionDigest!==sessionDigest||!eventValid(v.checkpoint))
     throw Error('HARNESS_JOURNAL_BINDING');
   const cp=Object.freeze({...v.checkpoint});
   if(await verifyCheckpoint(cp,spec)!==true)throw Error('HARNESS_EVIDENCE_REFUSED');
   saga=apply(saga,cp);
  }
  return saga;
 }
 const result=saga=>Object.freeze({status:'CHECKPOINT_REVIEW_ONLY',sessionDigest,state:saga.state,
  revision:saga.version,checkpoint:saga.events.at(-1)??null,requiresFreshAdmission:true,dispatchAllowed:false,admission:'DENY'});
 return Object.freeze({
  resume:()=>serial(async()=>result(await replay())),
  checkpoint(input){
   // Snapshot before waiting; do not retain caller-owned references.
   if(!eventValid(input))return Promise.resolve(blocked('HARNESS_CHECKPOINT_INVALID'));
   const cp=Object.freeze({...input});
   return serial(async()=>{
    const saga=await replay();
    if(cp.revision!==saga.version+1)return blocked('HARNESS_STALE_REVISION');
    const next=apply(saga,cp);
    if(await verifyCheckpoint(cp,spec)!==true)return blocked('HARNESS_EVIDENCE_REFUSED');
    const saved=await store.put({idempotencyKey:entryId(cp.revision),key:KIND,value:{sessionDigest,checkpoint:cp}});
    if(saved?.ok!==true||saved.duplicate!==false){uncertain=true;return blocked('HARNESS_WRITE_UNCERTAIN');}
    return result(next);
   });
  }
 });
}
