import { createPublicKey, createHash, sign, verify } from 'node:crypto';
import { canonicalizeEvidencePayload } from './evidence-integrity.mjs';
import { REQUIRED } from './sovereign-release-preflight.mjs';

export const CIA_VERSION = 'sovereign-cia/v1';
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const ROLE = new Set([...REQUIRED,'ARHIDEKT']);
export const MAX_TTL = 300_000;
export const isId = v => typeof v === 'string' && ID.test(v);
export const isSha = v => typeof v === 'string' && SHA.test(v);
export const isDigest = v => typeof v === 'string' && DIGEST.test(v);
export const isTime = v => Number.isSafeInteger(v) && v >= 0;
export function exact(v, keys) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || ![Object.prototype,null].includes(Object.getPrototypeOf(v))) return false;
  const own=Reflect.ownKeys(v);
  return own.length===keys.length && keys.every(k=>{
    const d=Object.getOwnPropertyDescriptor(v,k);
    return d?.enumerable===true && Object.hasOwn(d,'value');
  });
}
export function canonical(kind, body) {
  if (!isId(kind)) throw new TypeError('CIA_KIND_INVALID');
  // Nest the body: the existing evidence canonicalizer omits contentDigest only at root.
  const s=canonicalizeEvidencePayload({domain:CIA_VERSION,kind,body});
  if(Buffer.byteLength(s)>65536) throw new TypeError('CIA_SIZE_LIMIT');
  return Buffer.from(s,'utf8');
}
export function digest(kind,body) {
  return 'sha256:'+createHash('sha256').update(canonical(kind,body)).digest('hex');
}
export function signStatement(kind,body,privateKey) {
  if(privateKey?.type!=='private'||privateKey.asymmetricKeyType!=='ed25519') throw new TypeError('CIA_ED25519_REQUIRED');
  return {body:structuredClone(body),signature:sign(null,canonical(kind,body),privateKey).toString('base64url')};
}
export function validWindow(v, now) {
  return isTime(now)&&isTime(v.issuedAt)&&isTime(v.expiresAt)&&v.issuedAt<=now&&now<v.expiresAt&&v.expiresAt-v.issuedAt<=MAX_TTL;
}
export function within(child,parent) {
  return child.issuedAt>=parent.issuedAt&&child.expiresAt<=parent.expiresAt;
}
const KEY_FIELDS=['keyId','component','tenant','sourceSha','publicKeyPem','notBefore','notAfter','revoked'];
/**
 * Host-owned snapshot only. Caller must authenticate the snapshot and enforce a
 * durable minimum revision. No keys are accepted from a network request.
 */
export function createTrustStore(snapshot,{minimumRevision}={}) {
  if(!exact(snapshot,['revision','keys'])||!Number.isSafeInteger(minimumRevision)||minimumRevision<1||
    !Number.isSafeInteger(snapshot.revision)||snapshot.revision<minimumRevision||
    !Array.isArray(snapshot.keys)||snapshot.keys.length>512) throw new TypeError('CIA_TRUST_SNAPSHOT_INVALID');
  const keys=new Map(), fingerprints=new Set();
  for(const k of snapshot.keys) {
    if(!exact(k,KEY_FIELDS)||!isId(k.keyId)||!ROLE.has(k.component)||!isId(k.tenant)||
      !isSha(k.sourceSha)||!isTime(k.notBefore)||!isTime(k.notAfter)||k.notAfter<=k.notBefore||
      typeof k.revoked!=='boolean'||typeof k.publicKeyPem!=='string'||k.publicKeyPem.length>2048||
      !k.publicKeyPem.startsWith('-----BEGIN PUBLIC KEY-----')||keys.has(k.keyId)) throw new TypeError('CIA_TRUST_KEY_INVALID');
    const key=createPublicKey(k.publicKeyPem);
    if(key.asymmetricKeyType!=='ed25519') throw new TypeError('CIA_ED25519_REQUIRED');
    const fingerprint=createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex');
    if(fingerprints.has(fingerprint)) throw new TypeError('CIA_KEY_REUSE');
    fingerprints.add(fingerprint);
    keys.set(k.keyId,{...k,key});
  }
  return Object.freeze({
    revision:snapshot.revision,
    verify(kind,statement,{component,tenant,sourceSha,now}) {
      try {
        if(!exact(statement,['body','signature'])||!statement.body||typeof statement.body!=='object') return false;
        const {body,signature}=statement;
        const k=keys.get(body.keyId);
        if(!k||k.revoked||k.component!==component||k.tenant!==tenant||k.sourceSha!==sourceSha||
          !validWindow(body,now)||body.issuedAt<k.notBefore||body.expiresAt>k.notAfter||
          typeof signature!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(signature)) return false;
        const sig=Buffer.from(signature,'base64url');
        return sig.length===64&&sig.toString('base64url')===signature&&verify(null,canonical(kind,body),k.key,sig);
      } catch {return false;}
    }
  });
}
