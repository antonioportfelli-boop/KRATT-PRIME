import { digest, exact, isDigest, isId, isSha, isTime, validWindow } from './sovereign-cia-trust.mjs';

export const NONCE_KIND = 'sovereign-nonce-v1';
const fields = ['version','keyId','tenant','nonceId','requestId','challenge','operation',
  'manifestDigest','policyDigest','evidenceDigest','trustRevision','issuedAt','expiresAt'];
const clock = 'floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint';
const result = (status, reason) => Object.freeze({status, ...(reason && {reason}), admission:'DENY'});
const denied = code => result('DENY', code);

// CIA keyId identifies the issuer. Commit to the complete signed body, never to an
// untrusted subset supplied at consume time. Host pins the tenant and trust floor.
export function verifyNonce(statement, {tenant, trust, rootSourceSha, now}) {
  const b = statement?.body;
  return exact(statement,['body','signature']) && exact(b,fields) && b.version === NONCE_KIND &&
    b.tenant === tenant && [tenant,b.keyId,b.nonceId,b.requestId,b.operation].every(isId) &&
    typeof b.challenge === 'string' && /^[0-9a-f]{64}$/.test(b.challenge) &&
    [b.manifestDigest,b.policyDigest,b.evidenceDigest].every(isDigest) &&
    Number.isSafeInteger(b.trustRevision) && b.trustRevision > 0 && b.trustRevision === trust?.revision &&
    isSha(rootSourceSha) && validWindow(b,now) &&
    trust.verify(NONCE_KIND,statement,{tenant,component:'ARHIDEKT',sourceSha:rootSourceSha,now}) === true;
}

// Only the owner of the pool constructs a ledger. No request-supplied storage,
// transaction handles or fallback memory store. Unknown COMMIT means DENY.
export function createPostgresNonceLedger({pool,tenant,trust,rootSourceSha} = {}) {
  async function transact(action, input, execution, deadline, receipt) {
    let db, committing = false, discard = false;
    try {
      const signed = structuredClone(input);
      const lookup = ['inspect','expire','revoke'].includes(action);
      const b = lookup ? signed : signed.body;
      if ((action === 'consume' && b.operation === 'candidate.admit') ||
          !isId(tenant) || b.tenant !== tenant || !isId(b.nonceId) ||
          (lookup && !exact(b,['tenant','nonceId'])) ||
          (action === 'consume' && (!isDigest(execution) || !isTime(deadline)))) return denied('INVALID_BINDING');
      const id = [tenant,b.nonceId];
      db = await pool.connect();
      await db.query('BEGIN');
      await db.query('SET LOCAL synchronous_commit = on');
      await db.query("SET LOCAL statement_timeout = '5s'");
      const row = action === 'issue' ? null : (await db.query(
        'SELECT state,binding,expires_ms FROM sovereign_nonce WHERE tenant=$1 AND nonce_id=$2 FOR UPDATE', id
      )).rows[0];
      // Read wall time AFTER the row lock, including any wait for a competing writer.
      const now = Number((await db.query('SELECT '+clock+' AS ms')).rows[0].ms);
      let outcome;
      if (action !== 'issue' && !row) outcome = denied('UNKNOWN_NONCE');
      else if (row && ['ISSUED','BOUND'].includes(row.state) && Number(row.expires_ms) <= now) {
        await db.query("UPDATE sovereign_nonce SET state='EXPIRED' WHERE tenant=$1 AND nonce_id=$2",id);
        outcome = lookup && action !== 'revoke' ? result('EXPIRED') : denied('EXPIRED');
      } else if (action === 'inspect') outcome = result(row.state);
      else if (action === 'expire') outcome = denied('NOT_EXPIRABLE');
      else if (action === 'revoke') {
        const update = await db.query(`UPDATE sovereign_nonce SET state='REVOKED'
          WHERE tenant=$1 AND nonce_id=$2 AND state IN ('ISSUED','BOUND')`, id);
        outcome = update.rowCount === 1 ? result('REVOKED') : denied('TERMINAL');
      } else if (!verifyNonce(signed,{tenant,trust,rootSourceSha,now})) outcome = denied('UNTRUSTED_NONCE');
      else {
        const binding = digest(NONCE_KIND,b);
        if (action === 'issue') {
          // The extended private schema requires a signed purpose. Older
          // schemas still support unrelated operations, never new admissions.
          const extended = b.operation === 'candidate.admit' || (await db.query(
            "SELECT 1 FROM pg_attribute WHERE attrelid='sovereign_nonce'::regclass AND attname='purpose' AND NOT attisdropped"
          )).rowCount === 1;
          const insert = await db.query(`INSERT INTO sovereign_nonce
            (tenant,nonce_id,request_id,challenge,binding,issued_ms,expires_ms,state${extended?',purpose':''})
            SELECT $1,$2,$3,$4,$5,$6,$7,'ISSUED'${extended?',$8':''} WHERE ${clock} >= $6::bigint AND ${clock} < $7::bigint
            ON CONFLICT DO NOTHING`, [...id,b.requestId,b.challenge,binding,b.issuedAt,b.expiresAt,...(extended?[b.operation]:[])]);
          outcome = insert.rowCount === 1 ? result('ISSUED') : denied('STALE_OR_DUPLICATE');
        } else if (row.binding !== binding) outcome = denied('BINDING_MISMATCH');
        else if (action === 'check') outcome = result(row.state);
        else if (action === 'bind') {
          const update = await db.query(`UPDATE sovereign_nonce SET state='BOUND'
            WHERE tenant=$1 AND nonce_id=$2 AND binding=$3 AND state='ISSUED'
              AND ${clock} < expires_ms`, [...id,binding]);
          outcome = update.rowCount === 1 ? result('BOUND') : denied('NOT_ISSUED');
        } else {
          const update = await db.query(`WITH tick AS MATERIALIZED (SELECT ${clock} AS ms)
            UPDATE sovereign_nonce SET state='CONSUMED', consumed_ms=tick.ms, execution_digest=$4
            FROM tick WHERE tenant=$1 AND nonce_id=$2 AND binding=$3 AND state='BOUND'
              AND tick.ms>=issued_ms AND tick.ms<LEAST(expires_ms,$5::bigint)`,
          [...id,binding,execution,deadline]);
          if (update.rowCount === 1 && receipt !== undefined) {
            if (b.operation !== 'frame9.snapshot.read' || digest('w03-intake-record',receipt) !== execution)
              throw Error('NONCE_RECEIPT_BINDING');
            await db.query('INSERT INTO w03_intake_receipt(tenant,nonce_id,receipt) VALUES($1,$2,$3::jsonb)',
              [...id,JSON.stringify(receipt)]);
          }
          outcome = update.rowCount === 1 ? result('CONSUMED') : denied('REPLAY_OR_STALE');
        }
      }
      committing = true;
      if ((await db.query('COMMIT')).command !== 'COMMIT') throw Error();
      return outcome;
    } catch (error) {
      discard = true;
      if (db && !committing) await db.query('ROLLBACK').catch(()=>{});
      return denied(committing ? 'COMMIT_UNCONFIRMED' : error?.code === '23505' ? 'DUPLICATE_EXECUTION' : 'LEDGER_UNAVAILABLE');
    } finally { db?.release(discard); }
  }
  async function inspectBound(input) {
    // Candidate review is an observation, not a ledger transition. In contrast
    // to transact('check'), this path never opens a transaction or expires rows.
    // The primary-only predicate prevents a stale replica from authorizing a
    // human review packet; final admission still rechecks under row locks.
    try {
      const signed = structuredClone(input);
      const b = signed?.body;
      if (!isId(tenant) || !exact(signed,['body','signature']) || !b ||
          b.tenant !== tenant || !isId(b.nonceId)) return denied('INVALID_BINDING');
      if (!pool || typeof pool.query !== 'function') return denied('LEDGER_UNAVAILABLE');
      const {rows=[]} = await pool.query(
        'SELECT state,binding,issued_ms::text AS issued_ms, expires_ms::text AS expires_ms,(' +
        clock + ')::text AS now_ms FROM sovereign_nonce WHERE tenant=$1 AND nonce_id=$2 AND NOT pg_is_in_recovery()',
        [tenant,b.nonceId]);
      if (rows.length !== 1) return denied(rows.length ? 'LEDGER_AMBIGUOUS' : 'UNKNOWN_NONCE');
      const row = rows[0];
      const now = Number(row.now_ms), issued = Number(row.issued_ms), expires = Number(row.expires_ms);
      if (![now,issued,expires].every(Number.isSafeInteger)) return denied('INVALID_LEDGER_ROW');
      if (row.binding !== digest(NONCE_KIND,b) || issued !== b.issuedAt || expires !== b.expiresAt)
        return denied('BINDING_MISMATCH');
      if (now < issued) return denied('NOT_YET_VALID');
      // An expired signed statement is checked at the final millisecond of its
      // own validity window, while the DB clock remains authoritative for the
      // returned EXPIRED state.
      const verificationTime = now >= expires ? expires - 1 : now;
      if (!verifyNonce(signed,{tenant,trust,rootSourceSha,now:verificationTime}))
        return denied('UNTRUSTED_NONCE');
      if (now >= expires && ['ISSUED','BOUND'].includes(row.state)) return result('EXPIRED');
      return row.state === 'BOUND' ? result('BOUND') : denied('NOT_BOUND');
    } catch {
      return denied('LEDGER_UNAVAILABLE');
    }
  }
  return Object.freeze({
    issue: statement => transact('issue',statement),
    bind: statement => transact('bind',statement),
    consume: (statement,executionDigest,deadline = statement?.body?.expiresAt) =>
      transact('consume',statement,executionDigest,deadline),
    consumeObservation: (statement,receipt,deadline) => {
      const copy=structuredClone(receipt);
      return transact('consume',statement,digest('w03-intake-record',copy),deadline,copy);
    },
    inspect: key => transact('inspect',key),
    checkBinding: statement => transact('check',statement),
    inspectBound,
    revoke: key => transact('revoke',key),
    expire: key => transact('expire',key)
  });
}
