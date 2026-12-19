import { verifyCheckpoint, fenceCheckpoint } from './candidate-checkpoint.mjs';
import { appendCandidateEvent } from '../../../kratt-core/src/postgres-omega-journal.mjs';
import { digest, exact, isId, within } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { NONCE_KIND, verifyNonce, createPostgresNonceLedger } from '../../../kratt-core/src/sovereign-nonce-ledger.mjs';
import { inspectCandidate, NO_RUNTIME, OPERATION, DENIED } from './candidate-evidence.mjs';

export const APPROVAL = 'candidate-admission-approval-v1';
const LEGACY = 'candidate-admission-receipt-v1';
const RECEIPT = 'candidate-admission-receipt-v2';
const deny = (outcome,reason) => Object.freeze({...DENIED,outcome,reason});
const fingerprint = key => digest('candidate-operation-v1',key);
const clock = 'floor(extract(epoch from clock_timestamp()) * 1000)::bigint';
const must = ok => { if (!ok) throw Error('CANDIDATE_DENIED'); };
const historical = (receipt,receiptDigest) => Object.freeze({status:'RECOVERED_HISTORY',outcome:'RECOVERED_HISTORY',
  ...NO_RUNTIME,receipt:Object.freeze(receipt),receiptDigest});

// The human signs the digest of the *entire* CIA nonce. That statement pins
// the tenant, challenge, operation, manifest, evidence, trust and policy.
function boundNonce(v,n,now) {
  must(v.current() && now < v.deadline && verifyNonce(n,{...v.host,now}) &&
    n.body.keyId === v.assurance.nonceKeyId &&
    Object.keys(v.binding).every(k=>n.body[k] === v.binding[k]));
}

function approved(v,n,a,now) {
  const b = a.body, h = v.host;
  boundNonce(v,n,now);
  must(b.keyId === v.assurance.approvalKeyId && b.keyId !== n.body.keyId &&
    exact(b,['keyId','tenant','nonceDigest','decision','issuedAt','expiresAt']) &&
    b.tenant === h.tenant && b.nonceDigest === digest(NONCE_KIND,n.body) &&
    b.decision === 'APPROVE_CANDIDATE_ADMISSION' && within(b,n.body) &&
    h.trust.verify(APPROVAL,a,{tenant:h.tenant,component:'ARHIDEKT',sourceSha:h.rootSourceSha,now}) === true);
}

function lookup(tenant,nonce,approval) {
  must(isId(tenant) && nonce.body.tenant === tenant && nonce.body.operation === OPERATION &&
    isId(nonce.body.requestId) && isId(nonce.body.nonceId) && approval.body.tenant === tenant);
  const nonceDigest = digest(NONCE_KIND,nonce.body);
  must(approval.body.nonceDigest === nonceDigest);
  return {tenant,nonceId:nonce.body.nonceId,requestId:nonce.body.requestId,nonceDigest,
    manifestDigest:nonce.body.manifestDigest,policyDigest:nonce.body.policyDigest,
    evidenceDigest:nonce.body.evidenceDigest,trustRevision:nonce.body.trustRevision,approvalKeyId:approval.body.keyId,
    signedNonceDigest:digest('candidate-signed-nonce-v1',nonce),approvalDigest:digest(APPROVAL,approval)};
}

// Historical readback never re-authorizes an expired operation. The original
// signed inputs must match, even if a different approval targets the same ID.
async function readback(pool,key) {
  const {rows} = await pool.query(`SELECT a.receipt,a.receipt_digest FROM candidate_admission a
    JOIN sovereign_nonce n USING (tenant,nonce_id)
    WHERE NOT pg_is_in_recovery() AND a.tenant=$1 AND a.nonce_id=$2 AND n.binding=$3 AND n.state='CONSUMED'
      AND n.execution_digest=a.receipt_digest AND a.manifest_digest=a.receipt->>'manifestDigest'
      AND n.consumed_ms=(a.receipt->>'admittedAt')::bigint`,[key.tenant,key.nonceId,key.nonceDigest]);
  must(rows.length === 1);
  const {receipt,receipt_digest:hash} = rows[0];
  const {executionAuthority,...legacyDenials} = NO_RUNTIME;
  must(receipt.operation === OPERATION && digest(receipt.schema,receipt) === hash &&
    Object.entries({...key,...legacyDenials}).every(([k,v])=>receipt[k] === v));
  if (receipt.schema !== LEGACY) {
    must(receipt.schema === RECEIPT && receipt.executionAuthority === executionAuthority &&
      receipt.fingerprint === fingerprint(key) && receipt.operationId === key.requestId &&
      digest('candidate-trust-tuple-v1',receipt.tuple) === receipt.tupleDigest);
    const effect = await pool.query(`SELECT 1 FROM candidate_omega_outbox o JOIN omega_journal_entries e USING(journal_id,sequence)
      WHERE NOT pg_is_in_recovery() AND o.tenant=$1 AND o.receipt_digest=$2 AND o.operation_id=$3
        AND o.event_digest=$4 AND o.journal_id=$5 AND o.sequence=$6 AND NOT o.dispatch_allowed
        AND e.kind='candidate-admitted-v1' AND e.entry_id=o.operation_id AND ('sha256:'||e.hash)=o.event_digest
        AND e.value->>'fingerprint'=$7`,
    [key.tenant,hash,key.requestId,receipt.eventDigest,receipt.ledgerId,receipt.eventSequence,receipt.fingerprint]);
    must(effect.rowCount === 1);
    Object.freeze(receipt.tuple);
  }
  return historical(receipt,hash);
}

// The same nonce lock serializes a retry with an earlier transaction. A
// missing row or unavailable primary can never establish a rollback.
async function prior(pool,key,inputDigest) {
  let db;
  try {
    db = await pool.connect();
    await db.query('BEGIN');
    await db.query("SET LOCAL statement_timeout = '5s'");
    const {rows} = await db.query(`SELECT nonce_id,request_id,binding,state FROM sovereign_nonce
      WHERE tenant=$1 AND (nonce_id=$2 OR request_id=$3) AND NOT pg_is_in_recovery()
      ORDER BY nonce_id FOR UPDATE`,[key.tenant,key.nonceId,key.requestId]);
    const row = rows.find(r=>r.nonce_id===key.nonceId);
    if (row?.state==='CONSUMED' && row.request_id!==key.requestId)
      return deny('DENIED','NONCE_ALREADY_CONSUMED');
    if (rows.length===0) return deny('RECOVERY_REQUIRED','UNKNOWN_OPERATION');
    if (rows.length!==1 || !row || row.binding!==key.nonceDigest || row.request_id!==key.requestId)
      return deny('DENIED','IDEMPOTENCY_CONFLICT');
    if (row.state!=='CONSUMED') return row.state==='BOUND' ? null : deny('DENIED','NONCE_NOT_BOUND');
    const seen = await db.query('SELECT receipt FROM candidate_admission WHERE tenant=$1 AND nonce_id=$2',[key.tenant,key.nonceId]);
    if (!seen.rowCount) return deny('RECOVERY_REQUIRED','MISSING_HISTORY');
    const r=seen.rows[0].receipt;
    if (r.fingerprint!==fingerprint(key) || r.inputDigest!==inputDigest)
      return deny('DENIED','IDEMPOTENCY_CONFLICT');
    return await readback(db,key);
  } catch { return db ? deny('RECOVERY_REQUIRED','PRIMARY_READ_UNCONFIRMED') :
    deny('ADMISSION_UNAVAILABLE','CONNECTION_UNAVAILABLE'); }
  finally {
    if (db) { await db.query('ROLLBACK').catch(()=>{}); db.release(true); }
  }
}

async function commitAdmission(v,n,a,inputDigest) {
  const {host:h,receipt:r} = v;
  const key = lookup(h.tenant,n,a);
  approved(v,n,a,Date.now());
  const checkpoint=structuredClone(await h.readCheckpoint(h.tenant,v.assurance.ledgerId));
  verifyCheckpoint(checkpoint,h,v.assurance.ledgerId,Date.now());
  let db,committing = false;
  try {
    db = await h.pool.connect();
    await db.query('BEGIN');
    await db.query('SET LOCAL synchronous_commit = on');
    await db.query("SET LOCAL statement_timeout = '5s'");
    // Hold policy and nonce locks through COMMIT. Rotation and revocation
    // must use these same rows. No network verification inside this section.
    const scope = await db.query(`SELECT tenant FROM candidate_admission_policy
      WHERE tenant=$1 AND revision=$2 AND policy_digest=$3 AND registry_revision=$4
        AND registry_digest=$5 AND trust_revision=$6 FOR SHARE`,
      [r.tenant,r.policyRevision,r.policyDigest,r.registryRevision,r.registryDigest,r.trustRevision]);
    must(scope.rowCount === 1);
    const epoch = (await db.query(`SELECT epoch::text,checkpoint_digest,pg_current_xact_id()::text AS xid
      FROM candidate_epoch WHERE tenant=$1 AND boot=pg_postmaster_start_time() AND NOT pg_is_in_recovery()
      AND current_setting('fsync')='on' FOR SHARE`,[key.tenant])).rows[0];
    must(epoch);
    const id = [key.tenant,key.nonceId,key.nonceDigest];
    const locked = await db.query(`SELECT state FROM sovereign_nonce
      WHERE tenant=$1 AND nonce_id=$2 AND binding=$3 AND purpose='candidate.admit' FOR UPDATE`,id);
    if (locked.rows[0]?.state === 'CONSUMED') {
      await db.query('ROLLBACK');
      return deny('DENIED','NONCE_ALREADY_CONSUMED');
    }
    must(locked.rows[0]?.state === 'BOUND');
    await fenceCheckpoint(db,checkpoint,epoch,h,v.assurance.ledgerId,Date.now());
    const admittedAt = Number((await db.query('SELECT '+clock+' AS ms')).rows[0].ms);
    approved(v,n,a,admittedAt);
    const deadline = Math.min(v.deadline,a.body.expiresAt,n.body.expiresAt);
    const operationId = key.requestId, ledgerId = v.assurance.ledgerId;
    const admissionId = digest('candidate-admission-id-v1',{tenant:key.tenant,operationId});
    const value = {...NO_RUNTIME,tenant:key.tenant,operationId,admissionId,tupleDigest:r.tupleDigest,
      fingerprint:fingerprint(key),nonceDigest:key.nonceDigest,approvalDigest:key.approvalDigest,
      inputDigest,transactionId:epoch.xid,epoch:epoch.epoch,checkpointDigest:epoch.checkpoint_digest};
    const event = await appendCandidateEvent(db,ledgerId,operationId,value);
    const receipt = Object.freeze({schema:RECEIPT,...r,...key,...value,admittedAt,ledgerId,
      issuer:'omega',issuerSourceSha:v.assurance.issuerSourceSha,
      eventSequence:event.sequence,eventDigest:'sha256:'+event.hash});
    const receiptDigest = digest(RECEIPT,receipt);
    const consumed = await db.query(`UPDATE sovereign_nonce
      SET state='CONSUMED',execution_digest=$4,consumed_ms=$5
      WHERE tenant=$1 AND nonce_id=$2 AND binding=$3 AND state='BOUND'
        AND issued_ms<=$5 AND ${clock}<LEAST(expires_ms,$6::bigint)`,[...id,receiptDigest,admittedAt,deadline]);
    must(consumed.rowCount === 1);
    const inserted = await db.query(`INSERT INTO candidate_admission
      (tenant,nonce_id,candidate_id,candidate_version,manifest_digest,receipt_digest,receipt)
      VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
      [key.tenant,key.nonceId,r.candidateId,r.candidateVersion,r.manifestDigest,receiptDigest,JSON.stringify(receipt)]);
    must(inserted.rowCount === 1);
    const end=Number((await db.query('SELECT '+clock+' AS ms')).rows[0].ms);
    approved(v,n,a,end);
    verifyCheckpoint(checkpoint,h,ledgerId,end);
    committing = true;
    must((await db.query('COMMIT')).command === 'COMMIT');
    return Object.freeze({status:'CANDIDATE_ADMITTED',outcome:'ADMISSION_COMMITTED',
      receiptState:'COMMITTED_RECEIPT_PENDING',...NO_RUNTIME,receipt,receiptDigest});
  } catch (error) {
    if (!committing) {
      if (!db) return deny('ADMISSION_UNAVAILABLE','CONNECTION_UNAVAILABLE');
      const rolled = await db.query('ROLLBACK').catch(()=>null);
      if (rolled?.command !== 'ROLLBACK') return deny('ADMISSION_UNAVAILABLE','ROLLBACK_UNCONFIRMED');
      return error.message==='CANDIDATE_DENIED' ? deny('DENIED','POLICY_OR_NONCE') :
        deny('ADMISSION_ABORTED','TRANSACTION_ABORTED');
    }
    // Never submit a second write on ambiguity. Drop the original socket
    // before acquiring a new one, including for single-connection pools.
    db.release(true);
    db = null;
    try { return await readback(h.pool,key); }
    catch {
      // SQLSTATE from PostgreSQL's own deferred constraint is an abort.
      // A lost socket, timeout or unknown response is not.
      return deny(error.severity==='ERROR' && ['23514','23503','23505','P0001'].includes(error.code)
        ? 'ADMISSION_ABORTED' : 'RECOVERY_REQUIRED','COMMIT_UNCONFIRMED');
    }
  } finally { db?.release(true); }
}

// Trusted composition root. The pool, trust store, registry, provider and
// independent readers are never populated by a candidate or serialized input.
export function createCandidateAdmission(host) {
  const submit = async (candidate,nonce,approval) => {
    try {
      const n = structuredClone(nonce), a = structuredClone(approval);
      const input = structuredClone(candidate);
      must(exact(input,['estimateJson','manifestJson','graphJson']));
      const inputDigest = digest('candidate-submission-v1',Object.fromEntries(
        Object.entries(input).map(([k,v])=>[k,digest('candidate-input-v1',v)])));
      const key = lookup(host.tenant,n,a);
      const seen = await prior(host.pool,key,inputDigest);
      if (seen) return {result:seen,replay:true};
      const result = await commitAdmission(await inspectCandidate(input,host),n,a,inputDigest);
      if (result.reason==='NONCE_ALREADY_CONSUMED') return {result:(await prior(host.pool,key,inputDigest)) ?? result,replay:true};
      return {result};
    } catch { return {result:deny('DENIED','REQUEST_INVALID')}; }
  };
  return Object.freeze({
    submit:async (...args)=>(await submit(...args)).result,
    async verify(candidate) {
      try {
        const {binding,deadline} = await inspectCandidate(candidate,host);
        return Object.freeze({status:'CANDIDATE_VALID',evidence:'EVIDENCE_VALID',...NO_RUNTIME,binding,deadline});
      } catch { return DENIED; }
    },
    // The nonce issuer has already issued and bound the signed challenge.
    // Only the separate operator can supply the approval signature.
    async review(candidate,nonce) {
      try {
        const n = structuredClone(nonce);
        const v = await inspectCandidate(candidate,host);
        boundNonce(v,n,Date.now());
        must((await createPostgresNonceLedger(v.host).inspectBound(n)).status === 'BOUND');
        boundNonce(v,n,Date.now());
        return Object.freeze({status:'HUMAN_APPROVAL_PENDING',...NO_RUNTIME,
          tuple:v.receipt.tuple,tupleDigest:v.receipt.tupleDigest,
          nonce:Object.freeze(n.body),signature:n.signature,approvalDomain:APPROVAL,
          keyId:v.assurance.approvalKeyId,decision:'APPROVE_CANDIDATE_ADMISSION',
          nonceDigest:digest(NONCE_KIND,n.body),expiresAt:Math.min(v.deadline,n.body.expiresAt),
          consequences:'One immutable sandbox admission. No execution, dispatch, release or production.'});
      } catch { return DENIED; }
    },
    async admit(candidate,nonce,approval) {
      // Preserve the v1 no-replay status for existing callers.
      const {result,replay} = await submit(candidate,nonce,approval);
      return result.status==='RECOVERED_HISTORY' && replay
        ? deny('RECOVERED_HISTORY','NONCE_ALREADY_CONSUMED') : result;
    },
    async recover(nonce,approval) {
      try { return await readback(host.pool,lookup(host.tenant,nonce,approval)); }
      catch { return deny('RECOVERY_REQUIRED','PRIMARY_READ_UNCONFIRMED'); }
    }
  });
}
