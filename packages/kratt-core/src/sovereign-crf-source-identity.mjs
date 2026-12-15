import { exact, digest, isId, isSha, validWindow, CIA_VERSION } from './sovereign-cia-trust.mjs';
import { validateFederationManifest, verifyFederationRelease } from './sovereign-crf.mjs';

const VERSION='sovereign-crf-source-identity/v2';
const ID=/^[1-9][0-9]{0,19}$/;
const pathSafe=value=>typeof value==='string' && value.length<=256 &&
  (value==='.' || (value!=='/' && !value.endsWith('/') &&
  /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(value))) &&
  !value.split('/').some(part=>part==='..' || (part==='.' && value!=='.'));

const fields=[
  'version','keyId','issuedAt','expiresAt','tenant','componentId','provider',
  'repositoryId','repositoryPath','commitSHA','modulePath','manifestDigest'
];

function pathMatchesProvider(provider,path) {
  if(typeof path!=='string'||path.length>256||path.includes('\\')||path.endsWith('/')) return false;
  const parts=path.split('/');
  if(parts.some(part=>!part || part==='.' || part==='..')) return false;
  if(provider==='github') return parts.length===3 && parts[0]==='github.com';
  if(provider==='gitlab') return parts.length>=3 && parts[0]==='gitlab.com';
  return false;
}

const blocked=reason=>Object.freeze({
  status:'BLOCKED',reason,admission:'DENY',sourceAuthenticated:false,
  sourceAcquisitionVerified:false,runtimeVerified:false
});

/**
 * V2 binds the provider-native immutable repository identifier to a selected
 * V1 manifest pin. It does not change the signed V1 manifest contract and
 * does not claim a provider fetch or runtime/deployment attestation.
 */
export function verifyCrfRepositoryIdentityV2(manifest,approval,statement,host,{componentId}={}) {
  try {
    if(!validateFederationManifest(manifest) || !isId(componentId) ||
       !exact(statement,['body','signature']) || !exact(statement.body,fields))
      return blocked('CRF_SOURCE_IDENTITY_SHAPE');

    const release=verifyFederationRelease(manifest,approval,host);
    if(release.status==='BLOCKED') return blocked('CRF_SOURCE_RELEASE_NOT_APPROVED');

    const body=statement.body;
    const component=manifest.components.find(item=>item.id===componentId);
    const pin=component?.selected;
    const provider=body.provider;
    if(!pin || body.version!==VERSION || body.tenant!==manifest.tenant ||
       body.componentId!==componentId ||
       !['github','gitlab'].includes(provider) ||
       typeof body.repositoryId!=='string' || !ID.test(body.repositoryId) ||
       !pathMatchesProvider(provider,body.repositoryPath) ||
       body.repositoryPath!==pin.repository ||
       body.commitSHA!==pin.sha || !isSha(body.commitSHA) ||
       body.modulePath!==pin.modulePath || !pathSafe(body.modulePath) ||
       body.manifestDigest!==release.manifestDigest ||
       !validWindow(body,host?.now))
      return blocked('CRF_SOURCE_IDENTITY_PIN_MISMATCH');

    const authenticated=host.trust.verify('crf-repository-identity-v2',statement,{
      component:'ARHIDEKT',tenant:manifest.tenant,sourceSha:host.rootSourceSha,now:host.now
    });
    if(authenticated!==true) return blocked('CRF_SOURCE_IDENTITY_SIGNATURE_INVALID');

    const identity={
      tenant:body.tenant,componentId:body.componentId,provider:body.provider,
      repositoryId:body.repositoryId,repositoryPath:body.repositoryPath,
      commitSHA:body.commitSHA,modulePath:body.modulePath
    };
    return Object.freeze({
      status:'SOURCE_IDENTITY_V2_SIGNED_ONLY',
      admission:'DENY',
      sourceAuthenticated:false,
      sourceAcquisitionVerified:false,
      runtimeVerified:false,
      identity:Object.freeze(identity),
      identityDigest:digest('crf-repository-identity-v2',identity),
      manifestDigest:release.manifestDigest
    });
  } catch {
    return blocked('CRF_SOURCE_IDENTITY_UNAVAILABLE');
  }
}

/**
 * Repository identity equality includes the provider's immutable ID. The same
 * SHA or URL on a different provider project is intentionally not equivalent.
 */
export function sameCrfRepositoryIdentityV2(left,right) {
  try {
    const a=left?.identity ?? left?.body ?? left;
    const b=right?.identity ?? right?.body ?? right;
    const keys=['tenant','componentId','provider','repositoryId','repositoryPath','commitSHA','modulePath'];
    if(!a || !b || keys.some(key=>typeof a[key]!=='string'||typeof b[key]!=='string')) return false;
    return keys.every(key=>a[key]===b[key]);
  } catch {
    return false;
  }
}

export const CRF_SOURCE_IDENTITY_V2=VERSION;
export const CRF_SOURCE_IDENTITY_V2_FIELDS=Object.freeze([...fields]);
export const CRF_SOURCE_IDENTITY_CIA_VERSION=CIA_VERSION;
