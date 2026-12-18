import { exact, digest, isId, isSha, validWindow } from './sovereign-cia-trust.mjs';
import { verifyCrfRepositoryIdentityV2 } from './sovereign-crf-source-identity.mjs';
import { acquireCrfRepositorySourceV2 } from './sovereign-crf-source-acquisition.mjs';
import { reconcileEngineeringEvidence } from './sovereign-engineering-reconciliation.mjs';

export const CAPTURE_KIND='engineering-evidence-capture-v1';
const blocked=reason=>Object.freeze({status:'BLOCKED',reason,admission:'DENY',productionAdmission:'DENY',runtimeVerified:false,ciExecutionVerified:false});
const captureFields=['version','keyId','tenant','issuedAt','expiresAt','requestId','manifestDigest','recordsDigest'];
const repoKey=p=>p.provider+':'+p.repositoryId;

/** Compose existing CIA/CRF acquisition and reconciliation. Host owns pins,
 * expected request ID, trust snapshot, clock, credential provider and fetch.
 * A signed observation is not proof that the CI job actually executed.
 * Request ID is an externally managed freshness binding, not durable replay protection.
 */
export async function reconcileTrustedEngineeringEvidence({releaseManifest,approval,identities,capture,records,host}={}){
 try{
  if(!isId(host?.tenant)||!isId(host.requestId)||!isSha(host.evidenceSourceSha)||
   typeof host.trust?.verify!=='function'||typeof host.credentialProvider!=='function'||
   !Array.isArray(identities)||identities.length<1||identities.length>16||
   !exact(capture,['body','signature'])||!exact(capture.body,captureFields))return blocked('TRUSTED_CAPTURE_SHAPE');
  // Snapshot the untrusted inputs before any asynchronous boundary.
  const data=structuredClone({releaseManifest,approval,identities,capture,records});
  const manifest=data.releaseManifest, c=data.capture.body, input=data.records;
  if(c.version!==CAPTURE_KIND||c.tenant!==host.tenant||c.tenant!==manifest?.tenant||
   c.requestId!==host.requestId||!validWindow(c,host.now)||
   c.manifestDigest!==digest('crf-release',manifest)||
   c.recordsDigest!==digest('engineering-evidence-records-v1',input)||
   digest('engineering-evidence-policy-v1',{expected:input.expected,required:input.required,phases:input.phases,edges:input.edges,candidate:input.candidate})!==host.policyDigest||
   host.trust.verify(CAPTURE_KIND,data.capture,{component:'toepaera',tenant:host.tenant,sourceSha:host.evidenceSourceSha,now:host.now})!==true)
    return blocked('TRUSTED_CAPTURE_BINDING');
  const structural=reconcileEngineeringEvidence(input);
  if(structural.status!=='RECORDS_MATCH')return blocked('TRUSTED_CAPTURE_RECORDS_BLOCKED');
  if(input.expected.length!==data.identities.length)return blocked('TRUSTED_SOURCE_SET_MISMATCH');
  const byRepo=new Map(input.expected.map(pin=>[repoKey(pin),pin]));
  const selected=[],seen=new Set();
  for(const statement of data.identities){
   const componentId=statement?.body?.componentId;
   const verified=verifyCrfRepositoryIdentityV2(manifest,data.approval,statement,host,{componentId});
   if(verified.status!=='SOURCE_IDENTITY_V2_SIGNED_ONLY')return blocked('TRUSTED_SOURCE_IDENTITY_REJECTED');
   const i=verified.identity,k=repoKey(i),pin=byRepo.get(k);
   const providerHost=i.provider==='github'?'github.com':'gitlab.com';
   if(seen.has(k)||!pin||i.repositoryPath!==providerHost+'/'+pin.repositoryPath||
    i.commitSHA!==pin.sourceCommit)return blocked('TRUSTED_SOURCE_SET_MISMATCH');
   seen.add(k);selected.push(verified);
  }
  const sources=[];
  for(const verifiedIdentity of selected){
   const acquired=await acquireCrfRepositorySourceV2({verifiedIdentity,
    credentialProvider:host.credentialProvider,fetchImpl:host.fetchImpl});
   if(acquired.status!=='PROVIDER_SOURCE_ACQUIRED'||acquired.providerAuthenticated!==true||
    acquired.sourceAcquisitionVerified!==true)return blocked('TRUSTED_PROVIDER_ACQUISITION_BLOCKED');
   sources.push(Object.freeze({componentId:acquired.componentId,provider:acquired.provider,
    repositoryId:acquired.repositoryId,commitSHA:acquired.commitSHA,modulePath:acquired.modulePath,artifactDigest:acquired.artifactDigest}));
  }
  return Object.freeze({status:'SIGNED_CAPTURE_AND_SOURCE_ACQUISITION',signedCaptureVerified:true,
   sourceAcquisitionVerified:true,sources:Object.freeze(sources),refHeadVerified:false,
   ciExecutionVerified:false,runtimeVerified:false,admission:'DENY',productionAdmission:'DENY'});
 }catch{return blocked('TRUSTED_RECONCILIATION_UNAVAILABLE');}
}
