import { pinOmegaLease } from "./postgres-omega-lease.mjs";
import { digestCanonicalRequest } from "./canonical-request.mjs";

const ZERO = "0".repeat(64);
const LIMIT = 512;
const JOURNAL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}(?![\s\S])/;
const ID = /^[A-Za-z0-9._:-]{1,128}(?![\s\S])/;
const HEX = /^[0-9a-f]{64}(?![\s\S])/;
const matches = (r,x) => typeof x==="string" && r.test(x);
const stop = code => {throw Error(code);};
const head = row => {
  if (!Number.isInteger(row?.sequence) || row.sequence<0 || row.sequence>LIMIT ||
      !matches(HEX,row.hash)) stop("OMEGA_PG_JOURNAL_HEAD_INVALID");
  return {sequence:row.sequence,hash:row.hash};
};
const fingerprint = (journalId, sequence, id, key, value, previousHash) =>
  digestCanonicalRequest({journalId,sequence,id,key,value,previousHash},{maxBytes:66560}).digest.slice(7);
const normalizePayload = value => JSON.parse(
  digestCanonicalRequest(value,{maxBytes:32768}).canonical.text);
const SELECT = `
  SELECT h.sequence AS head_sequence,h.hash AS head_hash,e.sequence,e.entry_id AS id,
         e.kind AS key,e.value,e.previous_hash AS "previousHash",e.hash
  FROM omega_journal_heads h
  LEFT JOIN LATERAL (
    SELECT * FROM omega_journal_entries v WHERE v.journal_id=h.journal_id
    ORDER BY v.sequence LIMIT 513
  ) e ON true
  WHERE h.journal_id=$1 ORDER BY e.sequence`;

function verifyRows(journalId, rows) {
  if (!Array.isArray(rows) || rows.length===0) stop("OMEGA_PG_JOURNAL_NOT_PROVISIONED");
  if (rows.length>LIMIT) stop("OMEGA_PG_JOURNAL_CAPACITY");
  const rowsHead=head({sequence:rows[0].head_sequence,hash:rows[0].head_hash});
  if (rowsHead.sequence===0) {
    if (rows.length!==1 || rows[0].sequence!==null || rowsHead.hash!==ZERO)
      stop("OMEGA_PG_JOURNAL_INTEGRITY");
    return {head:rowsHead,entries:[]};
  }
  if (rows.length!==rowsHead.sequence) stop("OMEGA_PG_JOURNAL_INTEGRITY");
  let previous=ZERO;
  const ids=new Set();
  const entries=rows.map(({sequence,id,key,value,previousHash,hash}, index)=>{
    if (sequence!==index+1 || !matches(ID,id) || !matches(ID,key) || ids.has(id) ||
        previousHash!==previous || fingerprint(journalId,sequence,id,key,value,previous)!==hash)
      stop("OMEGA_PG_JOURNAL_INTEGRITY");
    previous=hash; ids.add(id);
    return Object.freeze({sequence,id,key,value,hash});
  });
  if (previous!==rowsHead.hash) stop("OMEGA_PG_JOURNAL_INTEGRITY");
  return {head:rowsHead,entries};
}

const same = (a,b) => a.sequence===b.sequence && a.hash===b.hash;

/**
 * PrimeStore-shaped journal over explicit PostgreSQL storage. One instance per
 * kernel and journal ID, on a trusted pool configured by the host. Reads pin
 * the verified predecessor; a second writer invalidates that view rather
 * than optimistically re-authorizing against a different resource balance.
 * When COMMIT is attempted but not acknowledged, do not reuse this owner.
 */
export function createPostgresOmegaJournal({pool,journalId,lease=null,beforeAppendCommit=null}={}) {
  if (typeof pool?.connect!=="function" || typeof pool?.query!=="function" || !matches(JOURNAL,journalId))
    stop("OMEGA_PG_HOST_CONFIG");
  const grant=lease===null?null:pinOmegaLease(lease,journalId);
  let pinned, uncertain=false;
  let tail=Promise.resolve();

  function serialize(fn) {
    const next=tail.then(async()=>{
      if (uncertain) stop("OMEGA_PG_REOPEN_REQUIRED");
      try {return await fn();}
      catch (error) {uncertain=true; throw error;}
    });
    tail=next.catch(()=>{});
    return next;
  }
  async function verified(client) {
    const snapshot=verifyRows(journalId,(await client.query(SELECT,[journalId])).rows);
    if (pinned && !same(pinned,snapshot.head)) stop("OMEGA_PG_STALE_OWNER");
    pinned=snapshot.head;
    return snapshot.entries;
  }
  async function assertFence(client) {
    if (!grant) return;
    const bound=await client.query(`
      SELECT 1 FROM omega_journal_heads WHERE journal_id=$1 AND lease_required
        AND lease_owner=$2 AND lease_epoch=$3::bigint AND lease_until>clock_timestamp()`,
      [journalId,grant.ownerId,grant.fence]);
    if (bound.rowCount!==1) stop("OMEGA_PG_STALE_FENCE");
  }
  const store=Object.freeze({
    ...(grant?{assertLease:()=>serialize(()=>assertFence(pool))}:{}),
    open:()=>serialize(async()=>{await verified(pool);return store;}),
    readAll:()=>serialize(async()=>Object.freeze(await verified(pool))),
    put(record) {
      // Snapshot the intended record before it can wait in the local queue.
      const {idempotencyKey:id,key,value}=record??{};
      if (!matches(ID,id) || !matches(ID,key)) return Promise.reject(Error("OMEGA_PG_ENTRY_INVALID"));
      let copied;
      try {copied=normalizePayload(value);}
      catch (error) {return Promise.reject(error);}
      return serialize(async()=>{
        const connection=await pool.connect();
        let committing=false, begun=false, releaseError;
        try {
          await connection.query("BEGIN"); begun=true;
          await connection.query("SET LOCAL lock_timeout = '2s'");
          await connection.query("SET LOCAL statement_timeout = '5s'");
          await connection.query("SET LOCAL idle_in_transaction_session_timeout = '10s'");
          await connection.query("SET LOCAL synchronous_commit = on");
          const locked=head((await connection.query(
            "SELECT sequence,hash FROM omega_journal_heads WHERE journal_id=$1 FOR UPDATE",[journalId])).rows[0]);
          if (grant) {
            await assertFence(connection);
            await connection.query(
              "SELECT set_config('omega.fence_owner',$1,true), set_config('omega.fence_epoch',$2,true)",
              [grant.ownerId,grant.fence]);
          }
          if (pinned && !same(pinned,locked)) stop("OMEGA_PG_STALE_OWNER");
          const entries=await verified(connection);
          const prior=entries.find(r=>r.id===id);
          if (prior) {
            if (prior.key!==key ||
                fingerprint(journalId,prior.sequence,id,key,copied,entries[prior.sequence-2]?.hash??ZERO)!==prior.hash)
              stop("OMEGA_PG_DUPLICATE_CONFLICT");
            await connection.query("ROLLBACK"); begun=false;
            return Object.freeze({ok:true,duplicate:true,sequence:null});
          }
          const {sequence,hash}=await appendLocked(connection,journalId,locked,id,key,copied);
          // A host-owned guard can only veto an append. No connection is
          // supplied by the request and a failed recheck rolls back both rows.
          if (beforeAppendCommit!==null) {
            if (await beforeAppendCommit(connection)!==true) stop("OMEGA_APPEND_DENIED");
            if (grant) await assertFence(connection);
          }
          committing=true;
          const commit=await connection.query("COMMIT");
          if (commit.command!=="COMMIT") stop("OMEGA_PG_COMMIT_NOT_ACKNOWLEDGED");
          begun=false;
          pinned={sequence,hash};
          return Object.freeze({ok:true,duplicate:false,sequence,hash});
        } catch (error) {
          if (committing) {
            releaseError=error;
            throw Error("OMEGA_PG_COMMIT_UNCERTAIN",{cause:error});
          }
          if (begun) try {await connection.query("ROLLBACK");}
          catch (rollbackError) {releaseError=rollbackError;}
          else releaseError=error;
          throw error;
        } finally {connection.release(releaseError);}
      });
    }
  });
  return store;
}


/**
 * Read-only projection over the canonical OMEGA journal. Configure its pool
 * with the dedicated OMEGA evidence-reader database role.
 */
export function createPostgresOmegaJournalReader({pool,journalId}={}) {
  if (typeof pool?.query!=="function" || !matches(JOURNAL,journalId))
    stop("OMEGA_PG_READER_HOST_CONFIG");
  let tail=Promise.resolve();
  async function readAll() {
    const next=tail.then(async()=>{
      const rows=(await pool.query(SELECT,[journalId])).rows;
      const snapshot=verifyRows(journalId,rows);
      return Object.freeze(snapshot.entries.map(row=>Object.freeze({...row})));
    });
    tail=next.catch(()=>{});
    return next;
  }
  return Object.freeze({schema:"omega-journal-reader/v1",journalId,readAll});
}

async function appendLocked(connection,journalId,locked,id,key,copied) {
  if (locked.sequence>=LIMIT) stop("OMEGA_PG_JOURNAL_CAPACITY");
  const sequence=locked.sequence+1;
  const hash=fingerprint(journalId,sequence,id,key,copied,locked.hash);
  await connection.query(
    "INSERT INTO omega_journal_entries(journal_id,sequence,entry_id,kind,value,previous_hash,hash) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7)",
    [journalId,sequence,id,key,JSON.stringify(copied),locked.hash,hash]);
  const moved=await connection.query(
    "UPDATE omega_journal_heads SET sequence=$2,hash=$3 WHERE journal_id=$1 AND sequence=$4 AND hash=$5",
    [journalId,sequence,hash,locked.sequence,locked.hash]);
  if (moved.rowCount!==1) stop("OMEGA_PG_STALE_OWNER");
  return {sequence,hash};
}

// Only for the dedicated admission schema in 0023. The caller owns BEGIN,
// all fences and COMMIT. An OMEGA runtime lease cannot be bypassed here.
export async function appendCandidateEvent(db,journalId,id,value) {
  if (!matches(JOURNAL,journalId) || !matches(ID,id) || value.operationId!==id ||
      value.dispatchAllowed!==false || value.executionAuthority!=='NONE') stop('INVALID_ADMISSION_EVENT');
  const locked=head((await db.query(
    'SELECT sequence,hash FROM omega_journal_heads JOIN candidate_ledger USING(journal_id) WHERE journal_id=$1 AND tenant=$2 FOR UPDATE OF omega_journal_heads',
    [journalId,value.tenant])).rows[0]);
  const snapshot=verifyRows(journalId,(await db.query(SELECT,[journalId])).rows);
  if (!same(locked,snapshot.head)) stop('OMEGA_PG_STALE_OWNER');
  return appendLocked(db,journalId,locked,id,'candidate-admitted-v1',normalizePayload(value));
}
