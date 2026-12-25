import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { GITHUB_OIDC_EVIDENCE_BINDING_POLICY } from "./github-oidc-evidence-binding.mjs";

const NUMERIC = /^[1-9][0-9]{0,19}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const EVIDENCE_SCHEMA = "3xtrinity.github-actions-oidc-evidence/v1";
const EVIDENCE_KEYS = [
  "schema", "provider", "verification", "identityAssertionId", "tokenSha256",
  "signingKeyId", "signatureAlgorithm", "repository", "repositoryId",
  "repositoryOwnerId", "issuer", "audience", "subject", "eventName", "workflow",
  "workflowRef", "runId", "runAttempt", "checkRunId", "runnerEnvironment",
  "mergeRef", "mergeSha", "pullRequest", "issuedAt", "expiresAt", "verifiedAt",
  "runtimeAuthority", "productionAdmission", "audiencePolicy", "evidenceScope",
  "remoteRegistryWrite", "secretMaterialPersisted", "exactRepositoryPin",
];
const SECRET_KEY = /(^|[_-])(access.?token|refresh.?token|id.?token|password|secret|private.?key|authorization|client.?secret|cookie)$/i;
const DEFAULT_LIMITS = Object.freeze({
  maxArchiveBytes: 1024 * 1024,
  maxCompressedBytes: 256 * 1024,
  maxEvidenceBytes: 64 * 1024,
});

function fail(code) {
  throw new Error("GITHUB_OIDC_HOST_READER_" + code);
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function exactKeys(value, expected) {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}
function containsSecretKey(value, seen = new WeakSet()) {
  if (!value || typeof value !== "object") return false;
  if (seen.has(value)) return true;
  seen.add(value);
  if (Array.isArray(value)) return value.some(item => containsSecretKey(item, seen));
  return Object.entries(value).some(([key, child]) =>
    SECRET_KEY.test(key) || containsSecretKey(child, seen)
  );
}
function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}
function asBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  fail("ARCHIVE_BYTES_REQUIRED");
}
const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function safeUtf8(bytes) {
  try {
    const value = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return value;
  } catch {
    fail("ZIP_FILENAME_ENCODING_INVALID");
  }
}

/**
 * Extract exactly one root-level evidence.json from a bounded ZIP.
 * ZIP64, multiple entries, encryption, traversal paths and unsupported methods
 * are rejected. The archive digest is verified separately before this parser
 * is invoked.
 */
export function extractGitHubOidcEvidenceJson(archiveInput, limits = DEFAULT_LIMITS) {
  if (!isRecord(limits) ||
      !Number.isSafeInteger(limits.maxArchiveBytes) || limits.maxArchiveBytes < 128 ||
      limits.maxArchiveBytes > 16 * 1024 * 1024 ||
      !Number.isSafeInteger(limits.maxCompressedBytes) || limits.maxCompressedBytes < 32 ||
      limits.maxCompressedBytes > limits.maxArchiveBytes ||
      !Number.isSafeInteger(limits.maxEvidenceBytes) || limits.maxEvidenceBytes < 64 ||
      limits.maxEvidenceBytes > 1024 * 1024) fail("LIMITS_INVALID");

  const archive = asBuffer(archiveInput);
  if (archive.length < 22 || archive.length > limits.maxArchiveBytes) fail("ARCHIVE_SIZE_INVALID");

  // End-of-central-directory must be the final structure in the ZIP file.
  const minOffset = Math.max(0, archive.length - 22 - 0xffff);
  let eocd = -1;
  for (let offset = archive.length - 22; offset >= minOffset; offset -= 1) {
    if (archive.readUInt32LE(offset) === 0x06054b50) {
      const commentLength = archive.readUInt16LE(offset + 20);
      if (offset + 22 + commentLength === archive.length) {
        eocd = offset;
        break;
      }
    }
  }
  if (eocd < 0) fail("ZIP_EOCD_INVALID");

  const diskNumber = archive.readUInt16LE(eocd + 4);
  const centralDisk = archive.readUInt16LE(eocd + 6);
  const diskEntries = archive.readUInt16LE(eocd + 8);
  const totalEntries = archive.readUInt16LE(eocd + 10);
  const centralSize = archive.readUInt32LE(eocd + 12);
  const centralOffset = archive.readUInt32LE(eocd + 16);
  if (diskNumber !== 0 || centralDisk !== 0 || diskEntries !== 1 ||
      totalEntries !== 1 || centralSize === 0xffffffff ||
      centralOffset === 0xffffffff || centralOffset + centralSize !== eocd ||
      centralOffset + 46 > eocd) fail("ZIP_LAYOUT_UNSUPPORTED");

  const cd = centralOffset;
  if (archive.readUInt32LE(cd) !== 0x02014b50) fail("ZIP_CENTRAL_DIRECTORY_INVALID");
  const flags = archive.readUInt16LE(cd + 8);
  const method = archive.readUInt16LE(cd + 10);
  const expectedCrc = archive.readUInt32LE(cd + 16);
  const compressedSize = archive.readUInt32LE(cd + 20);
  const uncompressedSize = archive.readUInt32LE(cd + 24);
  const nameLength = archive.readUInt16LE(cd + 28);
  const extraLength = archive.readUInt16LE(cd + 30);
  const commentLength = archive.readUInt16LE(cd + 32);
  const startDisk = archive.readUInt16LE(cd + 34);
  const localOffset = archive.readUInt32LE(cd + 42);
  const centralEnd = cd + 46 + nameLength + extraLength + commentLength;
  if (centralEnd !== eocd || nameLength === 0 || extraLength !== 0 ||
      commentLength !== 0 || startDisk !== 0 || localOffset !== 0 ||
      flags & 0x0001 || flags & 0x0040 || flags & 0x2000 ||
      (flags & ~(0x0008 | 0x0800 | 0x0006)) !== 0 ||
      ![0, 8].includes(method) ||
      (method === 0 && (flags & 0x0006) !== 0) ||
      compressedSize > limits.maxCompressedBytes ||
      uncompressedSize > limits.maxEvidenceBytes) fail("ZIP_ENTRY_METADATA_INVALID");

  const centralNameBytes = archive.subarray(cd + 46, cd + 46 + nameLength);
  const centralName = safeUtf8(centralNameBytes);
  if (centralName !== "evidence.json") fail("ZIP_ENTRY_NAME_INVALID");

  if (archive.length < 30 || archive.readUInt32LE(0) !== 0x04034b50) fail("ZIP_LOCAL_HEADER_INVALID");
  const localFlags = archive.readUInt16LE(6);
  const localMethod = archive.readUInt16LE(8);
  const localCrc = archive.readUInt32LE(14);
  const localCompressedSize = archive.readUInt32LE(18);
  const localUncompressedSize = archive.readUInt32LE(22);
  const localNameLength = archive.readUInt16LE(26);
  const localExtraLength = archive.readUInt16LE(28);
  const localNameStart = 30;
  const dataOffset = localNameStart + localNameLength + localExtraLength;
  const dataEnd = dataOffset + compressedSize;
  if (localFlags !== flags || localMethod !== method ||
      localNameLength !== nameLength || localNameStart + localNameLength > archive.length ||
      safeUtf8(archive.subarray(localNameStart, localNameStart + localNameLength)) !== centralName ||
      localExtraLength !== 0 || dataOffset > centralOffset || dataEnd > centralOffset ||
      (!(flags & 0x0008) &&
        (localCrc !== expectedCrc || localCompressedSize !== compressedSize ||
         localUncompressedSize !== uncompressedSize))) fail("ZIP_LOCAL_HEADER_MISMATCH");

  if (flags & 0x0008) {
    const descriptorLength = centralOffset - dataEnd;
    let descriptorOffset = dataEnd;
    if (descriptorLength === 16 && archive.readUInt32LE(descriptorOffset) === 0x08074b50) {
      descriptorOffset += 4;
    } else if (descriptorLength !== 12) {
      fail("ZIP_DATA_DESCRIPTOR_INVALID");
    }
    if (descriptorOffset + 12 !== centralOffset ||
        archive.readUInt32LE(descriptorOffset) !== expectedCrc ||
        archive.readUInt32LE(descriptorOffset + 4) !== compressedSize ||
        archive.readUInt32LE(descriptorOffset + 8) !== uncompressedSize) {
      fail("ZIP_DATA_DESCRIPTOR_INVALID");
    }
  } else if (dataEnd !== centralOffset) {
    fail("ZIP_TRAILING_DATA_INVALID");
  }

  const compressed = archive.subarray(dataOffset, dataEnd);
  let evidenceBytes;
  try {
    evidenceBytes = method === 0
      ? Buffer.from(compressed)
      : inflateRawSync(compressed, { maxOutputLength: limits.maxEvidenceBytes });
  } catch {
    fail("ZIP_DECOMPRESSION_FAILED");
  }
  if (evidenceBytes.length !== uncompressedSize || crc32(evidenceBytes) !== expectedCrc) {
    fail("ZIP_CONTENT_INTEGRITY_FAILED");
  }
  const evidenceText = safeUtf8(evidenceBytes);
  let evidence;
  try {
    evidence = JSON.parse(evidenceText);
  } catch {
    fail("EVIDENCE_JSON_INVALID");
  }
  if (!exactKeys(evidence, EVIDENCE_KEYS) || evidence.schema !== EVIDENCE_SCHEMA || containsSecretKey(evidence) ||
      evidence.audiencePolicy !== GITHUB_OIDC_EVIDENCE_BINDING_POLICY.audience ||
      evidence.evidenceScope !== "GITHUB_ACTIONS_OIDC_PROOF_ONLY" ||
      evidence.remoteRegistryWrite !== false || evidence.secretMaterialPersisted !== false ||
      evidence.exactRepositoryPin !== GITHUB_OIDC_EVIDENCE_BINDING_POLICY.repositoryId) fail("EVIDENCE_SCHEMA_INVALID");
  return Object.freeze({
    evidence,
    evidenceSha256: sha256(evidenceBytes),
    archiveBytes: archive.length,
  });
}

/**
 * Host-side read-only GitHub evidence intake.
 *
 * Each callback must be backed by an authenticated GitHub API READ. The archive
 * callback returns the raw artifact ZIP bytes. Their SHA-256 is verified against
 * GitHub's artifact digest before the evidence JSON is extracted or sent to the
 * PrimeStore ledger. This function accepts no credentials and has no network
 * capability of its own.
 */
export function createGitHubOidcHostEvidenceReader({
  readWorkflowRun,
  readWorkflowRunJobs,
  readWorkflowRunArtifacts,
  downloadWorkflowArtifact,
  ledger,
  limits = DEFAULT_LIMITS,
  policy = GITHUB_OIDC_EVIDENCE_BINDING_POLICY,
} = {}) {
  if ([readWorkflowRun, readWorkflowRunJobs, readWorkflowRunArtifacts, downloadWorkflowArtifact]
      .some(fn => typeof fn !== "function") ||
      !ledger || typeof ledger.record !== "function") {
    throw new TypeError("GITHUB_OIDC_HOST_READER_CONTRACT_REQUIRED");
  }
  if (!isRecord(policy) || policy !== GITHUB_OIDC_EVIDENCE_BINDING_POLICY) {
    throw new TypeError("GITHUB_OIDC_HOST_READER_POLICY_PIN_REQUIRED");
  }

  async function recordFromRun({ runId, runAttempt, jobId } = {}) {
    if (!NUMERIC.test(String(runId ?? "")) ||
        !NUMERIC.test(String(runAttempt ?? "")) ||
        !NUMERIC.test(String(jobId ?? ""))) fail("LOOKUP_ID_INVALID");

    const run = await readWorkflowRun(String(runId));
    if (!isRecord(run) || String(run.id) !== String(runId) ||
        String(run.run_attempt) !== String(runAttempt) ||
        run.status !== "completed" || run.conclusion !== "success" ||
        run.event !== "pull_request") fail("WORKFLOW_RUN_NOT_SUCCESSFUL");

    const jobsResponse = await readWorkflowRunJobs(String(runId));
    const jobs = Array.isArray(jobsResponse) ? jobsResponse : jobsResponse?.jobs;
    if (!Array.isArray(jobs)) fail("WORKFLOW_JOBS_RESPONSE_INVALID");
    const matches = jobs.filter(item => String(item?.id ?? "") === String(jobId));
    if (matches.length !== 1) fail("OIDC_JOB_NOT_UNIQUE");
    const job = matches[0];
    if (String(job.run_id) !== String(runId) ||
        job.name !== policy.jobName ||
        job.status !== "completed" || job.conclusion !== "success") {
      fail("OIDC_JOB_NOT_SUCCESSFUL");
    }

    const artifactName = "github-oidc-provenance-" + String(runId);
    const artifactsResponse = await readWorkflowRunArtifacts(String(runId));
    const artifacts = Array.isArray(artifactsResponse)
      ? artifactsResponse : artifactsResponse?.artifacts;
    if (!Array.isArray(artifacts)) fail("WORKFLOW_ARTIFACTS_RESPONSE_INVALID");
    const artifactMatches = artifacts.filter(item =>
      item?.name === artifactName && String(item?.workflow_run?.id ?? "") === String(runId)
    );
    if (artifactMatches.length !== 1) fail("OIDC_ARTIFACT_NOT_UNIQUE");
    const artifact = artifactMatches[0];
    if (artifact.expired !== false ||
        String(artifact.workflow_run?.repository_id ?? "") !== policy.repositoryId ||
        String(artifact.workflow_run?.head_repository_id ?? "") !== policy.repositoryId ||
        typeof artifact.digest !== "string" ||
        !/^sha256:[a-f0-9]{64}$/.test(artifact.digest)) {
      fail("OIDC_ARTIFACT_METADATA_INVALID");
    }

    const rawArchive = await downloadWorkflowArtifact(String(artifact.id));
    const archive = asBuffer(rawArchive);
    const archiveSha256 = sha256(archive);
    if (archiveSha256 !== artifact.digest.slice(7)) fail("ARTIFACT_ARCHIVE_DIGEST_MISMATCH");

    const extracted = extractGitHubOidcEvidenceJson(archive, limits);
    const evidence = extracted.evidence;
    if (String(evidence.runId) !== String(runId) ||
        String(evidence.runAttempt) !== String(runAttempt) ||
        String(evidence.checkRunId) !== String(jobId)) {
      fail("EVIDENCE_LOOKUP_BINDING_MISMATCH");
    }

    const result = await ledger.record({ evidence, run, job, artifact });
    if (!isRecord(result) || !["RECORDED", "DUPLICATE"].includes(result.status)) {
      fail("LEDGER_RECORD_NOT_ACCEPTED");
    }
    return Object.freeze({
      status: result.status,
      duplicate: result.duplicate === true,
      receiptId: result.receipt?.receiptId ?? null,
      bindingDigest: result.receipt?.bindingDigest ?? null,
      runId: String(runId),
      runAttempt: String(runAttempt),
      jobId: String(jobId),
      artifactId: String(artifact.id),
      artifactDigest: archiveSha256,
      evidenceSha256: extracted.evidenceSha256,
      archiveBytes: extracted.archiveBytes,
      ledgerReceipts: result.snapshot?.ledgerReceipts ?? null,
      runtimeAuthority: "NONE",
      productionAdmission: "DENY",
    });
  }

  return Object.freeze({ recordFromRun });
}
