import { connect as connectTLS } from 'node:tls';
import { createDrcInboxOutbox } from '../../src/omega/sovereign-drc-inbox.mjs';
import {provisionNative,runNative} from '../fixtures/w03-native.mjs';
import {guardEffect,lockGrant} from '../../src/omega/w03-grant-fence.mjs';
import { provision,verifyIsolation } from '../fixtures/relativity-logins.mjs';
import { Pool } from 'pg';
import { observeDecision,signedProjection } from '../../src/omega/relativity/observatory.mjs';
import { sample } from '../fixtures/relativity.mjs';
import { hash,seal } from '../../src/omega/relativity/contracts.mjs';
import { recordDigest } from '../../src/omega/relativity/knowledge.mjs';
import { journalFor,readReceipts } from '../../src/omega/relativity/ledger.mjs';
import { createTrustStore } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm,writeFile,readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fork,execFileSync,spawn } from 'node:child_process';
import { once } from 'node:events';
import { generateKeyPairSync,randomUUID,X509Certificate } from 'node:crypto';
import { poolFor } from './inference-fixture.mjs';
import { CIA_VERSION,digest,signStatement,canonical } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { canonicalTaskDigest } from '../../../kratt-core/src/policy.mjs';
import { issueChallenge } from '../../../kratt-core/src/sovereign-uip.mjs';
import { GEB_ACTION,reservationId } from '../../src/omega/sovereign-geb.mjs';
import { drcCall } from '../../src/omega/sovereign-drc-transport.mjs';
import { createPostgresOmegaJournal } from '../../../kratt-core/src/postgres-omega-journal.mjs';

const entry=fileURLToPath(new URL('../../src/omega/sovereign-drc-process.mjs',import.meta.url));
const externalGoliath=process.env.W03_GOLIATH_PROCESS_ENTRY;
if(externalGoliath&&!isAbsolute(externalGoliath))throw Error('W03_GOLIATH_ABSOLUTE_ENTRY_REQUIRED');
const nativeFrame=process.env.W03_FRAME9_PROCESS_ENTRY;
const externalSha=process.env.W03_GOLIATH_SOURCE_SHA;
const frameSha=process.env.W03_FRAME9_SOURCE_SHA;
if((externalSha&&!externalGoliath)||(nativeFrame&&(!isAbsolute(nativeFrame)||!frameSha))||
 [externalSha,frameSha].some(v=>v!==undefined&&!/^[a-f0-9]{40}$/.test(v)))throw Error('W03_SOURCE_PINS_REQUIRED');
const nrc=process.env.W03_NATIVE_INTAKE==='1';
if(nrc&&(!externalGoliath||!nativeFrame||!frameSha||!externalSha))throw Error('W03_NATIVE_INPUTS_REQUIRED');
const migrations=await Promise.all(['0005_omega_postgres_journal.sql','0006_omega_execution_lease.sql','0009_drc_transport.sql','0010_crf_proof.sql','0011_crf_verified_evidence.sql','0012_crf_evidence_roles.sql','0013_sovereign_nonce.sql','0019_drc_signed_ack.sql','0020_drc_grant_revocation.sql','0021_w03_native_intake.sql'].map(n=>readFile(new URL('../../../kratt-core/migrations/'+n,import.meta.url),'utf8')));
const skip=process.env.KRATT_INFERENCE_TEST_DATABASE_URL?false:'disposable database required';
const pem=(key,kind)=>key.export({format:'pem',type:kind});
const keypair=()=>generateKeyPairSync('ed25519');
const openssl=(...args)=>execFileSync('openssl',args,{stdio:'ignore',timeout:15000});
const serviceRoles=['cerberus','toepaera','pandora','omega','jackbot','goliath-os'];

test('DRC separate role processes, mTLS, governed settlement, process loss, replay and key rotation',{skip,timeout:120000},async t=>{
 await exercise(t,false);
 await exercise(t,true);
});
async function exercise(t,assured){
 const dir=await mkdtemp(join(tmpdir(),'drc-')),schema='test_'+randomUUID().replaceAll('-',''),pool=poolFor(schema);
 const cleanup=[];let urls,observer;
 const children=new Set(),configs=new Map(),endpoints={},pids=new Set();
 t.after(async()=>{
  await Promise.all([...children].map(async p=>{if(p.exitCode!==null||p.signalCode!==null)return;const done=once(p,'exit');p.kill('SIGKILL');await done;}));
  try{
   if(observer)await observer.end();
   await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');
   for(const role of cleanup)await pool.query('DROP ROLE IF EXISTS '+role);
  }finally{await pool.end();await rm(dir,{recursive:true,force:true});}
 });
 await pool.query('CREATE SCHEMA '+schema);
 for(const m of migrations)await pool.query(m);
 const tenant='ci-drc',accountId='sandbox-'+tenant,policyVersion='drc-policy-1';
 await pool.query('INSERT INTO omega_journal_heads(journal_id,lease_required) VALUES($1,true)',[accountId]);
 const certRoles=[...serviceRoles,'frame-9','kratt-prime','unknown'];
 const caKey=join(dir,'ca.key'),caCert=join(dir,'ca.pem');
 openssl('req','-x509','-newkey','ed25519','-nodes','-keyout',caKey,'-out',caCert,'-subj','/CN=DRC disposable CA','-days','1');
 const ca=await readFile(caCert,'utf8'),tls={},fingerprints={};
 for(const [i,role] of certRoles.entries()){
  const k=join(dir,role+'.key'),csr=join(dir,role+'.csr'),crt=join(dir,role+'.pem');
  openssl('req','-new','-newkey','ed25519','-nodes','-keyout',k,'-out',csr,'-subj','/CN='+role);
  const workloadId='spiffe://sandbox.3xtrinity.test/tenant/'+tenant+'/role/'+role;
  const extensions=join(dir,role+'.ext');
  await writeFile(extensions,'subjectAltName=URI:'+workloadId+'\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth,clientAuth\n');
  openssl('x509','-req','-in',csr,'-CA',caCert,'-CAkey',caKey,'-set_serial',String(i+1),'-out',crt,'-days','1','-extfile',extensions);
  const cert=await readFile(crt,'utf8');
  tls[role]={key:await readFile(k,'utf8'),cert,ca,workloadId};
  fingerprints[role]=new X509Certificate(cert).fingerprint256;
 }
 // Distinct certificates for the same URI, plus an expired leaf.
 async function reissue(label,serial,days){
  const certPath=join(dir,label+'.crt'),k=join(dir,label+'.key'),csr=join(dir,label+'.csr');
  openssl('req','-new','-newkey','ed25519','-nodes','-keyout',k,'-out',csr,'-subj','/CN=frame-9');
  if(days==='expired'){
   const conf=join(dir,'expired.conf');
   await writeFile(join(dir,'index.txt'),'');
   await writeFile(join(dir,'serial'),serial+'\n');
   await writeFile(conf,['[ca]','default_ca=one','[one]','database='+join(dir,'index.txt'),
    'serial='+join(dir,'serial'),'new_certs_dir='+dir,'certificate='+caCert,'private_key='+caKey,
    'default_md=default','policy=cn','[cn]','commonName=supplied'].join('\n'));
   openssl('ca','-batch','-config',conf,'-startdate','200101000000Z','-enddate','200102000000Z',
    '-extfile',join(dir,'frame-9.ext'),'-in',csr,'-out',certPath,'-notext');
  }else openssl('x509','-req','-in',csr,'-CA',caCert,'-CAkey',caKey,'-set_serial',serial,'-out',certPath,
   '-days',days,'-extfile',join(dir,'frame-9.ext'));
  const cert=await readFile(certPath,'utf8');
  return {...tls['frame-9'],cert,key:await readFile(k,'utf8')};
 }
 const signingRoles=['ARHIDEKT','goliath-os','kratt-prime','omega','cerberus','toepaera','pandora','frame-9','jackbot'];
 const keys=Object.fromEntries(signingRoles.map(r=>[r,keypair()]));
 const commit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
 assert.match(commit,/^[a-f0-9]{40}$/);
 const pins=Object.fromEntries(signingRoles.map(r=>[r,commit]));
 if(externalSha)pins['goliath-os']=externalSha;
 if(frameSha)pins['frame-9']=frameSha;
 const start=Date.now(),window={issuedAt:start-1000,expiresAt:start+120000};
 const keyEntry=(role,key,keyId)=>({keyId,component:role,tenant,sourceSha:pins[role],publicKeyPem:pem(key.publicKey,'spki'),notBefore:start-10000,notAfter:start+180000,revoked:false});
 const snapshot={revision:1,keys:signingRoles.map(r=>keyEntry(r,keys[r],'key:'+r))};
 const omegaSigner=keypair(),evidenceKey=keypair(),challenge=issueChallenge();
 const expected={tenant,source:'goliath-os',destination:'kratt-prime',sourceSha:pins['goliath-os'],destinationSha:commit,challenge};
 const target={resource_type:'omega-sandbox-account',resource_id:accountId};
 const context={schema_version:'kratt-prime/v0.1',authorities:['sandbox-compute'],allowed_targets:[target],
  policies:[{action:GEB_ACTION,required_authority:'sandbox-compute',target_types:[target.resource_type],side_effect_class:'READ_ONLY'}],
  evaluated_at:new Date(window.issuedAt).toISOString(),expires_at:new Date(window.expiresAt).toISOString(),kill_switch:false};
 const task={schema_version:'kratt-prime/v0.1',task_id:'drc-rate',actor:'goliath-os',action:GEB_ACTION,target,
  constraints:{quantity:84,duration:2,challenge,omegaSourceSha:commit,policyVersion},required_evidence:[{claim_type:'INTEGRATION_VERIFIED',subject:accountId,required:true,revision:commit}],
  created_at:new Date(window.issuedAt).toISOString(),requested_authority:[],status:'PENDING'};
 // Explicit preapproved fixture evidence, not an assertion of external integration.
 const evidence=[{schema_version:'kratt-prime/v0.1',evidence_id:'drc-fixture-evidence',subject:accountId,claim_type:'INTEGRATION_VERIFIED',
  source:{source_type:'test',source_id:'disposable-drc-fixture',revision:commit},observed_at:new Date(window.issuedAt).toISOString(),
  verification_method:'fixture',result:'VERIFIED',artifact_digest:null,metadata:{}}];
 let relativity;
 if(assured){
  const payload={quantity:task.constraints.quantity,duration:task.constraints.duration};
  const artifact=hash(payload);
  Object.assign(evidence[0],{artifact_digest:artifact,observed_at:new Date(start).toISOString(),
    verification_method:'sandbox-input-digest'});
  const {input:proposal,host}=sample({now:start,tenant,policy:policyVersion,scope:GEB_ACTION,artifact,payload,revision:commit});
  const ref=proposal.evidenceReferences[0];
  ref.source=evidence[0].source.source_id;
  ref.artifactDigest=digest('evidence-record',evidence[0]);
  const decision=seal(proposal);
  relativity={decision,policyDigest:host.policyDigest,pins:[recordDigest(tenant,ref)]};
  task.task_id=decision.decisionId;
  urls=await provision(pool,schema,tenant,accountId,cleanup);
  observer=new Pool({connectionString:urls.observer,options:'-c search_path='+schema});
 }
 const budget={units:1,currency:'compute-unit',reservationId:reservationId(tenant,task.task_id)};
 const root=signStatement('grant',{version:CIA_VERSION,keyId:'key:ARHIDEKT',...window,
  tenant,source:expected.source,destination:expected.destination,sourceSha:expected.sourceSha,destinationSha:commit,taskId:task.task_id,
  taskDigest:canonicalTaskDigest(task),capability:GEB_ACTION,nonce:challenge,issuer:'ARHIDEKT',subject:'goliath-os',parentDigest:null},keys.ARHIDEKT.privateKey);
 const input={op:'submit',task,root,evidence,budget};
 const common={enabled:true,relativity,tenant,accountId,policyVersion,pins,context,expected,snapshot,minimumRevision:1,
  approvedEvidenceDigests:evidence.map(e=>digest('evidence-record',e)),nativeGrantPublic:pem(omegaSigner.publicKey,'spki')};
 const frame9Observation={nodeId:'drc-frame-node',agentId:'drc-frame-agent'};
 const native=nrc?await provisionNative({common,keys,tls,fingerprints,pool,root,correlationId:budget.reservationId,window,externalGoliath,nativeFrame}):null;
 if(native)common.nativeCorrelation=budget.reservationId;
 function cfg(role){
  const c={...common,role,keyId:'key:'+role,tls:tls[role],floorPath:join(dir,role+'.floor'),
   peers:[{role:role==='goliath-os'?'frame-9':'goliath-os',fingerprint:fingerprints[role==='goliath-os'?'frame-9':'goliath-os'],workloadId:tls[role==='goliath-os'?'frame-9':'goliath-os'].workloadId}]};
  if(['goliath-os','cerberus','toepaera','pandora','jackbot'].includes(role))c.signingKey=pem(keys[role].privateKey,'pkcs8');
  if(native&&role==='omega')c.native=native;
  if(role==='cerberus')c.nativeGrantPrivate=pem(omegaSigner.privateKey,'pkcs8');
  if(['goliath-os','omega','jackbot'].includes(role)){c.databaseUrl=process.env.KRATT_INFERENCE_TEST_DATABASE_URL;c.schema=schema;}
  if(assured&&role==='goliath-os')Object.assign(c,{databaseUrl:urls.transport,reviewWriterUrl:urls.audit,reviewGuardUrl:urls.guard});
  if(assured&&role==='omega')Object.assign(c,{databaseUrl:urls.compute,fenceUrl:urls.fence});
  if(assured&&role==='jackbot')c.databaseUrl=urls.events;
  if(role==='omega'){c.evidenceIdentity={issuer:'drc-evidence',keyId:'drc-evidence-key',audience:'drc-review'};c.evidencePrivate=pem(evidenceKey.privateKey,'pkcs8');c.evidencePublic=pem(evidenceKey.publicKey,'spki');}
  if(role==='goliath-os'){
   c.evidenceIdentity={issuer:'drc-evidence',keyId:'drc-evidence-key',audience:'drc-review'};
   c.evidencePublic=pem(evidenceKey.publicKey,'spki');
   c.endpoints={...endpoints};c.frame9Observation=frame9Observation;
   if(native){
    c.native=native;
    c.peers.push({role:'kratt-prime',fingerprint:fingerprints['kratt-prime'],workloadId:tls['kratt-prime'].workloadId});
   }}
  return c;
 }
 async function child(c){
  const path=join(dir,randomUUID()+'.json');await writeFile(path,JSON.stringify(c),{mode:0o600,flag:'wx'});
  const external=externalGoliath&&c.role==='goliath-os'&&!c.mode;
  const p=fork(external?externalGoliath:entry,external?[path,process.cwd(),commit]:[path],{env:{PATH:process.env.PATH},stdio:['ignore','ignore','pipe','ipc']});
  children.add(p);let err='';p.stderr.on('data',d=>{err+=d.toString().slice(0,1000);});
  const response=await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{p.kill('SIGKILL');reject(Error('DRC_CHILD_TIMEOUT '+c.role));},20000);
   p.once('message',msg=>{clearTimeout(timer);resolve(msg);});
   p.once('exit',code=>{clearTimeout(timer);reject(Error('DRC_CHILD_EXIT '+c.role+' '+code+' '+err));});
   p.once('error',e=>{clearTimeout(timer);reject(e);});
  });
  if(external){
   assert.equal(response.owner,'goliath-os-gitlab');
   assert.equal(response.krattSha,commit);
   assert.match(response.goliathSha,/^[a-f0-9]{40}$/);
   if(externalSha)assert.equal(response.goliathSha,externalSha);
   console.log('W03_EXTERNAL_GOLIATH_PROCESS',JSON.stringify({pid:p.pid,krattSha:commit,goliathSha:response.goliathSha}));
  }
  return {p,response};
 }
 async function startRole(role,c=cfg(role)){
  const x=await child(c);assert.equal(x.response.pid,x.p.pid);assert.ok(x.response.port>0);
  pids.add(x.p.pid);configs.set(role,{...x,c});
  endpoints[role]={port:x.response.port,fingerprint:fingerprints[role],workloadId:tls[role].workloadId};
 }
 async function stop(role,signal='SIGTERM'){
  const {p}=configs.get(role);const done=once(p,'exit');p.kill(signal);await done;children.delete(p);
 }
 async function frame(body=input,endpoint=endpoints['goliath-os']){
  if(nativeFrame){
   const result=await new Promise((resolve,reject)=>{
    const p=spawn('python3',['-I','-B',nativeFrame],{env:{PATH:process.env.PATH},stdio:['pipe','pipe','ignore']});
    pids.add(p.pid);let bytes=0;const chunks=[];
    const timer=setTimeout(()=>{p.kill('SIGKILL');reject(Error('DRC_CHILD_EXIT FRAME_TIMEOUT'));},20000);
    p.once('error',e=>{clearTimeout(timer);reject(e);});
    p.stdin.on('error',()=>{});
    p.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes>65536)p.kill('SIGKILL');else chunks.push(chunk);});
    p.once('close',code=>{
     clearTimeout(timer);
     try{
      if(code!==0||bytes>65536)throw Error('DRC_CHILD_EXIT FRAME_NATIVE');
      const wire=Buffer.concat(chunks).toString('utf8'),v=JSON.parse(wire);
      assert.equal(canonical('drc-wire',v.body).toString(),wire);
      resolve(v.body);
     }catch(e){reject(e);}
    });
    p.stdin.end(JSON.stringify({tls:tls['frame-9'],endpoint,wire:canonical('drc-wire',body).toString()}));
   });
   console.log('W03_NATIVE_FRAME_PROCESS',JSON.stringify({frameSha,status:result.status}));
   return result;
  }
  const x=await child({mode:'frame-client',role:'frame-9',tls:tls['frame-9'],endpoint,input:body});
  pids.add(x.p.pid);return x.response.result;
 }
 for(const role of serviceRoles)await startRole(role);
 assert.equal(pids.size,6);
 if(externalGoliath){
  await assert.rejects(child({...cfg('goliath-os'),signingKey:pem(keys.omega.privateKey,'pkcs8')}),/DRC_CHILD_EXIT/);
  if(externalSha)await assert.rejects(child({...cfg('goliath-os'),pins:{...pins,'goliath-os':'f'.repeat(40)}}),/DRC_CHILD_EXIT/);
  console.log('W03_GOLIATH_IDENTITY_NEGATIVE_GATE_PASS');
 }
 if(nativeFrame){
  await assert.rejects(frame({op:'telemetry'},{...endpoints['goliath-os'],fingerprint:fingerprints.omega}),/DRC_CHILD_EXIT/);
  await assert.rejects(frame({op:'telemetry'},{...endpoints['goliath-os'],workloadId:tls.omega.workloadId}),/DRC_CHILD_EXIT/);
  console.log('W03_FRAME_NATIVE_PEER_NEGATIVE_GATE_PASS');
 }
 // A trusted CA and matching fingerprint are insufficient if the expected
 // workload URI is wrong. Downgrade and mismatched local identity also fail.
 await assert.rejects(drcCall(tls['frame-9'],{...endpoints['goliath-os'],workloadId:tls.omega.workloadId},{op:'telemetry'}));
 await assert.rejects(drcCall(tls['frame-9'],{port:endpoints['goliath-os'].port,fingerprint:fingerprints['goliath-os']},{op:'telemetry'}));
 await assert.rejects(drcCall({...tls['frame-9'],workloadId:tls.unknown.workloadId},endpoints['goliath-os'],{op:'telemetry'}));
 const strictTelemetry=await drcCall(tls['frame-9'],endpoints['goliath-os'],{op:'telemetry'});
 assert.equal(strictTelemetry.status,'OK');
 console.log('DRC_WORKLOAD_URI_BINDING_CONFIRMED pinned certificate and URI SAN, downgrade refused');
 if(native){
  assert.equal((await frame()).status,'DENIED','no signed host intake yet');
  const args={common,native,tls,keys,endpoints,fingerprints,nativeFrame,children,pids,frame9Observation};
  const receipt=await runNative(args);
  const rec=await pool.query('SELECT receipt FROM w03_intake_receipt');
  assert.deepEqual(rec.rows,[{receipt}]);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM sovereign_nonce WHERE state='CONSUMED'")).rows[0].n,1);
  // Same trusted challenge, another actual probe and KRATT process. Deny even across restart.
  await stop('goliath-os','SIGKILL');await startRole('goliath-os');
  await assert.rejects(runNative(args),/native process failed W03_NONCE_SPENT_OR_STALE/);
  assert.deepEqual((await pool.query('SELECT receipt FROM w03_intake_receipt')).rows,rec.rows);
  console.log('W03_RESTART_CHALLENGE_DENIED');
 }
 // A synthetic observation tests the signed transport contract, not device truth.
 const observedAt=Date.now();
 const observation={schema_version:'3xt-fabric-event/v1',event_id:'drc-observation-1',
  event_type:'frame9.host.observed',source:{node_id:'drc-frame-node',agent_id:'drc-frame-agent',component:'frame9-host-probe'},
  occurred_at:new Date(observedAt).toISOString(),correlation_id:'drc-review',causation_id:null,sequence:1,
  payload:{snapshot:{schemaVersion:'0.2.0',platform:'linux',architecture:'x86_64',observedAt,
   devices:[{id:'local-cpu',kind:'CPU',state:'DETECTED',backends:[]}]},logicalCpus:2,totalMemoryMiB:4096,
   availableMemoryMiB:2048,procfsAccessible:true,sysfsAccessible:true,
   verification:'UNVERIFIED',authority:'NONE',executionStarted:false}};
 const observationBody={version:CIA_VERSION,keyId:'key:frame-9',issuedAt:observedAt-100,
  expiresAt:observedAt+30000,tenant,sourceSha:pins['frame-9'],destinationSha:pins['goliath-os'],trustRevision:1,
  eventDigest:digest('frame9-observation-event',observation)};
 const signedObservation=(event=observation,body=observationBody,signer=keys['frame-9'].privateKey)=>({
  op:'observe-frame9',event,statement:signStatement('frame9-observation',body,signer)});
 const sendObservation=body=>frame(body);
 const accepted=await sendObservation(signedObservation());
 assert.deepEqual(accepted,{status:'SIGNED_OBSERVATION_ACCEPTED',eventDigest:observationBody.eventDigest,
  sourceSha:pins['frame-9'],trustRevision:1,verification:'SIGNED_CLAIM_ONLY',hardwareVerified:false,runtimeVerified:false,
  persisted:false,dispatchAllowed:false,admission:'DENY'});
 assert.deepEqual(await sendObservation(signedObservation()),accepted); // no replay side effects
 for(const invalid of [
  signedObservation({...observation,sequence:2}),
  ...[ {...observation,payload:{...observation.payload,hostname:'private'}},
       {...observation,payload:{...observation.payload,availableMemoryMiB:8192}},
       {...observation,payload:{...observation.payload,authority:'ALLOW'}} ].map(event=>
     signedObservation(event,{...observationBody,eventDigest:digest('frame9-observation-event',event)})),
  signedObservation(observation,{...observationBody,tenant:'other-tenant'}),
  signedObservation(observation,{...observationBody,sourceSha:'f'.repeat(40)}),
  signedObservation(observation,{...observationBody,trustRevision:2}),
  signedObservation(observation,{...observationBody,expiresAt:observedAt-1,issuedAt:observedAt-1000}),
  signedObservation(observation,observationBody,keys.omega.privateKey),
  signedObservation({...observation,source:{...observation.source,node_id:'other-node'}})
 ])assert.equal((await sendObservation(invalid)).status,'DENIED');
 assert.equal((await pool.query('SELECT count(*) FROM drc_inbox')).rows[0].count,'0');
 assert.equal((await pool.query('SELECT count(*) FROM drc_outbox')).rows[0].count,'0');
 console.log('DRC_SIGNED_FRAME9_OBSERVATION_CONFIRMED read-only, scoped signature and mTLS; no dispatch or persistence');
 await assert.rejects(drcCall(tls.unknown,endpoints['goliath-os'],input));
 await assert.rejects(drcCall(tls['frame-9'],{...endpoints['goliath-os'],fingerprint:fingerprints.omega},input));
 await assert.rejects(drcCall({ca},endpoints['goliath-os'],input));
 assert.equal((await frame({...input,budget:{...budget,units:2}})).status,'DENIED');
 assert.equal((await frame({...input,evidence:[{...evidence[0],metadata:{tampered:true}}]})).status,'DENIED');
 if(assured){
  await stop('omega','SIGKILL');
  await assert.rejects(frame(),/DRC_CHILD_EXIT/);
  assert.equal((await pool.query('SELECT state FROM drc_inbox')).rows[0].state,'RECEIVED');
  assert.equal((await pool.query('SELECT count(*) FROM omega_journal_entries WHERE journal_id=$1',[accountId])).rows[0].count,'0');
  assert.equal((await pool.query('SELECT count(*) FROM omega_journal_entries WHERE journal_id=$1',[journalFor(tenant)])).rows[0].count,'1');
  await stop('goliath-os','SIGKILL');await startRole('omega');await startRole('goliath-os');
  console.log('RG_ADMISSION_RECOVERY durable signed review and inbox exist before execution');
 }
 // Drop the event reader before submission: computation commits but the
 // delivery acknowledgement cannot complete. The gateway must not return a
 // completed result; its signed receipt and delivery intent survive.
 await stop('jackbot','SIGKILL');
 await assert.rejects(frame(),/DRC_CHILD_EXIT/);
 const pending=(await pool.query("SELECT i.state,o.bundle,o.event_digest FROM drc_inbox i JOIN drc_outbox o USING(account_id,task_id)")).rows;
 assert.equal(pending.length,1);assert.equal(pending[0].state,'SETTLED');assert.equal(pending[0].event_digest,null);
 if(assured)assert.equal((await pool.query('SELECT count(*) FROM omega_journal_entries WHERE journal_id=$1',[journalFor(tenant)])).rows[0].count,'1');
 assert.equal((await pool.query('SELECT count(*) FROM drc_delivery_ack')).rows[0].count,'0');
 const firstBundle=pending[0].bundle;assert.deepEqual(firstBundle.receipt.result,{rate:42});
 const readJournal=()=>createPostgresOmegaJournal({pool,journalId:accountId}).readAll();
 const before=await readJournal();
 assert.deepEqual(before.map(r=>r.key),['omega2-account-v1','omega2-reserved-v1','omega2-claimed-v1','omega2-settled-v1','jackbot-event-v1']);
 // Actual abrupt loss of the two other owners after settlement, then restart.
 await stop('goliath-os','SIGKILL');await stop('omega','SIGKILL');
 await startRole('omega');await startRole('jackbot',{...cfg('jackbot'),signingKey:pem(keypair().privateKey,'pkcs8')});
 await startRole('goliath-os');
 assert.equal((await frame()).status,'BLOCKED','valid transport alone must not acknowledge delivery');
 assert.deepEqual(await readJournal(),before);
 assert.equal((await pool.query('SELECT state FROM drc_inbox')).rows[0].state,'SETTLED');
 assert.equal((await pool.query('SELECT count(*) FROM drc_delivery_ack')).rows[0].count,'0');
 await stop('goliath-os');await stop('jackbot');
 await startRole('jackbot');
 await startRole('goliath-os',{...cfg('goliath-os'),evidencePublic:pem(keypair().publicKey,'spki')});
 assert.equal((await frame()).status,'BLOCKED','wrong independently pinned OMEGA receipt signer');
 assert.equal((await pool.query('SELECT count(*) FROM drc_delivery_ack')).rows[0].count,'0');
 await stop('goliath-os');await startRole('goliath-os');
 console.log('W03_ORCHESTRATOR_REJECTED_UNTRUSTED_RECEIPT');
 const replay=await frame();
 assert.equal(replay.status,'REPLAYED',JSON.stringify(replay));assert.deepEqual(replay.bundle,firstBundle);
 assert.equal(createTrustStore(snapshot,{minimumRevision:1}).verify('drc-jackbot-readback-v1',
  replay.jackbotReadbackProof,{component:'jackbot',tenant,sourceSha:commit,now:Date.now()}),true);
 assert.equal(replay.jackbotReadbackProof.body.eventDigest,digest('drc-delivered-event',replay.event));
 assert.equal(replay.event.evidenceRef,replay.bundle.evidence.contentDigest);
 assert.equal(replay.financialOperationsAllowed,false);assert.equal(replay.remoteDispatchAllowed,false);
 assert.ok(pids.size>=9);
 assert.deepEqual(await readJournal(),before);
 const delivered=(await pool.query("SELECT i.state,o.bundle,o.event_digest FROM drc_inbox i JOIN drc_outbox o USING(account_id,task_id)")).rows;
 assert.equal(delivered.length,1);assert.equal(delivered[0].state,'DELIVERED');assert.match(delivered[0].event_digest,/^sha256:[a-f0-9]{64}$/);
 assert.deepEqual(delivered[0].bundle,firstBundle);
 assert.deepEqual(replay.durableAck.proof,replay.jackbotReadbackProof);
 if(native){
  assert.equal(replay.event.correlationId,budget.reservationId);
  assert.equal((await pool.query('SELECT attempts FROM drc_outbox')).rows[0].attempts,3);
  console.log('W03_ACK_CORRELATION',JSON.stringify({correlation:replay.event.correlationId,taskId:firstBundle.receipt.taskId,
    receipt:firstBundle.receipt.receiptDigest,rate:firstBundle.receipt.result.rate,attempts:3}));
 }
 const saved=(await pool.query('SELECT * FROM drc_delivery_ack')).rows;
 assert.equal(saved.length,1);
 assert.equal(saved[0].receipt_digest,firstBundle.receipt.receiptDigest);
 assert.deepEqual(saved[0].proof,replay.durableAck.proof);
 await stop('goliath-os','SIGKILL');await startRole('goliath-os');
 const again=await frame();assert.equal(again.status,'REPLAYED');assert.deepEqual(again.bundle,firstBundle);
 assert.notEqual(again.jackbotReadbackProof.body.challenge,replay.jackbotReadbackProof.body.challenge);
 assert.deepEqual(again.durableAck,replay.durableAck);
 assert.deepEqual((await pool.query('SELECT * FROM drc_delivery_ack')).rows,saved);
 // Administrative corruption must block; a fresh JACKBOT response cannot heal it.
 await pool.query("UPDATE drc_delivery_ack SET proof=jsonb_set(proof,'{signature}',to_jsonb('invalid'::text))");
 assert.equal((await frame()).status,'BLOCKED');
 assert.deepEqual(await readJournal(),before);
 await pool.query('UPDATE drc_delivery_ack SET proof=$1::jsonb',[JSON.stringify(saved[0].proof)]);
 assert.deepEqual(await readJournal(),before);
 assert.deepEqual((await pool.query("SELECT i.state,o.bundle,o.event_digest FROM drc_inbox i JOIN drc_outbox o USING(account_id,task_id)")).rows,delivered);
 if(assured){
  const opts={tenant,trust:createTrustStore(snapshot,{minimumRevision:1}),sourceSha:pins['goliath-os']};
  await verifyIsolation(urls,schema,tenant);
  const recorded=await readReceipts(observer,opts);
  assert.deepEqual(recorded.map(x=>x.body.phase),['evaluation','execution']);
  assert.equal(recorded[1].body.payload.receipt.result.rate,42);
  assert.equal(recorded[0].body.report.baselineDecision,'primary');
  assert.equal(recorded[0].body.report.verification.verified,true);
  assert.equal(recorded[0].body.report.scenarioCoverage.fraction,1);
  assert.equal(recorded[0].body.report.biasFindings.length,12);
  await assert.rejects(readReceipts(observer,{...opts,tenant:'other'}),/OMEGA_PG/);
  await assert.rejects(readReceipts(observer,{...opts,expectedHead:'wrong'}),/TRUNCATION/);
  await assert.rejects(readReceipts(observer,{...opts,sourceSha:'0'.repeat(40)}),/PROVENANCE/);
  // Disabling the profile or losing an approved source on the OMEGA side
  // must reject even a previously settled, correctly signed request.
  for(const override of [{relativity:null},{approvedEvidenceDigests:[]},
      {relativity:{...relativity,policyDigest:hash('substitution')}}]){
   await stop('omega');await startRole('omega',{...cfg('omega'),...override});
   await stop('goliath-os');await startRole('goliath-os');
   assert.equal((await frame()).status,'DENIED');
   assert.deepEqual(await readJournal(),before);
  }
  await stop('omega');await startRole('omega');
  await stop('goliath-os');await startRole('goliath-os');
  assert.equal((await frame()).status,"REPLAYED");
  await assert.rejects(observeDecision(observer,opts,task.task_id),/READ_DENIED/);
  const view=await observeDecision(observer,{...opts,principal:'observer',
    authorize:scope=>scope.tenant===tenant&&scope.principal==='observer'},task.task_id);
  assert.equal(view.health,'DELIVERED');
  const projection=signedProjection(view,keys['goliath-os'].privateKey);
  assert.equal(JSON.parse(projection).tuple[2],task.task_id);
  if(process.env.RG_EVIDENCE_DIR){
   const path=process.env.RG_EVIDENCE_DIR;
   await writeFile(join(path,'observatory.json'),JSON.stringify(view,null,2));
   await writeFile(join(path,'projection.json'),projection);
   await writeFile(join(path,'observer-public.pem'),pem(keys['goliath-os'].publicKey,'spki'));
   await writeFile(join(path,'db-statistics.json'),JSON.stringify((await pool.query(
    'SELECT pg_database_size(current_database())::text AS database_bytes, pg_total_relation_size(\'omega_journal_entries\')::text AS journal_bytes, (SELECT count(*)::int FROM omega_journal_entries) AS entries')).rows[0]));
  }
  const head=recorded[1].entryHash;
  assert.deepEqual(await readReceipts(observer,{...opts,expectedHead:head}),recorded);
  console.log('RG_DRC_VERIFIED',JSON.stringify({commit,decisionId:task.task_id,processes:pids.size,
    scenarios:recorded[0].body.report.scenarioCoverage,receipts:recorded.map(r=>r.receiptDigest),
    outcome:replay.status,rate:replay.bundle.receipt.result.rate,settlements:before.filter(r=>r.key==='omega2-settled-v1').length,
    eventId:replay.journal.eventId,delivery:delivered[0].state,head}));
  if(process.env.RG_EVIDENCE_DIR)await writeFile(join(process.env.RG_EVIDENCE_DIR,'receipt-replay.json'),JSON.stringify(recorded,null,2));
 }
 const tele=await drcCall(tls['frame-9'],endpoints['goliath-os'],{op:'telemetry'});
 assert.equal(tele.status,'OK');assert.ok(tele.counts.accepted>=1);
 // Non-assured run exercises the direct OMEGA revocation gate independently
 // of GOLIATH and key rotation. The assured run below retains its separate
 // key-retirement test without a pre-existing grant revocation.
 if(!assured){
  const {wire}=(await pool.query('SELECT wire FROM drc_inbox WHERE account_id=$1',[accountId])).rows[0];
  const direct=()=>drcCall(tls['goliath-os'],endpoints.omega,{op:'execute',wire});
  assert.equal((await direct()).status,'REPLAYED');
  const grantDigest=digest('grant-record',root);
  const now=Date.now();
  const statement=signStatement('drc-grant-revocation-v1',{version:CIA_VERSION,keyId:'key:ARHIDEKT',tenant,accountId,
   grantDigest,issuedAt:now-1,expiresAt:now+30000},keys.ARHIDEKT.privateKey);
  assert.equal((await frame({op:'revoke-grant',statement})).status,'REVOKED');
  assert.equal((await direct()).status,'DENIED');
  assert.equal((await frame()).status,'DENIED');
  await stop('goliath-os');await stop('omega');await startRole('omega');await startRole('goliath-os');
  assert.equal((await direct()).status,'DENIED');
  assert.equal((await frame()).status,'DENIED');
  assert.deepEqual(await readJournal(),before);
  assert.deepEqual((await pool.query('SELECT * FROM drc_delivery_ack')).rows,saved);
  console.log('W03_DIRECT_OMEGA_REVOCATION_GATE_PASS live and after restart; no static denylist');
 }
 // Rotated snapshot on OMEGA rejects the retired GOLIATH signing key.
 // No second settlement; durable per-role revision floor blocks rollback.
 const newKey=keypair(),rotated={revision:2,keys:[...snapshot.keys.map(k=>k.component==='goliath-os'?{...k,revoked:true}:k),keyEntry('goliath-os',newKey,'key:goliath-os:2')]};
 const oldOmega=configs.get('omega').c;
 await stop('omega');await startRole('omega',{...oldOmega,snapshot:rotated});
 await stop('goliath-os');await startRole('goliath-os');
 assert.equal((await frame()).status,'DENIED');
 await stop('omega');
 await assert.rejects(child(oldOmega),/DRC_CHILD_EXIT/);
 assert.deepEqual(await readJournal(),before);
 if(assured){
  const opts={tenant,trust:createTrustStore(snapshot,{minimumRevision:1}),sourceSha:pins['goliath-os']};
  await pool.query("UPDATE omega_journal_entries SET value='{}'::jsonb WHERE journal_id=$1 AND sequence=1",[journalFor(tenant)]);
  await assert.rejects(readReceipts(observer,opts));
  await assert.rejects(frame(),/DRC_CHILD_EXIT/);
  assert.deepEqual(await readJournal(),before);
 }
 // Actual mTLS peer rotation in the live gateway. No issuer or URI downgrade.
 if(!assured){
  const role='goliath-os',old=configs.get(role).c,rotatedPeer=await reissue('rotated','91','1');
  const expired=await reissue('expired','92','expired');
  assert.ok(Date.parse(new X509Certificate(expired.cert).validTo)<Date.now());
  const probe={op:'telemetry'};
  const rotate=async identity=>{
   await stop(role);
   await startRole(role,{...old,peers:old.peers.map(p=>p.role==='frame-9'?
    {...p,fingerprint:new X509Certificate(identity.cert).fingerprint256}:p)});
  };
  await rotate(expired);
  await assert.rejects(drcCall(expired,endpoints[role],probe));
  await rotate(rotatedPeer);
  await assert.rejects(drcCall(tls['frame-9'],endpoints[role],probe));
  assert.equal((await drcCall(rotatedPeer,endpoints[role],probe)).status,'OK');
  await assert.rejects(drcCall({...rotatedPeer,ca:tls.unknown.cert},endpoints[role],probe));
  await assert.rejects(drcCall(rotatedPeer,{...endpoints[role],workloadId:endpoints[role].workloadId.replace('/ci-drc/','/other/')},probe));
  const {key,cert,ca:rootCA}=rotatedPeer;
  const socket=connectTLS({host:'127.0.0.1',port:endpoints[role].port,minVersion:'TLSv1.3',key,cert,ca:rootCA,
   rejectUnauthorized:true,checkServerIdentity:(_,p)=>p.fingerprint256===fingerprints[role]&&
    p.subjectaltname==='URI:'+tls[role].workloadId?undefined:Error('PEER')});
  socket.setTimeout(3000,()=>socket.destroy());
  await once(socket,'secureConnect');
  socket.write('POST /v1 HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 120\r\n\r\n{"body":');
  const closed=once(socket,'close');socket.destroy();await closed;
  await rotate(tls['frame-9']);
  assert.deepEqual(await readJournal(),before);
  console.log('W03_TRANSPORT_FAULTS_CONFIRMED expired peer, old leaf, CA, tenant and partial transfer');
 }
 // A pending effect must read the winner's revocation after waiting on its transaction.
 const revoker=await pool.connect(),writer=await pool.connect();
 try{
  const target=digest('test-grant',randomUUID());
  await revoker.query('BEGIN');await writer.query('BEGIN');
  await lockGrant(revoker,accountId,target);
  await revoker.query("INSERT INTO drc_grant_revocation VALUES($1,$2,'{}')",[accountId,target]);
  const pendingWrite=assert.rejects(guardEffect(writer,accountId,target,Date.now()+5000),/DRC_GRANT_INACTIVE/);
  let waited=false;
  for(let n=0;n<100&&!waited;n++){
   waited=(await revoker.query("SELECT 1 FROM pg_locks WHERE pid=$1 AND locktype='advisory' AND NOT granted",[writer.processID])).rowCount===1;
   if(!waited)await new Promise(r=>setTimeout(r,5));
  }
  assert.ok(waited);
  await revoker.query('COMMIT');await pendingWrite;await writer.query('ROLLBACK');
  await writer.query('BEGIN');
  await assert.rejects(guardEffect(writer,accountId,digest('expiry','test'),Date.now()-1),/DRC_GRANT_INACTIVE/);
  await writer.query('ROLLBACK');
  console.log('W03_WAITING_EFFECT_RECHECK_DENIED');
 }finally{
  await revoker.query('ROLLBACK');await writer.query('ROLLBACK');
  revoker.release();writer.release();
 }
 // A failed authority recheck must not commit an inbox entry.
 {
  const account='sandbox-admission-test',id='fixture',wire='test-only';
  const p={status:'PREPARED_ONLY',task:{taskId:id,correlationId:'fixture'},nonce:'fixture',deadline:Date.now()+15000};
  const h=digest('test-admission',id);
  const store=verifyIntake=>createDrcInboxOutbox({pool,accountId:account,verifyReadback:()=>false,verifyIntake});
  const rows=async()=>(await pool.query('SELECT state FROM drc_inbox WHERE account_id=$1',[account])).rows;
  await assert.rejects(store(async()=>false).receive(p,wire,h),/DRC_TRANSPORT_BINDING/);
  assert.deepEqual(await rows(),[]);
  const revoker=await pool.connect();
  try{
   await revoker.query('BEGIN');
   await lockGrant(revoker,account,h);
   await revoker.query("INSERT INTO drc_grant_revocation VALUES($1,$2,'{}')",[account,h]);
   const pending=assert.rejects(store(async()=>true).receive(p,wire,h),/DRC_GRANT_INACTIVE/);
   pending.catch(()=>{});
   let waited=false;
   for(let n=0;n<100&&!waited;n++){
    waited=(await revoker.query("SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))")).rowCount===1;
    if(!waited)await new Promise(r=>setTimeout(r,5));
   }
   assert.ok(waited);
   assert.deepEqual(await rows(),[]);
   await revoker.query('COMMIT');
   await pending;
   assert.deepEqual(await rows(),[]);
   console.log('W03_INBOX_ADMISSION_ROLLBACK_CONFIRMED');
  }finally{await revoker.query('ROLLBACK');revoker.release();}
 }
 // Separate transport fixture exercises the durable attempt ceiling. No execution
 // journal or ACK is synthesized. The original, confirmed event must be untouched.
 if(!assured){
  const account='sandbox-attempt-test',id='fixture',wire='test-only';
  const p={status:'PREPARED_ONLY',task:{taskId:id},nonce:'test',deadline:Date.now()+10000};
  const store=()=>createDrcInboxOutbox({pool,accountId:account,verifyReadback:()=>false});
  const h=digest('test',id);
  await store().receive(p,wire,h);
  await pool.query("UPDATE drc_inbox SET state='SETTLED' WHERE account_id=$1",[account]);
  await pool.query("INSERT INTO drc_outbox(account_id,task_id,event_id,receipt_digest,bundle_digest,bundle) VALUES($1,$2,'test',$3,$3,'{}')",[account,id,h]);
  for(let i=0;i<8;i++)assert.equal(await store().reserveAttempt(p,wire,h),'RESERVED');
  for(let i=0;i<2;i++)assert.equal(await store().reserveAttempt(p,wire,h),'DEAD_LETTER');
  assert.deepEqual((await pool.query('SELECT attempts,dead_letter,event_digest FROM drc_outbox WHERE account_id=$1',[account])).rows,
    [{attempts:8,dead_letter:true,event_digest:null}]);
  console.log('W03_DEAD_LETTER_VERIFIED transport fixture only');
 }
 // Exact grant revocation is independent of key retirement and survives restart.
 const priorGoliath=configs.get('goliath-os').c;
 const grantDigest=digest('grant-record',root);
 const revokeBody={version:CIA_VERSION,keyId:'key:ARHIDEKT',tenant,accountId,
  grantDigest,issuedAt:Date.now()-1,expiresAt:Date.now()+30000};
 const revoke=(body=revokeBody,signer=keys.ARHIDEKT.privateKey)=>({op:'revoke-grant',statement:signStatement('drc-grant-revocation-v1',body,signer)});
 assert.equal((await frame(revoke(revokeBody,keys.omega.privateKey))).status,'DENIED');
 assert.equal((await frame(revoke({...revokeBody,accountId:'sandbox-other'}))).status,'DENIED');
 assert.equal((await frame(revoke())).status,'REVOKED');
 assert.equal((await frame()).status,'DENIED');
 assert.equal((await frame(revoke())).status,'REVOKED');
 assert.equal((await pool.query('SELECT count(*) FROM drc_grant_revocation WHERE account_id=$1 AND grant_digest=$2',[accountId,grantDigest])).rows[0].count,'1');
 assert.deepEqual(await readJournal(),before);
 console.log('W03_LIVE_GRANT_REVOCATION_CONFIRMED signed scoped grant digest; no duplicate settlement');
 await stop('goliath-os');
 if(native){
  await assert.rejects(child({...priorGoliath,snapshot:{...snapshot,revision:3},revokedGrantDigests:[digest('grant-record',root)]}),/DRC_CHILD_EXIT/);
  await assert.rejects(child(priorGoliath),/DRC_CHILD_EXIT/);
  assert.deepEqual((await pool.query('SELECT * FROM drc_delivery_ack')).rows,saved);
  assert.deepEqual(await readJournal(),before);
  console.log('DRC_MULTIPROCESS_CONFIRMED native FRAME and KRATT, GOLIATH intake, scoped restart and one settlement');
  return;
 }
 await startRole('goliath-os',{...priorGoliath,snapshot:{...snapshot,revision:3},revokedGrantDigests:[digest('grant-record',root)]});
 assert.equal((await frame()).status,'DENIED');
 assert.deepEqual(await readJournal(),before);
 assert.deepEqual((await pool.query('SELECT * FROM drc_delivery_ack')).rows,saved);
 await stop('goliath-os');
 await assert.rejects(child(priorGoliath),/DRC_CHILD_EXIT/);
 await assert.rejects(child({...priorGoliath,snapshot:{...snapshot,revision:3}}),/DRC_CHILD_EXIT/);
 console.log('DRC_MULTIPROCESS_CONFIRMED six services plus FRAME client; mTLS; process restart; one durable settlement/event; inbox/outbox delivery recovered; revision rollback denied');
}
