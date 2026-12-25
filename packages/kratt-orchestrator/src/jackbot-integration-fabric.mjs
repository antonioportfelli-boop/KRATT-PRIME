import { randomUUID } from "node:crypto";
import { INTEGRATION_STATES } from "../../kratt-core/src/integration-registry.mjs";

const SCHEMA_VERSION = "kratt-jackbot-fabric/v2";
const LEGACY_SCHEMA_VERSION = "kratt-jackbot-fabric/v1";
const STORE_KEY = "jackbot-fabric-state";
const SAFE_ID = /^[a-z][a-z0-9._:-]{1,127}$/;
const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,255}$/;
const SAFE_EVENT = /^[a-z][a-z0-9._-]{1,95}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const SECRET_KEY = /(^|[_-])(secret|access.?token|refresh.?token|password|private.?key|authorization|client.?secret)$/i;
const CONNECTION_STATES = new Set(["DISCOVERED", "AUTHENTICATED", "CONNECTED_UNVERIFIED", "VERIFIED_READ_ONLY", "DISABLED", "BLOCKED", "ERROR", "UNKNOWN"]);
const BINDING_STATES = Object.freeze([
  "WAITING_FOR_CONNECTION_VERIFICATION",
  "WAITING_FOR_SOURCE_VERIFICATION",
  "WAITING_FOR_RUNTIME_POLL_WORKER",
  "READY_FOR_HOST_ACTIVATION",
  "DISABLED",
  "ERROR",
]);
const SINKS = new Set(["jackbot:scm-activity", "jackbot:integration-events", "kratt:orchestrator.journal", "steel:fabric.ack"]);
const TRANSPORTS = new Set(["POLL", "WEBHOOK", "IN_PROCESS", "FABRIC_ACK"]);
const DELIVERY_OUTCOMES = new Set(["ACKED", "RETRYABLE_FAILURE", "PERMANENT_FAILURE", "RECONCILE"]);
const WRITE_CAPABILITIES = Object.freeze([]);

function isRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasSecretLikeKey(value, seen = new WeakSet()) {
  if (!value || typeof value !== "object") return false;
  if (seen.has(value)) return true;
  seen.add(value);
  if (Array.isArray(value)) return value.some(item => hasSecretLikeKey(item, seen));
  return Object.entries(value).some(([key, child]) =>
    SECRET_KEY.test(key) || hasSecretLikeKey(child, seen)
  );
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function clone(value) {
  return structuredClone(value);
}

function uniqueStrings(value, pattern = SAFE_REF, maximum = 128) {
  return Array.isArray(value) && value.length <= maximum &&
    value.every(item => typeof item === "string" && pattern.test(item)) &&
    new Set(value).size === value.length;
}

function validTime(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function timestamp(now) {
  const value = now();
  const parsed = value instanceof Date ? value.getTime()
    : typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(parsed)) throw new TypeError("JACKBOT_FABRIC_CLOCK_INVALID");
  return new Date(parsed).toISOString();
}

function normalizeTarget(target) {
  if (!isRecord(target) || hasSecretLikeKey(target)) throw new TypeError("JACKBOT_TARGET_INVALID");
  const keys = Object.keys(target).sort().join(",");
  if (keys !== "defaultBranch,kind,targetRef,visibility") throw new TypeError("JACKBOT_TARGET_SHAPE_INVALID");
  if (!SAFE_REF.test(target.targetRef) ||
      !["repository", "gitlab-project"].includes(target.kind) ||
      !["main", "master", "trunk", "other"].includes(target.defaultBranch) ||
      !["public", "private", "internal", "unknown"].includes(target.visibility)) {
    throw new TypeError("JACKBOT_TARGET_VALUE_INVALID");
  }
  return deepFreeze({ ...target });
}

function normalizeConnection(input) {
  if (!isRecord(input) || hasSecretLikeKey(input)) throw new TypeError("JACKBOT_CONNECTION_SHAPE_INVALID");
  const allowed = [
    "connectionId", "provider", "accountRef", "displayName", "apiOrigin", "state",
    "readCapabilities", "writeCapabilities", "targets", "credentialRef", "evidence",
    "disabledReason",
  ];
  if (Object.keys(input).some(key => !allowed.includes(key))) throw new TypeError("JACKBOT_CONNECTION_FIELD_UNKNOWN");
  const {
    connectionId, provider, accountRef, displayName, apiOrigin, state,
    readCapabilities, writeCapabilities, targets, credentialRef = null,
    evidence = null, disabledReason = null,
  } = input;
  if (typeof connectionId !== "string" || !SAFE_ID.test(connectionId) ||
      typeof provider !== "string" || !SAFE_ID.test(provider) ||
      typeof accountRef !== "string" || !SAFE_REF.test(accountRef) ||
      typeof displayName !== "string" || !displayName.trim() || displayName.length > 160 ||
      typeof apiOrigin !== "string" || !/^https:\/\/[a-z0-9.-]+(?::443)?$/.test(apiOrigin) ||
      !CONNECTION_STATES.has(state) || !INTEGRATION_STATES.includes(state) ||
      !uniqueStrings(readCapabilities, SAFE_ID, 64) ||
      !uniqueStrings(writeCapabilities, SAFE_ID, 32) ||
      writeCapabilities.length !== 0 ||
      !Array.isArray(targets) || targets.length < 1 || targets.length > 32 ||
      (credentialRef !== null && (typeof credentialRef !== "string" || !SAFE_REF.test(credentialRef))) ||
      (disabledReason !== null && (typeof disabledReason !== "string" || disabledReason.length > 256))) {
    throw new TypeError("JACKBOT_CONNECTION_INVALID");
  }
  const normalizedTargets = targets.map(normalizeTarget);
  if (new Set(normalizedTargets.map(item => item.targetRef)).size !== normalizedTargets.length) {
    throw new TypeError("JACKBOT_CONNECTION_TARGET_DUPLICATE");
  }
  if (evidence !== null && !isRecord(evidence)) throw new TypeError("JACKBOT_CONNECTION_EVIDENCE_INVALID");
  return deepFreeze({
    connectionId, provider, accountRef, displayName, apiOrigin, state,
    readCapabilities: [...readCapabilities].sort(),
    writeCapabilities: [],
    targets: normalizedTargets,
    credentialRef,
    evidence: evidence === null ? null : clone(evidence),
    disabledReason,
  });
}

function normalizeBinding(input, connection) {
  if (!isRecord(input) || hasSecretLikeKey(input)) throw new TypeError("JACKBOT_BINDING_SHAPE_INVALID");
  const allowed = [
    "bindingId", "connectionId", "sourceRef", "targetRef", "eventTypes", "transport",
    "cursorStrategy", "correlationKey", "dedupeKey", "schemaVersion",
    "deliveryMode", "pollIntervalMs", "requiredScopes", "state",
  ];
  if (Object.keys(input).some(key => !allowed.includes(key))) throw new TypeError("JACKBOT_BINDING_FIELD_UNKNOWN");
  const {
    bindingId, connectionId, sourceRef, targetRef, eventTypes, transport,
    cursorStrategy, correlationKey, dedupeKey, schemaVersion = "kratt-scm-event/v1",
    deliveryMode = "AT_LEAST_ONCE", pollIntervalMs = 60_000,
    requiredScopes = [], state = "WAITING_FOR_CONNECTION_VERIFICATION",
  } = input;
  if (typeof bindingId !== "string" || !SAFE_ID.test(bindingId) ||
      connectionId !== connection.connectionId ||
      !connection.targets.some(item => item.targetRef === sourceRef) ||
      !SINKS.has(targetRef) ||
      !uniqueStrings(eventTypes, SAFE_EVENT, 64) || eventTypes.length === 0 ||
      !TRANSPORTS.has(transport) ||
      typeof cursorStrategy !== "string" || !/^[a-z][a-z0-9_+.-]{1,95}$/.test(cursorStrategy) ||
      typeof correlationKey !== "string" || !/^[a-z][a-z0-9_+.-]{1,127}$/.test(correlationKey) ||
      typeof dedupeKey !== "string" || !/^[a-z][a-z0-9_+.-]{1,127}$/.test(dedupeKey) ||
      schemaVersion !== "kratt-scm-event/v1" ||
      deliveryMode !== "AT_LEAST_ONCE" ||
      !Number.isInteger(pollIntervalMs) || pollIntervalMs < 5_000 || pollIntervalMs > 86_400_000 ||
      !uniqueStrings(requiredScopes, SAFE_ID, 64) ||
      !BINDING_STATES.includes(state)) {
    throw new TypeError("JACKBOT_BINDING_INVALID");
  }
  return deepFreeze({
    bindingId, connectionId, sourceRef, targetRef, eventTypes: [...eventTypes].sort(),
    transport, cursorStrategy, correlationKey, dedupeKey, schemaVersion,
    deliveryMode, pollIntervalMs, requiredScopes: [...requiredScopes].sort(), state,
  });
}

const GITLAB_PROJECT_TARGETS = Object.freeze([
  { targetRef: "gitlab:86875467/goliath-os-demo2/steel-3xtrinity-corporation-official-music-software", kind: "gitlab-project", defaultBranch: "main", visibility: "private" },
  { targetRef: "gitlab:86546326/goliath-os1/steel-3xtrinity-corporation-official-music-software", kind: "gitlab-project", defaultBranch: "main", visibility: "private" },
  { targetRef: "gitlab:86121543/goliath-os1/goliath-os", kind: "gitlab-project", defaultBranch: "main", visibility: "private" },
  { targetRef: "gitlab:85678631/ARHIDEKT/my-side-project", kind: "gitlab-project", defaultBranch: "main", visibility: "private" },
  { targetRef: "gitlab:82516839/goliath-os-demo2/goliath", kind: "gitlab-project", defaultBranch: "main", visibility: "private" },
  { targetRef: "gitlab:82516725/ARHIDEKT/goliath", kind: "gitlab-project", defaultBranch: "main", visibility: "private" },
  { targetRef: "gitlab:82516401/3xtrinity/goliath-os-2", kind: "gitlab-project", defaultBranch: "master", visibility: "private" },
  { targetRef: "gitlab:82142682/ARHIDEKT/auto-deploy-image", kind: "gitlab-project", defaultBranch: "master", visibility: "public" },
  { targetRef: "gitlab:81627837/goliath-os-demo2/goliath-os", kind: "gitlab-project", defaultBranch: "master", visibility: "private" },
  { targetRef: "gitlab:81619867/ARHIDEKT/goliath-os", kind: "gitlab-project", defaultBranch: "master", visibility: "private" },
  { targetRef: "gitlab:80718519/3xtrinity/goliath-os", kind: "gitlab-project", defaultBranch: "master", visibility: "private" },
].map(target => deepFreeze(target)));

const DEFAULT_CONNECTIONS = Object.freeze([
  {
    connectionId: "github-main",
    provider: "github",
    accountRef: "github-account:antonioportfelli-boop",
    displayName: "GitHub — antonioportfelli-boop",
    apiOrigin: "https://api.github.com",
    state: "DISCOVERED",
    readCapabilities: [
      "github.identity.read", "github.repository.read", "github.branches.read", "github.commits.read", "github.pull-requests.read", "github.workflow-runs.read",
    ],
    writeCapabilities: [],
    credentialRef: null,
    evidence: null,
    disabledReason: null,
    targets: [
      { targetRef: "github:antonioportfelli-boop/KRATT-PRIME", kind: "repository", defaultBranch: "main", visibility: "public" },
      { targetRef: "github:antonioportfelli-boop/FRAME.9", kind: "repository", defaultBranch: "main", visibility: "public" },
      { targetRef: "github:3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-", kind: "repository", defaultBranch: "main", visibility: "public" },
    ],
  },
  {
    connectionId: "gitlab-arhidekt",
    provider: "gitlab",
    accountRef: "gitlab-namespace:ARHIDEKT",
    displayName: "GitLab — ARHIDEKT",
    apiOrigin: "https://gitlab.com",
    state: "DISCOVERED",
    readCapabilities: [
      "gitlab.identity.read", "gitlab.project.read", "gitlab.branches.read", "gitlab.commits.read", "gitlab.merge-requests.read", "gitlab.pipelines.read",
    ],
    writeCapabilities: [],
    credentialRef: null,
    evidence: null,
    disabledReason: null,
    targets: GITLAB_PROJECT_TARGETS,
  },
]);

const DEFAULT_BINDINGS = Object.freeze([
  {
    bindingId: "github-kratt-to-jackbot",
    connectionId: "github-main",
    sourceRef: "github:antonioportfelli-boop/KRATT-PRIME",
    targetRef: "jackbot:scm-activity",
    eventTypes: ["scm.branch.updated", "scm.commit.created", "scm.pull_request.updated", "scm.workflow_run.completed"],
    transport: "POLL",
    cursorStrategy: "provider_updated_at+immutable_id",
    correlationKey: "provider+target+event_id",
    dedupeKey: "provider+target+event_id+event_type",
    schemaVersion: "kratt-scm-event/v1",
    deliveryMode: "AT_LEAST_ONCE",
    pollIntervalMs: 60_000,
    requiredScopes: ["github.repository.read", "github.branches.read", "github.commits.read", "github.pull-requests.read", "github.workflow-runs.read"],
    state: "WAITING_FOR_CONNECTION_VERIFICATION",
  },
  {
    bindingId: "github-frame9-to-jackbot",
    connectionId: "github-main",
    sourceRef: "github:antonioportfelli-boop/FRAME.9",
    targetRef: "jackbot:scm-activity",
    eventTypes: ["scm.branch.updated", "scm.commit.created", "scm.pull_request.updated", "scm.workflow_run.completed"],
    transport: "POLL",
    cursorStrategy: "provider_updated_at+immutable_id",
    correlationKey: "provider+target+event_id",
    dedupeKey: "provider+target+event_id+event_type",
    schemaVersion: "kratt-scm-event/v1",
    deliveryMode: "AT_LEAST_ONCE",
    pollIntervalMs: 60_000,
    requiredScopes: ["github.repository.read", "github.branches.read", "github.commits.read", "github.pull-requests.read", "github.workflow-runs.read"],
    state: "WAITING_FOR_CONNECTION_VERIFICATION",
  },
  {
    bindingId: "github-steel-to-jackbot",
    connectionId: "github-main",
    sourceRef: "github:3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-",
    targetRef: "jackbot:scm-activity",
    eventTypes: ["scm.branch.updated", "scm.commit.created", "scm.pull_request.updated", "scm.workflow_run.completed"],
    transport: "POLL",
    cursorStrategy: "provider_updated_at+immutable_id",
    correlationKey: "provider+target+event_id",
    dedupeKey: "provider+target+event_id+event_type",
    schemaVersion: "kratt-scm-event/v1",
    deliveryMode: "AT_LEAST_ONCE",
    pollIntervalMs: 60_000,
    requiredScopes: ["github.repository.read", "github.branches.read", "github.commits.read", "github.pull-requests.read", "github.workflow-runs.read"],
    state: "WAITING_FOR_CONNECTION_VERIFICATION",
  },
  {
    bindingId: "gitlab-goliath-to-jackbot",
    connectionId: "gitlab-arhidekt",
    sourceRef: "gitlab:86121543/goliath-os1/goliath-os",
    targetRef: "jackbot:scm-activity",
    eventTypes: ["scm.branch.updated", "scm.commit.created", "scm.merge_request.updated", "scm.pipeline.updated"],
    transport: "POLL",
    cursorStrategy: "provider_updated_at+immutable_id",
    correlationKey: "provider+target+event_id",
    dedupeKey: "provider+target+event_id+event_type",
    schemaVersion: "kratt-scm-event/v1",
    deliveryMode: "AT_LEAST_ONCE",
    pollIntervalMs: 60_000,
    requiredScopes: ["gitlab.project.read", "gitlab.branches.read", "gitlab.commits.read", "gitlab.merge-requests.read", "gitlab.pipelines.read"],
    state: "WAITING_FOR_CONNECTION_VERIFICATION",
  },
]);

function initialSnapshot(now) {
  const connections = DEFAULT_CONNECTIONS.map(normalizeConnection);
  const byId = new Map(connections.map(item => [item.connectionId, item]));
  const bindings = DEFAULT_BINDINGS.map(item => normalizeBinding(item, byId.get(item.connectionId)));
  return {
    schemaVersion: SCHEMA_VERSION,
    revision: 0,
    updatedAt: timestamp(now),
    connections,
    bindings,
    deliveries: [],
  };
}

function validatePersistedSnapshot(value) {
  if (!isRecord(value) ||
      ![LEGACY_SCHEMA_VERSION, SCHEMA_VERSION].includes(value.schemaVersion) ||
      !Number.isSafeInteger(value.revision) || value.revision < 1 ||
      !validTime(value.updatedAt) || !Array.isArray(value.connections) ||
      !Array.isArray(value.bindings) || !Array.isArray(value.deliveries) ||
      hasSecretLikeKey(value)) throw new Error("JACKBOT_FABRIC_STORE_SCHEMA_INVALID");

  let migrationRequired = value.schemaVersion !== SCHEMA_VERSION;
  const legacySteelRef = "github:antonioportfelli-boop/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-";
  const canonicalSteelRef = "github:3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-";
  const connections = value.connections.map(item => {
    const upgraded = { ...item };
    if (item.connectionId === "github-main" && item.provider === "github") {
      const existingCapabilities = Array.isArray(item.readCapabilities) ? item.readCapabilities : [];
      if (!existingCapabilities.includes("github.commits.read") || !existingCapabilities.includes("github.pull-requests.read")) {
        migrationRequired = true;
      }
      upgraded.readCapabilities = [...new Set([
        ...existingCapabilities,
        "github.commits.read", "github.pull-requests.read",
      ])];
      if (Array.isArray(item.targets)) {
        const targets = new Map();
        for (const target of item.targets) {
          const next = target.targetRef === legacySteelRef
            ? { ...target, targetRef: canonicalSteelRef, visibility: "public" }
            : target;
          if (target.targetRef === legacySteelRef) migrationRequired = true;
          targets.set(next.targetRef, next);
        }
        upgraded.targets = [...targets.values()];
      }
    }
    if (item.connectionId === "gitlab-arhidekt" && item.provider === "gitlab") {
      const existingCapabilities = Array.isArray(item.readCapabilities) ? item.readCapabilities : [];
      if (!existingCapabilities.includes("gitlab.pipelines.read") ||
          !existingCapabilities.includes("gitlab.commits.read")) migrationRequired = true;
      upgraded.readCapabilities = [...new Set([
        ...existingCapabilities,
        "gitlab.pipelines.read", "gitlab.commits.read",
      ])];
      const existingTargets = Array.isArray(item.targets) ? item.targets : [];
      const targets = new Map(existingTargets.map(target => [target.targetRef, target]));
      for (const target of GITLAB_PROJECT_TARGETS) {
        const previous = targets.get(target.targetRef);
        if (!previous || previous.kind !== target.kind ||
            previous.defaultBranch !== target.defaultBranch || previous.visibility !== target.visibility) {
          migrationRequired = true;
        }
        targets.set(target.targetRef, target);
      }
      upgraded.targets = [...targets.values()];
    }
    return normalizeConnection(upgraded);
  });

  const byId = new Map(connections.map(item => [item.connectionId, item]));
  if (byId.size !== connections.length) throw new Error("JACKBOT_FABRIC_STORE_DUPLICATE_CONNECTION");

  let bindings = value.bindings.map(item => {
    const connection = byId.get(item.connectionId);
    if (!connection) throw new Error("JACKBOT_FABRIC_STORE_BINDING_CONNECTION_MISSING");
    const upgraded = { ...item };
    if (item.connectionId === "github-main" && item.targetRef === "jackbot:scm-activity") {
      if (item.sourceRef === legacySteelRef ||
          !(item.eventTypes ?? []).includes("scm.commit.created") ||
          !(item.requiredScopes ?? []).includes("github.commits.read") ||
          !(item.requiredScopes ?? []).includes("github.pull-requests.read")) migrationRequired = true;
      upgraded.sourceRef = item.sourceRef === legacySteelRef ? canonicalSteelRef : item.sourceRef;
      upgraded.eventTypes = [...new Set([...(item.eventTypes ?? []), "scm.commit.created"])];
      upgraded.requiredScopes = [...new Set([...(item.requiredScopes ?? []), "github.commits.read", "github.pull-requests.read"])];
    }
    if (item.connectionId === "gitlab-arhidekt" && item.targetRef === "jackbot:scm-activity") {
      const projectId = typeof item.sourceRef === "string" && item.sourceRef.startsWith("gitlab:")
        ? item.sourceRef.slice("gitlab:".length).split("/", 1)[0] : null;
      const generatedId = projectId === "85678631" ? "gitlab-arhidekt-to-jackbot"
        : projectId ? "gitlab-project-" + projectId + "-to-jackbot" : null;
      if (generatedId !== null && item.bindingId === generatedId && item.state !== "DISABLED") {
        migrationRequired = true;
        upgraded.state = "DISABLED";
      }
    }
    return normalizeBinding(upgraded, connection);
  });

  // Add the canonical GOLIATH OS event binding to older journals without
  // changing any existing disabled/manual binding. It remains inactive until
  // independent GitLab connection and source evidence have been verified.
  const goliathBindingId = "gitlab-goliath-to-jackbot";
  if (!bindings.some(item => item.bindingId === goliathBindingId)) {
    const gitlabConnection = byId.get("gitlab-arhidekt");
    if (gitlabConnection?.targets.some(item =>
      item.targetRef === "gitlab:86121543/goliath-os1/goliath-os")) {
      bindings = [
        ...bindings,
        normalizeBinding(
          DEFAULT_BINDINGS.find(item => item.bindingId === goliathBindingId),
          gitlabConnection,
        ),
      ];
      migrationRequired = true;
    }
  }

  const bindingIds = new Set();
  for (const binding of bindings) {
    if (bindingIds.has(binding.bindingId)) throw new Error("JACKBOT_FABRIC_STORE_DUPLICATE_BINDING");
    bindingIds.add(binding.bindingId);
  }

  const deliveries = value.deliveries.map(item => {
    if (!isRecord(item) || typeof item.bindingId !== "string" || typeof item.eventId !== "string" ||
        typeof item.correlationId !== "string" || !DIGEST.test(item.payloadDigest) ||
        !Number.isInteger(item.attempt) || !DELIVERY_OUTCOMES.has(item.outcome) ||
        !validTime(item.observedAt)) throw new Error("JACKBOT_FABRIC_STORE_DELIVERY_INVALID");
    return deepFreeze({ ...item });
  });
  const snapshot = deepFreeze({
    schemaVersion: SCHEMA_VERSION,
    revision: value.revision,
    updatedAt: value.updatedAt,
    connections,
    bindings,
    deliveries,
  });
  return Object.freeze({
    snapshot,
    migrated: migrationRequired,
  });
}

/**
 * Append-only connector/binding catalogue for JACKBOT.
 *
 * It stores resource identities, declared READ scopes, event contracts and
 * opaque evidence references only. It never stores credentials or provider payloads.
 * A host-owned probe and independent evidence verifier are required to promote
 * a connector to VERIFIED_READ_ONLY. External writes are not enabled by this fabric.
 */
export function createJackbotIntegrationFabric({
  store,
  now = () => new Date().toISOString(),
  probeConnection = null,
  verifyConnectionEvidence = null,
  maxProbeAgeMs = 5 * 60_000,
  deliveryLimit = 500,
} = {}) {
  if (!store || typeof store.open !== "function" ||
      typeof store.readAll !== "function" || typeof store.put !== "function") {
    throw new TypeError("JACKBOT_FABRIC_STORE_REQUIRED");
  }
  if (typeof now !== "function") throw new TypeError("JACKBOT_FABRIC_CLOCK_REQUIRED");
  if (probeConnection !== null && typeof probeConnection !== "function") throw new TypeError("JACKBOT_PROBE_CONTRACT_INVALID");
  if (verifyConnectionEvidence !== null && typeof verifyConnectionEvidence !== "function") {
    throw new TypeError("JACKBOT_EVIDENCE_VERIFIER_INVALID");
  }
  if (!Number.isSafeInteger(maxProbeAgeMs) || maxProbeAgeMs < 1_000 || maxProbeAgeMs > 7 * 24 * 60 * 60_000 ||
      !Number.isInteger(deliveryLimit) || deliveryLimit < 1 || deliveryLimit > 10_000) {
    throw new TypeError("JACKBOT_FABRIC_LIMIT_INVALID");
  }

  let state = null;
  let opened = false;

  function requireOpen() {
    if (!opened || !state) throw new Error("JACKBOT_FABRIC_NOT_OPEN");
  }

  async function persist(next) {
    const updated = deepFreeze({
      ...next,
      revision: state.revision + 1,
      updatedAt: timestamp(now),
    });
    const stored = await store.put({
      idempotencyKey: "jackbot-fabric-" + updated.revision,
      key: STORE_KEY,
      value: updated,
    });
    if (!stored || stored.ok !== true) throw new Error("JACKBOT_FABRIC_PERSIST_FAILED");
    state = updated;
    return updated;
  }

  function effectiveConnection(connection) {
    const observedNow = Date.parse(timestamp(now));
    const evidenceObservedAt = Date.parse(connection.evidence?.observedAt);
    const evidenceExpiresAt = Date.parse(connection.evidence?.expiresAt);
    const evidenceFresh = isRecord(connection.evidence) &&
      Number.isFinite(evidenceObservedAt) && evidenceObservedAt <= observedNow &&
      Number.isFinite(evidenceExpiresAt) && evidenceExpiresAt > observedNow;
    const readReady = connection.state === "VERIFIED_READ_ONLY" && evidenceFresh;
    const health = connection.state === "VERIFIED_READ_ONLY" && !evidenceFresh &&
      Number.isFinite(evidenceExpiresAt) && evidenceExpiresAt <= observedNow
      ? "STALE"
      : readReady ? "VERIFIED_READ_ONLY" : connection.state === "VERIFIED_READ_ONLY" ? "UNVERIFIED" : connection.state;
    return deepFreeze({
      ...connection,
      health,
      readReady,
      writeReady: false,
    });
  }

  async function revalidatePersistedConnectionEvidence(connection) {
    const evidence = connection?.evidence;
    const observedNow = Date.parse(timestamp(now));
    const observedAt = Date.parse(evidence?.observedAt);
    const expiresAt = Date.parse(evidence?.expiresAt);
    const structurallyValid = isRecord(evidence) &&
      !hasSecretLikeKey(evidence) &&
      evidence.schemaVersion === "jackbot-connection-evidence/v1" &&
      uniqueStrings(evidence.targetRefs) &&
      evidence.targetRefs.every(ref => connection.targets.some(target => target.targetRef === ref)) &&
      uniqueStrings(evidence.capabilities, SAFE_ID, 64) &&
      evidence.capabilities.length > 0 &&
      evidence.capabilities.every(capability => connection.readCapabilities.includes(capability)) &&
      Number.isFinite(observedAt) && observedAt <= observedNow &&
      Number.isFinite(expiresAt) && expiresAt > observedNow &&
      typeof evidence.evidenceRef === "string" && SAFE_REF.test(evidence.evidenceRef) &&
      typeof evidence.adapterVersion === "string" &&
      /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(evidence.adapterVersion) &&
      evidence.transport === "HTTPS_GET";
    if (!structurallyValid || typeof verifyConnectionEvidence !== "function") return false;
    try {
      return await verifyConnectionEvidence(
        deepFreeze({
          ...clone(evidence),
          connectionId: connection.connectionId,
          provider: connection.provider,
          accountRef: connection.accountRef,
        }),
        deepFreeze({
          connectionId: connection.connectionId,
          provider: connection.provider,
          accountRef: connection.accountRef,
          targetRefs: evidence.targetRefs,
          allowedCapabilities: connection.readCapabilities,
          writeCapabilities: [],
        }),
      ) === true;
    } catch {
      return false;
    }
  }

  function effectiveBinding(binding) {
    const connection = state.connections.find(item => item.connectionId === binding.connectionId);
    const current = connection ? effectiveConnection(connection) : null;
    let readiness = binding.state;
    if (readiness !== "DISABLED" && readiness !== "ERROR") {
      const sourceVerified = current?.evidence?.targetRefs?.includes(binding.sourceRef) === true;
      readiness = !current || !current.readReady
        ? "WAITING_FOR_CONNECTION_VERIFICATION"
        : !sourceVerified
          ? "WAITING_FOR_SOURCE_VERIFICATION"
          : binding.state === "READY_FOR_HOST_ACTIVATION"
            ? "READY_FOR_HOST_ACTIVATION"
            : "WAITING_FOR_RUNTIME_POLL_WORKER";
    }
    return deepFreeze({ ...binding, readiness, active: false });
  }

  async function open() {
    if (opened) return snapshot();
    await store.open();
    const entries = await store.readAll();
    const latest = [...entries].reverse().find(entry => entry.key === STORE_KEY);
    if (latest) {
      const restored = validatePersistedSnapshot(latest.value);
      let revalidationRequired = false;
      const connections = [];
      for (const connection of restored.snapshot.connections) {
        if (connection.state === "VERIFIED_READ_ONLY" &&
            !(await revalidatePersistedConnectionEvidence(connection))) {
          revalidationRequired = true;
          connections.push(normalizeConnection({
            ...connection,
            state: "CONNECTED_UNVERIFIED",
            disabledReason: "PERSISTED_EVIDENCE_REVALIDATION_REQUIRED",
          }));
        } else {
          connections.push(connection);
        }
      }
      if (restored.migrated || revalidationRequired) {
        const reconciledSnapshot = deepFreeze({
          ...restored.snapshot,
          connections,
          revision: restored.snapshot.revision + 1,
          updatedAt: timestamp(now),
        });
        const stored = await store.put({
          idempotencyKey: "jackbot-fabric-open-reconcile-v2-" + restored.snapshot.revision,
          key: STORE_KEY,
          value: reconciledSnapshot,
        });
        if (!stored || stored.ok !== true) throw new Error("JACKBOT_FABRIC_RECONCILIATION_PERSIST_FAILED");
        state = reconciledSnapshot;
      } else {
        state = restored.snapshot;
      }
    } else {
      const seed = initialSnapshot(now);
      const first = {
        ...seed,
        revision: 1,
      };
      const stored = await store.put({
        idempotencyKey: "jackbot-fabric-1",
        key: STORE_KEY,
        value: first,
      });
      if (!stored || stored.ok !== true) throw new Error("JACKBOT_FABRIC_INITIALIZE_FAILED");
      // initialSnapshot already normalizes the complete current schema. A fresh
      // v2 journal is not a migration and must consume exactly one revision.
      state = deepFreeze(first);
    }
    opened = true;
    return snapshot();
  }

  function snapshot() {
    requireOpen();
    const connections = state.connections.map(effectiveConnection);
    const bindings = state.bindings.map(effectiveBinding);
    const readyConnections = connections.filter(item => item.readReady).length;
    return deepFreeze({
      name: "JACKBOT INTEGRATION FABRIC",
      schemaVersion: state.schemaVersion,
      revision: state.revision,
      updatedAt: state.updatedAt,
      status: "CONFIGURED_UNVERIFIED",
      mode: "READ_ONLY_REGISTRY",
      externalConnections: false,
      externalWrites: false,
      persistence: "HOST_APPEND_ONLY_STORE",
      policy: {
        defaultConnectionState: "DISCOVERED",
        writesEnabled: false,
        writeDecision: "DENY_UNTIL_EXISTING_KRATT_REQUEST_BOUND_APPROVAL_AND_EVIDENCE_GATES",
      },
      summary: {
        connections: connections.length,
        verifiedReadConnections: readyConnections,
        unverifiedConnections: connections.length - readyConnections,
        bindings: bindings.length,
        readyBindings: bindings.filter(item => item.readiness === "READY_FOR_HOST_ACTIVATION").length,
        waitingBindings: bindings.filter(item => item.readiness.startsWith("WAITING")).length,
        recordedDeliveries: state.deliveries.length,
      },
      connections,
      bindings,
      deliveries: [...state.deliveries],
    });
  }

  async function registerConnection(input) {
    requireOpen();
    let connection;
    try { connection = normalizeConnection(input); }
    catch (error) { return Object.freeze({ status: "DENY", reason: error.message }); }
    if (state.connections.some(item => item.connectionId === connection.connectionId)) {
      return Object.freeze({ status: "CONFLICT", reason: "JACKBOT_CONNECTION_ALREADY_EXISTS" });
    }
    await persist({ ...state, connections: [...state.connections, connection] });
    return Object.freeze({ status: "OK", reason: "JACKBOT_CONNECTION_REGISTERED", connectionId: connection.connectionId });
  }

  async function createBinding(input) {
    requireOpen();
    if (!isRecord(input)) return Object.freeze({ status: "DENY", reason: "JACKBOT_BINDING_SHAPE_INVALID" });
    const connection = state.connections.find(item => item.connectionId === input.connectionId);
    if (!connection) return Object.freeze({ status: "NOT_FOUND", reason: "JACKBOT_BINDING_CONNECTION_NOT_FOUND" });
    let binding;
    try { binding = normalizeBinding(input, connection); }
    catch (error) { return Object.freeze({ status: "DENY", reason: error.message }); }
    if (state.bindings.some(item => item.bindingId === binding.bindingId)) {
      return Object.freeze({ status: "CONFLICT", reason: "JACKBOT_BINDING_ALREADY_EXISTS" });
    }
    await persist({ ...state, bindings: [...state.bindings, binding] });
    return Object.freeze({ status: "OK", reason: "JACKBOT_BINDING_CREATED", bindingId: binding.bindingId });
  }

  async function activateBinding(bindingId) {
    requireOpen();
    if (typeof bindingId !== "string" || !SAFE_ID.test(bindingId)) {
      return Object.freeze({ status: "DENY", reason: "JACKBOT_BINDING_ID_INVALID" });
    }
    const binding = state.bindings.find(item => item.bindingId === bindingId);
    if (!binding) return Object.freeze({ status: "NOT_FOUND", reason: "JACKBOT_BINDING_NOT_FOUND" });
    if (binding.state === "DISABLED" || binding.state === "ERROR") {
      return Object.freeze({ status: "BLOCKED", reason: "JACKBOT_BINDING_NOT_ACTIVATABLE" });
    }
    const connection = state.connections.find(item => item.connectionId === binding.connectionId);
    const effective = connection ? effectiveConnection(connection) : null;
    if (!effective || !effective.readReady) {
      return Object.freeze({ status: "BLOCKED", reason: "JACKBOT_CONNECTION_NOT_VERIFIED" });
    }
    if (!effective.evidence?.targetRefs?.includes(binding.sourceRef)) {
      return Object.freeze({ status: "BLOCKED", reason: "JACKBOT_SOURCE_NOT_VERIFIED" });
    }
    if (binding.state === "READY_FOR_HOST_ACTIVATION") {
      return Object.freeze({ status: "OK", reason: "JACKBOT_BINDING_ALREADY_READY", bindingId });
    }
    const updated = normalizeBinding({ ...binding, state: "READY_FOR_HOST_ACTIVATION" }, connection);
    await persist({
      ...state,
      bindings: state.bindings.map(item => item.bindingId === bindingId ? updated : item),
    });
    return Object.freeze({ status: "OK", reason: "JACKBOT_BINDING_READY_FOR_HOST_ACTIVATION", bindingId });
  }

  async function recordProbe({ connectionId, evidence } = {}) {
    requireOpen();
    const connection = state.connections.find(item => item.connectionId === connectionId);
    if (!connection) return Object.freeze({ status: "NOT_FOUND", reason: "JACKBOT_CONNECTION_NOT_FOUND" });
    if (typeof verifyConnectionEvidence !== "function") {
      return Object.freeze({ status: "DENY", reason: "TRUSTED_CONNECTION_EVIDENCE_VERIFIER_UNAVAILABLE" });
    }
    const keys = ["schemaVersion", "connectionId", "provider", "accountRef", "targetRefs", "capabilities",
      "observedAt", "expiresAt", "evidenceRef", "adapterVersion", "transport"];
    if (!isRecord(evidence) || hasSecretLikeKey(evidence) ||
        Object.keys(evidence).some(key => !keys.includes(key)) ||
        keys.some(key => !Object.hasOwn(evidence, key)) ||
        evidence.schemaVersion !== "jackbot-connection-evidence/v1" ||
        evidence.connectionId !== connection.connectionId ||
        evidence.provider !== connection.provider ||
        evidence.accountRef !== connection.accountRef ||
        !uniqueStrings(evidence.targetRefs) ||
        evidence.targetRefs.some(ref => !connection.targets.some(target => target.targetRef === ref)) ||
        !uniqueStrings(evidence.capabilities, SAFE_ID, 64) || evidence.capabilities.length === 0 ||
        evidence.capabilities.some(capability => !connection.readCapabilities.includes(capability)) ||
        !validTime(evidence.observedAt) || !validTime(evidence.expiresAt) ||
        Date.parse(evidence.observedAt) > Date.parse(timestamp(now)) ||
        Date.parse(evidence.expiresAt) <= Date.parse(timestamp(now)) ||
        typeof evidence.evidenceRef !== "string" || !SAFE_REF.test(evidence.evidenceRef) ||
        typeof evidence.adapterVersion !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(evidence.adapterVersion) ||
        evidence.transport !== "HTTPS_GET") {
      return Object.freeze({ status: "DENY", reason: "JACKBOT_CONNECTION_EVIDENCE_INVALID" });
    }

    let verified = false;
    try {
      verified = await verifyConnectionEvidence(
        deepFreeze({
          ...clone(evidence),
          connectionId: connection.connectionId,
          provider: connection.provider,
          accountRef: connection.accountRef,
        }),
        deepFreeze({
          connectionId: connection.connectionId,
          provider: connection.provider,
          accountRef: connection.accountRef,
          targetRefs: evidence.targetRefs,
          allowedCapabilities: connection.readCapabilities,
          writeCapabilities: [],
        }),
      ) === true;
    } catch {
      verified = false;
    }
    if (!verified) return Object.freeze({ status: "DENY", reason: "JACKBOT_CONNECTION_EVIDENCE_NOT_VERIFIED" });

    const sanitizedEvidence = deepFreeze({
      schemaVersion: evidence.schemaVersion,
      evidenceRef: evidence.evidenceRef,
      adapterVersion: evidence.adapterVersion,
      observedAt: evidence.observedAt,
      expiresAt: evidence.expiresAt,
      transport: evidence.transport,
      capabilities: [...evidence.capabilities].sort(),
      targetRefs: [...evidence.targetRefs].sort(),
    });
    const updatedConnection = normalizeConnection({
      ...connection,
      state: "VERIFIED_READ_ONLY",
      evidence: sanitizedEvidence,
      disabledReason: null,
    });
    await persist({
      ...state,
      connections: state.connections.map(item => item.connectionId === connectionId ? updatedConnection : item),
    });
    return Object.freeze({
      status: "OK",
      reason: "JACKBOT_READ_ONLY_CONNECTION_VERIFIED",
      connectionId,
      state: "VERIFIED_READ_ONLY",
      evidenceRef: sanitizedEvidence.evidenceRef,
      expiresAt: sanitizedEvidence.expiresAt,
    });
  }

  async function probe(connectionId) {
    requireOpen();
    if (typeof probeConnection !== "function") {
      return Object.freeze({ status: "UNAVAILABLE", reason: "HOST_PROVIDER_PROBE_NOT_CONFIGURED" });
    }
    const connection = state.connections.find(item => item.connectionId === connectionId);
    if (!connection) return Object.freeze({ status: "NOT_FOUND", reason: "JACKBOT_CONNECTION_NOT_FOUND" });
    let result;
    try { result = await probeConnection(deepFreeze(clone(connection))); }
    catch { return Object.freeze({ status: "ERROR", reason: "HOST_PROVIDER_PROBE_FAILED" }); }
    return recordProbe({ connectionId, evidence: result?.evidence ?? result });
  }

  async function recordDelivery(input) {
    requireOpen();
    if (!isRecord(input) || hasSecretLikeKey(input)) return Object.freeze({ status: "DENY", reason: "JACKBOT_DELIVERY_SHAPE_INVALID" });
    const {
      bindingId, eventId, correlationId, payloadDigest, attempt, outcome,
      observedAt = timestamp(now), evidenceRef = null,
    } = input;
    const binding = state.bindings.find(item => item.bindingId === bindingId);
    if (!binding) return Object.freeze({ status: "NOT_FOUND", reason: "JACKBOT_BINDING_NOT_FOUND" });
    if (typeof eventId !== "string" || !SAFE_REF.test(eventId) ||
        typeof correlationId !== "string" || !SAFE_REF.test(correlationId) ||
        typeof payloadDigest !== "string" || !DIGEST.test(payloadDigest) ||
        !Number.isInteger(attempt) || attempt < 1 || attempt > 100 ||
        !DELIVERY_OUTCOMES.has(outcome) || !validTime(observedAt) ||
        (evidenceRef !== null && (typeof evidenceRef !== "string" || !SAFE_REF.test(evidenceRef))) ||
        (outcome === "ACKED" && evidenceRef === null)) {
      return Object.freeze({ status: "DENY", reason: "JACKBOT_DELIVERY_INVALID" });
    }
    const deliveryId = bindingId + ":" + eventId + ":" + attempt;
    if (state.deliveries.some(item => item.deliveryId === deliveryId)) {
      return Object.freeze({ status: "OK", reason: "JACKBOT_DELIVERY_REPLAY_IGNORED", duplicate: true, deliveryId });
    }
    const delivery = deepFreeze({
      deliveryId, bindingId, eventId, correlationId, payloadDigest, attempt,
      outcome, observedAt, evidenceRef,
    });
    const deliveries = [...state.deliveries, delivery].slice(-deliveryLimit);
    await persist({ ...state, deliveries });
    return Object.freeze({ status: "OK", reason: "JACKBOT_DELIVERY_RECORDED", duplicate: false, deliveryId });
  }

  return Object.freeze({
    open,
    snapshot,
    registerConnection,
    createBinding,
    activateBinding,
    recordProbe,
    probe,
    recordDelivery,
  });
}

/** Volatile store for tests and loopback previews; use PrimeStore for durable runs. */
export function createInMemoryJackbotFabricStore() {
  const entries = [];
  const ids = new Set();
  return Object.freeze({
    async open() { return this; },
    async readAll() { return Object.freeze(entries.map(entry => deepFreeze(clone(entry)))); },
    async put({ idempotencyKey, key, value }) {
      if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(idempotencyKey) ||
          typeof key !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)) {
        throw new TypeError("JACKBOT_MEMORY_STORE_KEY_INVALID");
      }
      if (ids.has(idempotencyKey)) return Object.freeze({ ok: true, duplicate: true });
      ids.add(idempotencyKey);
      entries.push({ sequence: entries.length + 1, id: idempotencyKey, key, value: clone(value) });
      return Object.freeze({ ok: true, duplicate: false, sequence: entries.length });
    },
  });
}
