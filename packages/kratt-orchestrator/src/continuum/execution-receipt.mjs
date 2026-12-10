import { digestCanonicalRequest } from "../../../kratt-core/src/canonical-request.mjs";
import { verifyEvidenceCardDigest } from "../../../kratt-core/src/evidence-integrity.mjs";
import { seal } from "./contracts.mjs";

const digest = value => digestCanonicalRequest(value, {maxBytes:32768}).digest;

/** Read-only projection of a record already verified by the OMEGA journal.
 * Does not archive source inventories, attest signatures or authorize execution. */
export function projectOmegaExecutionEvidence(record) {
  try {
    if (!["COMPLETED","REPLAYED","VERIFIED_LOCAL_RECORD"].includes(record?.status)) throw Error();
    const {receipt, evidence} = record;
    const {receiptDigest, ...body} = receipt;
    if (receipt.schema !== "3xt-omega-phase2-receipt/v1" ||
        evidence.schema !== "3xt-omega-phase2-evidence/v1" ||
        receipt.verification?.signed !== false || evidence.signed !== false ||
        receipt.authority?.signedCredential !== true ||
        receipt.settlement?.status !== "COMMITTED" ||
        digest(body) !== receiptDigest ||
        digest(receipt.result) !== receipt.resultDigest ||
        digest(receipt.settlement) !== receipt.settlementDigest ||
        receipt.settlement.resultDigest !== receipt.resultDigest ||
        receipt.settlement.authorityDigest !== receipt.authority.credentialDigest ||
        !verifyEvidenceCardDigest(evidence).ok ||
        evidence.receiptDigest !== receiptDigest ||
        evidence.requestDigest !== receipt.requestDigest ||
        evidence.sourceCommit !== receipt.sourceCommit ||
        evidence.authorityDigest !== receipt.authority.credentialDigest ||
        evidence.settlementDigest !== receipt.settlementDigest ||
        evidence.recordedAt !== new Date(receipt.settlement.committedAt).toISOString()) throw Error();
    return Object.freeze(seal({
      schema:"3xt-continuum-execution-reference/v1",
      scope:"LOCAL_INTEGRITY_NOT_EXTERNAL_ATTESTATION",
      receiptDigest, evidenceDigest:evidence.contentDigest,
      requestDigest:receipt.requestDigest, sourceCommit:receipt.sourceCommit,
      settlementDigest:receipt.settlementDigest, execution_authorized:false,
      external_attestation:false
    }));
  } catch {
    return null;
  }
}
