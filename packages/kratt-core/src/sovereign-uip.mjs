import { randomBytes, createHash } from 'node:crypto';
import { canonical, signStatement, exact, isId, isSha, isTime, validWindow } from './sovereign-cia-trust.mjs';
import { LINKS, REQUIRED } from './sovereign-release-preflight.mjs';

export const UIP_VERSION='sovereign-uip/v1';
export const UIP_KIND='uip-hello';
export const MAX_WIRE=8192;
export const HELLO_FIELDS=Object.freeze(['capabilities','challenge','destination','destinationSha','expiresAt','issuedAt','keyId','source','sourceSha','tenant','version','versions']);
const CAP=/^[a-z][a-z0-9.-]{0,63}$/;
const CHALLENGE=/^[a-f0-9]{64}$/;
const ROLES=new Set(REQUIRED);
const deny=reason=>Object.freeze({admission:'DENY',verified:false,reason});
function orderedList(v,pattern,max){
 if(typeof v!=='string'||v.length>2048)return false;
 const a=v.split(',');
 return a.length<=max&&a.every(x=>pattern.test(x))&&a.every((x,i)=>i===0||a[i-1]<x);
}
export function validateHelloBody(b){
 return exact(b,HELLO_FIELDS)&&b.version===UIP_VERSION&&
  [b.keyId,b.tenant].every(isId)&&ROLES.has(b.source)&&ROLES.has(b.destination)&&b.source!==b.destination&&
  isSha(b.sourceSha)&&isSha(b.destinationSha)&&typeof b.challenge==='string'&&CHALLENGE.test(b.challenge)&&
  orderedList(b.capabilities,CAP,16)&&orderedList(b.versions,/^[1-9]$/,9)&&
  isTime(b.issuedAt)&&isTime(b.expiresAt)&&b.expiresAt<=9999999999999&&
  b.expiresAt>b.issuedAt&&b.expiresAt-b.issuedAt<=300000;
}
export function helloBytes(body){
 if(!validateHelloBody(body))throw new TypeError('UIP_HELLO_INVALID');
 return canonical(UIP_KIND,body);
}
export function encodeHello(body,privateKey){
 helloBytes(body);
 return canonical('uip-wire',signStatement(UIP_KIND,body,privateKey)).toString('utf8');
}
export function issueChallenge(){return randomBytes(32).toString('hex');}
export function negotiate(versions,minimumVersion=1){
 // Only protocol v1 exists. Never select an unimplemented version.
 return minimumVersion===1&&orderedList(versions,/^[1-9]$/,9)&&versions.split(',').includes('1')?1:null;
}
/** Host-owned expected peer, pins, challenge, tenant, time, allowed caps, trust.
 * Signed discovery is not capability authorization, mutual authentication or TLS.
 */
export function verifyHello(wire,host){
 try{
  if(typeof wire!=='string'||Buffer.byteLength(wire)>MAX_WIRE)return deny('UIP_WIRE');
  const p=JSON.parse(wire);
  if(!exact(p,['body','domain','kind'])||p.domain!=='sovereign-cia/v1'||p.kind!=='uip-wire'||
   !exact(p.body,['body','signature'])||!validateHelloBody(p.body.body))return deny('UIP_SHAPE');
  const statement=p.body,b=statement.body;
  // Strict canonical wire rejects duplicate JSON keys, alternate encodings and extra whitespace.
  if(canonical('uip-wire',statement).toString('utf8')!==wire)return deny('UIP_NONCANONICAL');
  const e=host?.expected;
  if(!exact(e,['source','destination','sourceSha','destinationSha','tenant','challenge'])||
   !Object.keys(e).every(k=>e[k]===b[k])||!validWindow(b,host.now)||
   !LINKS.some(([a,z])=>a===b.source&&z===b.destination))return deny('UIP_SCOPE');
  const selected=negotiate(b.versions,host.minimumVersion);
  if(selected===null)return deny('UIP_VERSION');
  const caps=b.capabilities.split(',');
  if(!Array.isArray(host.allowedCapabilities)||!caps.every(c=>host.allowedCapabilities.includes(c)))return deny('UIP_CAPABILITY');
  if(host.trust?.verify(UIP_KIND,statement,{component:b.source,tenant:b.tenant,sourceSha:b.sourceSha,now:host.now})!==true)return deny('UIP_SIGNATURE');
  return Object.freeze({admission:'DENY',verified:true,reason:'UIP_DISCOVERY_PROOF_ONLY',version:selected,source:b.source,destination:b.destination,
    tenant:b.tenant,challenge:b.challenge,capabilities:Object.freeze(caps),sourceSha:b.sourceSha,destinationSha:b.destinationSha,
    digest:'sha256:'+createHash('sha256').update(wire).digest('hex'),expiresAt:b.expiresAt});
 }catch{return deny('UIP_INVALID_OR_UNAVAILABLE');}
}
/** JACKBOT/ETHER.NET9 ingress composition seam: no execution, no network side effects.
 * Host must bind expected challenge to the authenticated transport session and
 * share one authoritative journal. Durable reservation is proof-only.
 */
export async function receiveHello(wire,host,store){
 const p=verifyHello(wire,host);
 if(!p.verified)return p;
 try{
  const id='uip-challenge-'+createHash('sha256').update(JSON.stringify([p.tenant,p.destination,p.challenge])).digest('hex');
  const s=await store.put({idempotencyKey:id,key:'uip-hello-v1',value:{digest:p.digest,expiresAt:p.expiresAt}});
  if(s?.ok!==true||s.duplicate!==false)return deny('UIP_REPLAY_OR_UNCERTAIN');
  return Object.freeze({...p,reservation:'PROOF_RECORDED'});
 }catch{return deny('UIP_STORE_UNAVAILABLE');}
}
