import { createOmegaComputationVerifier } from './phase3-attestation.mjs';
import { guardEffect,lockGrant } from './w03-grant-fence.mjs';
import { authorizeIntakeVerdict,createNativeIntake,confirmedIntake } from './w03-intake.mjs';
import { reviewPacket } from './relativity/boundary.mjs';
import { appendReceipt } from './relativity/ledger.mjs';
import { createPrivateKey, createPublicKey, randomUUID, sign } from 'node:crypto';
import { Pool } from 'pg';
import { CIA_VERSION, canonical, digest, exact, signStatement, createTrustStore, validWindow, isId, isSha, isDigest } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { validateFabricEvent } from '../../../kratt-core/src/fabric-event.mjs';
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
const eventProofKind='drc-jackbot-readback-v1';
const eventProofFields=['version','keyId','issuedAt','expiresAt','tenant','accountId','challenge','sourceSha','audienceSha','eventDigest'];
const roles=['cerberus','toepaera','pandora'];
const details=(p,context)=>({cerberus:digest('policy-context',context),toepaera:digest('evidence-set',p.evidence),pandora:digest('budget',p.budget)});
function poolFor(c){
 const u=new URL(c.databaseUrl);
 if(u.protocol!=='postgresql:'||u.hostname!=='127.0.0.1'||u.pathname!=='/kratt_inference_test'||u.search||
  !/^test_[a-f0-9]{32}$/.test(c.schema))throw Error('DRC_DISPOSABLE_DATABASE_REQUIRED');
 return new Pool({connectionString:u.href,options:'-c search_path='+c.schema,connectionTimeoutMillis:3000,max:2});
}
export function createDrcRole(c,adapters={}){
 if(c.enabled!==true||c.accountId!=='sandbox-'+c.tenant||!['goliath-os',...roles,'omega','jackbot'].includes(c.role))throw Error('DRC_CONFIG');
 const trust=createTrustStore(c.snapshot,{minimumRevision:c.minimumRevision});
 const now=()=>Date.now();
 const revoked=c.revokedGrantDigests??[];
 if(!Array.isArray(revoked)||revoked.length>512||!revoked.every(isDigest)||new Set(revoked).size!==revoked.length)throw Error('DRC_REVOKED_GRANTS_CONFIG');
 const host={enabled:true,tenant:c.tenant,accountId:c.accountId,policyVersion:c.policyVersion,sourceCommit:c.pins.omega,
  nativeCorrelation:c.nativeCorrelation,relativity:c.relativity,approvedEvidenceDigests:c.approvedEvidenceDigests,
  pins:c.pins,context:c.context,trust,now,revokedGrantDigests:Object.freeze([...revoked]),uip:{expected:c.expected,minimumVersion:1,allowedCapabilities:[GEB_ACTION]}};
 const key=c.signingKey?createPrivateKey(c.signingKey):null;
 if(['goliath-os','jackbot'].includes(c.role)&&(!isSha(c.pins.jackbot)||!isSha(c.pins['goliath-os'])))
  throw Error('DRC_JACKBOT_PINS_REQUIRED');
 if(c.role==='jackbot'&&(key?.asymmetricKeyType!=='ed25519'||!isId(c.keyId)))
  throw Error('DRC_JACKBOT_SIGNER_REQUIRED');
 const statement=(kind,b)=>signStatement(kind,{version:CIA_VERSION,keyId:c.keyId,...b},key);
 const verifyRole=(kind,s,role)=>trust.verify(kind,s,{component:role,tenant:c.tenant,sourceSha:c.pins[role],now:now()});
 const verifyReadback=(event,s,challenge,clock)=>{
  try{
   const b=s?.body;
   return exact(b,eventProofFields)&&b.version===CIA_VERSION&&b.tenant===c.tenant&&
    b.accountId===c.accountId&&isId(challenge)&&b.challenge===challenge&&b.sourceSha===c.pins.jackbot&&
    b.audienceSha===c.pins['goliath-os']&&validWindow(b,clock)&&b.expiresAt-b.issuedAt<=15000&&
    b.eventDigest===digest('drc-delivered-event',event)&&
    trust.verify(eventProofKind,s,{component:'jackbot',tenant:c.tenant,sourceSha:c.pins.jackbot,now:clock});
  }catch{return false;}
 };
 const approved=e=>validateEvidenceRecord(e).ok&&e.result==='VERIFIED'&&c.approvedEvidenceDigests.includes(digest('evidence-record',e));
 function checkBase(hello,p){
  if(!exact(p,['task','envelope','grants','evidence','budget'])||!Array.isArray(p.grants)||p.grants.length!==1||
   !Array.isArray(p.evidence)||p.evidence.length!==1||!p.evidence.every(approved))return false;
  const u=verifyHello(hello,{...host.uip,trust,now:now()});
  if(!u.verified||!u.capabilities.includes(GEB_ACTION))return false;
  const b=p.envelope?.body,g=p.grants[0]?.body,t=p.task;
  if(!b||!g||!verifyRole('task',p.envelope,'goliath-os')||!verifyRole('grant',p.grants[0],'ARHIDEKT')||
   revoked.includes(digest('grant-record',p.grants[0]))||g.issuer!=='ARHIDEKT'||g.subject!=='goliath-os'||g.parentDigest!==null||
   !scopeFields.every(k=>b[k]===g[k])||b.grantDigest!==digest('grant-record',p.grants[0])||
   b.issuedAt<g.issuedAt||b.expiresAt>g.expiresAt||
   b.source!==u.source||b.destination!==u.destination||b.tenant!==u.tenant||b.sourceSha!==u.sourceSha||b.destinationSha!==u.destinationSha||
   b.nonce!==u.challenge||b.capability!==GEB_ACTION||b.taskId!==t.task_id||b.taskDigest!==canonicalTaskDigest(t)||
   t.actor!=='goliath-os'||t.action!==GEB_ACTION||t.target?.resource_type!=='omega-sandbox-account'||t.target?.resource_id!==c.accountId||
   !exact(t.constraints,['quantity','duration','challenge','omegaSourceSha','policyVersion'])||
   t.constraints.challenge!==u.challenge||t.constraints.omegaSourceSha!==c.pins.omega||t.constraints.policyVersion!==c.policyVersion||
   !exact(p.budget,['units','currency','reservationId'])||p.budget.units!==1||p.budget.currency!=='compute-unit'||
   p.budget.reservationId!==reservationId(c.tenant,t.task_id))return false;
  try{reviewPacket(p,host,now());}catch{return false;}
  return evaluatePolicy(t,p.evidence,c.context,{now:now(),verifyEvidence:approved}).decision==='ALLOW';
 }
 const call=(role,body)=>drcCall(c.tls,c.endpoints[role],body);
 const pool=['goliath-os','omega','jackbot'].includes(c.role)?poolFor(c):null;
 const scoped=databaseUrl=>poolFor({databaseUrl,schema:c.schema});
 const reviewPools=c.role==='goliath-os'&&c.relativity?
  {writer:scoped(c.reviewWriterUrl),guard:scoped(c.reviewGuardUrl)}:null;
 const fencePool=c.role==='omega'&&(c.relativity||c.fenceUrl)?scoped(c.fenceUrl):pool;
 const revocationKind='drc-grant-revocation-v1';
 async function isRevoked(grantDigest){
  if(!isDigest(grantDigest))throw Error('DRC_GRANT_DIGEST');
  return revoked.includes(grantDigest)||(await pool.query('SELECT 1 FROM drc_grant_revocation WHERE account_id=$1 AND grant_digest=$2',[c.accountId,grantDigest])).rowCount!==0;
 }
 async function revoke(input,peer){
  try{
   const s=input.statement,b=s?.body;
   if(peer!=='frame-9'||!exact(input,['op','statement'])||!exact(b,['version','keyId','tenant','accountId','grantDigest','issuedAt','expiresAt'])||
    b.version!==CIA_VERSION||b.tenant!==c.tenant||b.accountId!==c.accountId||!isDigest(b.grantDigest)||
    !verifyRole(revocationKind,s,'ARHIDEKT'))return denied();
   const db=await pool.connect();let uncertain=false;
   try{
    await db.query('BEGIN');await db.query("SET LOCAL statement_timeout = '5s'");
    await db.query('SET LOCAL synchronous_commit = on');
    await lockGrant(db,c.accountId,b.grantDigest);
    if(!verifyRole(revocationKind,s,'ARHIDEKT'))throw Error('DRC_REVOCATION_EXPIRED');
    await db.query('INSERT INTO drc_grant_revocation(account_id,grant_digest,statement) VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING',
      [c.accountId,b.grantDigest,JSON.stringify(s)]);
    if((await db.query('COMMIT')).command!=='COMMIT')throw Error('DRC_REVOCATION_COMMIT');
    return {status:'REVOKED',grantDigest:b.grantDigest};
   }catch{uncertain=true;await db.query('ROLLBACK').catch(()=>{});return blocked();}
   finally{db.release(uncertain);}
  }catch{return blocked();}
 }
 const intake=c.role==='goliath-os'&&c.native?createNativeIntake({c,trust,key,pool,adapters}):null;
 if(c.role==='goliath-os'&&c.nativeCorrelation!==undefined&&!intake)throw Error('DRC_NATIVE_INTAKE_REQUIRED');
 const computation=c.role==='goliath-os'?createOmegaComputationVerifier({...c.evidenceIdentity,accountId:c.accountId,
  sourceCommit:c.pins.omega,publicKey:createPublicKey(c.evidencePublic)}):null;
 const transportStore=c.role==='goliath-os'?createDrcInboxOutbox({pool,accountId:c.accountId,verifyReadback,
  verifyIntake:intake?async(db,grant,id)=>!!await confirmedIntake(c,trust,db,grant,id):null}):null;
 const nativeAuthority=c.role==='omega'?createOmegaAuthority({audience:'omega-local:'+c.accountId,policyVersion:c.policyVersion,now,
  trustedKeys:[{issuer:'drc-cerberus',keyId:'drc-omega-grant',publicKey:createPublicKey(c.nativeGrantPublic),
   principals:['goliath-os'],capabilities:[RATE_CAPABILITY]}]}):null;
 // Optional host-enrolled observer. A valid signature authenticates a claim,
 // not the accuracy of measured hardware, runtime attestation or admission.
 // No database write or external action: replay is intentionally read-only.
 function observe(input,peer){
  try{
   const enrollment=c.frame9Observation;
   if(peer!=='frame-9'||!exact(enrollment,['nodeId','agentId'])||
    !isId(enrollment.nodeId)||!isId(enrollment.agentId)||
    !isSha(c.pins['frame-9'])||!isSha(c.pins['goliath-os'])||
    !exact(input,['op','event','statement'])||input.op!=='observe-frame9')return denied();
   const event=validateFabricEvent(input.event);
   if(!event.ok)return denied();
   const e=event.value,p=e.payload,s=input.statement,b=s?.body,clock=now();
   const snapshot=p.snapshot, mib=Math.floor(Number.MAX_SAFE_INTEGER/1048576);
   const nullableInt=(v,max)=>v===null||(Number.isSafeInteger(v)&&v>=0&&v<=max);
   if(!exact(p,['snapshot','logicalCpus','totalMemoryMiB','availableMemoryMiB','procfsAccessible','sysfsAccessible',
     'verification','authority','executionStarted'])||
    !nullableInt(p.logicalCpus,65536)||p.logicalCpus===0||
    !nullableInt(p.totalMemoryMiB,mib)||!nullableInt(p.availableMemoryMiB,mib)||
    (p.totalMemoryMiB!==null&&p.availableMemoryMiB!==null&&p.availableMemoryMiB>p.totalMemoryMiB)||
    typeof p.procfsAccessible!=='boolean'||typeof p.sysfsAccessible!=='boolean'||
    !exact(snapshot,['schemaVersion','platform','architecture','observedAt','devices'])||
    snapshot.schemaVersion!=='0.2.0'||snapshot.platform!=='linux'||
    !['x86_64','aarch64','arm64','armv7l','i386','i686','riscv64','ppc64le','s390x','unknown'].includes(snapshot.architecture)||
    !Array.isArray(snapshot.devices)||snapshot.devices.length!==(p.logicalCpus===null?0:1))return denied();
   if(snapshot.devices.length){
    const d=snapshot.devices[0];
    if(!exact(d,['id','kind','state','backends'])||d.id!=='local-cpu'||d.kind!=='CPU'||
     d.state!=='DETECTED'||!Array.isArray(d.backends)||d.backends.length!==0)return denied();
   }
   if(e.event_type!=='frame9.host.observed'||e.source.component!=='frame9-host-probe'||
    e.source.node_id!==enrollment.nodeId||e.source.agent_id!==enrollment.agentId||
    e.causation_id!==null||p.verification!=='UNVERIFIED'||p.authority!=='NONE'||p.executionStarted!==false||
    !exact(s,['body','signature'])||!exact(b,['version','keyId','issuedAt','expiresAt','tenant','sourceSha',
      'destinationSha','trustRevision','eventDigest'])||b.version!==CIA_VERSION||
    b.tenant!==c.tenant||b.sourceSha!==c.pins['frame-9']||b.destinationSha!==c.pins['goliath-os']||
    b.trustRevision!==trust.revision||!validWindow(b,clock)||b.expiresAt-b.issuedAt>60000||
    !Number.isSafeInteger(p.snapshot?.observedAt)||p.snapshot.observedAt<=0||p.snapshot.observedAt>clock||
    clock-p.snapshot.observedAt>60000||e.occurred_at!==new Date(p.snapshot.observedAt).toISOString()||
    b.eventDigest!==digest('frame9-observation-event',e)||
    !trust.verify('frame9-observation',s,{component:'frame-9',tenant:c.tenant,sourceSha:b.sourceSha,now:clock}))
     return denied();
   return Object.freeze({status:'SIGNED_OBSERVATION_ACCEPTED',eventDigest:b.eventDigest,
    sourceSha:b.sourceSha,trustRevision:trust.revision,verification:'SIGNED_CLAIM_ONLY',
    hardwareVerified:false,runtimeVerified:false,persisted:false,dispatchAllowed:false,admission:'DENY'});
  }catch{return denied();}
 }
 async function handle(input,peer){
  if(c.role==='goliath-os'){
   if(input?.op==='observe-native')return peer==='kratt-prime'&&intake?intake.accept(input):denied();
   if(input?.op==='observe-frame9')return observe(input,peer);
   if(input?.op==='revoke-grant')return revoke(input,peer);
   if(peer!=='frame-9'||!exact(input,['op','task','root','evidence','budget'])||input.op!=='submit')return denied();
   const {task,root,evidence,budget}=input,g=root?.body;
   if(!g||revoked.includes(digest('grant-record',root))||!verifyRole('grant',root,'ARHIDEKT')||!validWindow(g,now()))return denied();
   const grantDigest=digest('grant-record',root);
   if(await isRevoked(grantDigest))return denied();
   if(intake&&!await authorizeIntakeVerdict(()=>intake.ready(grantDigest,reservationId(c.tenant,task.task_id))))return denied();
   const envelope=statement('task',{...Object.fromEntries(scopeFields.map(k=>[k,g[k]])),issuedAt:g.issuedAt,expiresAt:g.expiresAt,grantDigest:digest('grant-record',root)});
   const hello=encodeHello({version:UIP_VERSION,keyId:c.keyId,issuedAt:g.issuedAt,expiresAt:g.expiresAt,
    ...c.expected,capabilities:GEB_ACTION,versions:'1'},key);
   const p={task,envelope,grants:[root],evidence,budget};
   if(!checkBase(hello,p))return denied();
   const attestations={};
   for(const role of (c.relativity?['toepaera','pandora','cerberus']:roles)){
    const a=await call(role,{op:'attest',hello,packet:p});
    if(a.status!=='APPROVED'||!verifyRole('attestation:'+role,a.statement,role))return denied();
    attestations[role]=a.statement;
   }
   const candidate=canonical('geb-candidate',{...p,attestations}).toString();
   const prepared=prepareGebTask(hello,candidate,host);
   if(prepared.status!=='PREPARED_ONLY')return denied();
   const grant=await call('cerberus',{op:'native-grant',hello,candidate});
   if(grant.status!=='APPROVED')return denied();
   if(intake){
    if(!await authorizeIntakeVerdict(()=>intake.schedule(prepared,grant,attestations)))return denied();
    // Revalidate admission after awaiting an external decision, before any write.
    if(await isRevoked(grantDigest)||prepareGebTask(hello,candidate,host).status!=='PREPARED_ONLY')return denied();
   }
   const wire=canonical('geb-wire',{hello,candidate,credential:grant.credential}).toString();
   const review=reviewPacket(p,host,now());
   if(review)await appendReceipt(reviewPools,c,key,review,'evaluation',{
    binding:prepared.bindingDigest,task:prepared.requestDigest,attestations,
    grantDigest:digest('admission-receipt',grant.credential),expiresAt:grant.credential.expiresAt});
   try{await transportStore.receive(prepared,wire,grantDigest);}catch{return blocked();}
   if(await isRevoked(grantDigest))return denied();
   if(intake&&!await authorizeIntakeVerdict(()=>intake.ready(grantDigest,prepared.task.correlationId)))return denied();
   // The adapter and the revocation lookup may both yield. Keep the final
   // deadline/packet check synchronous; OMEGA fences the actual commit.
   if(intake&&(await isRevoked(grantDigest)||!(Date.parse(grant.credential.expiresAt)>now())||
     prepareGebTask(hello,candidate,host).status!=='PREPARED_ONLY'))return denied();
   const result=await call('omega',{op:'execute',wire});
   if(!['COMPLETED','REPLAYED'].includes(result.status))return result;
   // The orchestrator rechecks the signed bundle against its own trusted
   // verification key and the local prepared task before creating an outbox.
   const verified=computation.verify(result.bundle,prepared.task);
   if(verified.status!=='VERIFIED_LOCAL_RECOMPUTATION'||verified.receiptDigest!==result.verification?.receiptDigest||
     result.bindingDigest!==prepared.bindingDigest||result.financialOperationsAllowed!==false||
     result.remoteDispatchAllowed!==false)return blocked();
   await transportStore.settle(prepared,wire,result);
   if(await transportStore.reserveAttempt(prepared,wire,grantDigest)==='DEAD_LETTER')
    return {status:'BLOCKED',reason:'JACKBOT_DEAD_LETTER'};
   const challenge=randomUUID();
   const event=await call('jackbot',{op:'event',eventId:result.journal.eventId,challenge});
   if(!exact(event,['status','event','proof'])||event.status!=='FOUND'||
    event.event?.eventId!==result.journal.eventId||event.event.evidenceRef!==result.bundle.evidence.contentDigest||
    event.event.correlationId!==prepared.task.correlationId)return blocked();
   if(!verifyReadback(event.event,event.proof,challenge,now()))return blocked();
   if(prepareGebTask(hello,candidate,host).status!=='PREPARED_ONLY')return blocked();
   if(await isRevoked(grantDigest))return blocked();
   let durableAck;
   try{durableAck=await transportStore.acknowledge(prepared,wire,event.event,event.proof,challenge,grantDigest);}
   catch{return blocked();}
   if(prepareGebTask(hello,candidate,host).status!=='PREPARED_ONLY')return blocked();
   if(review)await appendReceipt(reviewPools,c,key,review,'execution',{
    binding:prepared.bindingDigest,receipt:result.bundle.receipt,verification:result.verification,
    eventDigest:digest('delivery',event.event),eventId:result.journal.eventId});
   // A reconciliation denial blocks disclosure, not the durable audit of
   // an effect that has already committed.
   if(await isRevoked(grantDigest))return blocked();
   if(intake){
    if(!await authorizeIntakeVerdict(()=>intake.reconcile(prepared,result,event.event,durableAck)))return blocked();
    if(await isRevoked(grantDigest)||prepareGebTask(hello,candidate,host).status!=='PREPARED_ONLY')return blocked();
   }
   return {...result,event:event.event,jackbotReadbackProof:event.proof,durableAck};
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
   let grantDigest,deadline;
   try{
    const candidate=JSON.parse(JSON.parse(input.wire).body.candidate).body;
    if(!Array.isArray(candidate.grants)||candidate.grants.length!==1)return denied();
    grantDigest=digest('grant-record',candidate.grants[0]);
    const frame=JSON.parse(input.wire).body;
    const admission=prepareGebTask(frame.hello,frame.candidate,host);
    if(admission.status!=='PREPARED_ONLY')return denied();
    deadline=Math.min(admission.deadline,Date.parse(frame.credential.expiresAt));
    if(c.nativeCorrelation!==undefined){
     const observation=await confirmedIntake(c,trust,pool,grantDigest,admission.task.correlationId);
     if(!observation)return denied();
     deadline=Math.min(deadline,observation.expiresAt);
    }
    if(await isRevoked(grantDigest))return denied();
   }catch{return denied();}
   const m=createPostgresOmegaLeaseManager({pool:fencePool,journalId:c.accountId});
   const a=await m.acquire({ownerId:randomUUID(),ttlMs:30000});
   if(a.status!=='ACQUIRED')return blocked();
   let result;
   try{
    const b=createGebSandbox({host,pool,lease:a.lease,authority:nativeAuthority,capacityUnits:1,
     beforeAppendCommit:async db=>{
      await guardEffect(db,c.accountId,grantDigest,deadline);
      if(c.nativeCorrelation!==undefined&&!await confirmedIntake(c,trust,db,grantDigest,c.nativeCorrelation))return false;
      const frame=JSON.parse(input.wire).body;
      return prepareGebTask(frame.hello,frame.candidate,host).status==='PREPARED_ONLY';
     },
     attestation:{...c.evidenceIdentity,privateKey:createPrivateKey(c.evidencePrivate)},
     verifierIdentity:{...c.evidenceIdentity,publicKey:createPublicKey(c.evidencePublic)}});
    if(await isRevoked(grantDigest))return denied();
    result=await b.submit(input.wire);
   }finally{if((await m.release(a.lease)).status!=='RELEASED')throw Error('DRC_LEASE_RELEASE_UNCERTAIN');}
   if(await isRevoked(grantDigest))return blocked();
   return result;
  }
  if(c.role==='jackbot'&&exact(input,['op','eventId','challenge'])&&input.op==='event'&&isId(input.eventId)&&isId(input.challenge)){
   const store=createPostgresOmegaJournal({pool,journalId:c.accountId});
   const events=await createJackbotEventStore({store,maxPageSize:500}).list({limit:500});
   const event=events.items.find(e=>e.eventId===input.eventId);
   if(!event)return denied();
   const issuedAt=now();
   const proof=statement(eventProofKind,{issuedAt,expiresAt:issuedAt+10000,tenant:c.tenant,accountId:c.accountId,
    challenge:input.challenge,sourceSha:c.pins.jackbot,audienceSha:c.pins['goliath-os'],eventDigest:digest('drc-delivered-event',event)});
   return {status:'FOUND',event,proof};
  }
  return denied();
 }
 return Object.freeze({handle,close:async()=>{await Promise.all([...new Set([pool,fencePool,reviewPools?.writer,reviewPools?.guard].filter(Boolean))].map(p=>p.end()));}});
}
