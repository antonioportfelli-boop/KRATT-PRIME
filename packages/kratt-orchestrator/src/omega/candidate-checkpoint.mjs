import { digest,exact,isDigest,isId } from '../../../kratt-core/src/sovereign-cia-trust.mjs';

export const CHECKPOINT='candidate-ledger-checkpoint-v1';
const need = ok=>{ if (!ok) throw Error('CHECKPOINT_UNVERIFIED'); };

// Only an independently retained, authenticated frontier is meaningful. Never
// derive a new authority or an epoch from the ledger being checked.
export function verifyCheckpoint(statement,host,ledgerId,now) {
  const b=statement.body;
  need(exact(b,['keyId','tenant','ledgerId','epoch','lastSequence','chainHead','nonceCommitment',
    'issuedAt','expiresAt']) && isId(ledgerId) && b.ledgerId===ledgerId && b.tenant===host.tenant &&
    Number.isSafeInteger(host.minimumEpoch) && host.minimumEpoch>=1 &&
    Number.isSafeInteger(b.epoch) && b.epoch>=host.minimumEpoch &&
    Number.isInteger(b.lastSequence) && b.lastSequence>=0 && b.lastSequence<=512 &&
    isDigest(b.chainHead) && isDigest(b.nonceCommitment) && b.keyId===host.checkpointKeyId &&
    host.trust.verify(CHECKPOINT,statement,{tenant:host.tenant,component:'toepaera',
      sourceSha:host.checkpointSourceSha,now})===true);
  return digest(CHECKPOINT,statement);
}

// The caller holds the epoch row and the OMEGA head lock until commit.
// A stale checkpoint cannot cover even one intervening admission.
export async function fenceCheckpoint(db,statement,epoch,host,ledgerId,now) {
  const hash=verifyCheckpoint(statement,host,ledgerId,now), b=statement.body;
  need(epoch.epoch===String(b.epoch) && epoch.checkpoint_digest===hash);
  const head=(await db.query('SELECT sequence,hash FROM omega_journal_heads WHERE journal_id=$1 FOR UPDATE',[ledgerId])).rows[0];
  need(head.sequence===b.lastSequence && 'sha256:'+head.hash===b.chainHead);
  const rows=(await db.query(`SELECT n.binding,n.execution_digest FROM sovereign_nonce n
    JOIN candidate_omega_outbox o ON n.tenant=o.tenant AND n.execution_digest=o.receipt_digest
    WHERE n.tenant=$1 AND n.purpose='candidate.admit' AND n.state='CONSUMED' AND o.journal_id=$2
    ORDER BY o.sequence LIMIT 513`,[host.tenant,ledgerId])).rows;
  need(rows.length===b.lastSequence);
  let commitment=digest('candidate-consumed-v1',[]);
  for(const row of rows) commitment=digest('candidate-consumed-v1',{previous:commitment,...row});
  need(commitment===b.nonceCommitment);
}
