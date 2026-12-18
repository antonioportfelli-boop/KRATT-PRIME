/** W03 observation proof: cryptographic integrity only, never execution admission. */
import { canonical, digest, exact, isId, isSha, isDigest, validWindow, signStatement } from './sovereign-cia-trust.mjs';
import { validateFabricEvent } from './fabric-event.mjs';

export const W03_VERSION = 'w03-observation-proof/v1';
const KIND = 'w03-observation-proof';
const META = ['version','keyId','tenant','sourceSha','destinationSha','buildDigest','runtimeInstanceId','nonce','issuedAt','expiresAt'];
const BODY = [...META,'observationDigest'];
const deny = reason => Object.freeze({verified:false,admission:'DENY',dispatchAllowed:false,reason});

function validBody(b, now) {
 return exact(b,BODY) && b.version===W03_VERSION &&
  [b.keyId,b.tenant,b.runtimeInstanceId,b.nonce].every(isId) &&
  isSha(b.sourceSha) && isSha(b.destinationSha) &&
  isDigest(b.buildDigest) && isDigest(b.observationDigest) && validWindow(b,now);
}

function eventValid(event, issuedAt) {
 const checked=validateFabricEvent(event);
 if(!checked.ok)return false;
 const e=checked.value,p=e.payload;
 const occurred=Date.parse(e.occurred_at);
 return e.event_type==='frame9.host.observed' && e.source.component==='frame9-host-probe' &&
  exact(p,['snapshot','logicalCpus','totalMemoryMiB','availableMemoryMiB','procfsAccessible','sysfsAccessible','verification','authority','executionStarted']) &&
  p.verification==='UNVERIFIED' && p.authority==='NONE' && p.executionStarted===false &&
  Number.isSafeInteger(occurred) && occurred>0 && occurred<=issuedAt &&
  issuedAt-occurred<=60000 && p.snapshot?.observedAt===occurred;
}

// Canonical wire rejects ambiguous JSON (including duplicate keys).
function encode(packet) {return canonical('w03-wire',packet).toString('utf8');}
export function createObservationWire(event, metadata, privateKey) {
 if(!exact(metadata,META))throw TypeError('W03_METADATA');
 const observationDigest=digest('w03-observation',event);
 const body={...metadata,observationDigest};
 if(!validBody(body,body.issuedAt)||!eventValid(event,body.issuedAt))throw TypeError('W03_BODY');
 return encode({event,statement:signStatement(KIND,body,privateKey)});
}

// Context must be supplied by the trusted host, never by the wire.
// Matching runtime/build labels is NOT independent runtime attestation.
export function verifyObservationWire(input,host={}) {
 try {
  if(typeof input!=='string'||Buffer.byteLength(input)>65536)return deny('W03_WIRE_SIZE');
  const w=JSON.parse(input);
  if(!exact(w,['domain','kind','body'])||w.kind!=='w03-wire'||!exact(w.body,['event','statement'])||
   encode(w.body)!==input)return deny('W03_WIRE_CANONICAL');
  const {event,statement}=w.body;
  if(!exact(statement,['body','signature'])||!validBody(statement.body,host.now))return deny('W03_PROOF');
  const b=statement.body;
  if(!isId(host.tenant)||!isId(host.expectedRuntimeInstanceId)||!isDigest(host.expectedBuildDigest)||
   !Number.isSafeInteger(host.minimumTrustRevision)||host.minimumTrustRevision<1||
   !Number.isSafeInteger(host.trust?.revision)||host.trust.revision<host.minimumTrustRevision||
   b.tenant!==host.tenant||b.sourceSha!==host.pins?.['kratt-prime']||b.destinationSha!==host.pins?.['goliath-os']||
   b.runtimeInstanceId!==host.expectedRuntimeInstanceId||b.buildDigest!==host.expectedBuildDigest)
    return deny('W03_CONTEXT');
  if(!eventValid(event,b.issuedAt)||b.observationDigest!==digest('w03-observation',event))return deny('W03_EVENT');
  if(host.trust.verify(KIND,statement,{component:'kratt-prime',tenant:host.tenant,sourceSha:b.sourceSha,now:host.now})!==true)
   return deny('W03_SIGNATURE');
  return Object.freeze({verified:true,admission:'DENY',dispatchAllowed:false,reason:'W03_PROOF_ONLY',
   runtimeIdentity:'UNVERIFIED',physicalDeviceIdentity:'UNVERIFIED',replayProtection:'NOT_CONNECTED',
   tenant:b.tenant,eventId:event.event_id,nonce:b.nonce,sourceSha:b.sourceSha,destinationSha:b.destinationSha,
   observationDigest:b.observationDigest,expiresAt:b.expiresAt,trustRevision:host.trust.revision});
 }catch{return deny('W03_INVALID_OR_UNAVAILABLE');}
}
