import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { createTrustStore, digest, signStatement, CIA_VERSION } from '../src/sovereign-cia-trust.mjs';
import { REQUIRED } from '../src/sovereign-release-preflight.mjs';
import { verifyCrfRepositoryIdentityV2, CRF_SOURCE_IDENTITY_V2 } from '../src/sovereign-crf-source-identity.mjs';
import { verifyCrfBuildProvenance, projectCrfSlsaProvenance } from '../src/sovereign-crf-build-provenance.mjs';
import { acquireCrfRepositorySourceV2 } from '../src/sovereign-crf-source-acquisition.mjs';

const now=Date.parse('2026-12-15T20:00:00Z');
const tenant='ftc-build-test';
const rootSha='a'.repeat(40),builderSha='b'.repeat(40),sourceSha='c'.repeat(40);
const hash=bytes=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const gitBlob=bytes=>createHash('sha1').update('blob '+bytes.length+'\0','utf8').update(bytes).digest('hex');
const lock=Buffer.from('{"lockfileVersion":3}\n');
const config=Buffer.from('FROM node:22\n');
const artifact=Buffer.from('verified sandbox build artifact\n');
const lockName='package-lock.json',configName='Dockerfile';

function file(path,bytes) {
 return {path,mode:'100644',blobSha:gitBlob(bytes),size:bytes.length,sha256:hash(bytes).slice(7),contentBase64:bytes.toString('base64')};
}
function fixture({revoked=false,selectedLock=lockName,selectedConfig=configName,extra=[]}={}) {
 const root=generateKeyPairSync('ed25519'),builder=generateKeyPairSync('ed25519');
 const trust=createTrustStore({revision:7,keys:[
  {keyId:'root',component:'ARHIDEKT',tenant,sourceSha:rootSha,
   publicKeyPem:root.publicKey.export({type:'spki',format:'pem'}),
   notBefore:now-10000,notAfter:now+100000,revoked:false},
  {keyId:'genesis-builder',component:'genesis',tenant,sourceSha:builderSha,
   publicKeyPem:builder.publicKey.export({type:'spki',format:'pem'}),
   notBefore:now-10000,notAfter:now+100000,revoked}
 ]},{minimumRevision:7});
 const pin={repository:'gitlab.com/3xtrinity/goliath-os',sha:sourceSha,modulePath:'.'};
 const manifest={version:'sovereign-crf/v1',tenant,releaseId:'ftc-build',revision:3,
  components:REQUIRED.map(id=>({id,candidates:id==='goliath-os'?[pin]:[],selected:id==='goliath-os'?pin:null})),
  defaultPolicy:'DENY',autoMerge:false,liveFinancialOperations:false};
 const host={tenant,minimumRevision:3,rootSourceSha:rootSha,builderSourceSha:builderSha,now,trust};
 const approvalBody={version:CIA_VERSION,keyId:'root',issuedAt:now-5000,expiresAt:now+50000,
  tenant,manifestDigest:digest('crf-release',manifest),revision:manifest.revision,decision:'APPROVE_SOURCE_SELECTION'};
 const approval=signStatement('crf-release-approval',approvalBody,root.privateKey);
 const identityBody={version:CRF_SOURCE_IDENTITY_V2,keyId:'root',issuedAt:now-4000,expiresAt:now+40000,
  tenant,componentId:'goliath-os',provider:'gitlab',repositoryId:'80718519',
  repositoryPath:pin.repository,commitSHA:sourceSha,modulePath:'.',manifestDigest:approvalBody.manifestDigest};
 const identityStatement=signStatement('crf-repository-identity-v2',identityBody,root.privateKey);
 const sourceIdentityEvidence=verifyCrfRepositoryIdentityV2(manifest,approval,identityStatement,host,{componentId:'goliath-os'});
 const identity={tenant,componentId:'goliath-os',provider:'gitlab',repositoryId:'80718519',
  repositoryPath:pin.repository,commitSHA:sourceSha,modulePath:'.'};
 const files=[file(selectedConfig,config),file(selectedLock,lock),file('empty.txt',Buffer.alloc(0)),...extra].sort((a,b)=>a.path.localeCompare(b.path));
 const sourceArtifactDigest=hash(Buffer.from(JSON.stringify({
  schema:'crf-source-artifact/v1',identity,files:files.map(({path,mode,blobSha,size,sha256})=>({path,mode,blobSha,size,sha256}))
 }),'utf8'));
 const sourceAcquisition={status:'PROVIDER_SOURCE_ACQUIRED',provider:'gitlab',repositoryId:identity.repositoryId,
  repositoryPath:identity.repositoryPath,tenant,componentId:identity.componentId,commitSHA:identity.commitSHA,
  modulePath:identity.modulePath,fileCount:files.length,totalBytes:files.reduce((sum,f)=>sum+f.size,0),
  artifactDigest:sourceArtifactDigest,files,providerAuthenticated:true,sourceAcquisitionVerified:true,
  buildProvenanceVerified:false,runtimeVerified:false,admission:'DENY'};
 const runtimeDescriptor={schema:'crf-runtime-identity/v1',componentId:'goliath-os',
  artifactDigest:hash(artifact),instanceId:'sandbox-instance-1',environment:'sandbox',observedAt:now};
 const body={
  version:'sovereign-crf-build-provenance/v1',keyId:'genesis-builder',
  issuedAt:now-2000,expiresAt:now+30000,tenant,componentId:'goliath-os',
  sourceIdentityDigest:sourceIdentityEvidence.identityDigest,manifestDigest:sourceIdentityEvidence.manifestDigest,
  sourceArtifactDigest,provider:'gitlab',repositoryId:identity.repositoryId,repositoryPath:identity.repositoryPath,
  commitSHA:identity.commitSHA,modulePath:identity.modulePath,
  dependencyLockPath:selectedLock,dependencyLockDigest:hash(lock),
  buildConfigPath:selectedConfig,buildConfigDigest:hash(config),
  buildArtifactDigest:hash(artifact),buildArtifactSize:artifact.length,
  builderId:'genesis-ci-1',builderVersion:'v1',workflowId:'sovereign-build',jobId:'node22-build',
  runtimeComponentId:runtimeDescriptor.componentId,runtimeArtifactDigest:runtimeDescriptor.artifactDigest,
  runtimeIdentityDigest:digest('crf-runtime-identity-v1',runtimeDescriptor)
 };
 const statement=signStatement('crf-build-provenance-v1',body,builder.privateKey);
 return {host,sourceIdentityEvidence,sourceAcquisition,lock,config,artifact,runtimeDescriptor,statement,builder,body};
}
function verify(f,overrides={}) {
 return verifyCrfBuildProvenance({
  sourceIdentityEvidence:f.sourceIdentityEvidence,sourceAcquisition:f.sourceAcquisition,
  dependencyLock:f.lock,buildConfig:f.config,buildArtifact:f.artifact,
  runtimeDescriptor:f.runtimeDescriptor,statement:f.statement,host:f.host,...overrides
 });
}

test('FTC-05 verifies signed build provenance bound to exact provider source, lock, config, artifact and sandbox descriptor',async()=>{
 const f=fixture();
 // Exercise the actual acquisition adapter against controlled GitLab responses.
 // No live provider or deployed runtime is claimed by this contract test.
 const files=f.sourceAcquisition.files;
 const api='https://gitlab.com/api/v4/projects/80718519';
 const fetchImpl=async (url,options)=>{
  assert.equal(options.redirect,'error');
  let payload;
  if(url===api) payload={id:80718519,path_with_namespace:'3xtrinity/goliath-os'};
  else if(url===api+'/repository/commits/'+sourceSha) payload={id:sourceSha};
  else if(url===api+'/repository/tree?ref='+sourceSha+'&recursive=true&per_page=100&page=1')
   payload=files.map(({path,mode,blobSha})=>({path,mode,id:blobSha,type:'blob'}));
  else {
   const match=files.find(x=>url===api+'/repository/files/'+encodeURIComponent(x.path)+'?ref='+sourceSha);
   assert.ok(match,'unexpected provider endpoint '+url);
   payload={file_path:match.path,commit_id:sourceSha,encoding:'base64',blob_id:match.blobSha,content:match.contentBase64};
  }
  return new Response(JSON.stringify(payload),{headers:{'content-type':'application/json'}});
 };
 const acquired=await acquireCrfRepositorySourceV2({verifiedIdentity:f.sourceIdentityEvidence,fetchImpl,
  credentialProvider:async()=>({provider:'gitlab',repositoryId:'80718519',token:'test-token-only',expiresAt:Date.now()+60000,scopes:['read_api','read_repository']})});
 assert.equal(acquired.status,'PROVIDER_SOURCE_ACQUIRED',JSON.stringify(acquired));
 assert.deepEqual(acquired,f.sourceAcquisition);
 const result=verify(f,{sourceAcquisition:acquired});
 assert.equal(result.status,'CRF_BUILD_PROVENANCE_VERIFIED',JSON.stringify(result));
 assert.equal(result.buildProvenanceVerified,true);
 assert.equal(result.sourceAcquisitionVerified,true);
 assert.equal(result.reproducibleBuildVerified,false);
 assert.equal(result.runtimeDescriptorSigned,true);
 assert.equal(result.runtimeVerified,false);
 assert.equal(result.productionAdmission,'DENY');
});

test('FTC-05 denies changed dependency lock, build config and artifact bytes',()=>{
 const f=fixture();
 assert.equal(verify(f,{dependencyLock:Buffer.from('tampered lock')}).status,'BLOCKED');
 assert.equal(verify(f,{buildConfig:Buffer.from('FROM untrusted:latest')}).status,'BLOCKED');
 assert.equal(verify(f,{buildArtifact:Buffer.from('different artifact')}).status,'BLOCKED');
});

test('FTC-05 denies source repository id, commit and acquisition digest substitution',()=>{
 const f=fixture();
 const wrongRepo=structuredClone(f.sourceAcquisition);wrongRepo.repositoryId='81619867';
 assert.equal(verify(f,{sourceAcquisition:wrongRepo}).status,'BLOCKED');
 const wrongCommit=structuredClone(f.sourceAcquisition);wrongCommit.commitSHA='d'.repeat(40);
 assert.equal(verify(f,{sourceAcquisition:wrongCommit}).status,'BLOCKED');
 const wrongDigest=structuredClone(f.sourceAcquisition);wrongDigest.artifactDigest='sha256:'+'f'.repeat(64);
 assert.equal(verify(f,{sourceAcquisition:wrongDigest}).status,'BLOCKED');
 const wrongCount=structuredClone(f.sourceAcquisition);wrongCount.fileCount++;
 assert.equal(verify(f,{sourceAcquisition:wrongCount}).status,'BLOCKED');
 const wrongFormat=structuredClone(f.sourceAcquisition);wrongFormat.files[0].sha256='sha256:'+wrongFormat.files[0].sha256;
 assert.equal(verify(f,{sourceAcquisition:wrongFormat}).status,'BLOCKED');
 const oversized=structuredClone(f.sourceAcquisition);oversized.files[0].size=17*1024*1024;
 assert.equal(verify(f,{sourceAcquisition:oversized}).status,'BLOCKED');
});

test('FTC-05 denies revoked, expired and untrusted GENESIS builder attestations',()=>{
 const revoked=fixture({revoked:true});
 assert.equal(verify(revoked).status,'BLOCKED');
 const expired=fixture();expired.host.now=now+60000;
 assert.equal(verify(expired).status,'BLOCKED');
 const altered=fixture();
 const body={...altered.statement.body,builderId:'untrusted-builder'};
 altered.statement={body,signature:altered.statement.signature};
 assert.equal(verify(altered).status,'BLOCKED');
});

test('FTC-05 never upgrades signed runtime descriptor into live runtime or reproducible-build proof',()=>{
 const f=fixture(),result=verify(f);
 assert.equal(result.runtimeDescriptorSigned,true);
 assert.equal(result.runtimeVerified,false);
 assert.equal(result.reproducibleBuildVerified,false);
 const production={...f.runtimeDescriptor,environment:'production'};
 assert.equal(verify(f,{runtimeDescriptor:production}).status,'BLOCKED');
 console.log('FTC_BUILD_PROVENANCE_CONTRACT_CONFIRMED');
});

test('NRF signed selection is independent of competing recognized files',()=>{
 const f=fixture({selectedLock:'pnpm-lock.yaml',selectedConfig:'vite.config.ts',
  extra:[file('package-lock.json',Buffer.from('other lock')),file('Dockerfile',Buffer.from('other config'))]});
 assert.equal(verify(f).status,'CRF_BUILD_PROVENANCE_VERIFIED');
 const result=verify(f,{dependencyLock:Buffer.from('other lock')});
 assert.equal(result.status,'BLOCKED');
});
test('NRF explicitly supports Rust, Python and Conan material pairs without asserting a build',()=>{
 for(const [selectedLock,selectedConfig] of [
  ['Cargo.lock','Cargo.toml'],['uv.lock','pyproject.toml'],['poetry.lock','pyproject.toml'],
  ['conan.lock','conanfile.py'],['conan.lock','conanfile.txt'],['conan.lock','CMakeLists.txt'],
  ['package-lock.json','package.json']
 ]){
  const f=fixture({selectedLock,selectedConfig}),result=verify(f);
  assert.equal(result.status,'CRF_BUILD_PROVENANCE_VERIFIED',selectedLock+' '+selectedConfig);
  assert.equal(result.reproducibleBuildVerified,false);
  assert.equal(result.runtimeVerified,false);
  assert.equal(result.admission,'DENY');
 }
});
test('NRF denies cross-toolchain pair and arbitrary signed material paths',()=>{
 for(const [selectedLock,selectedConfig] of [
  ['Cargo.lock','Dockerfile'],['uv.lock','Cargo.toml'],['custom.lock','package.json'],
  ['package-lock.json','other.json'],['constructor','package.json']
 ]){
  const f=fixture({selectedLock,selectedConfig});
  assert.equal(verify(f).reason,'CRF_BUILD_MATERIAL_PAIR_UNSUPPORTED');
 }
});
test('NRF denies signed path substitution even when competing material bytes are present',()=>{
 const f=fixture({extra:[file('pnpm-lock.yaml',Buffer.from('different lock'))]});
 const body={...f.body,dependencyLockPath:'pnpm-lock.yaml'};
 const statement=signStatement('crf-build-provenance-v1',body,f.builder.privateKey);
 assert.equal(verify(f,{statement}).reason,'CRF_BUILD_MATERIAL_MISMATCH');
});


const slsaInput=f=>({sourceIdentityEvidence:f.sourceIdentityEvidence,sourceAcquisition:f.sourceAcquisition,
 dependencyLock:f.lock,buildConfig:f.config,buildArtifact:f.artifact,runtimeDescriptor:f.runtimeDescriptor,
 statement:f.statement,host:f.host});
const slsaProfile={builderId:'genesis-ci-1',builderVersion:'v1',
 builderUri:'https://example.invalid/genesis',buildType:'https://example.invalid/build/v1',artifactName:'build/artifact.bin'};
test('GENOME SLSA projection binds exact signed claim and artifact bytes without asserting a level',()=>{
 const f=fixture(),input=slsaInput(f),result=projectCrfSlsaProvenance(input,slsaProfile);
 assert.equal(result.status,'SLSA_STATEMENT_PROJECTION_ONLY');
 assert.equal(result.statement._type,'https://in-toto.io/Statement/v1');
 assert.equal(result.statement.predicateType,'https://slsa.dev/provenance/v1');
 assert.deepEqual(result.statement.subject,[{name:slsaProfile.artifactName,digest:{sha256:hash(f.artifact).slice(7)}}]);
 assert.equal(result.statement.predicate.buildDefinition.resolvedDependencies[0].digest.sha1,sourceSha);
 assert.equal(result.sourceStatementDigest,digest('crf-build-provenance-v1',f.statement));
 assert.equal(result.statementDigest,projectCrfSlsaProvenance(input,slsaProfile).statementDigest);
 assert.equal(result.signatureAttached,false);
 assert.equal(result.slsaLevelVerified,false);
 assert.equal(result.independentBuildVerified,false);
 assert.equal(result.admission,'DENY');
});
test('GENOME SLSA projection refuses bad claim, wrong builder and unsafe profile',()=>{
 const f=fixture(),input=slsaInput(f);
 assert.equal(projectCrfSlsaProvenance({...input,buildArtifact:Buffer.from('changed')},slsaProfile).reason,'SLSA_CRF_CLAIM_UNVERIFIED');
 for(const profile of [{...slsaProfile,builderId:'other'},{...slsaProfile,builderUri:'https://user:pass@example.invalid/x'},
  {...slsaProfile,artifactName:'../escape'},{...slsaProfile,buildType:'file:///tmp/x'}])
  assert.equal(projectCrfSlsaProvenance(input,profile).reason,'SLSA_PROFILE_UNVERIFIED');
 console.log('GENOME_SLSA_PROJECTION_CONFIRMED');
});
