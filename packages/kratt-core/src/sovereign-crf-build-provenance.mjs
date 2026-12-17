import { createHash } from 'node:crypto';
import { exact, digest, isDigest, isId, isSha, validWindow } from './sovereign-cia-trust.mjs';

const VERSION='sovereign-crf-build-provenance/v1';
const ID=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const SHA256=/^sha256:[a-f0-9]{64}$/;
const SHA1=/^[a-f0-9]{40}$/;
// Source artifact v1 stores per-file SHA-256 as raw hex; signed digests use sha256:.
const RAW_SHA256=/^[a-f0-9]{64}$/;
const BODY_FIELDS=[
  'version','keyId','issuedAt','expiresAt','tenant','componentId',
  'sourceIdentityDigest','manifestDigest','sourceArtifactDigest','provider',
  'repositoryId','repositoryPath','commitSHA','modulePath',
  'dependencyLockPath','dependencyLockDigest','buildConfigPath','buildConfigDigest',
  'buildArtifactDigest','buildArtifactSize','builderId','builderVersion',
  'workflowId','jobId','runtimeComponentId','runtimeArtifactDigest',
  'runtimeIdentityDigest'
];
const RUNTIME_FIELDS=['schema','componentId','artifactDigest','instanceId','environment','observedAt'];
/** Explicit root-relative material pairs for the selected provider module.
 * This authenticates bytes and a signed claim, not a build system or lock semantics.
 * New pairs require review rather than accepting arbitrary paths from a signer. */
const NODE_CONFIGS=Object.freeze(['Dockerfile','vite.config.ts','tsconfig.json','package.json']);
const MATERIAL_PAIRS=Object.freeze({
 'package-lock.json':NODE_CONFIGS,'pnpm-lock.yaml':NODE_CONFIGS,'yarn.lock':NODE_CONFIGS,
 'Cargo.lock':Object.freeze(['Cargo.toml']),
 'uv.lock':Object.freeze(['pyproject.toml']),
 'poetry.lock':Object.freeze(['pyproject.toml']),
 'conan.lock':Object.freeze(['conanfile.py','conanfile.txt','CMakeLists.txt'])
});


const blocked=reason=>Object.freeze({
  status:'BLOCKED',reason,admission:'DENY',buildProvenanceVerified:false,
  reproducibleBuildVerified:false,runtimeVerified:false,productionAdmission:'DENY'
});
const hash=(bytes)=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const gitBlobHash=(bytes)=>createHash('sha1').update('blob '+bytes.length+'\0','utf8').update(bytes).digest('hex');
const safePath=value=>typeof value==='string' && value.length<=512 &&
  !value.startsWith('/') && !value.includes('\\') &&
  value.split('/').every(part=>part && part!=='.' && part!=='..' && part!=='.git');

function asBytes(value,maxBytes) {
  if(!Buffer.isBuffer(value) && !(value instanceof Uint8Array)) return null;
  const bytes=Buffer.from(value);
  return bytes.length>0 && bytes.length<=maxBytes ? bytes : null;
}

function inspectAcquisition(acquisition) {
  if(acquisition?.status!=='PROVIDER_SOURCE_ACQUIRED' ||
     acquisition.providerAuthenticated!==true ||
     acquisition.sourceAcquisitionVerified!==true ||
     acquisition.buildProvenanceVerified!==false ||
     acquisition.runtimeVerified!==false ||
     acquisition.admission!=='DENY' ||
     !['github','gitlab'].includes(acquisition.provider) ||
     !/^[1-9][0-9]{0,19}$/.test(acquisition.repositoryId??'') ||
     !isSha(acquisition.commitSHA) ||
     !isDigest(acquisition.artifactDigest) ||
     !Array.isArray(acquisition.files) || acquisition.files.length<1 ||
     acquisition.files.length>512 || acquisition.fileCount!==acquisition.files.length) return null;

  const identity={
    tenant:acquisition.tenant,componentId:acquisition.componentId,
    provider:acquisition.provider,repositoryId:acquisition.repositoryId,
    repositoryPath:acquisition.repositoryPath,commitSHA:acquisition.commitSHA,
    modulePath:acquisition.modulePath
  };
  if(!isId(identity.tenant)||!isId(identity.componentId) ||
     typeof identity.repositoryPath!=='string' ||
     !safePath(identity.modulePath) && identity.modulePath!=='.') return null;

  const files=[],seen=new Set();
  let totalBytes=0;
  for(const file of acquisition.files) {
    if(!exact(file,['path','mode','blobSha','size','sha256','contentBase64']) ||
       !safePath(file.path) || !['100644','100755'].includes(file.mode) ||
       !SHA1.test(file.blobSha??'') || !Number.isSafeInteger(file.size) ||
       file.size<0 || file.size>16*1024*1024-totalBytes || !RAW_SHA256.test(file.sha256??'') ||
       typeof file.contentBase64!=='string' || file.contentBase64.length!==4*Math.ceil(file.size/3) ||
       seen.has(file.path)) return null;
    const bytes=Buffer.from(file.contentBase64,'base64');
    if(bytes.toString('base64')!==file.contentBase64 ||
       bytes.length!==file.size || gitBlobHash(bytes)!==file.blobSha ||
       hash(bytes)!=='sha256:'+file.sha256) return null;
    seen.add(file.path);
    totalBytes+=bytes.length;
    if(totalBytes>16*1024*1024) return null;
    files.push({
      path:file.path,mode:file.mode,blobSha:file.blobSha,
      size:file.size,sha256:file.sha256
    });
  }
  files.sort((a,b)=>a.path.localeCompare(b.path));
  if(acquisition.totalBytes!==totalBytes) return null;
  const artifactDigest=hash(Buffer.from(JSON.stringify({
    schema:'crf-source-artifact/v1',identity,files
  }),'utf8'));
  if(artifactDigest!==acquisition.artifactDigest) return null;
  return {identity,files,artifactDigest,totalBytes};
}

/**
 * Verifies a host-trusted GENESIS build statement against the exact provider
 * acquisition and raw lock/config/build bytes. It authenticates a build claim;
 * it does not claim an independent rebuild or live runtime observation.
 */
export function verifyCrfBuildProvenance({
  sourceIdentityEvidence,sourceAcquisition,dependencyLock,buildConfig,
  buildArtifact,runtimeDescriptor,statement,host
}={}) {
  try {
    const identity=sourceIdentityEvidence?.identity;
    const acquired=inspectAcquisition(sourceAcquisition);
    const lockBytes=asBytes(dependencyLock,4*1024*1024);
    const configBytes=asBytes(buildConfig,2*1024*1024);
    const artifactBytes=asBytes(buildArtifact,128*1024*1024);
    if(sourceIdentityEvidence?.status!=='SOURCE_IDENTITY_V2_SIGNED_ONLY' ||
       sourceIdentityEvidence.admission!=='DENY' ||
       sourceIdentityEvidence.sourceAuthenticated!==false ||
       sourceIdentityEvidence.sourceAcquisitionVerified!==false ||
       !identity || !acquired || !lockBytes || !configBytes || !artifactBytes)
      return blocked('CRF_BUILD_INPUT_UNVERIFIED');

    const identityKeys=['tenant','componentId','provider','repositoryId','repositoryPath','commitSHA','modulePath'];
    if(identityKeys.some(key=>identity[key]!==acquired.identity[key]) ||
       sourceIdentityEvidence.identityDigest!==digest('crf-repository-identity-v2',identity) ||
       sourceIdentityEvidence.manifestDigest===undefined)
      return blocked('CRF_BUILD_SOURCE_BINDING');

    if(!exact(statement,['body','signature']) ||
       !exact(statement.body,BODY_FIELDS)) return blocked('CRF_BUILD_STATEMENT_SHAPE');
    const body=statement.body;
    const lockPath=body.dependencyLockPath, configPath=body.buildConfigPath;
    if(typeof lockPath!=='string'||typeof configPath!=='string'||
       !Object.hasOwn(MATERIAL_PAIRS,lockPath)||!MATERIAL_PAIRS[lockPath].includes(configPath))
      return blocked('CRF_BUILD_MATERIAL_PAIR_UNSUPPORTED');
    const lockFile=acquired.files.find(file=>file.path===lockPath);
    const configFile=acquired.files.find(file=>file.path===configPath);
    const sourceFile=(path)=>sourceAcquisition.files.find(file=>file.path===path);
    const lockSource=lockFile && sourceFile(lockFile.path);
    const configSource=configFile && sourceFile(configFile.path);
    if(!lockFile || !configFile || !lockSource || !configSource ||
       hash(lockBytes)!=='sha256:'+lockFile.sha256 || hash(configBytes)!=='sha256:'+configFile.sha256 ||
       !lockBytes.equals(Buffer.from(lockSource.contentBase64,'base64')) ||
       !configBytes.equals(Buffer.from(configSource.contentBase64,'base64')))
      return blocked('CRF_BUILD_MATERIAL_MISMATCH');

    const runtime=runtimeDescriptor;
    if(!exact(runtime,RUNTIME_FIELDS) ||
       runtime.schema!=='crf-runtime-identity/v1' ||
       runtime.componentId!==identity.componentId ||
       runtime.environment!=='sandbox' ||
       !isId(runtime.instanceId) ||
       !Number.isSafeInteger(runtime.observedAt) ||
       runtime.artifactDigest!==hash(artifactBytes))
      return blocked('CRF_BUILD_RUNTIME_DESCRIPTOR');

    const now=host?.now;
    if(body.version!==VERSION || body.tenant!==identity.tenant ||
       body.componentId!==identity.componentId ||
       body.sourceIdentityDigest!==sourceIdentityEvidence.identityDigest ||
       body.manifestDigest!==sourceIdentityEvidence.manifestDigest ||
       body.sourceArtifactDigest!==acquired.artifactDigest ||
       body.provider!==identity.provider ||
       body.repositoryId!==identity.repositoryId ||
       body.repositoryPath!==identity.repositoryPath ||
       body.commitSHA!==identity.commitSHA ||
       body.modulePath!==identity.modulePath ||
       body.dependencyLockPath!==lockFile.path ||
       body.dependencyLockDigest!==hash(lockBytes) ||
       body.buildConfigPath!==configFile.path ||
       body.buildConfigDigest!==hash(configBytes) ||
       body.buildArtifactDigest!==hash(artifactBytes) ||
       body.buildArtifactSize!==artifactBytes.length ||
       !isId(body.builderId)||!isId(body.builderVersion)||
       !isId(body.workflowId)||!isId(body.jobId) ||
       body.runtimeComponentId!==runtime.componentId ||
       body.runtimeArtifactDigest!==runtime.artifactDigest ||
       body.runtimeIdentityDigest!==digest('crf-runtime-identity-v1',runtime) ||
       !SHA256.test(body.sourceArtifactDigest) ||
       !SHA256.test(body.dependencyLockDigest) ||
       !SHA256.test(body.buildConfigDigest) ||
       !SHA256.test(body.buildArtifactDigest) ||
       !SHA256.test(body.runtimeArtifactDigest) ||
       !SHA256.test(body.runtimeIdentityDigest) ||
       !validWindow(body,now) ||
       !isId(host?.tenant) || host.tenant!==identity.tenant ||
       !isSha(host?.builderSourceSha) ||
       typeof host?.trust?.verify!=='function')
      return blocked('CRF_BUILD_STATEMENT_BINDING');

    const trusted=host.trust.verify('crf-build-provenance-v1',statement,{
      component:'genesis',tenant:identity.tenant,sourceSha:host.builderSourceSha,now
    });
    if(trusted!==true) return blocked('CRF_BUILD_SIGNATURE_INVALID');

    return Object.freeze({
      status:'CRF_BUILD_PROVENANCE_VERIFIED',
      admission:'DENY',
      sourceAcquisitionVerified:true,
      buildProvenanceVerified:true,
      reproducibleBuildVerified:false,
      runtimeDescriptorSigned:true,
      runtimeVerified:false,
      productionAdmission:'DENY',
      sourceIdentityDigest:sourceIdentityEvidence.identityDigest,
      sourceArtifactDigest:acquired.artifactDigest,
      dependencyLockDigest:body.dependencyLockDigest,
      buildConfigDigest:body.buildConfigDigest,
      buildArtifactDigest:body.buildArtifactDigest,
      runtimeIdentityDigest:body.runtimeIdentityDigest,
      builderId:body.builderId,
      workflowId:body.workflowId,
      jobId:body.jobId
    });
  } catch {
    return blocked('CRF_BUILD_PROVENANCE_UNAVAILABLE');
  }
}

export const CRF_BUILD_PROVENANCE_V1=VERSION;
export const CRF_BUILD_PROVENANCE_FIELDS=Object.freeze([...BODY_FIELDS]);


/**
 * Deterministic interoperability projection of the existing verified CRF claim
 * into in-toto Statement v1 / SLSA provenance v1 fields. The original signed
 * CRF claim must remain attached. This output is NOT a signed SLSA attestation,
 * does not establish a SLSA level, and does not establish a reproducible build.
 * Trusted host selects the builder/build-type mapping and output label.
 */
export function projectCrfSlsaProvenance(input,profile){
 const deny=reason=>Object.freeze({status:'BLOCKED',reason,admission:'DENY',slsaLevelVerified:false});
 try{
  const verified=verifyCrfBuildProvenance(input);
  if(verified.status!=='CRF_BUILD_PROVENANCE_VERIFIED')return deny('SLSA_CRF_CLAIM_UNVERIFIED');
  const body=input.statement.body;
  const uri=value=>{
   if(typeof value!=='string'||value.length>512)return false;
   try{const u=new URL(value);return u.protocol==='https:'&&u.href===value&&!u.username&&!u.password&&!u.search&&!u.hash;}catch{return false;}
  };
  if(!exact(profile,['builderId','builderVersion','builderUri','buildType','artifactName'])||
   profile.builderId!==body.builderId||profile.builderVersion!==body.builderVersion||
   !uri(profile.builderUri)||!uri(profile.buildType)||!safePath(profile.artifactName))
   return deny('SLSA_PROFILE_UNVERIFIED');
  const repo='git+https://'+body.repositoryPath;
  const material=(path,d)=>({name:path,digest:{sha256:d.slice(7)}});
  const statement={
   _type:'https://in-toto.io/Statement/v1',
   subject:[material(profile.artifactName,body.buildArtifactDigest)],
   predicateType:'https://slsa.dev/provenance/v1',
   predicate:{
    buildDefinition:{
     buildType:profile.buildType,
     externalParameters:{repository:repo,repositoryId:body.repositoryId,commit:body.commitSHA,modulePath:body.modulePath,
      dependencyLockPath:body.dependencyLockPath,buildConfigPath:body.buildConfigPath},
     internalParameters:{},
     resolvedDependencies:[
      {uri:repo,digest:{sha1:body.commitSHA}},
      material('crf-source-artifact',body.sourceArtifactDigest),
      material(body.dependencyLockPath,body.dependencyLockDigest),
      material(body.buildConfigPath,body.buildConfigDigest)
     ]
    },
    runDetails:{builder:{id:profile.builderUri,version:{crfBuilder:body.builderVersion}},
     metadata:{invocationId:body.workflowId+'/'+body.jobId}}
   }
  };
  return Object.freeze({status:'SLSA_STATEMENT_PROJECTION_ONLY',statement,
   statementDigest:digest('crf-slsa-projection',statement),
   sourceStatementDigest:digest('crf-build-provenance-v1',input.statement),
   signatureAttached:false,slsaLevelVerified:false,independentBuildVerified:false,admission:'DENY'});
 }catch{return deny('SLSA_PROJECTION_UNAVAILABLE');}
}
