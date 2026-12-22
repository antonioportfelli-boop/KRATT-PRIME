// Offline review boundary. Authenticated callers bind identity outside of manifest bytes.
import {createHash} from 'node:crypto';
import {reviewFrame9Manifest} from './frame9-manifest-review.mjs';
import {canonicalizeEvidencePayload} from './evidence-integrity.mjs';
import {validateFabricEvent} from './fabric-event.mjs';

export const hash = b => createHash('sha256').update(b).digest('hex');
export const principal = 'spiffe://sandbox.3xtrinity.test/tenant/local/role/frame-9';
export const canonical = obj => Buffer.from(canonicalizeEvidencePayload({body:obj}).slice(8,-1));
export function need(ok,code) { if (!ok) throw Error(code); }

export function processObservation(raw, {peer, hostId, tenant, instance, now}) {
  need(tenant==='local' && peer===principal && /^[0-9a-f]{32}$/.test(instance) &&
       typeof instance==='string' && hostId==='slot-'+instance && Buffer.isBuffer(raw) &&
       raw.length>0 && raw.length<=32768,'DENY_IDENTITY');
  const digest=hash(raw);
  const metadata={eventId:'obs-'+hash('osrf/1\0'+instance+'\0'+digest),
    correlationId:'review-'+instance, nodeId:'review-node', agentId:'review-frame', sequence:1};
  const {event}=reviewFrame9Manifest(raw,metadata,{now,maxAgeMs:60000,expectedHostId:hostId});
  need(event.schema_version==='3xt-fabric-event/v1' && event.event_type==='frame9.host.observed' &&
       event.payload.snapshot.platform==='linux' && event.payload.verification==='UNVERIFIED' &&
       event.payload.authority==='NONE' && event.payload.executionStarted===false &&
       validateFabricEvent(event).ok,'DENY_ROUTE');
  const wire=canonical(event);
  need(wire.length<=65536,'LIMIT');
  return {wire, binding:{tenant,instance,peer,manifest_sha256:digest,event_sha256:hash(wire),
    event_id:event.event_id,contract:event.schema_version,authority:'NONE',dispatchAllowed:false}};
}
