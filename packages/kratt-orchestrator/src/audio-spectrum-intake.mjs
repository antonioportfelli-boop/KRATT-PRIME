import { createHash } from 'node:crypto';
import { parseSpectrumFrame } from '../../kratt-core/src/audio-spectrum.mjs';

const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const validId=x=>typeof x==='string' && ID.test(x);
const hash=x=>createHash('sha256').update(x,'utf8').digest('hex');
const fail=code=>{throw new Error(code);};
const exact=(v,keys)=>v!==null && typeof v==='object' && Object.getPrototypeOf(v)===Object.prototype &&
  Reflect.ownKeys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k) && Object.hasOwn(Object.getOwnPropertyDescriptor(v,k),'value'));

/** Local, explicitly authorized metadata intake. The declared audio source is not authenticated.
 * The existing event store records a digest and correlation only, not the spectrum or raw audio.
 * No execution, external transfer or TÖEPÄRA evidence verdict is provided by this adapter.
 */
export async function recordImportedSpectrum(raw,{context,eventStore,authorize=()=>false,now=Date.now}={}) {
  if(!exact(context,['principal','sourceId','correlationId']) || !Object.values(context).every(validId))
    fail('SPECTRUM_CONTEXT_REQUIRED');
  if(!eventStore || typeof eventStore.append!=='function') fail('SPECTRUM_STORE_REQUIRED');
  const frame=parseSpectrumFrame(raw);
  const time=now();
  if(!Number.isSafeInteger(time) || time<=0 || time>8640000000000000 || Date.parse(frame.capturedAt)>time)
    fail('SPECTRUM_CAPTURE_TIME_INVALID');
  const digest=hash(JSON.stringify(frame));
  const eventId='audio-'+hash(JSON.stringify([context.sourceId,context.correlationId,digest]));
  if(authorize(Object.freeze({principal:context.principal,sourceId:context.sourceId,
      correlationId:context.correlationId,operation:'audio.spectrum.metadata.append',digest}))!==true) fail('SPECTRUM_DENIED');
  const at=new Date(time).toISOString();
  const event=Object.freeze({schemaVersion:'jackbot-event/v1',eventId,provider:'manual',
    sourceId:context.sourceId,repositoryId:null,eventType:'audio.spectrum.imported-unverified',
    occurredAt:frame.capturedAt,observedAt:at,receivedAt:at,correlationId:context.correlationId,
    actorRef:null,resourceRef:'spectrum:'+digest,payloadDigest:'sha256:'+digest,
    evidenceRef:'unverified:spectrum:'+digest,sourceUrl:null,classification:'PRIVATE_METADATA'});
  const receipt=await eventStore.append(event);
  if(receipt?.status!=='OK' || typeof receipt.duplicate!=='boolean' || receipt.event?.eventId!==eventId)
    fail('SPECTRUM_WRITE_UNCONFIRMED');
  return Object.freeze({status:receipt.duplicate?'DUPLICATE':'RECORDED',eventId,
    correlationId:context.correlationId,payloadDigest:event.payloadDigest,verification:'UNVERIFIED',
    authority:'NONE',externalWrites:false,rawAudioStored:false,spectrumBandsStored:false});
}
