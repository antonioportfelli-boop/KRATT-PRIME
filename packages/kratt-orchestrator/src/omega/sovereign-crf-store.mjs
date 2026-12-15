import { randomBytes } from 'node:crypto';
import { digest, isId, isTime } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { verifyFederationRelease, verifyFederationLink } from '../../../kratt-core/src/sovereign-crf.mjs';
import { LINKS } from '../../../kratt-core/src/sovereign-release-preflight.mjs';
import { verifyCrfGebReceipt } from './sovereign-crf-receipt.mjs';
import { verifyCrfOmegaJournalInclusion } from './sovereign-crf-journal.mjs';

const denied = reason => Object.freeze({status:'BLOCKED',reason,admission:'DENY',runtimeVerified:false});
const requireValue = (ok, reason) => { if (!ok) throw new Error(reason); };
const edge = (s,d) => LINKS.some(([a,b]) => a===s && b===d);
const selected = (m,r) => m.components.some(c => c.id===r && c.selected!==null);
const codes = new Set(['CRF_RELEASE','CRF_RELEASE_CONFLICT','CRF_EDGE','CRF_EXPIRED','CRF_CHALLENGE','CRF_PROOF','CRF_EVIDENCE','CRF_JOURNAL','CRF_HOST_CHANGED']);
/** Host-owned sandbox proof store. No execution grant or receipt verification.
 * The clock, trust snapshot and root pin come from the trusted local process.
 * Store failure, including uncertain COMMIT, never returns success.
 * Do not delete consumed challenges or reset the release floor on restart.
 */
export function createCrfProofStore({pool,tenant,hostSnapshot,journalReader=null,journalId=null}={}) {
  if (!isId(tenant) || typeof pool?.connect!=='function' || typeof hostSnapshot!=='function')
    throw new TypeError('CRF_STORE_CONFIG');
  const host = () => {
    const h=hostSnapshot();
    requireValue(h?.tenant===tenant && isTime(h.now),'CRF_RELEASE');
    return h;
  };
  async function tx(fn) {
    let c, uncertain=false;
    try {
      c=await pool.connect();
      await c.query('BEGIN');
      await c.query("SET LOCAL lock_timeout = '2s'");
      await c.query("SET LOCAL statement_timeout = '5s'");
      await c.query('SET LOCAL synchronous_commit = on');
      const db=await c.query('SELECT current_database() AS name');
      requireValue(db.rows?.[0]?.name==='kratt_inference_test','CRF_SANDBOX_DB');
      const result=await fn(c);
      await c.query('COMMIT');
      return Object.freeze({...result,admission:'DENY',runtimeVerified:false});
    } catch(e) {
      uncertain=true;
      if(c) try { await c.query('ROLLBACK'); } catch {}
      return denied(codes.has(e?.message)?e.message:'CRF_STORE_UNAVAILABLE_OR_UNCERTAIN');
    } finally { if(c) c.release(uncertain); }
  }
  function release(m,a,h) {
    const proof=verifyFederationRelease(m,a,h);
    requireValue(proof.status!=='BLOCKED','CRF_RELEASE');
    return proof;
  }
  async function lockFloor(c,m,a) {
    const initial=release(m,a,host());
    await c.query('INSERT INTO crf_release_floor(tenant,revision,manifest_digest) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
      [tenant,m.revision,initial.manifestDigest]);
    const row=(await c.query('SELECT revision,manifest_digest FROM crf_release_floor WHERE tenant=$1 FOR UPDATE',[tenant])).rows[0];
    const h=host(), proof=release(m,a,h);
    requireValue(row && Number.isSafeInteger(Number(row.revision)) && Number(row.revision)<=m.revision &&
      (Number(row.revision)!==m.revision || row.manifest_digest===proof.manifestDigest),'CRF_RELEASE_CONFLICT');
    if(Number(row.revision)<m.revision)
      await c.query('UPDATE crf_release_floor SET revision=$2,manifest_digest=$3 WHERE tenant=$1',[tenant,m.revision,proof.manifestDigest]);
    return {h,proof};
  }
  return Object.freeze({
    async issue(manifest,approval,source,destination) {
      try {
        const m=structuredClone(manifest), a=structuredClone(approval);
        return await tx(async c=>{
          const {h,proof}=await lockFloor(c,m,a);
          requireValue(edge(source,destination)&&selected(m,source)&&selected(m,destination),'CRF_EDGE');
          const nonce=randomBytes(32).toString('hex');
          const expiresAt=Math.min(h.now+60_000,a.body.expiresAt);
          requireValue(isTime(expiresAt)&&expiresAt>h.now,'CRF_EXPIRED');
          await c.query('INSERT INTO crf_challenge(tenant,nonce,revision,manifest_digest,source,destination,issued_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
            [tenant,nonce,m.revision,proof.manifestDigest,source,destination,h.now,expiresAt]);
          return {status:'CHALLENGE_ISSUED',nonce,expiresAt,manifestDigest:proof.manifestDigest};
        });
      } catch {return denied('CRF_RELEASE');}
    },
    async consume(manifest,approval,observation,statements) {
      try {
        const m=structuredClone(manifest),a=structuredClone(approval),o=structuredClone(observation),s=structuredClone(statements);
        return await tx(async c=>{
          const {proof}=await lockFloor(c,m,a);
          requireValue(typeof o?.challenge==='string'&&/^[a-f0-9]{64}$/.test(o.challenge),'CRF_CHALLENGE');
          const row=(await c.query('SELECT * FROM crf_challenge WHERE tenant=$1 AND nonce=$2 FOR UPDATE',[tenant,o.challenge])).rows[0];
          const h=host();
          requireValue(row && row.consumed_at===null && Number(row.revision)===m.revision &&
            row.manifest_digest===proof.manifestDigest && row.source===o.source && row.destination===o.destination &&
            Number(row.issued_at)<=h.now && h.now<Number(row.expires_at),'CRF_CHALLENGE');
          const result=verifyFederationLink(m,a,o,s,{...h,challenge:row.nonce});
          requireValue(result.status==='DUAL_SIGNATURE_PROOF_ONLY','CRF_PROOF');
          const changed=await c.query('UPDATE crf_challenge SET consumed_at=$3,observation_digest=$4,receipt_digest=$5 WHERE tenant=$1 AND nonce=$2 AND consumed_at IS NULL',
            [tenant,row.nonce,h.now,result.observationDigest,o.receiptDigest]);
          requireValue(changed.rowCount===1,'CRF_CHALLENGE');
          return {status:'DURABLE_DUAL_SIGNATURE_PROOF_ONLY',observationDigest:result.observationDigest,
            receiptDigest:o.receiptDigest,receiptVerified:false};
        });
      } catch {return denied('CRF_PROOF');}
    },

    /**
     * FTC-06/07/08 composition: validate source pins, the real GEB/OMEGA
     * receipt and canonical journal inclusion, then consume the challenge
     * and persist evidence in one PostgreSQL transaction.
     *
     * Evidence storage never grants execution or runtime admission.
     */
    async consumeVerifiedEvidence(manifest,approval,observation,statements,receiptInput) {
      try {
        const m=structuredClone(manifest),a=structuredClone(approval);
        const o=structuredClone(observation),s=structuredClone(statements);
        const input=structuredClone(receiptInput);
        const trusted=host();
        requireValue(journalReader?.schema==='omega-journal-reader/v1' &&
          typeof journalReader.readAll==='function' &&
          journalReader.journalId===journalId && typeof journalId==='string',
          'CRF_JOURNAL');
        requireValue(o?.source==='goliath-os' && o?.destination==='kratt-prime' &&
          input?.observation &&
          digest('crf-link-observation',input.observation)===digest('crf-link-observation',o),
          'CRF_EVIDENCE');
        const source=m.components.find(x=>x.id===o.source)?.selected;
        const destination=m.components.find(x=>x.id===o.destination)?.selected;
        const geb=trusted.gebHost,verifier=trusted.verifierIdentity;
        requireValue(geb?.enabled===true && geb.tenant===tenant &&
          geb.trust===trusted.trust && typeof verifier?.isRevoked==='function' &&
          source && destination &&
          geb.pins?.[o.source]===source.sha &&
          geb.pins?.[o.destination]===destination.sha &&
          geb.pins?.omega===geb.sourceCommit &&
          input.observation.challenge===o.challenge &&
          input.observation.receiptDigest===o.receiptDigest &&
          input.observation.manifestDigest===digest('crf-release',m),
          'CRF_EVIDENCE');

        const linkProof=verifyFederationLink(m,a,o,s,{...trusted,challenge:o.challenge});
        requireValue(linkProof.status==='DUAL_SIGNATURE_PROOF_ONLY','CRF_PROOF');
        const receiptProof=verifyCrfGebReceipt(input,{gebHost:geb,verifierIdentity:verifier});
        requireValue(receiptProof.status==='CRF_GEB_RECEIPT_VERIFIED_ONLY' &&
          receiptProof.receiptVerified===true && receiptProof.challenge===o.challenge &&
          receiptProof.receiptDigest===o.receiptDigest,'CRF_EVIDENCE');

        const receipt=input.bundle?.receipt,evidence=input.bundle?.evidence;
        const journalProof=await verifyCrfOmegaJournalInclusion({journalReader,receipt,evidence});
        requireValue(journalProof.status==='OMEGA_JOURNAL_INCLUSION_VERIFIED' &&
          journalProof.journalInclusionVerified===true &&
          journalProof.journalId===journalId &&
          journalProof.receiptDigest===o.receiptDigest,'CRF_JOURNAL');

        return await tx(async c=>{
          const {h,proof}=await lockFloor(c,m,a);
          requireValue(edge(o.source,o.destination)&&selected(m,o.source)&&selected(m,o.destination),
            'CRF_EDGE');
          const row=(await c.query(
            'SELECT * FROM crf_challenge WHERE tenant=$1 AND nonce=$2 FOR UPDATE',
            [tenant,o.challenge])).rows[0];
          requireValue(row && row.consumed_at===null &&
            Number(row.revision)===m.revision &&
            row.manifest_digest===proof.manifestDigest &&
            row.source===o.source && row.destination===o.destination &&
            Number(row.issued_at)<=h.now && h.now<Number(row.expires_at),
            'CRF_CHALLENGE');

          const active=host();
          requireValue(active.tenant===trusted.tenant &&
            active.trust===trusted.trust &&
            active.trust?.revision===trusted.trust?.revision &&
            active.minimumRevision===trusted.minimumRevision &&
            active.rootSourceSha===trusted.rootSourceSha &&
            active.gebHost===trusted.gebHost &&
            active.verifierIdentity===trusted.verifierIdentity &&
            active.gebHost?.trust===active.trust,
            'CRF_HOST_CHANGED');
          const currentRelease=release(m,a,active);
          requireValue(currentRelease.status!=='BLOCKED' &&
            currentRelease.manifestDigest===proof.manifestDigest,'CRF_RELEASE');
          const currentLink=verifyFederationLink(m,a,o,s,{...active,challenge:row.nonce});
          requireValue(currentLink.status==='DUAL_SIGNATURE_PROOF_ONLY' &&
            currentLink.observationDigest===linkProof.observationDigest,'CRF_PROOF');
          const currentReceipt=verifyCrfGebReceipt(input,{
            gebHost:active.gebHost,verifierIdentity:active.verifierIdentity
          });
          requireValue(currentReceipt.status==='CRF_GEB_RECEIPT_VERIFIED_ONLY' &&
            currentReceipt.receiptVerified===true &&
            currentReceipt.receiptDigest===journalProof.receiptDigest &&
            currentReceipt.requestDigest===journalProof.requestDigest &&
            currentReceipt.evidenceDigest===journalProof.evidenceDigest,
            'CRF_EVIDENCE');

          const changed=await c.query(
            'UPDATE crf_challenge SET consumed_at=$3,observation_digest=$4,receipt_digest=$5 WHERE tenant=$1 AND nonce=$2 AND consumed_at IS NULL',
            [tenant,row.nonce,active.now,currentLink.observationDigest,o.receiptDigest]);
          requireValue(changed.rowCount===1,'CRF_CHALLENGE');
          await c.query(
            'INSERT INTO crf_verified_evidence (tenant,nonce,manifest_digest,observation_digest,receipt_digest,request_digest,evidence_digest,source_commit,account_id,task_id,settlement_digest,journal_id,journal_sequence,journal_entry_hash,trust_revision,verified_at,receipt,evidence) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18::jsonb)',
            [tenant,row.nonce,proof.manifestDigest,currentLink.observationDigest,o.receiptDigest,
             journalProof.requestDigest,journalProof.evidenceDigest,journalProof.sourceCommit,
             journalProof.accountId,journalProof.taskId,journalProof.settlementDigest,
             journalProof.journalId,journalProof.journalSequence,journalProof.journalEntryHash,
             active.trust.revision,active.now,JSON.stringify(receipt),JSON.stringify(evidence)]);
          return {
            status:'CRF_VERIFIED_EVIDENCE_COMMITTED',
            observationDigest:currentLink.observationDigest,
            receiptDigest:o.receiptDigest,
            requestDigest:journalProof.requestDigest,
            evidenceDigest:journalProof.evidenceDigest,
            settlementDigest:journalProof.settlementDigest,
            journalId:journalProof.journalId,
            journalSequence:journalProof.journalSequence,
            journalEntryHash:journalProof.journalEntryHash,
            receiptVerified:true,journalInclusionVerified:true,nonceConsumed:true
          };
        });
      } catch {
        return denied('CRF_EVIDENCE');
      }
    }
  });
}