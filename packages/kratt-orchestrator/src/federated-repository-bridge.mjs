import { createHash } from "node:crypto";

const SCHEMA = "3xtrinity.federated-repository-observation/v1";
const STORE_SCHEMA = "3xtrinity.federated-repository-state/v1";
const STORE_KEY = "federated-repository-state";
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const NUMERIC_ID = /^[1-9][0-9]{0,19}$/;
const PIPELINE_STATUSES = new Set([
  "NOT_OBSERVED", "CREATED", "PENDING", "RUNNING", "SUCCESS",
  "FAILED", "CANCELED", "SKIPPED", "BLOCKED",
]);
const SECRET_KEY = /(^|[_-])(access.?token|refresh.?token|id.?token|password|secret|private.?key|authorization|client.?secret|cookie)$/i;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

function isRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value, expected) {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

function clone(value) {
  return structuredClone(value);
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

function canonical(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("FEDERATION_CANONICAL_NUMBER_INVALID");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (!isRecord(value)) throw new TypeError("FEDERATION_CANONICAL_VALUE_INVALID");
  return "{" + Object.keys(value).sort().map(key =>
    JSON.stringify(key) + ":" + canonical(value[key])
  ).join(",") + "}";
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function timeValue(now) {
  const value = now();
  const ms = value instanceof Date ? value.getTime()
    : typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) throw new TypeError("FEDERATION_CLOCK_INVALID");
  return ms;
}

function isTime(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function assertPin(provider, pin) {
  if (!exactKeys(pin, [
    "provider", "repositoryId", "repositoryPath", "defaultBranch", "protectedMainSha", "candidate",
  ]) || pin.provider !== provider || !NUMERIC_ID.test(pin.repositoryId) ||
      typeof pin.repositoryPath !== "string" || pin.repositoryPath.length < 3 ||
      pin.repositoryPath.length > 255 || !/^[A-Za-z0-9._/-]+$/.test(pin.repositoryPath) ||
      !/^[A-Za-z0-9._/-]{1,120}$/.test(pin.defaultBranch) ||
      !SHA.test(pin.protectedMainSha) ||
      !exactKeys(pin.candidate, ["kind", "number", "branch", "sha", "baseBranch", "baseSha"]) ||
      pin.candidate.kind !== (provider === "github" ? "pull_request" : "merge_request") ||
      !Number.isSafeInteger(pin.candidate.number) || pin.candidate.number < 1 ||
      !/^[A-Za-z0-9._/-]{1,120}$/.test(pin.candidate.branch) ||
      !SHA.test(pin.candidate.sha) ||
      !/^[A-Za-z0-9._/-]{1,120}$/.test(pin.candidate.baseBranch) ||
      !SHA.test(pin.candidate.baseSha)) {
    throw new TypeError("FEDERATION_PIN_INVALID:" + provider);
  }
  return deepFreeze(clone(pin));
}

export const DEFAULT_FEDERATED_PINS = deepFreeze({
  schemaVersion: "3xtrinity.federated-repository-pins/v1",
  checkpoint: "OMEGA-V25.6",
  repositories: {
    github: {
      provider: "github",
      repositoryId: "1440426380",
      repositoryPath: "antonioportfelli-boop/KRATT-PRIME",
      defaultBranch: "main",
      protectedMainSha: "8c4eb1e12a714dfaddcd78401116675842c8f9a9",
      candidate: {
        kind: "pull_request",
        number: 201,
        branch: "work/v25/nexus-source-genome-receipt-persistence-20261225",
        sha: "238dc1cbe004379101243e579932d6b5728037c7",
        baseBranch: "main",
        baseSha: "8c4eb1e12a714dfaddcd78401116675842c8f9a9",
      },
    },
    gitlab: {
      provider: "gitlab",
      repositoryId: "86121543",
      repositoryPath: "goliath-os1/goliath-os",
      defaultBranch: "main",
      protectedMainSha: "5a31451ce0a2257164cea234b17731a0e8c2ec84",
      candidate: {
        kind: "merge_request",
        number: 36,
        branch: "work/v25.6/wp05-authenticated-caller-revocation-20261225",
        sha: "bc3951e11a62effe1d17d09c76de50a996a2a252",
        baseBranch: "work/v25/wp05-cryptographic-trust-gateway-20261225",
        baseSha: "47ea26b85bf3f83231ca1a7af77b689a3d375a3b",
      },
    },
  },
});

function normalizePins(value) {
  if (!exactKeys(value, ["schemaVersion", "checkpoint", "repositories"]) ||
      value.schemaVersion !== "3xtrinity.federated-repository-pins/v1" ||
      typeof value.checkpoint !== "string" || !/^[A-Za-z0-9._-]{3,80}$/.test(value.checkpoint) ||
      !exactKeys(value.repositories, ["github", "gitlab"])) {
    throw new TypeError("FEDERATION_PIN_SET_INVALID");
  }
  return deepFreeze({
    schemaVersion: value.schemaVersion,
    checkpoint: value.checkpoint,
    repositories: {
      github: assertPin("github", value.repositories.github),
      gitlab: assertPin("gitlab", value.repositories.gitlab),
    },
  });
}

function normalizeObservation(raw, pin, now, enforceFreshness = true) {
  const expected = [
    "schemaVersion", "provider", "repositoryId", "repositoryPath", "defaultBranch",
    "protectedMainSha", "candidate", "pipeline", "observedAt",
  ];
  if (!exactKeys(raw, expected) || containsSecretKey(raw) ||
      raw.schemaVersion !== SCHEMA || raw.provider !== pin.provider ||
      raw.repositoryId !== pin.repositoryId || raw.repositoryPath !== pin.repositoryPath ||
      raw.defaultBranch !== pin.defaultBranch || raw.protectedMainSha !== pin.protectedMainSha ||
      !isTime(raw.observedAt)) {
    throw new TypeError("FEDERATION_OBSERVATION_SHAPE_OR_IDENTITY_INVALID");
  }

  const observedMs = Date.parse(raw.observedAt);
  const currentMs = timeValue(now);
  if (observedMs > currentMs + 60_000 ||
      (enforceFreshness && currentMs - observedMs > MAX_AGE_MS)) {
    throw new TypeError("FEDERATION_OBSERVATION_TIME_INVALID");
  }

  const candidate = raw.candidate;
  if (!exactKeys(candidate, [
    "kind", "number", "state", "draft", "merged", "branch",
    "headSha", "baseBranch", "baseSha",
  ]) || candidate.kind !== pin.candidate.kind ||
      candidate.number !== pin.candidate.number ||
      candidate.state !== "open" || candidate.draft !== true || candidate.merged !== false ||
      candidate.branch !== pin.candidate.branch || candidate.headSha !== pin.candidate.sha ||
      candidate.baseBranch !== pin.candidate.baseBranch || candidate.baseSha !== pin.candidate.baseSha) {
    throw new TypeError("FEDERATION_CANDIDATE_PIN_MISMATCH");
  }

  const pipeline = raw.pipeline;
  const legacyPipelineShape = exactKeys(pipeline, ["id", "sha", "status", "failureReason"]);
  const jobBoundPipelineShape = exactKeys(pipeline, ["id", "jobId", "sha", "status", "failureReason"]);
  const jobId = Object.hasOwn(pipeline ?? {}, "jobId") ? pipeline.jobId : null;
  if ((!legacyPipelineShape && !jobBoundPipelineShape) ||
      (pipeline.id !== null && !NUMERIC_ID.test(pipeline.id)) ||
      (jobId !== null && !NUMERIC_ID.test(jobId)) ||
      (pipeline.sha !== null && !SHA.test(pipeline.sha)) ||
      !PIPELINE_STATUSES.has(pipeline.status) ||
      (pipeline.failureReason !== null &&
        (typeof pipeline.failureReason !== "string" ||
          !/^[a-z0-9_:-]{1,96}$/.test(pipeline.failureReason))) ||
      (pipeline.status === "NOT_OBSERVED" &&
        (pipeline.id !== null || jobId !== null || pipeline.sha !== null)) ||
      (pipeline.status !== "NOT_OBSERVED" &&
        (pipeline.id === null || pipeline.sha !== pin.candidate.sha))) {
    throw new TypeError("FEDERATION_PIPELINE_EVIDENCE_INVALID");
  }

  return deepFreeze({
    schemaVersion: SCHEMA,
    provider: pin.provider,
    repositoryId: pin.repositoryId,
    repositoryPath: pin.repositoryPath,
    defaultBranch: pin.defaultBranch,
    protectedMainSha: pin.protectedMainSha,
    candidate: clone(candidate),
    pipeline: clone(pipeline),
    observedAt: new Date(observedMs).toISOString(),
  });
}

function classifyPipeline(status) {
  if (status === "SUCCESS") return "CI_SUCCESS";
  if (status === "FAILED" || status === "BLOCKED") return "CI_BLOCKED";
  if (["CREATED", "PENDING", "RUNNING"].includes(status)) return "CI_PENDING";
  return "CI_NOT_OBSERVED";
}

function validateState(value, pins) {
  if (!exactKeys(value, ["schemaVersion", "revision", "updatedAt", "receipts", "attempts"]) ||
      value.schemaVersion !== STORE_SCHEMA || !Number.isSafeInteger(value.revision) ||
      value.revision < 1 || !isTime(value.updatedAt) ||
      !Array.isArray(value.receipts) || !Array.isArray(value.attempts) ||
      containsSecretKey(value)) {
    throw new Error("FEDERATION_STORE_SCHEMA_INVALID");
  }
  const receipts = value.receipts.map(receipt => {
    if (!exactKeys(receipt, [
      "receiptId", "provider", "observationDigest", "observation", "verifiedAt",
      "verifier", "candidateStatus",
    ]) || !["github", "gitlab"].includes(receipt.provider) ||
        !/^[a-f0-9]{64}$/.test(receipt.receiptId) ||
        !/^[a-f0-9]{64}$/.test(receipt.observationDigest) ||
        !isTime(receipt.verifiedAt) ||
        typeof receipt.verifier !== "string" ||
        !["CI_SUCCESS", "CI_BLOCKED", "CI_PENDING", "CI_NOT_OBSERVED"].includes(receipt.candidateStatus)) {
      throw new Error("FEDERATION_STORE_RECEIPT_INVALID");
    }
    const observation = normalizeObservation(
      receipt.observation,
      pins.repositories[receipt.provider],
      () => receipt.observation.observedAt,
      false,
    );
    const digest = sha256(canonical(observation));
    if (digest !== receipt.observationDigest ||
        sha256(receipt.provider + "\n" + digest) !== receipt.receiptId) {
      throw new Error("FEDERATION_STORE_RECEIPT_DIGEST_INVALID");
    }
    return deepFreeze(clone(receipt));
  });
  const attempts = value.attempts.map(item => {
    if (!exactKeys(item, ["provider", "status", "reason", "observedAt"]) ||
        !["github", "gitlab"].includes(item.provider) ||
        !["DENY", "UNAVAILABLE", "ERROR"].includes(item.status) ||
        !/^[A-Z0-9_]{2,96}$/.test(item.reason) || !isTime(item.observedAt)) {
      throw new Error("FEDERATION_STORE_ATTEMPT_INVALID");
    }
    return deepFreeze(clone(item));
  });
  return deepFreeze({
    schemaVersion: STORE_SCHEMA,
    revision: value.revision,
    updatedAt: value.updatedAt,
    receipts: receipts.slice(-128),
    attempts: attempts.slice(-256),
  });
}

function summarize(state) {
  const latest = {};
  for (const provider of ["github", "gitlab"]) {
    latest[provider] = [...state.receipts].reverse().find(item => item.provider === provider) ?? null;
  }
  const count = Object.values(latest).filter(Boolean).length;
  const blocked = Object.values(latest).filter(item => item?.candidateStatus === "CI_BLOCKED").length;
  const success = Object.values(latest).filter(item => item?.candidateStatus === "CI_SUCCESS").length;
  const status = count === 0 ? "UNCONFIGURED"
    : count === 1 ? (blocked ? "PARTIAL_CI_BLOCKED" : "PARTIAL")
      : blocked ? "RECONCILED_CI_BLOCKED"
        : success === 2 ? "RECONCILED_CI_SUCCESS" : "RECONCILED_CI_PENDING";
  return {
    status,
    providers: 2,
    verifiedProviderObservations: count,
    pipelineSuccesses: success,
    pipelineBlocks: blocked,
    outstandingProviders: ["github", "gitlab"].filter(provider => !latest[provider]),
  };
}

/**
 * Read-only evidence bridge for exactly one pinned GitHub and one pinned GitLab
 * candidate. Provider adapters must use authenticated READ operations only.
 * Evidence is recorded only after the independent host verifier returns true.
 */
export function createFederatedRepositoryBridge({
  store,
  providers = null,
  verifyObservation = null,
  registryWriter = null,
  pins = DEFAULT_FEDERATED_PINS,
  now = () => new Date().toISOString(),
  verifierName = "HOST_ATTESTATION_VERIFIER",
} = {}) {
  if (!store || typeof store.open !== "function" ||
      typeof store.readAll !== "function" || typeof store.put !== "function") {
    throw new TypeError("FEDERATION_APPEND_ONLY_STORE_REQUIRED");
  }
  if (providers !== null && !isRecord(providers)) throw new TypeError("FEDERATION_PROVIDER_HOST_INVALID");
  if (verifyObservation !== null && typeof verifyObservation !== "function") {
    throw new TypeError("FEDERATION_VERIFIER_INVALID");
  }
  if (registryWriter !== null &&
      (typeof registryWriter.recordObservation !== "function" ||
       typeof registryWriter.recordPair !== "function")) {
    throw new TypeError("FEDERATION_REGISTRY_WRITER_CONTRACT_INVALID");
  }
  if (typeof verifierName !== "string" || !/^[A-Za-z0-9._:-]{3,128}$/.test(verifierName)) {
    throw new TypeError("FEDERATION_VERIFIER_NAME_INVALID");
  }

  const normalizedPins = normalizePins(pins);
  let state = null;
  let opened = false;
  let inFlight = false;

  function requireOpen() {
    if (!opened || !state) throw new Error("FEDERATION_BRIDGE_NOT_OPEN");
  }

  async function persist(next) {
    const updated = deepFreeze({
      schemaVersion: STORE_SCHEMA,
      revision: state.revision + 1,
      updatedAt: new Date(timeValue(now)).toISOString(),
      receipts: next.receipts.slice(-128),
      attempts: next.attempts.slice(-256),
    });
    const result = await store.put({
      idempotencyKey: "federated-repository-state-" + updated.revision,
      key: STORE_KEY,
      value: updated,
    });
    if (!result || result.ok !== true) throw new Error("FEDERATION_STORE_PERSIST_FAILED");
    state = updated;
    return snapshot();
  }

  async function recordAttempt(provider, status, reason) {
    const attempt = deepFreeze({
      provider,
      status,
      reason,
      observedAt: new Date(timeValue(now)).toISOString(),
    });
    await persist({ ...state, attempts: [...state.attempts, attempt] });
  }

  async function open() {
    if (opened) return snapshot();
    await store.open();
    const entries = await store.readAll();
    const latest = [...entries].reverse().find(entry => entry.key === STORE_KEY);
    if (latest) {
      state = validateState(latest.value, normalizedPins);
    } else {
      state = deepFreeze({
        schemaVersion: STORE_SCHEMA,
        revision: 1,
        updatedAt: new Date(timeValue(now)).toISOString(),
        receipts: [],
        attempts: [],
      });
      const stored = await store.put({
        idempotencyKey: "federated-repository-state-1",
        key: STORE_KEY,
        value: state,
      });
      if (!stored || stored.ok !== true) throw new Error("FEDERATION_STORE_INITIALIZE_FAILED");
    }
    opened = true;
    return snapshot();
  }

  function snapshot() {
    requireOpen();
    const summary = summarize(state);
    const latestReceipts = {};
    for (const provider of ["github", "gitlab"]) {
      latestReceipts[provider] = [...state.receipts].reverse().find(item => item.provider === provider) ?? null;
    }
    return deepFreeze({
      name: "KRATT PRIME — FEDERATED REPOSITORY EVIDENCE BRIDGE",
      schemaVersion: STORE_SCHEMA,
      checkpoint: normalizedPins.checkpoint,
      revision: state.revision,
      updatedAt: state.updatedAt,
      status: summary.status,
      mode: "READ_ONLY_EVIDENCE_RECONCILIATION",
      providerAdaptersConfigured: Boolean(providers?.github?.readCandidate || providers?.gitlab?.readCandidate),
      externalConnections: summary.verifiedProviderObservations > 0,
      externalWrites: false,
      externalEvidenceRegistryWrites: Boolean(registryWriter),
      goliathRegistryConfigured: Boolean(registryWriter),
      runtimeAuthority: "NONE",
      productionAdmission: "DENY",
      policy: {
        providerWritesEnabled: false,
        providerMethods: ["readCandidate"],
        evidenceRegistryWriteEnabled: Boolean(registryWriter),
        independentVerificationRequired: true,
        secretPersistence: false,
        protectedMainMutation: false,
        mergeAllowed: false,
        deploymentAllowed: false,
      },
      summary,
      pins: clone(normalizedPins),
      latestReceipts,
      recentAttempts: state.attempts.slice(-32),
    });
  }

  async function reconcile() {
    requireOpen();
    if (inFlight) return deepFreeze({
      status: "BUSY",
      reason: "FEDERATION_RECONCILIATION_IN_PROGRESS",
      snapshot: snapshot(),
    });
    inFlight = true;
    try {
      const results = {};
      const registryReceipts = {};
      for (const provider of ["github", "gitlab"]) {
        const adapter = providers?.[provider];
        if (!adapter || typeof adapter.readCandidate !== "function") {
          results[provider] = { status: "UNAVAILABLE", reason: "READ_PROVIDER_NOT_CONFIGURED" };
          await recordAttempt(provider, "UNAVAILABLE", "READ_PROVIDER_NOT_CONFIGURED");
          continue;
        }
        if (typeof verifyObservation !== "function") {
          results[provider] = { status: "UNAVAILABLE", reason: "INDEPENDENT_VERIFIER_NOT_CONFIGURED" };
          await recordAttempt(provider, "UNAVAILABLE", "INDEPENDENT_VERIFIER_NOT_CONFIGURED");
          continue;
        }
        try {
          const pin = normalizedPins.repositories[provider];
          const raw = await adapter.readCandidate(deepFreeze(clone(pin)));
          if (containsSecretKey(raw)) throw new TypeError("FEDERATION_SECRET_FIELD_REJECTED");
          const observation = normalizeObservation(raw, pin, now, true);
          const verificationResult = await verifyObservation(deepFreeze({
            provider, observation, pin,
          }));
          const verified = verificationResult === true ||
            (isRecord(verificationResult) && verificationResult.verified === true &&
             verificationResult.provider === provider);
          if (!verified) throw new TypeError("FEDERATION_PROVIDER_PROVENANCE_NOT_VERIFIED");
          const identityAssertionId = isRecord(verificationResult) &&
            verificationResult.provider === "gitlab" &&
            typeof verificationResult.identityAssertionId === "string" &&
            /^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(verificationResult.identityAssertionId)
              ? verificationResult.identityAssertionId : null;

          const observationDigest = sha256(canonical(observation));
          const receiptId = sha256(provider + "\n" + observationDigest);
          const receipt = deepFreeze({
            receiptId,
            provider,
            observationDigest,
            observation,
            verifiedAt: new Date(timeValue(now)).toISOString(),
            verifier: verifierName,
            candidateStatus: classifyPipeline(observation.pipeline.status),
          });
          const duplicate = state.receipts.some(item => item.receiptId === receiptId);
          if (!duplicate) await persist({
            ...state,
            receipts: [...state.receipts, receipt],
          });

          let registry = { status: "NOT_CONFIGURED" };
          if (registryWriter) {
            try {
              registry = await registryWriter.recordObservation({
                provider, pin, observation, observationDigest, receiptId,
                verifier: verifierName, identityAssertionId,
              });
              if (registry?.status === "ACCEPTED" && registry.observationId) {
                registryReceipts[provider] = registry.observationId;
              } else {
                registry = { status: "DENY", reason: "REGISTRY_RECEIPT_NOT_ACCEPTED" };
              }
            } catch {
              registry = { status: "DENY", reason: "REGISTRY_WRITE_FAILED" };
            }
          }
          results[provider] = {
            status: "VERIFIED",
            duplicate,
            receiptId,
            candidateStatus: receipt.candidateStatus,
            pipelineStatus: observation.pipeline.status,
            failureReason: observation.pipeline.failureReason,
            registry,
          };
        } catch (error) {
          const message = error?.message ?? "";
          const reason = message === "FEDERATION_CANDIDATE_PIN_MISMATCH"
            ? "CANDIDATE_PIN_MISMATCH"
            : message === "FEDERATION_PIPELINE_EVIDENCE_INVALID"
              ? "PIPELINE_EVIDENCE_INVALID"
              : message === "FEDERATION_PROVIDER_PROVENANCE_NOT_VERIFIED"
                ? "PROVIDER_PROVENANCE_NOT_VERIFIED"
                : message === "FEDERATION_SECRET_FIELD_REJECTED"
                  ? "SECRET_FIELD_REJECTED"
                  : message === "FEDERATION_OBSERVATION_TIME_INVALID"
                    ? "OBSERVATION_TIME_INVALID"
                    : message.startsWith("FEDERATION_")
                      ? "OBSERVATION_REJECTED" : "PROVIDER_READ_OR_VERIFIER_FAILED";
          results[provider] = { status: "DENY", reason };
          await recordAttempt(provider, "DENY", reason);
        }
      }
      let pair = { status: registryWriter ? "WAITING_FOR_BOTH_PROVIDER_OBSERVATIONS" : "NOT_CONFIGURED" };
      if (registryWriter && registryReceipts.github && registryReceipts.gitlab) {
        try {
          pair = await registryWriter.recordPair({
            checkpoint: normalizedPins.checkpoint,
            githubObservationId: registryReceipts.github,
            gitlabObservationId: registryReceipts.gitlab,
            githubReceiptId: [...state.receipts].reverse().find(item => item.provider === "github")?.receiptId,
            gitlabReceiptId: [...state.receipts].reverse().find(item => item.provider === "gitlab")?.receiptId,
            verifier: verifierName,
          });
          if (!pair || pair.status !== "ACCEPTED") {
            pair = { status: "DENY", reason: "REGISTRY_PAIR_NOT_ACCEPTED" };
          }
        } catch {
          pair = { status: "DENY", reason: "REGISTRY_PAIR_WRITE_FAILED" };
        }
      }
      return deepFreeze({
        status: Object.values(results).every(item => item.status === "VERIFIED") ? "OK" : "PARTIAL",
        results,
        registryPair: pair,
        snapshot: snapshot(),
      });
    } finally {
      inFlight = false;
    }
  }

  return Object.freeze({ open, snapshot, reconcile, pins: normalizedPins });
}

/** Volatile append-only store for tests and loopback previews. */
export function createInMemoryFederationEvidenceStore() {
  const entries = [];
  const ids = new Set();
  return Object.freeze({
    async open() { return this; },
    async readAll() { return Object.freeze(entries.map(entry => deepFreeze(clone(entry)))); },
    async put({ idempotencyKey, key, value }) {
      if (typeof idempotencyKey !== "string" ||
          !/^[A-Za-z0-9._:-]{1,160}$/.test(idempotencyKey) ||
          typeof key !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(key)) {
        throw new TypeError("FEDERATION_MEMORY_STORE_KEY_INVALID");
      }
      if (ids.has(idempotencyKey)) return Object.freeze({ ok: true, duplicate: true });
      ids.add(idempotencyKey);
      entries.push({ sequence: entries.length + 1, id: idempotencyKey, key, value: clone(value) });
      return Object.freeze({ ok: true, duplicate: false, sequence: entries.length });
    },
  });
}

function normalizeGitHubPipeline(run, candidateSha, jobs = []) {
  const notObserved = { id: null, jobId: null, sha: null, status: "NOT_OBSERVED", failureReason: null };
  if (!run || !Array.isArray(jobs)) return notObserved;
  const id = String(run.id ?? "");
  const requiredJobs = jobs.filter(job => job && job.allow_failure !== true);
  const candidates = requiredJobs.filter(job =>
    NUMERIC_ID.test(String(job.id ?? "")) &&
    typeof job.name === "string" && job.name.length > 0
  );
  if (!NUMERIC_ID.test(id) || !candidates.length ||
      (run.head_sha ?? candidateSha) !== candidateSha) return notObserved;

  const statusOf = job => {
    const value = job.status === "completed" ? job.conclusion : job.status;
    return value === "success" ? "SUCCESS"
      : value === "failure" ? "FAILED"
        : value === "cancelled" ? "CANCELED"
          : value === "skipped" ? "SKIPPED"
            : value === "in_progress" ? "RUNNING"
              : value === "queued" || value === "requested" ? "PENDING" : "CREATED";
  };
  const ordered = [...candidates].sort((a, b) => {
    const rank = value => value === "FAILED" ? 0
      : value === "CANCELED" ? 1
        : value === "PENDING" ? 2
          : value === "RUNNING" ? 3
            : value === "SKIPPED" ? 4 : 5;
    return rank(statusOf(a)) - rank(statusOf(b)) || String(a.id).localeCompare(String(b.id));
  });
  const selected = ordered[0];
  return {
    id,
    jobId: String(selected.id),
    sha: run.head_sha ?? candidateSha,
    status: statusOf(selected),
    failureReason: null,
  };
}

/** Wraps host-owned GitHub READ methods. No token or mutation method is accepted. */
export function createGitHubReadOnlyCandidateProvider({
  readRepository, readBranch, readPullRequest, readWorkflowRuns = null,
  readWorkflowRunJobs = null,
} = {}) {
  if ([readRepository, readBranch, readPullRequest].some(fn => typeof fn !== "function") ||
      (readWorkflowRuns !== null && typeof readWorkflowRuns !== "function") ||
      (readWorkflowRunJobs !== null && typeof readWorkflowRunJobs !== "function")) {
    throw new TypeError("GITHUB_READ_ONLY_PROVIDER_CONTRACT_INVALID");
  }
  return Object.freeze({
    async readCandidate(pin) {
      if (pin.provider !== "github") throw new TypeError("GITHUB_PROVIDER_PIN_REQUIRED");
      const [repository, sourceBranch, baseBranch, mainBranch, pullRequest] = await Promise.all([
        readRepository(pin.repositoryId),
        readBranch(pin.candidate.branch),
        readBranch(pin.candidate.baseBranch),
        readBranch(pin.defaultBranch),
        readPullRequest(pin.candidate.number),
      ]);
      let runs = [];
      if (readWorkflowRuns) {
        const response = await readWorkflowRuns(pin.candidate.branch, pin.candidate.sha);
        runs = Array.isArray(response) ? response : response?.workflow_runs ?? [];
      }
      const exactRuns = runs.filter(run => run?.head_sha === pin.candidate.sha);
      exactRuns.sort((a, b) => Date.parse(b.updated_at ?? 0) - Date.parse(a.updated_at ?? 0));
      const selectedRun = exactRuns[0] ?? null;
      let workflowJobs = [];
      if (selectedRun && readWorkflowRunJobs) {
        const response = await readWorkflowRunJobs(selectedRun.id);
        workflowJobs = Array.isArray(response) ? response : response?.jobs ?? [];
      }
      const pullBaseSha = pullRequest?.base?.sha ?? baseBranch?.commit?.sha ?? "";
      return {
        schemaVersion: SCHEMA,
        provider: "github",
        repositoryId: String(repository?.id ?? ""),
        repositoryPath: repository?.full_name ?? "",
        defaultBranch: repository?.default_branch ?? "",
        protectedMainSha: mainBranch?.commit?.sha ?? "",
        candidate: {
          kind: "pull_request",
          number: Number(pullRequest?.number),
          state: pullRequest?.state === "open" ? "open" : "closed",
          draft: pullRequest?.draft === true,
          merged: pullRequest?.merged === true,
          branch: pullRequest?.head?.ref ?? sourceBranch?.name ?? "",
          headSha: pullRequest?.head?.sha ?? sourceBranch?.commit?.sha ?? "",
          baseBranch: pullRequest?.base?.ref ?? "",
          baseSha: pullBaseSha,
        },
        pipeline: normalizeGitHubPipeline(selectedRun, pin.candidate.sha, workflowJobs),
        observedAt: new Date().toISOString(),
      };
    },
  });
}

function normalizeGitLabPipeline(pipeline, candidateSha, jobs = []) {
  const notObserved = { id: null, jobId: null, sha: null, status: "NOT_OBSERVED", failureReason: null };
  if (!pipeline || !Array.isArray(jobs)) return notObserved;
  const id = String(pipeline.id ?? "");
  const usableJobs = jobs.filter(job =>
    job && job.allow_failure !== true && NUMERIC_ID.test(String(job.id ?? ""))
  );
  if (!NUMERIC_ID.test(id) || !usableJobs.length ||
      (pipeline.sha ?? candidateSha) !== candidateSha) return notObserved;

  // The GOLIATH GitLab identity assertion is issued inside this exact job.
  // Never bind a provider assertion to the PostgreSQL test job (or to whichever
  // failed job happens to appear first in the provider response).
  const identityJob = usableJobs.find(job =>
    job.name === "wp05_v256_live_oidc_identity"
  );
  if (!identityJob) return notObserved;

  const quotaJob = usableJobs.find(job =>
    job.failure_reason === "ci_quota_exceeded" || job.failureReason === "ci_quota_exceeded"
  );
  const selected = identityJob;
  const statusMap = {
    success: "SUCCESS", failed: "FAILED", failure: "FAILED",
    canceled: "CANCELED", cancelled: "CANCELED", skipped: "SKIPPED",
    running: "RUNNING", in_progress: "RUNNING", pending: "PENDING",
    created: "CREATED", preparing: "PENDING", scheduled: "PENDING",
    waiting_for_resource: "PENDING", manual: "PENDING",
  };
  return {
    id,
    jobId: String(selected.id),
    sha: pipeline.sha ?? candidateSha,
    status: statusMap[pipeline.status] ?? "BLOCKED",
    failureReason: selected.failure_reason ?? selected.failureReason ??
      pipeline.failure_reason ?? pipeline.failureReason ??
      (quotaJob ? "ci_quota_exceeded" : null),
  };
}

/** Wraps host-owned GitLab READ methods. A quota failure remains a blocked receipt. */
export function createGitLabReadOnlyCandidateProvider({
  readProject, readBranch, readMergeRequest, readPipeline = null, readPipelineJobs = null,
} = {}) {
  if ([readProject, readBranch, readMergeRequest].some(fn => typeof fn !== "function") ||
      (readPipeline !== null && typeof readPipeline !== "function") ||
      (readPipelineJobs !== null && typeof readPipelineJobs !== "function")) {
    throw new TypeError("GITLAB_READ_ONLY_PROVIDER_CONTRACT_INVALID");
  }
  return Object.freeze({
    async readCandidate(pin) {
      if (pin.provider !== "gitlab") throw new TypeError("GITLAB_PROVIDER_PIN_REQUIRED");
      const [project, sourceBranch, targetBranch, mainBranch, mergeRequest] = await Promise.all([
        readProject(pin.repositoryId),
        readBranch(pin.candidate.branch),
        readBranch(pin.candidate.baseBranch),
        readBranch(pin.defaultBranch),
        readMergeRequest(pin.candidate.number),
      ]);
      let pipeline = mergeRequest?.head_pipeline ?? null;
      let jobs = [];
      if (pipeline && readPipeline) pipeline = await readPipeline(pipeline.id);
      if (pipeline && readPipelineJobs) jobs = await readPipelineJobs(pipeline.id);
      if (!Array.isArray(jobs)) jobs = jobs?.data ?? [];
      return {
        schemaVersion: SCHEMA,
        provider: "gitlab",
        repositoryId: String(project?.id ?? ""),
        repositoryPath: project?.path_with_namespace ?? "",
        defaultBranch: project?.default_branch ?? "",
        protectedMainSha: mainBranch?.commit?.id ?? "",
        candidate: {
          kind: "merge_request",
          number: Number(mergeRequest?.iid),
          state: mergeRequest?.state === "opened" ? "open" : "closed",
          draft: mergeRequest?.draft === true || mergeRequest?.work_in_progress === true,
          merged: Boolean(mergeRequest?.merged_at),
          branch: mergeRequest?.source_branch ?? sourceBranch?.name ?? "",
          headSha: mergeRequest?.sha ?? sourceBranch?.commit?.id ?? "",
          baseBranch: mergeRequest?.target_branch ?? "",
          baseSha: targetBranch?.commit?.id ?? "",
        },
        pipeline: normalizeGitLabPipeline(pipeline, pin.candidate.sha, jobs),
        observedAt: new Date().toISOString(),
      };
    },
  });
}


/**
 * Optional GOLIATH PostgreSQL evidence-registry writer.
 *
 * The caller injects a PostgreSQL pool configured for the restricted
 * goliath_trust_gateway capability role. This adapter invokes only the two
 * SECURITY DEFINER registration functions; it never creates roles, grants,
 * policies or credentials. A database connection is not created by default.
 */
export function createGoliathFederationRegistryWriter({
  pool,
  registeredBy = "KRATT_PRIME_FEDERATION_BRIDGE",
} = {}) {
  if (!pool || typeof pool.query !== "function") {
    throw new TypeError("GOLIATH_FEDERATION_TRUST_GATEWAY_POOL_REQUIRED");
  }
  if (typeof registeredBy !== "string" ||
      !/^[A-Za-z0-9._:/-]{3,512}$/.test(registeredBy)) {
    throw new TypeError("GOLIATH_FEDERATION_REGISTERED_BY_INVALID");
  }

  let contractPromise = null;

  async function verifyConnection() {
    if (!contractPromise) {
      contractPromise = (async () => {
        const response = await pool.query(`
          SELECT
            session_user::text AS session_user,
            current_user::text AS current_user,
            current_setting('server_version_num')::integer AS server_version_num,
            COALESCE((
              SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()
            ),false) AS tls_enabled,
            role_row.rolcanlogin AS can_login,
            role_row.rolsuper AS is_superuser,
            role_row.rolcreatedb AS can_createdb,
            role_row.rolcreaterole AS can_createrole,
            role_row.rolinherit AS can_inherit,
            pg_catalog.pg_has_role(
              session_user,'goliath_trust_gateway'::name,'MEMBER'
            ) AS trust_gateway_member,
            pg_catalog.has_function_privilege(
              session_user,
              'goliath_control.register_federated_repository_observation_v1(jsonb)',
              'EXECUTE'
            ) AS can_register_observation,
            pg_catalog.has_function_privilege(
              session_user,
              'goliath_control.register_federated_repository_pair_v1(jsonb)',
              'EXECUTE'
            ) AS can_register_pair,
            NOT pg_catalog.has_table_privilege(
              session_user,'goliath_control.federated_repository_observations','SELECT'
            ) AS no_observation_table_read,
            NOT pg_catalog.has_table_privilege(
              session_user,'goliath_control.federated_repository_observations','INSERT'
            ) AS no_observation_table_insert,
            NOT pg_catalog.has_table_privilege(
              session_user,'goliath_control.federated_repository_pairs','SELECT'
            ) AS no_pair_table_read,
            NOT pg_catalog.has_table_privilege(
              session_user,'goliath_control.federated_repository_pairs','INSERT'
            ) AS no_pair_table_insert
          FROM pg_catalog.pg_roles AS role_row
          WHERE role_row.rolname=session_user
        `);
        const row = response?.rows?.[0];
        const safeLogin = row &&
          typeof row.session_user === "string" &&
          row.session_user === row.current_user &&
          row.can_login === true &&
          row.is_superuser === false &&
          row.can_createdb === false &&
          row.can_createrole === false &&
          row.can_inherit === true;
        const safeDatabase = row &&
          Number.isInteger(Number(row.server_version_num)) &&
          Number(row.server_version_num) >= 170000 &&
          Number(row.server_version_num) < 180000 &&
          row.tls_enabled === true;
        const safeCapability = row &&
          row.trust_gateway_member === true &&
          row.can_register_observation === true &&
          row.can_register_pair === true;
        const noDirectTableAccess = row &&
          row.no_observation_table_read === true &&
          row.no_observation_table_insert === true &&
          row.no_pair_table_read === true &&
          row.no_pair_table_insert === true;
        if (!safeLogin || !safeDatabase || !safeCapability || !noDirectTableAccess) {
          throw new Error("GOLIATH_FEDERATION_DB_CONTRACT_INVALID");
        }
        return Object.freeze({
          verified: true,
          sessionUser: row.session_user,
          postgresMajor: 17,
          tlsEnabled: true,
          capabilityRole: "goliath_trust_gateway",
          directTableAccess: false,
        });
      })().catch(error => {
        contractPromise = null;
        throw error?.message === "GOLIATH_FEDERATION_DB_CONTRACT_INVALID"
          ? error : new Error("GOLIATH_FEDERATION_DB_CONTRACT_CHECK_FAILED");
      });
    }
    return contractPromise;
  }

  async function queryJson(sql, record) {
    await verifyConnection();
    const response = await pool.query(sql, [JSON.stringify(record)]);
    const row = response?.rows?.[0];
    const value = row?.result ?? row?.register_federated_repository_observation_v1 ??
      row?.register_federated_repository_pair_v1;
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    if (!isRecord(parsed)) throw new Error("GOLIATH_FEDERATION_DB_RESULT_INVALID");
    if (parsed.verdict !== "ACCEPTED") {
      throw new Error("GOLIATH_FEDERATION_DB_DENIED:" + String(parsed.reason_code ?? "UNKNOWN"));
    }
    return parsed;
  }

  async function recordObservation({
    provider, pin, observation, observationDigest, receiptId, verifier, identityAssertionId,
  }) {
    if (!["github", "gitlab"].includes(provider) || pin.provider !== provider ||
        !SHA.test(observationDigest) || !SHA.test(receiptId) ||
        typeof verifier !== "string" || !/^[A-Za-z0-9._:/-]{3,512}$/.test(verifier)) {
      throw new TypeError("GOLIATH_FEDERATION_OBSERVATION_INPUT_INVALID");
    }
    // GitHub is deliberately PINNED_UNVERIFIED in the GOLIATH registry
    // until its OIDC issuer/audience/claim adapter is separately accepted.
    // Preserve its full workflow/job receipt in the local PrimeStore, but do
    // not claim that GitHub pipeline metadata is provider-authenticated in
    // the GOLIATH SQL registry.
    const pipeline = provider === "github"
      ? { id: null, jobId: null, sha: null, status: "NOT_OBSERVED", failureReason: null }
      : observation.pipeline;
    const notObserved = pipeline.status === "NOT_OBSERVED";
    if (provider === "gitlab" && !notObserved &&
        (!NUMERIC_ID.test(pipeline.id ?? "") || !NUMERIC_ID.test(pipeline.jobId ?? "") ||
         pipeline.sha !== pin.candidate.sha)) {
      throw new TypeError("GOLIATH_FEDERATION_PIPELINE_JOB_BINDING_REQUIRED");
    }

    const providerVerified = provider === "gitlab" &&
      typeof identityAssertionId === "string" &&
      /^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(identityAssertionId);
    const observationId = "obs:" + provider + ":" + observationDigest;
    const record = {
      observation_id: observationId,
      checkpoint: "OMEGA-V25.6",
      provider,
      repository_id: pin.repositoryId,
      repository_path: pin.repositoryPath,
      default_branch: pin.defaultBranch,
      protected_main_sha: pin.protectedMainSha,
      change_kind: observation.candidate.kind,
      change_number: String(observation.candidate.number),
      candidate_branch: observation.candidate.branch,
      candidate_sha: observation.candidate.headSha,
      base_branch: observation.candidate.baseBranch,
      base_sha: observation.candidate.baseSha,
      pipeline_id: notObserved ? "" : pipeline.id,
      pipeline_job_id: notObserved ? "" : pipeline.jobId,
      pipeline_sha: notObserved ? "" : pipeline.sha,
      pipeline_status: pipeline.status,
      failure_reason: pipeline.failureReason ?? "",
      observed_at: observation.observedAt,
      verification_status: providerVerified ? "PROVIDER_VERIFIED" : "PINNED_UNVERIFIED",
      identity_assertion_id: providerVerified ? identityAssertionId : "",
      verifier_identity: verifier,
      observation_digest: observationDigest,
    };
    const accepted = await queryJson(
      "SELECT goliath_control.register_federated_repository_observation_v1($1::jsonb) AS result",
      record,
    );
    return {
      status: "ACCEPTED",
      observationId,
      verificationStatus: accepted.verification_status,
      pipelineStatus: accepted.pipeline_status,
      idempotent: accepted.idempotent === true,
    };
  }

  async function recordPair({
    checkpoint, githubObservationId, gitlabObservationId,
    githubReceiptId, gitlabReceiptId, verifier,
  }) {
    if (checkpoint !== "OMEGA-V25.6" ||
        !/^obs:github:[a-f0-9]{64}$/.test(githubObservationId ?? "") ||
        !/^obs:gitlab:[a-f0-9]{64}$/.test(gitlabObservationId ?? "") ||
        !SHA.test(githubReceiptId ?? "") || !SHA.test(gitlabReceiptId ?? "") ||
        !/^[A-Za-z0-9._:/-]{3,512}$/.test(verifier ?? "")) {
      throw new TypeError("GOLIATH_FEDERATION_PAIR_INPUT_INVALID");
    }
    const pairDigest = sha256(canonical({
      checkpoint, githubObservationId, gitlabObservationId,
      githubReceiptId, gitlabReceiptId, verifier,
    }));
    const pairId = "pair:v26:" + pairDigest;
    const record = {
      pair_id: pairId,
      checkpoint,
      github_observation_id: githubObservationId,
      gitlab_observation_id: gitlabObservationId,
      pair_digest: pairDigest,
      registered_by: registeredBy + ":" + verifier,
    };
    const accepted = await queryJson(
      "SELECT goliath_control.register_federated_repository_pair_v1($1::jsonb) AS result",
      record,
    );
    return {
      status: "ACCEPTED",
      pairId,
      pairStatus: accepted.pair_status,
      idempotent: accepted.idempotent === true,
    };
  }

  return Object.freeze({ recordObservation, recordPair, verifyConnection });
}

 /**
  * Creates the PostgreSQL 17 evidence sink only when an operator explicitly
  * enables it. Connection material is read from the process environment and is
  * never returned, logged, copied into evidence or stored in PrimeStore.
  *
  * Required environment:
  *   KRATT_ENABLE_GOLIATH_EVIDENCE_SINK=true
  *   GOLIATH_DATABASE_URL=postgresql://...
  *   GOLIATH_DATABASE_TLS=require
  *
  * The login must be a restricted LOGIN role with inherited membership in the
  * NOLOGIN goliath_trust_gateway role and no direct table privileges.
  */
export async function createGoliathFederationRegistryWriterFromEnvironment({
  env = process.env,
  Pool = null,
  registeredBy = "KRATT_PRIME_FEDERATION_BRIDGE",
} = {}) {
  if (env.KRATT_ENABLE_GOLIATH_EVIDENCE_SINK !== "true") return null;
  const connectionString = env.GOLIATH_DATABASE_URL;
  if (typeof connectionString !== "string" ||
      !/^postgres(?:ql)?:\/\//i.test(connectionString) ||
      env.GOLIATH_DATABASE_TLS !== "require") {
    throw new TypeError("GOLIATH_FEDERATION_DB_ENVIRONMENT_INVALID");
  }

  let PoolConstructor = Pool;
  if (PoolConstructor === null) {
    const postgres = await import("pg");
    PoolConstructor = postgres.Pool;
  }
  if (typeof PoolConstructor !== "function") {
    throw new TypeError("GOLIATH_FEDERATION_PG_POOL_CONSTRUCTOR_INVALID");
  }

  const pool = new PoolConstructor({
    connectionString,
    ssl: { rejectUnauthorized: true },
    max: 2,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    application_name: "kratt-prime-federation-evidence",
  });
  const writer = createGoliathFederationRegistryWriter({ pool, registeredBy });
  try {
    const connection = await writer.verifyConnection();
    return Object.freeze({
      recordObservation: writer.recordObservation,
      recordPair: writer.recordPair,
      verifyConnection: writer.verifyConnection,
      connection,
      async close() {
        await pool.end();
      },
    });
  } catch {
    try { await pool.end(); } catch { /* do not expose connection details */ }
    throw new Error("GOLIATH_FEDERATION_DB_BOOTSTRAP_FAILED");
  }
}
