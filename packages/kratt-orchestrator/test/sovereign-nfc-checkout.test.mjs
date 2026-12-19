import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attestFunctionSource } from '../src/omega/source-attestation.mjs';
import { createFunctionRegistrySnapshot } from '../src/omega/function-graph.mjs';
import { acquireAndInspectCrfCheckout, verifyNativeCrfBuild } from '../src/omega/sovereign-crf-checkout.mjs';
import { CIA_VERSION, createTrustStore, digest, signStatement } from '../../kratt-core/src/sovereign-cia-trust.mjs';
import { REQUIRED } from '../../kratt-core/src/sovereign-release-preflight.mjs';
import { CRF_SOURCE_IDENTITY_V2, verifyCrfRepositoryIdentityV2 } from '../../kratt-core/src/sovereign-crf-source-identity.mjs';

import { acquireCrfRepositorySourceV2 } from '../../kratt-core/src/sovereign-crf-source-acquisition.mjs';

const now=Date.now(),tenant='nfc-checkout-test',rootSha='a'.repeat(40),builderSha='b'.repeat(40);
const hash=bytes=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const blob=bytes=>createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
const response=data=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});

function fixture(t,{provider='github',modulePath='src',withBuild=false,withRootLock=false}={}){
 const root=mkdtempSync(join(tmpdir(),'nfc-checkout-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const repository=provider==='github'?'github.com/example/native':'gitlab.com/example/native';
 const componentId=provider==='github'?'frame-9':'goliath-os';
 const repositoryId='1234567';
 git('init','-q');git('config','user.email','nfc@example.invalid');git('config','user.name','NFC test');
 git('remote','add','origin','https://'+repository+'.git');
 mkdirSync(join(root,'src'));
 const files=[{path:'src/main.mjs',bytes:Buffer.from('export const value=42;\n')},
  {path:'src/empty.txt',bytes:Buffer.alloc(0)},{path:'README.md',bytes:Buffer.from('native fixture\n')}];
 if(withBuild)files.push({path:'src/package-lock.json',bytes:Buffer.from('{"lockfileVersion":3}\n')},
  {path:'src/Dockerfile',bytes:Buffer.from('FROM node:22\n')});
 if(withRootLock)files.push({path:'package-lock.json',bytes:Buffer.from('{"lockfileVersion":3}\n')});
 for(const f of files)writeFileSync(join(root,f.path),f.bytes);
 git('add','.');git('commit','-qm','native fixture');
 const commitSHA=git('rev-parse','HEAD'),treeSHA=git('rev-parse','HEAD^{tree}');
 const pair=generateKeyPairSync('ed25519'),builder=generateKeyPairSync('ed25519');
 const trust=revision=>createTrustStore({revision,keys:[{keyId:'root',component:'ARHIDEKT',
  tenant,sourceSha:rootSha,publicKeyPem:pair.publicKey.export({type:'spki',format:'pem'}),
  notBefore:now-10000,notAfter:now+120000,revoked:false},{keyId:'builder',component:'genesis',
  tenant,sourceSha:builderSha,publicKeyPem:builder.publicKey.export({type:'spki',format:'pem'}),
  notBefore:now-10000,notAfter:now+120000,revoked:false}]},{minimumRevision:1});
 const host={tenant,minimumRevision:2,rootSourceSha:rootSha,builderSourceSha:builderSha,now,trust:trust(4)};
 const pin={repository,sha:commitSHA,modulePath};
 const manifest={version:'sovereign-crf/v1',tenant,releaseId:'nfc-checkout',revision:2,
  components:REQUIRED.map(id=>({id,candidates:id===componentId?[pin]:[],selected:id===componentId?pin:null})),
  defaultPolicy:'DENY',autoMerge:false,liveFinancialOperations:false};
 const approvalBody={version:CIA_VERSION,keyId:'root',issuedAt:now-1000,expiresAt:now+60000,
  tenant,manifestDigest:digest('crf-release',manifest),revision:2,decision:'APPROVE_SOURCE_SELECTION'};
 const approval=signStatement('crf-release-approval',approvalBody,pair.privateKey);
 const identityStatement=signStatement('crf-repository-identity-v2',{
  version:CRF_SOURCE_IDENTITY_V2,keyId:'root',issuedAt:now-1000,expiresAt:now+60000,
  tenant,componentId,provider,repositoryId,repositoryPath:repository,commitSHA,modulePath,
  manifestDigest:approvalBody.manifestDigest},pair.privateKey);
 const credentialProvider=async request=>{
  assert.equal(request.repositoryId,repositoryId);
  assert.equal(request.permission,'read');
  return {provider,repositoryId,token:'ephemeral-test-token',expiresAt:Date.now()+60000,
   ...(provider==='github'?{permissions:{contents:'read'}}:{scopes:['read_api','read_repository']})};
 };
 const fetchFor=(remoteFiles=files)=>async(url,options)=>{
  assert.equal(options.redirect,'error');
  assert.equal(options.headers.Authorization,'Bearer ephemeral-test-token');
  const u=new URL(url);
  const entries=remoteFiles.map(f=>({path:f.path,type:'blob',mode:f.mode??'100644',sha:blob(f.bytes),id:blob(f.bytes)}));
  if(provider==='github'){
   assert.equal(u.origin,'https://api.github.com');
   if(u.pathname==='/repositories/'+repositoryId)return response({id:Number(repositoryId),full_name:'example/native',fork:false,archived:false,disabled:false});
   if(u.pathname==='/repos/example/native/commits/'+commitSHA)return response({sha:commitSHA,commit:{tree:{sha:treeSHA}}});
   if(u.pathname==='/repos/example/native/git/trees/'+treeSHA)return response({sha:treeSHA,truncated:false,tree:entries});
   const file=remoteFiles.find(f=>u.pathname==='/repos/example/native/git/blobs/'+blob(f.bytes));
   if(file)return response({sha:blob(file.bytes),encoding:'base64',size:file.bytes.length,content:file.bytes.toString('base64')});
  }else{
   assert.equal(u.origin,'https://gitlab.com');
   const base='/api/v4/projects/'+repositoryId;
   if(u.pathname===base)return response({id:Number(repositoryId),path_with_namespace:'example/native'});
   if(u.pathname===base+'/repository/commits/'+commitSHA)return response({id:commitSHA});
   if(u.pathname===base+'/repository/tree')return response(entries);
   const file=remoteFiles.find(f=>u.pathname===base+'/repository/files/'+encodeURIComponent(f.path));
   if(file)return response({file_path:file.path,commit_id:commitSHA,blob_id:blob(file.bytes),
    encoding:'base64',content:file.bytes.toString('base64')});
  }
  throw Error('unexpected provider route');
 };
 return {root,files,host,trust,identityStatement,fetchFor,builder,treeSHA,commitSHA,
  input:{checkout:root,manifest,approval,identityStatement,componentId,hostSnapshot:()=>host,
   credentialProvider,fetchImpl:fetchFor()}};
}

test('NFC composes signed authority, GitHub acquisition and real module checkout',async t=>{
 const f=fixture(t),r=await acquireAndInspectCrfCheckout(f.input);
 assert.equal(r.status,'NFC_SOURCE_CHECKOUT_MATCH',JSON.stringify(r));
 assert.equal(r.matchedFiles,2);assert.equal(r.matchedBytes,f.files[0].bytes.length);
 assert.equal(r.buildVerified,false);assert.equal(r.runtimeVerified,false);
 assert.equal(r.productionAdmission,'DENY');assert.equal(r.admission,'DENY');
 assert.equal(JSON.stringify(r).includes('ephemeral-test-token'),false);
});

test('NFC GitLab whole-repository match includes empty tracked files',async t=>{
 const f=fixture(t,{provider:'gitlab',modulePath:'.'}),r=await acquireAndInspectCrfCheckout(f.input);
 assert.equal(r.status,'NFC_SOURCE_CHECKOUT_MATCH',JSON.stringify(r));
 assert.equal(r.matchedFiles,3);assert.equal(r.matchedBytes,f.files.reduce((n,x)=>n+x.bytes.length,0));
});

test('NFC rejects locally changed checkout and untracked files',async t=>{
 const f=fixture(t);
 writeFileSync(join(f.root,'src/main.mjs'),'tampered\n');
 assert.equal((await acquireAndInspectCrfCheckout(f.input)).reason,'NFC_CHECKOUT_MISMATCH');
 writeFileSync(join(f.root,'src/main.mjs'),f.files[0].bytes);
 writeFileSync(join(f.root,'untracked.txt'),'unexpected\n');
 assert.equal((await acquireAndInspectCrfCheckout(f.input)).reason,'NFC_CHECKOUT_MISMATCH');
});

test('NFC rejects provider module omissions, extra files, changed bytes and modes',async t=>{
 const f=fixture(t);
 for(const files of [
  f.files.filter(x=>x.path!=='src/empty.txt'),
  [...f.files,{path:'src/extra.txt',bytes:Buffer.from('extra')}],
  f.files.map(x=>x.path==='src/main.mjs'?{...x,bytes:Buffer.from('changed')}:x),
  f.files.map(x=>x.path==='src/main.mjs'?{...x,mode:'100755'}:x)
 ]){
  const r=await acquireAndInspectCrfCheckout({...f.input,fetchImpl:f.fetchFor(files)});
  assert.equal(r.reason,'NFC_CHECKOUT_MISMATCH',JSON.stringify(r));
 }
});

test('NFC revalidates authority after acquisition and rejects trust rollback',async t=>{
 const f=fixture(t);
 for(const later of [{...f.host,now:now+61000},{...f.host,trust:f.trust(3)},{...f.host,now:now-1}]){
  let count=0;
  const r=await acquireAndInspectCrfCheckout({...f.input,hostSnapshot:()=>++count===1?f.host:later});
  assert.equal(r.reason,'NFC_SOURCE_AUTHORITY_CHANGED',JSON.stringify(r));
 }
});

test('NFC denies unsigned source and never invokes provider before authority validation',async t=>{
 const f=fixture(t);let calls=0;
 const r=await acquireAndInspectCrfCheckout({...f.input,identityStatement:{
  body:{...f.identityStatement.body,repositoryId:'7654321'},signature:f.identityStatement.signature
 },fetchImpl:async()=>{calls++;throw Error('must not fetch');}});
 assert.equal(r.reason,'NFC_SOURCE_AUTHORITY');assert.equal(calls,0);
 assert.equal(r.admission,'DENY');assert.equal(r.runtimeVerified,false);
 console.log('NFC_SOURCE_CHECKOUT_CONTRACT_CONFIRMED');
});

async function signedBuild(f){
 const {manifest,approval,identityStatement,componentId,credentialProvider,fetchImpl}=f.input;
 const sourceIdentityEvidence=verifyCrfRepositoryIdentityV2(manifest,approval,identityStatement,f.host,{componentId});
 const acquired=await acquireCrfRepositorySourceV2({verifiedIdentity:sourceIdentityEvidence,credentialProvider,fetchImpl});
 assert.equal(acquired.status,'PROVIDER_SOURCE_ACQUIRED');
 const identity=sourceIdentityEvidence.identity;
 const dependencyLock=f.files.find(x=>x.path==='src/package-lock.json').bytes;
 const buildConfig=f.files.find(x=>x.path==='src/Dockerfile').bytes;
 // Test fixture bytes represent a signed build claim, not an independent build.
 const buildArtifact=Buffer.from('sandbox artifact contract fixture\n');
 const runtimeDescriptor={schema:'crf-runtime-identity/v1',componentId,artifactDigest:hash(buildArtifact),
  instanceId:'fixture-instance',environment:'sandbox',observedAt:now};
 const body={version:'sovereign-crf-build-provenance/v1',keyId:'builder',issuedAt:now-1000,expiresAt:now+60000,
  ...identity,sourceIdentityDigest:sourceIdentityEvidence.identityDigest,manifestDigest:sourceIdentityEvidence.manifestDigest,
  sourceArtifactDigest:acquired.artifactDigest,dependencyLockPath:'package-lock.json',dependencyLockDigest:hash(dependencyLock),
  buildConfigPath:'Dockerfile',buildConfigDigest:hash(buildConfig),buildArtifactDigest:hash(buildArtifact),
  buildArtifactSize:buildArtifact.length,builderId:'genesis-ci',builderVersion:'v1',workflowId:'fixture-build',jobId:'node-build',
  runtimeComponentId:componentId,runtimeArtifactDigest:hash(buildArtifact),
  runtimeIdentityDigest:digest('crf-runtime-identity-v1',runtimeDescriptor)};
 const statement=signStatement('crf-build-provenance-v1',body,f.builder.privateKey);
 return {dependencyLock,buildConfig,buildArtifact,runtimeDescriptor,statement};
}

test('NFC verifies signed build claim only after actual source and checkout match',async t=>{
 const f=fixture(t,{withBuild:true}),buildEvidence=await signedBuild(f);
 const r=await verifyNativeCrfBuild({...f.input,buildEvidence});
 assert.equal(r.status,'NFC_NATIVE_BUILD_PROVENANCE_MATCH',JSON.stringify(r));
 assert.equal(r.sourceCheckoutMatched,true);assert.equal(r.buildProvenanceVerified,true);
 assert.equal(r.buildArtifactDigest,hash(buildEvidence.buildArtifact));
 assert.equal(r.buildVerified,false);assert.equal(r.reproducibleBuildVerified,false);
 assert.equal(r.runtimeVerified,false);assert.equal(r.productionAdmission,'DENY');
});

test('NFC denies missing build evidence, changed build bytes and checkout substitution',async t=>{
 const f=fixture(t,{withBuild:true}),buildEvidence=await signedBuild(f);
 assert.equal((await verifyNativeCrfBuild(f.input)).reason,'NFC_BUILD_INPUT_REQUIRED');
 const changed={...buildEvidence,buildArtifact:Buffer.from('substituted artifact')};
 assert.equal((await verifyNativeCrfBuild({...f.input,buildEvidence:changed})).reason,'NFC_BUILD_PROVENANCE_DENIED');
 writeFileSync(join(f.root,'src/main.mjs'),'changed\n');
 assert.equal((await verifyNativeCrfBuild({...f.input,buildEvidence})).reason,'NFC_CHECKOUT_MISMATCH');
 console.log('NFC_NATIVE_BUILD_BINDING_CONTRACT_CONFIRMED');
});


test('V15.2 binds an independently read GitHub tuple, Git tree and registry module bytes',async t=>{
 const f=fixture(t,{withRootLock:true});
 const entry={functionId:'example',functionVersion:1,provider:'github',repositoryId:'1234567',
  repositoryCanonicalName:'example/native',commitSha:f.commitSHA,treeHash:f.treeSHA,
  moduleRelativePath:'src/main.mjs',exportName:'value',moduleSourceDigest:hash(f.files[0].bytes),
  verificationRequirements:['source'],inputPorts:[],outputPorts:[],
  resourceRequirements:{workUnits:0,memoryMiB:0}};
 const registry=e=>createFunctionRegistrySnapshot(JSON.stringify({schema:'kratt-function-registry/v1',entries:[e]}));
 const input={hostRegistry:registry(entry),functionId:'example',functionVersion:1,isFork:false,
  lockDigest:hash(f.files.find(x=>x.path==='package-lock.json').bytes),crf:f.input};
 const out=await attestFunctionSource(input);
 assert.equal(out.verificationStatus,'SOURCE_VERIFIED',JSON.stringify(out));
 assert.equal(out.sourceTree,f.treeSHA);assert.equal(out.exportContractVerified,false);
 assert.equal(out.dispatchAllowed,false);assert.equal(out.productionAdmission,'DENY');
 for(const changes of [
   {isFork:true},
   {hostRegistry:registry({...entry,treeHash:'0'.repeat(40)})},
   {hostRegistry:registry({...entry,moduleSourceDigest:hash(Buffer.from('other'))})},
   {lockDigest:hash(Buffer.from('another lock'))},
   {crf:{...f.input,hostSnapshot:()=>({...f.host,now:now+61000})}},
 ]){
   const denied=await attestFunctionSource({...input,...changes});
   assert.equal(denied.verificationStatus,'NOT_VERIFIED',JSON.stringify(denied));
   assert.equal(denied.dispatchAllowed,false);
 }
 writeFileSync(join(f.root,'untracked.txt'),'extra');
 assert.equal((await attestFunctionSource(input)).verificationStatus,'NOT_VERIFIED');
});
