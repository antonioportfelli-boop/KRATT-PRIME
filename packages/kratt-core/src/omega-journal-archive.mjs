import { createHash } from "node:crypto";
import { canonicalizeRequest, digestCanonicalRequest } from "./canonical-request.mjs";

export const OMEGA_ARCHIVE_SEGMENT_ROWS = 512;
const SEGMENT = OMEGA_ARCHIVE_SEGMENT_ROWS;
const MAX_ROW_BYTES = 66_560;
const MAX_REPLAY_ROWS = 100_000;
const ZERO = "0".repeat(64);
const HEX = /^[0-9a-f]{64}(?![\s\S])/;
const ID = /^[A-Za-z0-9._:-]{1,128}(?![\s\S])/;
const JOURNAL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}(?![\s\S])/;
const FORMATS = new Set(["primestore-v1","omega-postgres-v1"]);
const CHECKPOINT = "omega-journal-archive-checkpoint/v1";
const shape = (x, re) => typeof x === "string" && re.test(x);
const seq = x => Number.isSafeInteger(x) && x >= 0;
const sha = text => createHash("sha256").update(text,"utf8").digest("hex");
function stop(code, sequence) {
  const error = new Error(code);
  error.code = code;
  if (sequence !== undefined) error.sequence = sequence;
  throw error;
}

function decode(raw, index) {
  // Accept only compact JSON records serialized as a whole line. The exact
  // roundtrip excludes duplicate names (including alternate JSON escapes).
  if (typeof raw !== "string" || !raw.length || raw.length > MAX_ROW_BYTES ||
      Buffer.byteLength(raw,"utf8") > MAX_ROW_BYTES) stop("OMEGA_ARCHIVE_ROW_SIZE_OR_TYPE",index);
  let row;
  try { row = JSON.parse(raw); } catch { stop("OMEGA_ARCHIVE_ROW_JSON",index); }
  if (!row || typeof row !== "object" || Array.isArray(row) ||
      Object.keys(row).length !== 6 ||
      !["sequence","id","key","value","previousHash","hash"].every(k=>Object.hasOwn(row,k)) ||
      JSON.stringify(row) !== raw || !shape(row.id,ID) || !shape(row.key,ID) ||
      !shape(row.hash,HEX) || !shape(row.previousHash,HEX))
    stop("OMEGA_ARCHIVE_ROW_SHAPE",index);
  return row;
}

function rowHash(format,journalId,{sequence,id,key,value,previousHash}) {
  const payload={sequence,id,key,value,previousHash};
  if (format === "primestore-v1") return sha(JSON.stringify(payload));
  return digestCanonicalRequest({journalId,...payload},{maxBytes:MAX_ROW_BYTES}).digest.slice(7);
}

function checkpoint(format,journalId,sequence,hash,segmentDigest) {
  return Object.freeze({schema:CHECKPOINT,format,journalId,sequence,hash,segmentDigest});
}
function advanceSegment({format,journalId,sequence,hash,segmentDigest}, end, endHash) {
  const canonical = canonicalizeRequest({schema:"omega-journal-archive-segment/v1",format,journalId,
    previousSegmentDigest:segmentDigest,previousSequence:sequence,previousHash:hash,
    sequence:end,hash:endHash},{maxBytes:1024});
  return checkpoint(format,journalId,end,endHash,sha(canonical.text));
}
function startFor(format,journalId,pin) {
  if (pin === undefined) return checkpoint(format,journalId,0,ZERO,ZERO);
  const {schema,format:fromFormat,journalId:fromJournal,sequence,hash,segmentDigest}=pin??{};
  if (schema!==CHECKPOINT || fromFormat!==format || fromJournal!==journalId ||
      !seq(sequence) || sequence%SEGMENT!==0 || !shape(hash,HEX) || !shape(segmentDigest,HEX) ||
      (sequence===0&&(hash!==ZERO||segmentDigest!==ZERO)))
    stop("OMEGA_ARCHIVE_CHECKPOINT_INVALID");
  return checkpoint(format,journalId,sequence,hash,segmentDigest);
}

/**
 * Stream a verified archive slice of compact JSON log records. expectedHead
 * and startCheckpoint must come from an independently trusted pin, never
 * from the stream. A checkpoint may only resume on a whole segment boundary.
 * Memory stays constant in row count; IDs are not retained globally.
 * This verifies sequence, chain, and the pinned head, not writer identity,
 * admission/replay semantics, migration eligibility, or archive ownership.
 */
export async function verifyOmegaJournalArchive(lines,{
  format,journalId=null,expectedHead,startCheckpoint
}={}) {
  if (!FORMATS.has(format) ||
      (format==="omega-postgres-v1"?!shape(journalId,JOURNAL):journalId!==null))
    stop("OMEGA_ARCHIVE_FORMAT_INVALID");
  const {sequence:expected,hash:target} = expectedHead??{};
  if (!seq(expected) || !shape(target,HEX) || (expected===0&&target!==ZERO))
    stop("OMEGA_ARCHIVE_INDEPENDENT_HEAD_REQUIRED");
  let boundary=startFor(format,journalId,startCheckpoint);
  const first=boundary.sequence;
  let sequence=first, hash=boundary.hash;
  if (expected<first || expected-first>MAX_REPLAY_ROWS)
    stop("OMEGA_ARCHIVE_REPLAY_RANGE");
  if (!lines || (typeof lines[Symbol.asyncIterator]!=="function"&&
      typeof lines[Symbol.iterator]!=="function") || typeof lines==="string")
    stop("OMEGA_ARCHIVE_ROW_STREAM_REQUIRED");
  for await (const raw of lines) {
    const next=sequence+1;
    if (sequence>=expected) stop("OMEGA_ARCHIVE_EXTRA_ROW",next);
    const row=decode(raw,next);
    if (row.sequence!==next || row.previousHash!==hash) stop("OMEGA_ARCHIVE_CHAIN",next);
    let calculated;
    try { calculated=rowHash(format,journalId,row); }
    catch { stop("OMEGA_ARCHIVE_ROW_CANONICAL",next); }
    if (calculated!==row.hash) stop("OMEGA_ARCHIVE_ROW_HASH",next);
    sequence=next;
    hash=calculated;
    if (sequence%SEGMENT===0) boundary=advanceSegment(boundary,sequence,hash);
  }
  if (sequence!==expected) stop("OMEGA_ARCHIVE_TRUNCATED",sequence+1);
  if (hash!==target) stop("OMEGA_ARCHIVE_PIN_MISMATCH",sequence);
  // Keep the final incomplete segment distinct from the resumable boundary.
  const tail=sequence===boundary.sequence?boundary:advanceSegment(boundary,sequence,hash);
  return Object.freeze({status:"PINNED_HASH_CHAIN_VERIFIED",format,journalId,
    verifiedRows:sequence-first,sequence,hash,
    fullSegments:(boundary.sequence-first)/SEGMENT,
    segmentDigest:tail.segmentDigest,resumeCheckpoint:boundary,
    signed:false,writerIdentityVerified:false});
}
