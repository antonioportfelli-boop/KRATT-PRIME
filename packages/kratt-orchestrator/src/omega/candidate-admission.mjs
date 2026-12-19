import { digest, exact, isId, within } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { NONCE_KIND, verifyNonce, createPostgresNonceLedger } from '../../../kratt-core/src/sovereign-nonce-ledger.mjs';
import { inspectCandidate, NO_RUNTIME, OPERATION, DENIED } from './candidate-evidence.mjs';

export const APPROVAL = 'candidate-admission-approval-v1';
const RECEIPT = 'candidate-admission-receipt-v1';
const clock = 'floor(extract(epoch from clock_timestamp()) * 1000)::bigint';
const must = ok => { if (!ok) throw Error('CANDIDATE_DENIED'); };
const historical = (receipt,receiptDigest) => Object.freeze({status:'RECOVERED_HISTORY',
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
    isId(nonce.body.nonceId) && approval.body.tenant === tenant);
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
    WHERE a.tenant=$1 AND a.nonce_id=$2 AND n.binding=$3 AND n.state='CONSUMED'
      AND n.execution_digest=a.receipt_digest AND a.manifest_digest=a.receipt->>'manifestDigest'
      AND n.consumed_ms=(a.receipt->>'admittedAt')::bigint`,[key.tenant,key.nonceId,key.nonceDigest]);
  must(rows.length === 1);
  const {receipt,receipt_digest:hash} = rows[0];
  must(receipt.schema === RECEIPT && receipt.operation === OPERATION &&
    Object.entries({...key,...NO_RUNTIME}).every(([k,v])=>receipt[k] === v) && digest(RECEIPT,receipt) === hash);
  return historical(receipt,hash);
}

async function commitAdmission(v,n,a) {
  const {host:h,receipt:r} = v;
  const key = lookup(h.tenant,n,a);
  approved(v,n,a,Date.now());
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
    const id = [key.tenant,key.nonceId,key.nonceDigest];
    const locked = await db.query(`SELECT state FROM sovereign_nonce
      WHERE tenant=$1 AND nonce_id=$2 AND binding=$3 FOR UPDATE`,id);
    must(locked.rows[0]?.state === 'BOUND');
    const admittedAt = Number((await db.query('SELECT '+clock+' AS ms')).rows[0].ms);
    approved(v,n,a,admittedAt);
    const deadline = Math.min(v.deadline,a.body.expiresAt,n.body.expiresAt);
    const receipt = Object.freeze({schema:RECEIPT,...r,...key,...NO_RUNTIME,admittedAt});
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
    approved(v,n,a,Number((await db.query('SELECT '+clock+' AS ms')).rows[0].ms));
    committing = true;
    must((await db.query('COMMIT')).command === 'COMMIT');
    return Object.freeze({status:'CANDIDATE_ADMITTED',...NO_RUNTIME,receipt,receiptDigest});
  } catch {
    if (!committing) {
      if (db) await db.query('ROLLBACK').catch(()=>{});
      return DENIED;
    }
    // Never submit a second write on ambiguity. Drop the original socket
    // before acquiring a new one, including for single-connection pools.
    db.release(true);
    db = null;
    try { return await readback(h.pool,key); }
    catch { return Object.freeze({...DENIED,reason:'COMMIT_UNCONFIRMED'}); }
  } finally { db?.release(true); }
}

// Trusted composition root. The pool, trust store, registry, provider and
// independent readers are never populated by a candidate or serialized input.
export function createCandidateAdmission(host) {
  return Object.freeze({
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
        must((await createPostgresNonceLedger(v.host).checkBinding(n)).status === 'BOUND');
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
      try {
        const n = structuredClone(nonce), a = structuredClone(approval);
        return await commitAdmission(await inspectCandidate(candidate,host),n,a);
      } catch { return DENIED; }
    },
    async recover(nonce,approval) {
      try { return await readback(host.pool,lookup(host.tenant,nonce,approval)); }
      catch { return DENIED; }
    }
  });
}
