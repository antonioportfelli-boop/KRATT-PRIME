// NEXUS sandbox view over CRF identity. Only the host supplies policy and trust.
import { sameCrfRepositoryIdentityV2 } from './sovereign-crf-source-identity.mjs';
import { digest, exact, isSha, isId, isDigest, validWindow } from './sovereign-cia-trust.mjs';

export const SOURCE_KIND='w03-repository-authority';
export const SOURCE_SCOPE='w03.sandbox.observe';
export const SOURCE_VERSION='RepositoryAuthorityRecord/v1';
export const SOURCE_STATES=Object.freeze(['DISCOVERED','OBSERVED','SOURCE_PINNED','APPROVED','REVOKED','CONFLICTED']);
const fields=['schemaVersion','provider','providerInstance','immutableRepositoryId','repositoryPath',
 'approvedRef','commitSha','treeSha','tenantId','authorityScope','approvalEvidenceId','observedAt','expiresAt','status'];
const materials=['componentId','provider','providerInstance','immutableRepositoryId','repositoryPath',
 'approvedRef','commitSha','treeSha','lockDigest','configDigest','toolchain','artifactDigest','workloadId','leafFingerprint','isFork'];
const identity=(s,componentId,tenant)=>({tenant,componentId,provider:s.provider,repositoryId:s.immutableRepositoryId,
 repositoryPath:s.providerInstance+'/'+s.repositoryPath,commitSHA:s.commitSha,modulePath:'.'});
const deny=reason=>Object.freeze({status:'BLOCKED',reason,admission:'DENY'});
const goodPath=s=>typeof s==='string'&&s.length<=256&&s.split('/').length>=2&&
 s.split('/').every(k=>/^[a-zA-Z0-9._-]+$/.test(k)&&k!=='.'&&k!=='..');

export function verifyAuthority(statement,actual,host){
 try{
  const {tenant,now,trust,rootSourceSha,pin,revoked,approvalEvidenceId}=host;
  const b=statement.body,r=b.record;
  if(!exact(b,['keyId','issuedAt','expiresAt','record','runtimeDigest'])||!exact(r,fields)||
   r.schemaVersion!==SOURCE_VERSION||!SOURCE_STATES.includes(r.status))return deny('SCHEMA');
  if(!isId(tenant)||r.tenantId!==tenant||r.authorityScope!==SOURCE_SCOPE||
    r.status!=='APPROVED'||!isId(r.approvalEvidenceId)||r.approvalEvidenceId!==approvalEvidenceId||
    !Array.isArray(revoked)||revoked.includes(r.approvalEvidenceId))return deny('SCOPE_OR_REVOCATION');
  if(r.observedAt!==b.issuedAt||r.expiresAt!==b.expiresAt||!validWindow(b,now))return deny('STALE');
  if(!exact(actual,materials)||!exact(pin,materials)||!isId(pin.componentId)||
    !['github','gitlab'].includes(r.provider)||r.providerInstance!==r.provider+'.com'||
    !goodPath(r.repositoryPath)||!goodPath(r.approvedRef)||!r.approvedRef.startsWith('refs/heads/')||
    typeof r.immutableRepositoryId!=='string'||!/^[1-9][0-9]{0,19}$/.test(r.immutableRepositoryId)||
    !isSha(r.treeSha)||!isSha(r.commitSha)||typeof actual.isFork!=='boolean'||
    !sameCrfRepositoryIdentityV2(identity(r,pin.componentId,tenant),identity(pin,pin.componentId,tenant))||
    r.treeSha!==pin.treeSha||r.approvedRef!==pin.approvedRef)return deny('SOURCE_REPLACED');
  if(!materials.every(k=>pin[k]===actual[k])||
    ![pin.lockDigest,pin.configDigest,pin.artifactDigest].every(isDigest)||
    pin.workloadId!=='spiffe://sandbox.3xtrinity.test/tenant/'+tenant+'/role/'+pin.componentId||
    !/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(pin.leafFingerprint)||
    typeof pin.toolchain!=='string'||!pin.toolchain.length||pin.toolchain.length>256||
    digest('w03-runtime',actual)!==b.runtimeDigest)return deny('RUNTIME_MISMATCH');
  if(!isSha(rootSourceSha)||trust.verify(SOURCE_KIND,statement,{tenant,component:'ARHIDEKT',sourceSha:rootSourceSha,now})!==true)
    return deny('UNTRUSTED');
  return Object.freeze({status:'SOURCE_PINNED',approvalEvidenceId,scope:SOURCE_SCOPE,
    sourceIdentity:r.providerInstance+':'+r.immutableRepositoryId,admission:'DENY',runtimeDigest:b.runtimeDigest});
 }catch{return deny('INVALID');}
}

// A rename is observable. It requires a new signed approval and host pin.
export function compareRepository(previous,current){
 if(!previous||!current||!['provider','providerInstance','immutableRepositoryId'].every(k=>
   typeof previous[k]==='string'&&previous[k]===current[k]))return 'CONFLICTED';
 return previous.repositoryPath===current.repositoryPath?'OBSERVED':'RENAME_REQUIRES_APPROVAL';
}
