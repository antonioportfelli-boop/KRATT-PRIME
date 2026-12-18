// Disposable supervisor for the real FRAME server, KRATT bridge and GOLIATH intake.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,realpathSync,lstatSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {createTrustStore,digest,signStatement} from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import {SOURCE_KIND,SOURCE_SCOPE,SOURCE_VERSION} from '../../../kratt-core/src/w03-source-authority.mjs';
import {NONCE_KIND,createPostgresNonceLedger} from '../../../kratt-core/src/sovereign-nonce-ledger.mjs';
const hash=data=>'sha256:'+createHash('sha256').update(data).digest('hex');
const env={PATH:process.env.PATH,GIT_NO_REPLACE_OBJECTS:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'};
const git=(cwd,...args)=>execFileSync('git',args,{cwd,env,encoding:'utf8',timeout:8000}).trim();
const read=(dir,path)=>{
 const file=join(dir,path);
 assert.ok(lstatSync(file).isFile()&&realpathSync(file)===file);
 const bytes=readFileSync(file);
 assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),git(dir,'rev-parse','HEAD:'+path));
 return bytes;
};
function materials(dir,role,pin,identity,fingerprint,sha,files){
 assert.equal(realpathSync(dir),dir);
 assert.equal(git(dir,'rev-parse','--show-toplevel'),dir);
 assert.equal(git(dir,'rev-parse','HEAD'),sha);
 assert.equal(git(dir,'status','--porcelain','--untracked-files=all'),'');
 if(pin.provider==='github')assert.equal(git(dir,'config','--local','--get-all','remote.origin.url'),
   'https://github.com/'+pin.repositoryPath+'.git');
 const treeSha=git(dir,'rev-parse','HEAD^{tree}');
 if(pin.treeSha)assert.equal(treeSha,pin.treeSha);
 const toolchain=role==='frame-9'?execFileSync('python3',['-V'],{encoding:'utf8',env}).trim():process.version;
 const manifest=files.map(path=>[path,hash(read(dir,path))]);
 const artifactDigest=digest('w03-interpreted-artifact',{treeSha,manifest});
 return {...pin,providerInstance:pin.provider+'.com',componentId:role,commitSha:sha,treeSha,
  lockDigest:hash(read(dir,'package-lock.json')),configDigest:hash(read(dir,'package.json')),
  toolchain,artifactDigest,workloadId:identity.workloadId,leafFingerprint:fingerprint};
}
export async function provisionNative({common,keys,tls,fingerprints,pool,root,correlationId,window,externalGoliath,nativeFrame}){
 const frame=resolve(dirname(nativeFrame),'../..'),go=resolve(dirname(externalGoliath),'..');
 assert.equal(nativeFrame,join(frame,'tools/host-probe/frame9_drc_client.py'));
 assert.equal(externalGoliath,join(go,'scripts/w03-durable-ack-process.mjs'));
 assert.equal(new Set([frame,go,process.cwd()]).size,3);
 const host=JSON.parse(readFileSync(join(go,'scripts/w03-bindings.json'),'utf8'));
 const pins={},approvals={},approvalEvidenceId='sandbox-'+randomUUID();
 const inputs={
  'frame-9':[frame,['tools/host-probe/frame9_drc_client.py','tools/host-probe/frame9_host_probe.py','tools/host-probe/frame9_secure_probe.py']],
  'kratt-prime':[process.cwd(),['packages/kratt-orchestrator/src/omega/w03-bridge-process.mjs','packages/kratt-core/src/frame9-host-bridge.mjs','packages/kratt-orchestrator/src/omega/sovereign-drc-roles.mjs']],
  'goliath-os':[go,['scripts/w03-durable-ack-process.mjs','src/integrations/frame9-observation.js','src/integrations/w03-lifecycle.js']]
 };
 for(const [role,[dir,files]] of Object.entries(inputs)){
  const pin=host[role];
  if(role!=='goliath-os')assert.equal(pin.commitSha,common.pins[role]);
  const m=materials(dir,role,pin,tls[role],fingerprints[role],common.pins[role],files);
  pins[role]=m;
  const {provider,providerInstance,immutableRepositoryId,repositoryPath,approvedRef,commitSha,treeSha}=m;
  const record={schemaVersion:SOURCE_VERSION,provider,providerInstance,immutableRepositoryId,repositoryPath,
   approvedRef,commitSha,treeSha,tenantId:common.tenant,authorityScope:SOURCE_SCOPE,approvalEvidenceId,
   observedAt:window.issuedAt,expiresAt:window.expiresAt,status:'APPROVED'};
  approvals[role]=signStatement(SOURCE_KIND,{keyId:'key:ARHIDEKT',...window,record,runtimeDigest:digest('w03-runtime',m)},keys.ARHIDEKT.privateKey);
 }
 const grantDigest=digest('grant-record',root);
 const nonce=signStatement(NONCE_KIND,{version:NONCE_KIND,keyId:'key:ARHIDEKT',tenant:common.tenant,nonceId:randomUUID(),
  requestId:correlationId,challenge:common.expected.challenge,operation:'frame9.snapshot.read',
  manifestDigest:digest('w03-manifest',pins),policyDigest:digest('w03-policy',common.context),evidenceDigest:grantDigest,
  trustRevision:common.snapshot.revision,...window},keys.ARHIDEKT.privateKey);
 const trust=createTrustStore(common.snapshot,{minimumRevision:common.minimumRevision});
 const ledger=createPostgresNonceLedger({pool,tenant:common.tenant,trust,rootSourceSha:common.pins.ARHIDEKT});
 assert.equal((await ledger.issue(nonce)).status,'ISSUED');
 assert.equal((await ledger.bind(nonce)).status,'BOUND');
 console.log('W03_RUNTIME_MATERIALS',JSON.stringify(pins));
 return {pins,observed:structuredClone(pins),approvals,approvalEvidenceId,revoked:[],grantDigest,nonce,instanceId:randomUUID()};
}
function child(command,args,config,children){
 const p=spawn(command,args,{stdio:['pipe','pipe','pipe'],env:{PATH:process.env.PATH}});
 children.add(p);
 const timeout=setTimeout(()=>p.kill('SIGKILL'),15000);
 let buf='',err='';
 p.stderr.on('data',d=>{if(err.length<200)err+=d;});
 p.stdout.on('data',d=>{buf+=d;if(buf.length>65536)p.kill('SIGKILL');});
 p.stdin.on('error',()=>{});
 p.stdin.end(JSON.stringify(config));
 const done=once(p,'close').then(([code])=>{
  clearTimeout(timeout);children.delete(p);
  assert.equal(code,0,'native process failed '+err.slice(0,120));
  return JSON.parse(buf);
 });
 done.catch(()=>{});
 return {p,done};
}
export async function runNative({common,native,tls,keys,endpoints,fingerprints,nativeFrame,children,pids,frame9Observation}){
 const b=native.nonce.body,token=randomBytes(32).toString('base64url');
 const privatePem=role=>keys[role].privateKey.export({format:'pem',type:'pkcs8'});
 const peer=role=>({fingerprint:fingerprints[role],workloadId:tls[role].workloadId});
 const binding={tenantId:common.tenant,sourceIdentity:'github.com:1408364881',sourceCommit:common.pins['frame-9'],
  correlationId:b.requestId,causationId:b.challenge,authorityScope:SOURCE_SCOPE,
  artifactDigest:native.pins['frame-9'].artifactDigest,keyId:'key:frame-9'};
 const server=child('python3',['-I','-B',join(dirname(nativeFrame),'frame9_secure_probe.py')],
  {binding,token,tls:tls['frame-9'],peer:peer('kratt-prime'),signingKey:privatePem('frame-9')},children);
 const first=await Promise.race([once(server.p.stdout,'data').then(([data])=>JSON.parse(data)),server.done]);
 assert.equal(first.pid,server.p.pid);
 const bridge=child(process.execPath,['packages/kratt-orchestrator/src/omega/w03-bridge-process.mjs'],
  {...common,native,tls:tls['kratt-prime'],token,frame9Observation,probe:{...peer('frame-9'),port:first.port},
   endpoint:endpoints['goliath-os'],keyId:'key:kratt-prime',signingKey:privatePem('kratt-prime')},children);
 pids.add(first.pid);pids.add(bridge.p.pid);
 const [reply]=await Promise.all([bridge.done,server.done]);
 assert.equal(reply.status,'OBSERVED');assert.equal(reply.admission,'DENY');
 assert.equal(reply.receipt.body.correlationId,b.requestId);
 console.log('W03_SIGNED_LINUX_INTAKE',JSON.stringify({framePid:first.pid,krattPid:bridge.p.pid,correlation:b.requestId,
  digest:reply.receipt.body.eventDigest,audit:reply.receipt.body.auditDigest,authority:reply.receipt.body.authority}));
 return reply.receipt;
}
