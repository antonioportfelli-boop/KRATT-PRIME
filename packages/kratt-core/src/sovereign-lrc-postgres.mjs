import { exact,isDigest,isTime } from './sovereign-cia-trust.mjs';
/** Narrow storage adapter for existing UIP receiveHello contract.
 * Requires a host-owned pg Pool connected to an explicitly migrated database.
 * Single statement commits atomically; an uncertain result throws and denies.
 * A reservation is evidence only, not a transactional execution outbox.
 */
export function createPostgresReplayStore(pool){
 if(!pool||typeof pool.query!=='function')throw TypeError('LRC_PG_POOL_REQUIRED');
 return Object.freeze({
  async put(input){
   if(!exact(input,['idempotencyKey','key','value'])||input.key!=='uip-hello-v1'||
    typeof input.idempotencyKey!=='string'||input.idempotencyKey.length!==78||!/^uip-challenge-[a-f0-9]{64}$/.test(input.idempotencyKey)||
    !exact(input.value,['digest','expiresAt'])||!isDigest(input.value.digest)||!isTime(input.value.expiresAt)||
    input.value.expiresAt<1||input.value.expiresAt>9999999999999)throw TypeError('LRC_PG_RECORD_INVALID');
   const r=await pool.query(
    'INSERT INTO sovereign_lrc_replay_v1 (reservation_id,hello_digest,expires_at_ms) VALUES ($1,$2,$3) ON CONFLICT (reservation_id) DO NOTHING RETURNING reservation_id',
    [input.idempotencyKey,input.value.digest,input.value.expiresAt]);
   if(r?.rowCount===1&&r.rows?.length===1&&r.rows[0].reservation_id===input.idempotencyKey)return Object.freeze({ok:true,duplicate:false});
   if(r?.rowCount===0&&r.rows?.length===0)return Object.freeze({ok:true,duplicate:true});
   throw Error('LRC_PG_ACK_UNCERTAIN');
  }
 });
}
