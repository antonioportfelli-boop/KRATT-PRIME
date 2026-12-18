import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { resolve, join, relative, sep } from 'node:path';
import { devNull } from 'node:os';
import { exact, isSha, digest } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { verifyCrfRepositoryIdentityV2 } from '../../../kratt-core/src/sovereign-crf-source-identity.mjs';
import { acquireCrfRepositorySourceV2 } from '../../../kratt-core/src/sovereign-crf-source-acquisition.mjs';
import { verifyCrfBuildProvenance } from '../../../kratt-core/src/sovereign-crf-build-provenance.mjs';

const fail=()=>Object.freeze({status:'BLOCKED',admission:'DENY',runtimeVerified:false});
const requireValue=v=>{if(!v)throw Error('CRF_CHECKOUT');};
const safePath=p=>typeof p==='string'&&p.length<=256&&/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(p)&&!p.split('/').some(s=>['.','..','.git'].includes(s.toLowerCase()));
const repoPattern=/^(github\.com|gitlab\.com)\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/;

/** A read-only local snapshot check, NOT remote authentication or running-code
 * attestation. Trusted host supplies the checkout and previously approved pin;
 * use only isolated immutable checkouts, not attacker-writable directories.
 * No source execution, network fetch, Git hooks or automatic approval.
 */
export function inspectCrfCheckout(checkout,pin){
 return inspectSnapshot(checkout,pin,null);
}

function inspectSnapshot(checkout,pin,acquired,sourceMaterial){
 try{
  requireValue(exact(pin,['repository','sha','modulePath'])&&typeof pin.repository==='string'&&
    pin.repository.length<=256&&repoPattern.test(pin.repository)&&!pin.repository.split('/').some(x=>x==='.'||x==='..')&&
    isSha(pin.sha)&&(pin.modulePath==='.'||safePath(pin.modulePath)));
  const root=realpathSync(checkout);
  const gitDir=join(root,'.git');
  requireValue(root===resolve(checkout)&&lstatSync(gitDir).isDirectory());
  // Reject git metadata that can redirect object lookup or import external
  // configuration; all object bytes must be self-contained in this checkout.
  for(const metadata of ['commondir','objects/info/alternates','objects/info/http-alternates','shallow'])
    requireValue(!existsSync(join(gitDir,metadata)));
  const localConfig=readFileSync(join(gitDir,'config'),'utf8');
  requireValue(!/^\s*\[\s*include(?:If)?\b/im.test(localConfig));
  requireValue(!/^\s*(?:fsmonitor|hookspath|sshcommand|pager|attributesfile|excludesfile)\s*=/im.test(localConfig));
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('GIT_')));
  Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:devNull,GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1'});
  const git=(...args)=>execFileSync('git',['-C',root,...args],{env,encoding:'utf8',timeout:5000,maxBuffer:2*1024*1024,stdio:['ignore','pipe','pipe']});
  requireValue(realpathSync(git('rev-parse','--show-toplevel').trim())===root&&git('rev-parse','HEAD').trim()===pin.sha);
  const origin=git('config','--local','--get-all','remote.origin.url').trim();
  requireValue([ 'https://'+pin.repository,'https://'+pin.repository+'.git' ].includes(origin));
  const treeHash=git('rev-parse',pin.sha+'^{tree}').trim();
  const materials=new Map();
  if(sourceMaterial){
   requireValue(sourceMaterial.treeHash===treeHash && safePath(sourceMaterial.moduleRelativePath) &&
    safePath(sourceMaterial.lockPath) && sourceMaterial.moduleRelativePath!==sourceMaterial.lockPath &&
    (pin.modulePath==='.'||sourceMaterial.moduleRelativePath.startsWith(pin.modulePath+'/')));
   git('fsck','--full','--strict','--no-reflogs','--no-dangling');
  }
  const tree=git('ls-tree','-r','-z','--full-tree',pin.sha).split('\0').filter(Boolean);
  requireValue(tree.length>0&&tree.length<=10000);
  const expected=new Map();
  for(const line of tree){
   const tab=line.indexOf('\t'), meta=line.slice(0,tab).split(' '), path=line.slice(tab+1);
   requireValue(tab>0&&meta.length===3&&['100644','100755'].includes(meta[0])&&meta[1]==='blob'&&isSha(meta[2])&&safePath(path)&&!expected.has(path));
   expected.set(path,{mode:meta[0],sha:meta[2]});
  }
  const providerFiles=acquired ? new Map(acquired.files.map(file=>[file.path,file])) : null;
  if(providerFiles)requireValue(providerFiles.size===acquired.fileCount&&providerFiles.size===acquired.files.length);
  let matchedFiles=0,matchedBytes=0;
  let bytes=0,entries=0;
  const seen=new Set();
  function walk(dir){
   for(const name of readdirSync(dir)){
    const full=join(dir,name), path=relative(root,full).split(sep).join('/');
    if(path==='.git')continue;
    requireValue(++entries<=20000&&safePath(path));
    const s=lstatSync(full);
    if(s.isDirectory()){requireValue([...expected.keys()].some(k=>k.startsWith(path+'/')));walk(full);continue;}
    const e=expected.get(path);
    requireValue(s.isFile()&&s.nlink===1&&e&&!seen.has(path)&&s.size<=16*1024*1024&&(bytes+=s.size)<=64*1024*1024);
    const content=readFileSync(full);
    requireValue(content.length===s.size&&createHash('sha1').update('blob '+content.length+'\0').update(content).digest('hex')===e.sha);
    requireValue(process.platform==='win32'?e.mode==='100644':Boolean(s.mode&0o111)===(e.mode==='100755'));
    if(providerFiles&&(pin.modulePath==='.'||path.startsWith(pin.modulePath+'/'))){
     const moduleRelative=pin.modulePath==='.'?path:path.slice(pin.modulePath.length+1);
     const remote=providerFiles.get(moduleRelative);
     requireValue(remote&&remote.mode===e.mode&&remote.blobSha===e.sha&&remote.size===content.length&&
       remote.sha256===createHash('sha256').update(content).digest('hex')&&
       remote.contentBase64===content.toString('base64'));
     matchedFiles++;matchedBytes+=content.length;
    }
    if(sourceMaterial&&(path===sourceMaterial.moduleRelativePath||path===sourceMaterial.lockPath)){
     requireValue(!content.subarray(0,128).toString('utf8').startsWith('version https://git-lfs.github.com/spec/'));
     materials.set(path,'sha256:'+createHash('sha256').update(content).digest('hex'));
    }
    seen.add(path);
   }
  }
  walk(root);
  requireValue(seen.size===expected.size&&(pin.modulePath==='.'||[...seen].some(p=>p.startsWith(pin.modulePath+'/'))));
  requireValue(git('rev-parse','HEAD').trim()===pin.sha);
  if(sourceMaterial)requireValue(materials.size===2 &&
   materials.get(sourceMaterial.moduleRelativePath)===sourceMaterial.moduleSourceDigest &&
   materials.get(sourceMaterial.lockPath)===sourceMaterial.lockDigest);
  if(providerFiles)requireValue(matchedFiles===providerFiles.size&&matchedBytes===acquired.totalBytes);
  return Object.freeze({status:'LOCAL_CHECKOUT_MATCH',sourceSha:pin.sha,repository:pin.repository,
   modulePath:pin.modulePath,fileCount:seen.size,snapshotDigest:digest('crf-checkout',{...pin,tree:treeHash}),
   remoteAuthenticated:false,runtimeVerified:false,admission:'DENY',
   ...(providerFiles?{providerModuleMatched:true,matchedFiles,matchedBytes}: {}),
   ...(sourceMaterial?{moduleDigest:materials.get(sourceMaterial.moduleRelativePath),
     lockDigest:materials.get(sourceMaterial.lockPath),treeHash}:{})});
 }catch{return fail();}
}

/**
 * Trusted-host composition, not a network request handler. The host owns the
 * checkout, trust snapshots, read-only credential provider and transport.
 * No caller-supplied acquisition verdict is accepted. Revalidate signed source
 * authority after the asynchronous provider request, then compare every module
 * file against the actual Git checkout. Only isolated immutable checkouts are
 * supported; this is not a lease over mutable files or a build attestation.
 */
export function acquireAndInspectCrfCheckout(input){
 return inspectNativeSource(input,false);
}

/** Verify the signed build claim using the same acquisition and checkout, never
 * a client-supplied intermediate verdict. No independent rebuild is inferred. */
export function verifyNativeCrfBuild(input){
 return inspectNativeSource(input,true);
}

// This opt-in path adds strict source-material checks without changing legacy receipts.
export function verifyCrfSourceMaterial(input, material){
 return inspectNativeSource(input,false,Object.freeze({...material}));
}

async function inspectNativeSource({
 checkout,manifest,approval,identityStatement,componentId,hostSnapshot,
 credentialProvider,fetchImpl,buildEvidence
}={},requireBuild=false,sourceMaterial=null){
 const blocked=reason=>Object.freeze({status:'BLOCKED',reason,sourceCheckoutMatched:false,
  buildVerified:false,buildProvenanceVerified:false,reproducibleBuildVerified:false,runtimeVerified:false,admission:'DENY',productionAdmission:'DENY'});
 try{
  if(typeof hostSnapshot!=='function'||typeof credentialProvider!=='function')return blocked('NFC_HOST_REQUIRED');
  // Copy the signed request before any await; all authority remains host-owned.
  const m=structuredClone(manifest),a=structuredClone(approval),s=structuredClone(identityStatement);
  let build=null;
  if(requireBuild){
   if(!exact(buildEvidence,['dependencyLock','buildConfig','buildArtifact','runtimeDescriptor','statement']))
    return blocked('NFC_BUILD_INPUT_REQUIRED');
   const copyBytes=(value,max)=>{
    if(!(value instanceof Uint8Array)||value.byteLength<1||value.byteLength>max)
     throw Error('NFC_BUILD_BYTES');
    return Buffer.from(value);
   };
   build={
    dependencyLock:copyBytes(buildEvidence.dependencyLock,4*1024*1024),
    buildConfig:copyBytes(buildEvidence.buildConfig,2*1024*1024),
    buildArtifact:copyBytes(buildEvidence.buildArtifact,128*1024*1024),
    runtimeDescriptor:structuredClone(buildEvidence.runtimeDescriptor),
    statement:structuredClone(buildEvidence.statement)
   };
  }
  const before=hostSnapshot();
  const initialRevision=before?.trust?.revision,initialFloor=before?.minimumRevision,initialNow=before?.now;
  const initial=verifyCrfRepositoryIdentityV2(m,a,s,before,{componentId});
  if(initial.status!=='SOURCE_IDENTITY_V2_SIGNED_ONLY')return blocked('NFC_SOURCE_AUTHORITY');
  if(sourceMaterial && (initial.identity.provider!==sourceMaterial.provider ||
     initial.identity.repositoryId!==sourceMaterial.repositoryId ||
     initial.identity.repositoryPath!=='github.com/'+sourceMaterial.repositoryCanonicalName ||
     initial.identity.commitSHA!==sourceMaterial.commitSha))return blocked('NFC_MATERIAL_IDENTITY');
  const acquired=await acquireCrfRepositorySourceV2({verifiedIdentity:initial,credentialProvider,fetchImpl,githubSourcePin:sourceMaterial??undefined});
  if(acquired.status!=='PROVIDER_SOURCE_ACQUIRED'||acquired.providerAuthenticated!==true)
   return blocked('NFC_SOURCE_ACQUISITION');
  const after=hostSnapshot();
  const current=verifyCrfRepositoryIdentityV2(m,a,s,after,{componentId});
  if(current.status!=='SOURCE_IDENTITY_V2_SIGNED_ONLY'||current.identityDigest!==initial.identityDigest||
     current.manifestDigest!==initial.manifestDigest||!Number.isSafeInteger(initialRevision)||
     !Number.isSafeInteger(after?.trust?.revision)||after.trust.revision<initialRevision||
     after.minimumRevision<initialFloor||after.now<initialNow)
   return blocked('NFC_SOURCE_AUTHORITY_CHANGED');
  const identity=current.identity;
  if(Object.keys(identity).some(key=>acquired[key]!==identity[key]))return blocked('NFC_SOURCE_BINDING');
  const pin={repository:identity.repositoryPath,sha:identity.commitSHA,modulePath:identity.modulePath};
  const local=inspectSnapshot(checkout,pin,acquired,sourceMaterial);
  if(local.status!=='LOCAL_CHECKOUT_MATCH'||local.providerModuleMatched!==true)
   return blocked('NFC_CHECKOUT_MISMATCH');
  const provenance=requireBuild?verifyCrfBuildProvenance({...build,sourceIdentityEvidence:current,
   sourceAcquisition:acquired,host:after}):null;
  if(requireBuild&&provenance?.status!=='CRF_BUILD_PROVENANCE_VERIFIED')return blocked('NFC_BUILD_PROVENANCE_DENIED');
  return Object.freeze({status:requireBuild?'NFC_NATIVE_BUILD_PROVENANCE_MATCH':'NFC_SOURCE_CHECKOUT_MATCH',sourceCheckoutMatched:true,
   sourceIdentityDigest:current.identityDigest,manifestDigest:current.manifestDigest,
   sourceArtifactDigest:acquired.artifactDigest,snapshotDigest:local.snapshotDigest,
   provider:identity.provider,repositoryId:identity.repositoryId,repositoryPath:identity.repositoryPath,
   commitSHA:identity.commitSHA,modulePath:identity.modulePath,tenant:identity.tenant,componentId,
   ...(sourceMaterial?{treeHash:local.treeHash,moduleDigest:local.moduleDigest,lockDigest:local.lockDigest,
      verifiedAt:after.now,expiry:Math.min(s.body.expiresAt,a.body.expiresAt),issuerKeyId:s.body.keyId}:{}),
   matchedFiles:local.matchedFiles,matchedBytes:local.matchedBytes,trustRevision:after.trust.revision,
   buildVerified:false,buildProvenanceVerified:requireBuild,reproducibleBuildVerified:false,
   ...(provenance?{buildArtifactDigest:provenance.buildArtifactDigest,runtimeIdentityDigest:provenance.runtimeIdentityDigest,
     builderId:provenance.builderId,workflowId:provenance.workflowId,jobId:provenance.jobId}:{}),
   runtimeVerified:false,admission:'DENY',productionAdmission:'DENY'});
 }catch{return blocked('NFC_CHECKOUT_UNAVAILABLE');}
}
