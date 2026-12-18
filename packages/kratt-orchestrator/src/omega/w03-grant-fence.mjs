import { isDigest,isId } from '../../../kratt-core/src/sovereign-cia-trust.mjs';

// Serialize revocation and each affected commit under READ COMMITTED.
// Take a new snapshot AFTER waiting. Collisions only serialize unrelated grants.
export async function lockGrant(db,account,grant){
 if(!isId(account)||!isDigest(grant))throw Error('DRC_GRANT_BINDING');
 await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",[account+':'+grant]);
}
export async function guardEffect(db,account,grant,deadline){
 if(!Number.isSafeInteger(deadline))throw Error('DRC_GRANT_CLOCK');
 await lockGrant(db,account,grant);
 const ok=await db.query(`SELECT 1 WHERE current_setting('transaction_isolation')='read committed'
   AND floor(extract(epoch FROM clock_timestamp())*1000)::bigint < $3::bigint
   AND NOT EXISTS (SELECT 1 FROM drc_grant_revocation WHERE account_id=$1 AND grant_digest=$2)`,
   [account,grant,deadline]);
 if(ok.rowCount!==1)throw Error('DRC_GRANT_INACTIVE');
}
