import { DIGEST,requireThat,safeCopy } from './contracts.mjs';

export async function queryArchive(archive,{after=0,limit=20,inventorySha256}={}){
  requireThat(Number.isSafeInteger(after)&&after>=0&&Number.isSafeInteger(limit)&&limit>=1&&limit<=100&&
    (inventorySha256===undefined||/^[a-f0-9]{64}$/.test(inventorySha256)),'QUERY_RANGE');
  const {state,headHash}=await archive.read();
  const matching=[...state.bundles.values()].filter(x=>x.sequence>after&&
    (inventorySha256===undefined||x.bundle.receipt.inventory_sha256===inventorySha256));
  const page=matching.slice(0,limit).map(({sequence,bundle:b})=>({sequence,digest:b.contentDigest,
    inventory_sha256:b.receipt.inventory_sha256,occurred_at:b.receipt.occurred_at,
    relations:b.receipt.counts.relations,event_id:b.fabricEvent.event_id,acknowledged:state.acks.has(b.contentDigest)}));
  return {headHash,items:page,next:matching.length>limit?page.at(-1).sequence:null};
}
export async function getArchivedBundle(archive,digest){
  requireThat(DIGEST.test(digest??''),'QUERY_DIGEST');
  const {state}=await archive.read(),row=state.bundles.get(digest);
  return row?safeCopy(row.bundle):null;
}
