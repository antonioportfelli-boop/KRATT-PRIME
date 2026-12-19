import { createPostgresOmegaJournalReader } from '../../../kratt-core/src/postgres-omega-journal.mjs';
import { digest, exact, isDigest, within } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { verifyNonce, NONCE_KIND } from '../../../kratt-core/src/sovereign-nonce-ledger.mjs';
import { NO_RUNTIME, verifyCandidateTrustTuple } from './candidate-evidence.mjs';

export const SIGNATURE = 'candidate-committed-receipt-v1';
const must = ok => { if (!ok) throw Error('UNVERIFIED_RECEIPT'); };
const match = (obj,fields) => Object.entries(fields).every(([k,v])=>obj[k] === v);
const refused = Object.freeze({...NO_RUNTIME,status:'UNVERIFIED',historicalAdmissionValidity:false,
  currentTrustValidity:false,currentEligibility:false});

// No admission API call. Reconstruct a committed snapshot via a separate
// verifier LOGIN and rehash the entire OMEGA chain in that same snapshot.
async function committed(reader,tenant,hash) {
  must(isDigest(hash));
  const db = await reader.connect();
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await db.query("SET LOCAL statement_timeout = '5s'");
    const query = await db.query(`SELECT a.receipt AS r,n.binding,n.request_id,n.consumed_ms,
      s.statement,p.policy_digest,p.registry_digest,p.trust_revision,p.revision,p.registry_revision,
      b.epoch,b.boot=pg_postmaster_start_time() AS active,b.checkpoint_digest
      FROM candidate_admission a JOIN sovereign_nonce n USING(tenant,nonce_id)
      JOIN candidate_omega_outbox o ON o.tenant=a.tenant AND o.receipt_digest=a.receipt_digest
      JOIN candidate_admission_policy p ON p.tenant=a.tenant
      LEFT JOIN candidate_epoch b ON b.tenant=a.tenant
      LEFT JOIN candidate_receipt_signature s ON s.tenant=a.tenant AND s.receipt_digest=a.receipt_digest
      WHERE a.tenant=$1 AND a.receipt_digest=$2 AND crf_evidence_role_can(a.tenant,'verifier')
      AND NOT pg_is_in_recovery() AND n.state='CONSUMED' AND n.purpose='candidate.admit'
      AND n.execution_digest=a.receipt_digest AND a.candidate_id=a.receipt->>'candidateId'
      AND a.candidate_version::text=a.receipt->>'candidateVersion' AND a.manifest_digest=a.receipt->>'manifestDigest'
      AND a.nonce_id=a.receipt->>'nonceId' AND o.operation_id=n.request_id AND NOT o.dispatch_allowed
      AND o.journal_id=a.receipt->>'ledgerId' AND o.sequence::text=a.receipt->>'eventSequence'
      AND o.event_digest=a.receipt->>'eventDigest'`,[tenant,hash]);
    must(query.rowCount===1);
    const row=query.rows[0], r=row.r, tuple=r.tuple;
    must(match(r,{...NO_RUNTIME,tenant,schema:'candidate-admission-receipt-v2',issuer:'omega',
      operation:'candidate.admit',operationId:row.request_id,requestId:row.request_id,nonceDigest:row.binding,
      admittedAt:Number(row.consumed_ms),admissionId:digest('candidate-admission-id-v1',{tenant,operationId:row.request_id})}) &&
      hash===digest(r.schema,r) && tuple.schema==='candidate-trust-tuple-v1' &&
      digest(tuple.schema,tuple)===r.tupleDigest && tuple.expiresAt>r.admittedAt && tuple.createdAt<=r.admittedAt);
    for(const k of ['candidateId','candidateVersion','manifestDigest','tenant','operation','ledgerId','sourceCommit',
      'repositoryId','sourceTree','sourceDigest','registryDigest','registryRevision','policyDigest','policyRevision',
      'trustRevision','artifactDigest','reportDigest','ciReceiptDigest','exportDigest','testWitnessDigest','buildWitnessDigest'])
      must(tuple[k]===r[k] && r[k]!==undefined);
    const select = keys=>Object.fromEntries(keys.map(k=>[k,r[k]]));
    must(r.evidenceDigest===digest('candidate-evidence-v1',select(['ciReceiptDigest','reportDigest','sourceDigest',
      'buildWitnessDigest','testWitnessDigest','tupleDigest'])) &&
      r.fingerprint===digest('candidate-operation-v1',select(['tenant','nonceId','requestId','nonceDigest',
        'manifestDigest','policyDigest','evidenceDigest','trustRevision','approvalKeyId','signedNonceDigest','approvalDigest'])));
    const entries=await createPostgresOmegaJournalReader({pool:db,journalId:r.ledgerId}).readAll();
    const event=entries[r.eventSequence-1];
    must(event.key==='candidate-admitted-v1' && event.id===r.operationId && 'sha256:'+event.hash===r.eventDigest &&
      match(event.value,{...NO_RUNTIME,...select(['tenant','operationId','admissionId','tupleDigest','fingerprint',
        'nonceDigest','approvalDigest','inputDigest','transactionId','epoch','checkpointDigest'])}));
    return row;
  } finally { await db.query('ROLLBACK').catch(()=>{}); db.release(true); }
}

function checkHuman(row,proof,host) {
  const {nonce:n,approval:a}=proof, {r}=row, now=r.admittedAt;
  must(host.tenant===r.tenant && r.tuple.humanKeyId===a.body.keyId &&
    r.tuple.nonceKeyId===n.body.keyId && r.tuple.receiptIssuerSource===r.issuerSourceSha && verifyNonce(n,{...host,now}) &&
    n.body.operation==='candidate.admit' && n.body.nonceId===r.nonceId && n.body.requestId===r.operationId &&
    n.body.evidenceDigest===r.evidenceDigest && n.body.manifestDigest===r.manifestDigest &&
    n.body.policyDigest===r.policyDigest && digest(NONCE_KIND,n.body)===r.nonceDigest &&
    digest('candidate-signed-nonce-v1',n)===r.signedNonceDigest &&
    a.body.nonceDigest===r.nonceDigest && a.body.tenant===r.tenant && a.body.keyId===r.approvalKeyId &&
    a.body.keyId!==n.body.keyId && a.body.decision==='APPROVE_CANDIDATE_ADMISSION' && within(a.body,n.body) &&
    digest('candidate-admission-approval-v1',a)===r.approvalDigest &&
    host.trust.verify('candidate-admission-approval-v1',a,
      {tenant:r.tenant,sourceSha:host.rootSourceSha,component:'ARHIDEKT',now})===true);
}

function checkSignature(s,r,hash,host) {
  const b=s.body;
  must(exact(b,['keyId','tenant','operationId','receiptDigest','issuedAt','expiresAt']) &&
    match(b,{tenant:r.tenant,operationId:r.operationId,receiptDigest:hash}) &&
    b.issuedAt>=r.admittedAt && b.issuedAt<=Date.now() && r.issuerSourceSha===host.issuerSourceSha &&
    host.trust.verify(SIGNATURE,s,{tenant:r.tenant,component:'omega',sourceSha:host.issuerSourceSha,now:b.issuedAt})===true);
}

// Host supplies a pinned historical CIA snapshot and a distinct current host.
// No raw receipt, detached signature, trust root or signer comes from a request.
export function createCandidateReceiptService({reader,writer,archive,current,issue}) {
  async function verify(hash,proof) {
    try {
      const input=structuredClone(proof);
      const row=await committed(reader,archive.tenant,hash);
      checkHuman(row,input,archive);
      if (!row.statement) return {...refused,status:'COMMITTED_RECEIPT_PENDING'};
      const r=row.r;
      checkSignature(row.statement,r,hash,archive);
      let live=false;
      try {
        checkHuman(row,input,current);
        checkSignature(row.statement,r,hash,{...current,issuerSourceSha:current.readPolicy().assurance.issuerSourceSha});
        live=await verifyCandidateTrustTuple({tuple:r.tuple,tupleDigest:r.tupleDigest},input.candidate,current);
      } catch { /* A revoked current signer cannot erase verified history. */ }
      const latest=await committed(reader,archive.tenant,hash);
      const currentTrustValidity=Boolean(live && latest.active && latest.epoch===r.epoch &&
        latest.checkpoint_digest===r.checkpointDigest && latest.policy_digest===r.policyDigest &&
        latest.registry_digest===r.registryDigest && Number(latest.trust_revision)===r.trustRevision &&
        Number(latest.revision)===r.policyRevision && Number(latest.registry_revision)===r.registryRevision);
      return Object.freeze({...NO_RUNTIME,status:'COMMITTED_RECEIPT_VERIFIED',receiptDigest:hash,
        signature:row.statement,historicalAdmissionValidity:true,currentTrustValidity,
        currentEligibility:false,reason:'NONCE_ALREADY_CONSUMED'});
    } catch { return refused; }
  }
  async function finalize(hash,proof) {
    try {
      const input=structuredClone(proof);
      const row=await committed(reader,archive.tenant,hash);
      checkHuman(row,input,archive);
      if (!row.statement) {
        const r=row.r;
        must(r.issuerSourceSha===archive.issuerSourceSha);
        // An enrolled signer must independently enforce its issuance policy.
        // The only possible subject is a record already visible to the reader.
        const signed=structuredClone(await issue(Object.freeze({tenant:r.tenant,operationId:r.operationId,receiptDigest:hash})));
        checkSignature(signed,r,hash,archive);
        const db=await writer.connect();
        try {
          await db.query('BEGIN');
          await db.query('SET LOCAL synchronous_commit=on');
          await db.query(`INSERT INTO candidate_receipt_signature(tenant,receipt_digest,statement)
            VALUES($1,$2,$3::jsonb) ON CONFLICT(tenant,receipt_digest) DO NOTHING`,
          [r.tenant,hash,JSON.stringify(signed)]);
          must((await db.query('COMMIT')).command==='COMMIT');
        } finally { db.release(true); }
      }
      return await verify(hash,input);
    } catch { return refused; }
  }
  return Object.freeze({verify,finalize});
}
