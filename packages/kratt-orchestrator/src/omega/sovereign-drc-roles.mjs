import { createPrivateKey, createPublicKey, randomUUID, sign } from 'node:crypto';
import { Pool } from 'pg';
import { CIA_VERSION, canonical, digest, exact, signStatement, createTrustStore, validWindow } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { canonicalTaskDigest, evaluatePolicy } from '../../../kratt-core/src/policy.mjs';
import { validateEvidenceRecord } from '../../../kratt-core/src/contracts.mjs';
import { encodeHello, verifyHello, UIP_VERSION } from '../../../kratt-core/src/sovereign-uip.mjs';
import { createPostgresOmegaLeaseManager } from '../../../kratt-core/src/postgres-omega-lease.mjs';
import { createPostgresOmegaJournal } from '../../../kratt-core/src/postgres-omega-journal.mjs';
import { createJackbotEventStore } from '../jackbot-event-store.mjs';
import { createOmegaAuthority, canonicalOmegaAuthorityPayload } from './phase2-authority.mjs';
import { prepareOmegaPhase2Task } from './phase2-runtime.mjs';
import { RATE_CAPABILITY } from './contract-rate.mjs';
import { GEB_ACTION, prepareGebTask, createGebSandbox, reservationId } from './sovereign-geb.mjs';
import { drcCall } from './sovereign-drc-transport.mjs';
import { createDrcInboxOutbox } from './sovereign-drc-inbox.mjs';

const denied=()=>({status:'DENIED'});
const blocked=()=>({status:'BLOCKED'});
const scopeFields=['tenant','source','destination','sourceSha','destinationSha','taskDigest','taskId','capability','nonce'];
const roles=['cerberus','toepaera','pandora'];
const details=(p,context)=>({cerberus:digest('policy-context',context),toepaera:digest('evidence-set',p.evidence),pandora:digest('budget',p.budget)});
function poolFor(c){
 const u=new URL(c.databaseUrl);
 if(u.protocol!=='postgresql:'||u.hostname!=='127.0.0.1'||u.pathname!=='/kratt_inference_test'||u.search||
  !/^test_[a-f0-9]{32}$/.test(c.schema))throw Error('DRC_DISPOSABLE_DATABASE_REQUIRED');
 return new Pool({connectionString:u.href,options:'-c search_path='+c.schema,connectionTimeoutMillis:3000,max:2});
}
export function createDrcRole(c){
 if(c.enabled!==true||c.accountId!=='sandbox-'+c.tenant||!['goliath-os',...roles,'omega','jackbot'].includes(c.role))throw Error('DRC_CONFIG');
 const trust=createTrustStore(c.snapshot,{minimumRevision:c.minimumRevision});
 const now=()=>Date.now();
 const host={enabled:true,tenant:c.tenant,accountId:c.accountId,policyVersion:c.policyVersion,sourceCommit:c.pins.omega,
  pins:c.pins,context:c.context,trust,now,uip:{expected:c.expected,minimumVersion:1,allowedCapabilities:[GEB_ACTION]}};
 const key=c.signingKey?createPrivateKey(c.signingKey):null;
 const statement=(kind,b)=>signStatement(kind,{version:CIA_VERSION,keyId:c.keyId,...b},key);
 const verifyRole=(kind,s,role)=>trust.verify(kind,s,{component:role,tenant:c.tenant,sourceSha:c.pins[role],now:now()});
 const approved=e=>validateEvidenceRecord(e).ok&&e.result==='VERIFIED'&&c.approvedEvidenceDigests.includes(digest('evidence-record',e));
 function checkBase(hello,p){
  if(!exact(p,['task','envelope','grants','evidence','budget'])||!Array.isArray(p.grants)||p.grants.length!==1||
   !Array.isArray(p.evidence)||p.evidence.length!==1||!p.evidence.every(approved))return false;
  const u=verifyHello(hello,{...host.uip,trust,now:now()});
  if(!u.verified||!u.capabilities.includes(GEB_ACTION))return false;
  const b=p.envelope?.body,g=p.grants[0]?.body,t=p.task;
  if(!b||!g||!verifyRole('task',p.envelope,'goliath-os')||!verifyRole('grant',p.grants[0],'ARHIDEKT')||
   g.issuer!=='ARHIDEKT'||g.subject!=='goliath-os'||g.parentDigest!==null||
   !scopeFields.every(k=>b[k]===g[k])||b.grantDigest!==digest('grant-record',p.grants[0])||
   b.issuedAt<g.issuedAt||b.expiresAt>g.expiresAt||
   b.source!==u.source||b.destination!==u.destination||b.tenant!==u.tenant||b.sourceSha!==u.sourceSha||b.destinationSha!==u.destinationSha||
   b.nonce!==u.challenge||b.capability!==GEB_ACTION||b.taskId!==t.task_id||b.taskDigest!==canonicalTaskDigest(t)||
   t.actor!=='goliath-os'||t.action!==GEB_ACTION||t.target?.resource_type!=='omega-sandbox-account'||t.target?.resource_id!==c.accountId||
   !exact(t.constraints,['quantity','duration','challenge','omegaSourceSha','policyVersion'])||
   t.constraints.challenge!==u.challenge||t.constraints.omegaSourceSha!==c.pins.omega||t.constraints.policyVersion!==c.policyVersion||
   !exact(p.budget,['units','currency','reservationId'])||p.budget.units!==1||p.budget.currency!=='compute-unit'||
   p.budget.reservationId!==reservationId(c.tenant,t.task_id))return false;
  return evaluatePolicy(t,p.evidence,c.context,{now:now(),verifyEvidence:approved}).decision==='ALLOW';
 }
 const call=(role,body)=>drcCall(c.tls,c.endpoints[role],body);
 const pool=['goliath-os','omega','jackbot'].includes(c.role)?poolFor(c):null;
 const transportStore=c.role==='goliath-os'?createDrcInboxOutbox({pool,accountId:c.accountId}):null;
 const nativeAuthority=c.role==='omega'?createOmegaAuthority({audience:'omega-local:'+c.accountId,policyVersion:c.policyVersion,now,
  trustedKeys:[{issuer:'drc-cerberus',keyId:'drc-omega-grant',publicKey:createPublicKey(c.nativeGrantPublic),
   principals:['goliath-os'],capabilities:[RATE_CAPABILITY]}]}):null;
 async function handle(input,peer){
  if(c.role==='goliath-os'){
   if(peer!=='frame-9'||!exact(input,['op','task','root','evidence','budget'])||input.op!=='submit')return denied();
   const {task,root,evidence,budget}=input,g=root?.body;
   if(!g||!verifyRole('grant',root,'ARHIDEKT')||!validWindow(g,now()))return denied();
   const envelope=statement('task',{...Object.fromEntries(scopeFields.map(k=>[k,g[k]])),issuedAt:g.issuedAt,expiresAt:g.expiresAt,grantDigest:digest('grant-record',root)});
   const hello=encodeHello({version:UIP_VERSION,keyId:c.keyId,issuedAt:g.issuedAt,expiresAt:g.expiresAt,
    ...c.expected,capabilities:GEB_ACTION,versions:'1'},key);
   const p={task,envelope,grants:[root],evidence,budget};
   if(!checkBase(hello,p))return denied();
   const attestations={};
   for(const role of roles){
    const a=await call(role,{op:'attest',hello,packet:p});
    if(a.status!=='APPROVED'||!verifyRole('attestation:'+role,a.statement,role))return denied();
    attestations[role]=a.statement;
   }
   const candidate=canonical('geb-candidate',{...p,attestations}).toString();
   const prepared=prepareGebTask(hello,candidate,host);
   if(prepared.status!=='PREPARED_ONLY')return denied();
   const grant=await call('cerberus',{op:'native-grant',hello,candidate});
   if(grant.status!=='APPROVED')return denied();
   const wire=canonical('geb-wire',{hello,candidate,credential:grant.credential}).toString();
   await transportStore.receive(prepared,wire);
   const result=await call('omega',{op:'execute',wire});
   if(!['COMPLETED','REPLAYED'].includes(result.status))return result;
   await transportStore.settle(prepared,wire,result);
   const event=await call('jackbot',{op:'event',eventId:result.journal.eventId});
   if(event.status!=='FOUND'||event.event.evidenceRef!==result.bundle.evidence.contentDigest||
    event.event.correlationId!==prepared.task.correlationId)return blocked();
   await transportStore.acknowledge(prepared,wire,event.event);
   if(prepareGebTask(hello,candidate,host).status!=='PREPARED_ONLY')return blocked();
   return {...result,event:event.event};
  }
  if(peer!=='goliath-os')return denied();
  if(roles.includes(c.role)){
   if(exact(input,['op','hello','packet'])&&input.op==='attest'&&checkBase(input.hello,input.packet)){
    const e=input.packet.envelope;
    return {status:'APPROVED',statement:statement('attestation:'+c.role,{issuedAt:e.body.issuedAt,expiresAt:e.body.expiresAt,
     tenant:c.tenant,envelopeDigest:digest('task-record',e),decision:'APPROVE',detailDigest:details(input.packet,c.context)[c.role]})};
   }
   if(c.role==='cerberus'&&exact(input,['op','hello','candidate'])&&input.op==='native-grant'){
    const p=prepareGebTask(input.hello,input.candidate,host);
    if(p.status!=='PREPARED_ONLY')return denied();
    const t=prepareOmegaPhase2Task(p.task),e=JSON.parse(input.candidate).body.envelope.body;
    const unsigned={schema:'3xt-omega-authority/v1',issuer:'drc-cerberus',keyId:'drc-omega-grant',audience:'omega-local:'+c.accountId,
     ...Object.fromEntries(['taskId','requestDigest','inputDigest','principalId','capabilityId','policyVersion'].map(k=>[k,t[k]])),
     nonce:p.nonce,issuedAt:new Date(e.issuedAt).toISOString(),expiresAt:new Date(p.deadline).toISOString()};
    return {status:'APPROVED',credential:{...unsigned,signature:sign(null,canonicalOmegaAuthorityPayload(unsigned),createPrivateKey(c.nativeGrantPrivate)).toString('base64url')}};
   }
   return denied();
  }
  if(c.role==='omega'&&exact(input,['op','wire'])&&input.op==='execute'){
   const m=createPostgresOmegaLeaseManager({pool,journalId:c.accountId});
   const a=await m.acquire({ownerId:randomUUID(),ttlMs:30000});
   if(a.status!=='ACQUIRED')return blocked();
   let result;
   try{
    const b=createGebSandbox({host,pool,lease:a.lease,authority:nativeAuthority,capacityUnits:1,
     attestation:{...c.evidenceIdentity,privateKey:createPrivateKey(c.evidencePrivate)},
     verifierIdentity:{...c.evidenceIdentity,publicKey:createPublicKey(c.evidencePublic)}});
    result=await b.submit(input.wire);
   }finally{if((await m.release(a.lease)).status!=='RELEASED')throw Error('DRC_LEASE_RELEASE_UNCERTAIN');}
   return result;
  }
  if(c.role==='jackbot'&&exact(input,['op','eventId'])&&input.op==='event'&&typeof input.eventId==='string'){
   const store=createPostgresOmegaJournal({pool,journalId:c.accountId});
   const events=await createJackbotEventStore({store,maxPageSize:500}).list({limit:500});
   const event=events.items.find(e=>e.eventId===input.eventId);
   return event?{status:'FOUND',event}:denied();
  }
  return denied();
 }
 return Object.freeze({handle,close:async()=>{if(pool)await pool.end();}});
}
