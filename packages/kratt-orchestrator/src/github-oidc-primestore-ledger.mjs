import { createHash } from "node:crypto";
import { verifyGitHubOidcArtifactBinding } from "./github-oidc-evidence-binding.mjs";

const LEDGER_SCHEMA = "3xtrinity.github-actions-oidc-primestore-receipt/v1";
const STORE_KEY = "github.oidc.binding";
const SHA256 = /^[a-f0-9]{64}$/;
const SHA40 = /^[a-f0-9]{40}$/;
const NUMERIC = /^[1-9][0-9]{0,19}$/;
const ISO = value => typeof value === "string" && Number.isFinite(Date.parse(value));
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const hash = value => createHash("sha256").update(value).digest("hex");
const SECRET_KEY = /(^|[_-])(access.?token|refresh.?token|id.?token|password|secret|private.?key|authorization|client.?secret|cookie)$/i;

const BINDING_FIELDS = [
  "schema", "provider", "verification", "identityAssertionId",
  "repositoryId", "repository", "pullRequestNumber", "candidateBranch",
  "candidateHeadSha", "baseBranch", "baseSha", "mergeSha",
  "runId", "runAttempt", "jobId", "checkRunId", "artifactId",
  "artifactName", "artifactDigest", "evidenceVerifiedAt", "boundAt",
  "runtimeAuthority", "productionAdmission",
];

function fail(code) {
  throw new Error("GITHUB_OIDC_PRIMESTORE_" + code);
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
function clone(value) {
  return structuredClone(value);
}
function bindingWithoutDigest(binding) {
  const { bindingDigest, ...body } = binding;
  return body;
}
function validateBinding(binding) {
  if (!exactKeys(binding, [...BINDING_FIELDS, "bindingDigest"]) ||
      binding.schema !== "3xtrinity.github-actions-oidc-artifact-binding/v1" ||
      binding.provider !== "github" || binding.verification !== "HOST_API_BOUND" ||
      binding.identityAssertionId?.startsWith("github-oidc:") !== true ||
      !/^github-oidc:[a-f0-9]{64}$/.test(binding.identityAssertionId) ||
      binding.repositoryId !== "1440426380" ||
      binding.repository !== "antonioportfelli-boop/KRATT-PRIME" ||
      binding.pullRequestNumber !== 203 ||
      binding.candidateBranch !== "work/v26.1/github-oidc-provenance-20261225" ||
      binding.candidateHeadSha !== "3c20adb5c175ef61b581baf0c7b7085d65e9a080" ||
      binding.baseBranch !== "work/v26/federated-repository-evidence-20261225" ||
      binding.baseSha !== "da95c9da369904249adbb770130fca5e4b9ce0ee" ||
      !SHA40.test(binding.mergeSha ?? "") ||
      !NUMERIC.test(binding.runId ?? "") ||
      !NUMERIC.test(binding.runAttempt ?? "") ||
      !NUMERIC.test(binding.jobId ?? "") ||
      binding.checkRunId !== binding.jobId ||
      !NUMERIC.test(binding.artifactId ?? "") ||
      binding.artifactName !== "github-oidc-provenance-" + binding.runId ||
      !SHA256.test(binding.artifactDigest ?? "") ||
      !ISO(binding.evidenceVerifiedAt) || !ISO(binding.boundAt) ||
      binding.runtimeAuthority !== "NONE" || binding.productionAdmission !== "DENY" ||
      !SHA256.test(binding.bindingDigest ?? "") ||
      containsSecretKey(binding)) fail("BINDING_INVALID");
  const body = bindingWithoutDigest(binding);
  if (hash(JSON.stringify(body)) !== binding.bindingDigest) fail("BINDING_DIGEST_INVALID");
  return clone(binding);
}
function receiptFor(binding, recordedAt) {
  const bindingDigest = binding.bindingDigest;
  const receiptId = hash("github-oidc-binding\n" + bindingDigest);
  const body = {
    schemaVersion: LEDGER_SCHEMA,
    receiptId,
    bindingDigest,
    binding,
    recordedAt,
  };
  return Object.freeze(body);
}
function validateReceipt(entry) {
  const value = entry?.value;
  if (entry?.key !== STORE_KEY ||
      !exactKeys(value, ["schemaVersion", "receiptId", "bindingDigest", "binding", "recordedAt"]) ||
      value.schemaVersion !== LEDGER_SCHEMA ||
      !SHA256.test(value.receiptId ?? "") ||
      !SHA256.test(value.bindingDigest ?? "") ||
      !ISO(value.recordedAt) ||
      containsSecretKey(value)) fail("RECEIPT_SCHEMA_INVALID");
  const binding = validateBinding(value.binding);
  if (binding.bindingDigest !== value.bindingDigest ||
      hash("github-oidc-binding\n" + value.bindingDigest) !== value.receiptId ||
      entry.id !== "github-oidc-binding:" + value.receiptId) fail("RECEIPT_DIGEST_INVALID");
  return Object.freeze({
    schemaVersion: value.schemaVersion,
    receiptId: value.receiptId,
    bindingDigest: value.bindingDigest,
    binding,
    recordedAt: value.recordedAt,
  });
}
function bindingIdentityDigest(binding) {
  // boundAt is a local verification observation timestamp, not provider
  // identity. Excluding only this field makes a repeated read of the same
  // signed evidence/run/job/artifact idempotent across separate invocations.
  const stable = Object.fromEntries(Object.entries(binding).filter(([key]) =>
    key !== "boundAt" && key !== "bindingDigest"
  ));
  return hash(JSON.stringify(stable));
}
function replayKey(binding) {
  return binding.runId + ":" + binding.runAttempt + ":" + binding.jobId;
}
function buildIndexes(receipts) {
  const assertions = new Map();
  const runs = new Map();
  const artifacts = new Map();
  const receiptIds = new Set();
  for (const receipt of receipts) {
    const b = receipt.binding;
    const identityDigest = bindingIdentityDigest(b);
    const existingAssertion = assertions.get(b.identityAssertionId);
    if (existingAssertion && existingAssertion !== identityDigest) fail("ASSERTION_EQUIVOCATION");
    assertions.set(b.identityAssertionId, identityDigest);
    const runKey = replayKey(b);
    const existingRun = runs.get(runKey);
    if (existingRun && existingRun !== identityDigest) fail("RUN_REPLAY_EQUIVOCATION");
    runs.set(runKey, identityDigest);
    const existingArtifact = artifacts.get(b.artifactId);
    if (existingArtifact && existingArtifact !== identityDigest) fail("ARTIFACT_EQUIVOCATION");
    artifacts.set(b.artifactId, identityDigest);
    if (receiptIds.has(receipt.receiptId)) fail("DUPLICATE_RECEIPT_ID");
    receiptIds.add(receipt.receiptId);
  }
  return { assertions, runs, artifacts, receiptIds };
}

/**
 * PrimeStore-backed, append-only receipt ledger.
 *
 * All provider metadata must be fetched by authenticated READ-only host
 * adapters. The binding verifier enforces the exact OIDC/run/job/artifact pins;
 * PrimeStore provides the local hash-chained persistence layer.
 * No PostgreSQL registry, provider mutation, merge, deployment or runtime
 * authority is enabled by this ledger.
 */
export function createGitHubOidcPrimeStoreLedger({
  store,
  readOnly = false,
  now = () => new Date().toISOString(),
  maxEvidenceAgeMs = 24 * 60 * 60 * 1000,
} = {}) {
  if (typeof readOnly !== "boolean" || !store || typeof store.open !== "function" ||
      typeof store.readAll !== "function" || (!readOnly && typeof store.put !== "function") ||
      typeof store.verify !== "function") {
    throw new TypeError("GITHUB_OIDC_PRIMESTORE_CONTRACT_REQUIRED");
  }
  if (typeof now !== "function" || !Number.isSafeInteger(maxEvidenceAgeMs) ||
      maxEvidenceAgeMs < 1 || maxEvidenceAgeMs > 7 * 24 * 60 * 60 * 1000) {
    throw new TypeError("GITHUB_OIDC_PRIMESTORE_CONFIGURATION_INVALID");
  }

  let opened = false;
  let receipts = [];
  let indexes = buildIndexes([]);
  let journalStatus = null;
  let tail = Promise.resolve();

  async function loadAndVerify() {
    await store.open();
    const integrity = await store.verify();
    if (!integrity || integrity.ok !== true || !Number.isSafeInteger(integrity.count)) {
      fail("JOURNAL_INTEGRITY_FAILURE");
    }
    const entries = await store.readAll();
    if (!Array.isArray(entries) || entries.length !== integrity.count) {
      fail("JOURNAL_READBACK_MISMATCH");
    }
    const nextReceipts = [];
    for (const entry of entries) {
      if (entry?.key === STORE_KEY) nextReceipts.push(validateReceipt(entry));
    }
    const nextIndexes = buildIndexes(nextReceipts);
    receipts = nextReceipts;
    indexes = nextIndexes;
    journalStatus = Object.freeze({
      count: integrity.count,
      headHash: integrity.headHash,
      ledgerReceipts: receipts.length,
    });
    return opened ? snapshot() : null;
  }

  function snapshot() {
    if (!opened) throw new Error("GITHUB_OIDC_PRIMESTORE_NOT_OPEN");
    return Object.freeze({
      schemaVersion: LEDGER_SCHEMA,
      mode: "APPEND_ONLY_LOCAL_EVIDENCE",
      status: "READY",
      ledgerReceipts: receipts.length,
      journalEntries: journalStatus.count,
      journalHeadHash: journalStatus.headHash,
      latestReceipt: receipts.at(-1) ?? null,
      externalWrites: false,
      registryWrites: false,
      runtimeAuthority: "NONE",
      productionAdmission: "DENY",
    });
  }

  async function openLedger() {
    if (opened) return snapshot();
    await loadAndVerify();
    opened = true;
    return snapshot();
  }

  async function record(input) {
    if (readOnly) fail("READ_ONLY_MODE");
    const operation = async () => {
      if (!opened) throw new Error("GITHUB_OIDC_PRIMESTORE_NOT_OPEN");
      if (!isRecord(input) ||
          !["evidence", "run", "job", "artifact"].every(key => isRecord(input[key])) ||
          Object.keys(input).some(key => !["evidence", "run", "job", "artifact"].includes(key))) {
        fail("RECORD_INPUT_INVALID");
      }
      const binding = verifyGitHubOidcArtifactBinding({
        ...input,
        now: () => {
          const value = now();
          return value instanceof Date ? value.getTime()
            : typeof value === "number" ? value : Date.parse(value);
        },
        maxEvidenceAgeMs,
      });
      const normalized = validateBinding(binding);
      const identityDigest = bindingIdentityDigest(normalized);
      const existingAssertion = indexes.assertions.get(normalized.identityAssertionId);
      if (existingAssertion && existingAssertion !== identityDigest) {
        fail("ASSERTION_EQUIVOCATION");
      }
      const runKey = replayKey(normalized);
      const existingRun = indexes.runs.get(runKey);
      if (existingRun && existingRun !== identityDigest) fail("RUN_REPLAY_EQUIVOCATION");
      const existingArtifact = indexes.artifacts.get(normalized.artifactId);
      if (existingArtifact && existingArtifact !== identityDigest) fail("ARTIFACT_EQUIVOCATION");
      const prior = receipts.find(item => bindingIdentityDigest(item.binding) === identityDigest);
      if (prior) return Object.freeze({
        status: "DUPLICATE",
        duplicate: true,
        receipt: prior,
        snapshot: snapshot(),
      });

      const clock = now();
      const clockMs = clock instanceof Date ? clock.getTime()
        : typeof clock === "number" ? clock : Date.parse(clock);
      if (!Number.isFinite(clockMs)) fail("CLOCK_INVALID");
      const recordedAt = new Date(clockMs).toISOString();
      const receipt = receiptFor(normalized, recordedAt);
      let result;
      try {
        result = await store.put({
          idempotencyKey: "github-oidc-binding:" + receipt.receiptId,
          key: STORE_KEY,
          value: receipt,
        });
      } catch {
        fail("STORE_APPEND_FAILED");
      }
      if (!result || result.ok !== true) fail("STORE_APPEND_FAILED");
      // Verify the actual persisted record, including a possible idempotency
      // collision from another writer, before updating the in-memory indexes.
      const verified = await loadAndVerify();
      const persisted = receipts.find(item => item.receiptId === receipt.receiptId);
      if (!persisted || persisted.bindingDigest !== receipt.bindingDigest ||
          !ISO(persisted.recordedAt)) fail("STORE_READBACK_MISMATCH");
      return Object.freeze({
        status: result.duplicate === true ? "DUPLICATE" : "RECORDED",
        duplicate: result.duplicate === true,
        receipt: persisted,
        snapshot: verified,
      });
    };
    const pending = tail.then(operation, operation);
    tail = pending.catch(() => {});
    return pending;
  }

  async function verify() {
    if (!opened) throw new Error("GITHUB_OIDC_PRIMESTORE_NOT_OPEN");
    await tail;
    return loadAndVerify();
  }

  return Object.freeze({
    open: openLedger,
    record,
    verify,
    snapshot,
  });
}
