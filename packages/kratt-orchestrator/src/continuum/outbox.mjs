import { seal,DIGEST,timeOk,requireThat,safeCopy } from './contracts.mjs';

/** Pull-based local queue. No network delivery or exactly-once remote promise. */
export async function pendingFabricEvents(archive,{limit=20}={}){
  requireThat(Number.isSafeInteger(limit)&&limit>=1&&limit<=100,'OUTBOX_LIMIT');
  const {state,headHash}=await archive.read();
  const pending=[...state.bundles.values()].filter(x=>!state.acks.has(x.bundle.contentDigest));
  return {headHash,pending:pending.length,items:pending.slice(0,limit).map(({bundle:b})=>({
    bundle_digest:b.contentDigest,receipt_digest:b.receipt.contentDigest,event:safeCopy(b.fabricEvent)}))};
}
export async function acknowledgeLocalDelivery(archive,{bundleDigest,eventId,receiptDigest,now}={}){
  requireThat(DIGEST.test(bundleDigest??'')&&DIGEST.test(receiptDigest??'')&&typeof eventId==='string'&&timeOk(now),'OUTBOX_ACK_INPUT');
  const {state}=await archive.read();
  const b=state.bundles.get(bundleDigest)?.bundle;
  requireThat(b&&b.fabricEvent.event_id===eventId&&b.receipt.contentDigest===receiptDigest,'OUTBOX_ACK_BINDING');
  const previous=state.acks.get(bundleDigest);
  if(previous)return {duplicate:true,ack:safeCopy(previous)};
  const ack=seal({schema:'3xt-local-delivery-ack/v1',bundle_digest:bundleDigest,event_id:eventId,
    receipt_digest:receiptDigest,acknowledged_at:now,scope:'LOCAL_ACK_NOT_REMOTE_DELIVERY'});
  const result=await archive.acknowledge(ack);
  return {...result,ack};
}
