import { digestCanonicalRequest } from "../../../kratt-core/src/canonical-request.mjs";

const DIGEST=/^sha256:[a-f0-9]{64}$/;
const SHA=/^[a-f0-9]{40}$/;
const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const hash=value=>digestCanonicalRequest(value,{maxBytes:32768}).digest;
const blocked=reason=>Object.freeze({status:"BLOCKED",reason,journalInclusionVerified:false});

/**
 * Verifies receipt inclusion in the existing OMEGA hash-chain journal.
 * This adapter is read-only and does not establish execution authority.
 */
export async function verifyCrfOmegaJournalInclusion({journalReader,receipt,evidence}={}) {
  try {
    const readerKeys=journalReader && Reflect.ownKeys(journalReader);
    if(journalReader?.schema!=="omega-journal-reader/v1" ||
       !Array.isArray(readerKeys) || readerKeys.length!==3 ||
       !["schema","journalId","readAll"].every(key=>readerKeys.includes(key)) ||
       typeof journalReader.readAll!=="function" ||
       !ID.test(journalReader.journalId ?? "") ||
       receipt?.schema!=="3xt-omega-phase2-receipt/v1" ||
       evidence?.schema!=="3xt-omega-phase2-evidence/v1") return blocked("CRF_JOURNAL_READER_REQUIRED");

    const {receiptDigest,...receiptBody}=receipt;
    if(!DIGEST.test(receiptDigest ?? "") || hash(receiptBody)!==receiptDigest ||
       !DIGEST.test(receipt.settlementDigest ?? "") ||
       hash(receipt.settlement)!==receipt.settlementDigest ||
       receipt.settlement?.status!=="COMMITTED" ||
       receipt.settlement?.accountId!==journalReader.journalId ||
       !ID.test(receipt.taskId ?? "") ||
       !ID.test(receipt.settlement?.reservationId ?? "") ||
       !Number.isSafeInteger(receipt.settlement?.committedAt) ||
       !SHA.test(receipt.sourceCommit ?? "") ||
       !DIGEST.test(receipt.requestDigest ?? "") ||
       evidence.receiptDigest!==receiptDigest ||
       evidence.requestDigest!==receipt.requestDigest ||
       evidence.sourceCommit!==receipt.sourceCommit ||
       evidence.settlementDigest!==receipt.settlementDigest ||
       !DIGEST.test(evidence.contentDigest ?? "")) return blocked("CRF_JOURNAL_RECEIPT_BINDING");

    const rows=await journalReader.readAll();
    if(!Array.isArray(rows) || rows.length>512) return blocked("CRF_JOURNAL_SNAPSHOT_INVALID");
    const matches=rows.filter(row=>row?.key==="omega2-settled-v1" &&
      row?.value?.taskId===receipt.taskId &&
      row?.value?.reservationId===receipt.settlement.reservationId);
    if(matches.length!==1) return blocked("CRF_JOURNAL_SETTLEMENT_NOT_UNIQUE");

    const row=matches[0], value=row.value;
    if(!Number.isSafeInteger(row.sequence) || row.sequence<1 || row.sequence>512 ||
       !/^[a-f0-9]{64}$/.test(row.hash ?? "") ||
       value.requestDigest!==receipt.requestDigest ||
       value.settledAt!==receipt.settlement.committedAt ||
       hash(value.receipt)!==hash(receipt) ||
       hash(value.evidence)!==hash(evidence) ||
       hash(value.receipt?.settlement)!==receipt.settlementDigest ||
       value.receipt?.sourceCommit!==receipt.sourceCommit ||
       value.evidence?.contentDigest!==evidence.contentDigest)
      return blocked("CRF_JOURNAL_SETTLEMENT_MISMATCH");

    return Object.freeze({
      status:"OMEGA_JOURNAL_INCLUSION_VERIFIED",
      journalInclusionVerified:true,
      journalId:journalReader.journalId,
      journalEntryId:row.id,
      journalSequence:row.sequence,
      journalEntryHash:row.hash,
      receiptDigest,
      evidenceDigest:evidence.contentDigest,
      requestDigest:receipt.requestDigest,
      settlementDigest:receipt.settlementDigest,
      sourceCommit:receipt.sourceCommit,
      taskId:receipt.taskId,
      accountId:receipt.settlement.accountId
    });
  } catch {
    return blocked("CRF_JOURNAL_VERIFICATION_FAILED");
  }
}
