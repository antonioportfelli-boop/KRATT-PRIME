const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}(?![\s\S])/;
const EPOCH=/^[1-9][0-9]{0,18}(?![\s\S])/;
const validId=x=>typeof x==="string" && ID.test(x);
const validFence=x=>typeof x==="string" && EPOCH.test(x) && BigInt(x)<=9223372036854775807n;
const checkTtl=x=>{if(!Number.isSafeInteger(x)||x<100||x>60_000) throw new TypeError("OMEGA_LEASE_TTL_INVALID");};

export function pinOmegaLease(lease,journalId) {
  if (!lease || !validId(journalId) || lease.journalId!==journalId || !validId(lease.ownerId) ||
      !validFence(lease.fence)) throw new TypeError("OMEGA_LEASE_BINDING_INVALID");
  return Object.freeze({journalId,ownerId:lease.ownerId,fence:lease.fence});
}

export function createPostgresOmegaLeaseManager({pool,journalId}={}) {
  if (typeof pool?.query!=="function" || !validId(journalId))
    throw new TypeError("OMEGA_LEASE_HOST_CONFIG");
  const format=(status,rows,ownerId)=>Object.freeze(rows.length?
    {status,lease:pinOmegaLease({journalId,ownerId,fence:rows[0].fence},journalId)}:
    {status:status==="ACQUIRED"?"BUSY":"STALE"});
  return Object.freeze({
    async acquire({ownerId,ttlMs}={}) {
      if (!validId(ownerId)) throw new TypeError("OMEGA_LEASE_OWNER_INVALID");
      checkTtl(ttlMs);
      const {rows}=await pool.query(`
        UPDATE omega_journal_heads
        SET lease_epoch=lease_epoch+1, lease_owner=$2,
            lease_until=clock_timestamp()+($3::integer * interval '1 millisecond')
        WHERE journal_id=$1 AND lease_required
          AND (lease_owner IS NULL OR lease_until<=clock_timestamp())
          AND lease_epoch<9223372036854775807
        RETURNING lease_epoch::text AS fence`,[journalId,ownerId,ttlMs]);
      return format("ACQUIRED",rows,ownerId);
    },
    async renew({lease,ttlMs}={}) {
      const {ownerId,fence}=pinOmegaLease(lease,journalId);
      checkTtl(ttlMs);
      const {rows}=await pool.query(`
        UPDATE omega_journal_heads SET lease_until=clock_timestamp()+($4::integer * interval '1 millisecond')
        WHERE journal_id=$1 AND lease_required AND lease_owner=$2 AND lease_epoch=$3::bigint
          AND lease_until>clock_timestamp()
        RETURNING lease_epoch::text AS fence`,[journalId,ownerId,fence,ttlMs]);
      return format("RENEWED",rows,ownerId);
    },
    async release(lease) {
      const {ownerId,fence}=pinOmegaLease(lease,journalId);
      const result=await pool.query(`
        UPDATE omega_journal_heads SET lease_owner=NULL,lease_until=NULL
        WHERE journal_id=$1 AND lease_required AND lease_owner=$2 AND lease_epoch=$3::bigint
          AND lease_until>clock_timestamp()`,[journalId,ownerId,fence]);
      return Object.freeze({status:result.rowCount===1?"RELEASED":"STALE"});
    }
  });
}
