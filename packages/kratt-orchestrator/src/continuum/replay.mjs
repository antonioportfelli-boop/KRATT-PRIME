import { validateBundle } from './bundle.mjs';
import { MAX_JOURNAL,checkDigest,DIGEST,timeOk,requireThat,exactKeys,safeCopy } from './contracts.mjs';

export const BUNDLE_KEY='continuum.bundle.v1';
export const ACK_KEY='continuum.ack.v1';
export const bundleId=b=>'bundle-'+b.contentDigest.slice(7);
export const ackId=a=>'ack-'+a.bundle_digest.slice(7);
export function replayJournal(entries){
  requireThat(Array.isArray(entries)&&entries.length<=MAX_JOURNAL,'ARCHIVE_LIMIT');
  const bundles=new Map(),acks=new Map(),events=new Set();
  let sequence=0;
  for(const row of entries){
    requireThat(row.sequence===++sequence,'ARCHIVE_SEQUENCE');
    if(row.key===BUNDLE_KEY){
      const b=validateBundle(row.value);
      requireThat(row.id===bundleId(b)&&!bundles.has(b.contentDigest)&&!events.has(b.fabricEvent.event_id),'ARCHIVE_BUNDLE_ID');
      bundles.set(b.contentDigest,{sequence:row.sequence,bundle:b});events.add(b.fabricEvent.event_id);
    }else if(row.key===ACK_KEY){
      const a=safeCopy(row.value);
      requireThat(exactKeys(a,['schema','bundle_digest','event_id','receipt_digest','acknowledged_at','scope','contentDigest'])&&
        a.schema==='3xt-local-delivery-ack/v1'&&a.scope==='LOCAL_ACK_NOT_REMOTE_DELIVERY'&&checkDigest(a)&&
        DIGEST.test(a.bundle_digest??'')&&timeOk(a.acknowledged_at)&&row.id===ackId(a),'ARCHIVE_ACK_INVALID');
      const b=bundles.get(a.bundle_digest)?.bundle;
      requireThat(b&&b.fabricEvent.event_id===a.event_id&&b.receipt.contentDigest===a.receipt_digest&&
        !acks.has(a.bundle_digest),'ARCHIVE_ACK_BINDING');
      acks.set(a.bundle_digest,a);
    }else throw new Error('ARCHIVE_UNKNOWN_RECORD');
  }
  return {bundles,acks,sequence};
}
