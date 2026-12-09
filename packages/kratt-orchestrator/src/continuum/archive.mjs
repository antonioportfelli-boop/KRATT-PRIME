import { PrimeStore } from '../../../kratt-core/src/prime-store.mjs';
import { replayJournal,BUNDLE_KEY,ACK_KEY,bundleId,ackId } from './replay.mjs';
import { validateBundle } from './bundle.mjs';
import { MAX_JOURNAL,requireThat,safeCopy } from './contracts.mjs';

/** Dedicated local journal. A single instance serializes operations; ambiguous writes poison it. */
export function createContinuumArchive({path,store}={}){
  requireThat((path===undefined)!==(store===undefined),'ARCHIVE_PATH_OR_STORE');
  const journal=store??new PrimeStore({path});
  requireThat(['open','readAll','put','verify'].every(k=>typeof journal[k]==='function'),'ARCHIVE_STORE');
  let tail=Promise.resolve(),poisoned=false;
  const serial=fn=>{
    const task=tail.then(async()=>{requireThat(!poisoned,'ARCHIVE_REOPEN_REQUIRED');return fn();});
    tail=task.catch(()=>{});return task;
  };
  async function load(){
    await journal.open();
    const verified=await journal.verify();
    requireThat(verified?.ok===true,'ARCHIVE_HASH_CHAIN');
    const rows=await journal.readAll();
    requireThat(verified.count===rows.length&&(rows.at(-1)?.hash??'0'.repeat(64))===verified.headHash,'ARCHIVE_CHANGED');
    return {state:replayJournal(rows),headHash:verified.headHash};
  }
  async function write(key,id,value){
    const before=await load();
    const match=key===BUNDLE_KEY?before.state.bundles.get(value.contentDigest)?.bundle:
      before.state.acks.get(value.bundle_digest);
    if(match){
      requireThat(JSON.stringify(match)===JSON.stringify(value),'ARCHIVE_ID_CONFLICT');
      return {duplicate:true,headHash:before.headHash};
    }
    requireThat(before.state.sequence<MAX_JOURNAL,'ARCHIVE_LIMIT');
    try{
      const prospective=[...Array.from(before.state.bundles.values()).map(x=>({
        sequence:x.sequence,key:BUNDLE_KEY,id:bundleId(x.bundle),value:x.bundle})),
        ...Array.from(before.state.acks.values()).map(a=>({key:ACK_KEY,id:ackId(a),value:a}))];
      // Validate acknowledgements before any durable side effect, using the current state.
      if(key===ACK_KEY){
        const b=before.state.bundles.get(value.bundle_digest)?.bundle;
        requireThat(b&&b.fabricEvent.event_id===value.event_id&&b.receipt.contentDigest===value.receipt_digest,'ARCHIVE_ACK_BINDING');
        // Replay a compact valid two-row prefix to check all ack fields.
        replayJournal([{sequence:1,key:BUNDLE_KEY,id:bundleId(b),value:b},{sequence:2,key,id,value}]);
      }
      const result=await journal.put({key,idempotencyKey:id,value});
      requireThat(result?.ok===true,'ARCHIVE_WRITE_FAILED');
      const after=await load();
      const persisted=key===BUNDLE_KEY?after.state.bundles.get(value.contentDigest)?.bundle:after.state.acks.get(value.bundle_digest);
      requireThat(persisted&&JSON.stringify(persisted)===JSON.stringify(value),'ARCHIVE_ACK_UNCERTAIN');
      return {duplicate:result.duplicate===true,headHash:after.headHash};
    }catch(error){poisoned=true;throw error;}
  }
  return Object.freeze({
    read:()=>serial(load),
    append:input=>serial(async()=>{const b=validateBundle(input);return write(BUNDLE_KEY,bundleId(b),b);}),
    acknowledge:input=>serial(async()=>{const a=safeCopy(input);return write(ACK_KEY,ackId(a),a);}),
  });
}
