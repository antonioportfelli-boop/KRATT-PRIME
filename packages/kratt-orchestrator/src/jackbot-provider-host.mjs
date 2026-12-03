import { createHash, randomUUID } from "node:crypto";
import { canonicalTaskDigest } from "../../kratt-core/src/policy.mjs";
import { createPostgresOutboxStore } from "../../kratt-core/src/postgres-outbox-store.mjs";
import { createOrchestrator } from "./orchestrator.mjs";
import {
  createJackbotIntegrationFabric,
} from "./jackbot-integration-fabric.mjs";
import { createJackbotRuntime } from "./jackbot-runtime.mjs";
import { registerGovernedReadOnlyHttpAdapters } from "./adapters/governed-read-only-http-bridge.mjs";
import { createSteelJackbotDeliveryTransport } from "./integrations/steel-jackbot-transport.mjs";

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const OPERATION_PLANS = Object.freeze({
  github: Object.freeze([
    Object.freeze({ action: "github.repository.read", targetType: "repository" }),
    Object.freeze({ action: "github.branches.read", targetType: "repository", eventType: "scm.branch.updated" }),
    Object.freeze({ action: "github.pull-requests.read", targetType: "repository", eventType: "scm.pull_request.updated" }),
    Object.freeze({ action: "github.workflow-runs.read", targetType: "repository", eventType: "scm.workflow_run.completed" }),
    Object.freeze({ action: "github.commits.read", targetType: "repository", eventType: "scm.commit.created" }),
  ]),
  gitlab: Object.freeze([
    Object.freeze({ action: "gitlab.project.read", targetType: "gitlab-project" }),
    Object.freeze({ action: "gitlab.branches.read", targetType: "gitlab-project", eventType: "scm.branch.updated" }),
    Object.freeze({ action: "gitlab.merge-requests.read", targetType: "gitlab-project", eventType: "scm.merge_request.updated" }),
    Object.freeze({ action: "gitlab.pipelines.read", targetType: "gitlab-project", eventType: "scm.pipeline.completed" }),
  ]),
});

function isRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exact(value, keys) {
  if (!isRecord(value)) return false;
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length || own.some(key => typeof key !== "string" || !keys.includes(key))) return false;
  return keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && Object.hasOwn(descriptor, "value") && descriptor.enumerable;
  });
}

function canonical(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("JACKBOT_CANONICAL_NUMBER_INVALID");
    return JSON.stringify(Object.is(value, -0) ? 0 : value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (!isRecord(value)) throw new TypeError("JACKBOT_CANONICAL_SHAPE_INVALID");
  return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
}

function hash(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function isoNow(now) {
  const value = now();
  const millis = value instanceof Date ? value.getTime()
    : typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(millis)) throw new TypeError("JACKBOT_HOST_CLOCK_INVALID");
  return new Date(millis).toISOString();
}

function safeCode(value) {
  return typeof value === "string" && /^[A-Z0-9_:-]{1,96}$/.test(value)
    ? value
    : "JACKBOT_PROVIDER_READ_FAILED";
}

function targetId(sourceRef, provider) {
  const prefix = provider + ":";
  if (typeof sourceRef !== "string" || !sourceRef.startsWith(prefix)) {
    throw new TypeError("JACKBOT_SOURCE_PROVIDER_MISMATCH");
  }
  const reference = sourceRef.slice(prefix.length);
  if (!reference || reference.length > 255 ||
      reference.split("/").some(part => !part || part === "." || part === "..")) {
    throw new TypeError("JACKBOT_SOURCE_TARGET_INVALID");
  }
  if (provider === "gitlab") {
    const match = reference.match(/^([1-9][0-9]{1,15})\/([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*)$/);
    if (!match || match[2].split("/").some(part => part === "." || part === "..")) {
      throw new TypeError("JACKBOT_GITLAB_SOURCE_REFERENCE_INVALID");
    }
    return match[1];
  }
  if (provider === "github") {
    const parts = reference.split("/");
    if (parts.length !== 2 || parts.some(part => !/^[A-Za-z0-9_.-]{1,100}$/.test(part))) {
      throw new TypeError("JACKBOT_GITHUB_SOURCE_REFERENCE_INVALID");
    }
    return reference;
  }
  throw new TypeError("JACKBOT_PROVIDER_UNSUPPORTED");
}

function makeTask({ principalRef, provider, action, targetType, resourceId, now }) {
  const taskId = "jb-" + randomUUID().replace(/-/g, "");
  return Object.freeze({
    schema_version: "kratt-prime/v0.1",
    task_id: taskId,
    actor: principalRef,
    action,
    target: Object.freeze({ resource_type: targetType, resource_id: resourceId }),
    constraints: Object.freeze({ provider }),
    required_evidence: Object.freeze([]),
    created_at: isoNow(now),
    requested_authority: Object.freeze(["integration.read"]),
    status: "PENDING",
  });
}

function dataList(data, operationId) {
  if (Array.isArray(data)) return data;
  if (!isRecord(data)) return null;
  if (operationId === "github.workflow-runs.read") return Array.isArray(data.workflow_runs) ? data.workflow_runs : null;
  return null;
}

function tupleAfter(left, right) {
  if (!right) return true;
  if (left.at !== right.at) return left.at > right.at;
  return left.id > right.id;
}

function readCursor(cursor) {
  if (cursor == null || cursor === "") return { version: 1, watermarks: {} };
  if (typeof cursor !== "string" || cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
    throw new TypeError("JACKBOT_PROVIDER_CURSOR_INVALID");
  }
  let value;
  try { value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")); }
  catch { throw new TypeError("JACKBOT_PROVIDER_CURSOR_INVALID"); }
  if (!exact(value, ["version", "watermarks"]) || value.version !== 1 || !isRecord(value.watermarks)) {
    throw new TypeError("JACKBOT_PROVIDER_CURSOR_INVALID");
  }
  for (const [key, item] of Object.entries(value.watermarks)) {
    if (!/^[a-z][a-z0-9.-]{1,95}$/.test(key) ||
        !exact(item, ["at", "id"]) ||
        typeof item.at !== "string" || !Number.isFinite(Date.parse(item.at)) ||
        typeof item.id !== "string" || !ID.test(item.id)) {
      throw new TypeError("JACKBOT_PROVIDER_CURSOR_INVALID");
    }
  }
  return value;
}

function writeCursor(value) {
  const encoded = Buffer.from(canonical(value), "utf8").toString("base64url");
  if (encoded.length > 2048) throw new TypeError("JACKBOT_PROVIDER_CURSOR_TOO_LARGE");
  return encoded;
}

function normalizeProviderRecord(provider, operation, item, observedAt) {
  if (!isRecord(item)) return null;
  let eventId;
  let occurredAt;
  let eventType = operation.eventType;
  if (!eventType) return null;

  if (operation.action === "github.branches.read" || operation.action === "gitlab.branches.read") {
    const name = item.name;
    const commitId = item.commit?.id ?? item.commit?.sha;
    const when = item.commit?.committer?.date ?? item.commit?.author?.date ??
      item.commit?.committed_date ?? item.commit?.created_at;
    if (typeof name !== "string" || !name || typeof commitId !== "string" || !commitId) return null;
    occurredAt = Number.isFinite(Date.parse(when)) ? new Date(Date.parse(when)).toISOString() : observedAt;
    eventId = "branch-" + hash(name + "\n" + commitId).slice(0, 40);
  } else if (operation.action === "github.pull-requests.read") {
    if (!Number.isSafeInteger(item.number) || !Number.isFinite(Date.parse(item.updated_at))) return null;
    occurredAt = new Date(Date.parse(item.updated_at)).toISOString();
    eventId = "pull-" + item.number + "-" + hash(item.updated_at).slice(0, 12);
  } else if (operation.action === "github.workflow-runs.read") {
    if (item.status !== "completed" || !Number.isSafeInteger(item.id) || !Number.isFinite(Date.parse(item.updated_at))) return null;
    occurredAt = new Date(Date.parse(item.updated_at)).toISOString();
    eventId = "workflow-" + item.id + "-" + hash(item.updated_at).slice(0, 12);
  } else if (operation.action === "github.commits.read") {
    const sha = item.sha;
    const when = item.commit?.committer?.date ?? item.commit?.author?.date;
    if (typeof sha !== "string" || !/^[a-f0-9]{40,64}$/i.test(sha) || !Number.isFinite(Date.parse(when))) return null;
    occurredAt = new Date(Date.parse(when)).toISOString();
    eventId = "commit-" + sha;
  } else if (operation.action === "gitlab.pipelines.read") {
    const when = item.updated_at ?? item.created_at;
    if (!Number.isSafeInteger(item.id) || !Number.isFinite(Date.parse(when)) ||
        (item.status !== "success" && item.status !== "failed")) return null;
    occurredAt = new Date(Date.parse(when)).toISOString();
    eventId = "pipeline-" + item.id + "-" + hash(when + "|" + item.status).slice(0, 12);
    eventType = item.status === "failed" ? "scm.pipeline.failed" : "scm.pipeline.completed";
  } else if (operation.action === "gitlab.merge-requests.read") {
    const id = item.iid ?? item.id;
    if (!Number.isSafeInteger(id) || !Number.isFinite(Date.parse(item.updated_at))) return null;
    occurredAt = new Date(Date.parse(item.updated_at)).toISOString();
    eventId = "merge-request-" + id + "-" + hash(item.updated_at).slice(0, 12);
  } else {
    return null;
  }
  return Object.freeze({ eventId, eventType, occurredAt });
}

/**
 * Assemble the real provider -> KRATT outbox -> JACKBOT -> STEEL path.
 * The host supplies trust decisions and storage adapters; this module owns the
 * orchestration, exact outbox lease, provider mappings, watermarks and runtime.
 */
export function createJackbotPostgresProviderHost({
  pool,
  outboxStore = null,
  fabricStore,
  runtimeStore,
  principalRef,
  workerId = "jackbot-provider-worker",
  providerDependencies,
  createVerificationEvidence,
  verifyAdapterEvidence,
  verifyReadEvidence,
  verifyProviderIdentity,
  readResultResolver = null,
  eventStore = null,
  intelligenceService = null,
  steelDeliveryTransport = null,
  steelEndpoint = null,
  steelSharedSecret = null,
  now = () => new Date(),
  maxProbeAgeMs = 5 * 60_000,
  intervalMs = 60_000,
  maxEventsPerPoll = 100,
} = {}) {
  if (!ID.test(principalRef ?? "")) throw new TypeError("JACKBOT_HOST_PRINCIPAL_REQUIRED");
  if (!ID.test(workerId ?? "")) throw new TypeError("JACKBOT_HOST_WORKER_ID_INVALID");
  if (!fabricStore || typeof fabricStore.open !== "function" ||
      typeof fabricStore.readAll !== "function" || typeof fabricStore.put !== "function") {
    throw new TypeError("JACKBOT_HOST_FABRIC_STORE_REQUIRED");
  }
  if (!runtimeStore || typeof runtimeStore.open !== "function" ||
      typeof runtimeStore.readAll !== "function" || typeof runtimeStore.put !== "function") {
    throw new TypeError("JACKBOT_HOST_RUNTIME_STORE_REQUIRED");
  }
  if (typeof now !== "function") throw new TypeError("JACKBOT_HOST_CLOCK_REQUIRED");
  if (typeof verifyAdapterEvidence !== "function") throw new TypeError("JACKBOT_HOST_ADAPTER_VERIFIER_REQUIRED");
  if (typeof verifyReadEvidence !== "function") throw new TypeError("JACKBOT_HOST_READ_VERIFIER_REQUIRED");
  if (typeof verifyProviderIdentity !== "function") throw new TypeError("JACKBOT_HOST_IDENTITY_VERIFIER_REQUIRED");
  if (typeof createVerificationEvidence !== "function") throw new TypeError("JACKBOT_HOST_EVIDENCE_FACTORY_REQUIRED");

  const resultResolver = readResultResolver ??
    (typeof providerDependencies?.resultStore?.getReadResult === "function"
      ? input => providerDependencies.resultStore.getReadResult(input)
      : null);
  if (typeof resultResolver !== "function") throw new TypeError("JACKBOT_HOST_READ_RESULT_RESOLVER_REQUIRED");
  if (eventStore !== null && (typeof eventStore.open !== "function" || typeof eventStore.append !== "function")) {
    throw new TypeError("JACKBOT_HOST_EVENT_STORE_CONTRACT_REQUIRED");
  }
  if (intelligenceService !== null &&
      (typeof intelligenceService.open !== "function" || typeof intelligenceService.recordEvent !== "function")) {
    throw new TypeError("JACKBOT_HOST_INTELLIGENCE_SERVICE_CONTRACT_REQUIRED");
  }
  if (intelligenceService !== null && eventStore !== null) {
    throw new TypeError("JACKBOT_HOST_EVENT_STORE_OWNERSHIP_AMBIGUOUS");
  }

  const outbox = outboxStore ?? createPostgresOutboxStore(pool, { clock: () => new Date(isoNow(now)) });
  for (const method of ["reserveAuthorizedIntent", "verifyOutboxIntent", "claimOutboxById", "finishOutbox", "retryOutbox"]) {
    if (typeof outbox?.[method] !== "function") throw new TypeError("JACKBOT_HOST_OUTBOX_CONTRACT_REQUIRED:" + method);
  }

  let deliveryTransport = steelDeliveryTransport;
  if (!deliveryTransport) {
    deliveryTransport = createSteelJackbotDeliveryTransport({
      endpoint: steelEndpoint,
      secret: steelSharedSecret,
      now: () => Date.parse(isoNow(now)),
    });
  }
  if (!deliveryTransport || !deliveryTransport.deliverySink ||
      typeof deliveryTransport.deliverySink.publish !== "function" ||
      typeof deliveryTransport.verifyDeliveryEvidence !== "function") {
    throw new TypeError("JACKBOT_HOST_STEEL_DELIVERY_CONTRACT_REQUIRED");
  }

  const orchestrator = createOrchestrator({
    now: () => isoNow(now),
    verifyAdapterEvidence,
  });
  const dependencies = {
    ...providerDependencies,
    verifyOutboxIntent: input => outbox.verifyOutboxIntent(input),
    now: () => Date.parse(isoNow(now)),
  };
  const bridge = registerGovernedReadOnlyHttpAdapters({
    orchestrator,
    dependencies,
    createVerificationEvidence,
    verifyReadEvidence,
  });
  const verifiedProbeEvidence = new Map();

  async function retryLease(lease, reason) {
    await outbox.retryOutbox({
      outboxId: lease.outbox_id,
      leaseToken: lease.lease_token,
      errorCode: safeCode(reason),
      maxAttempts: 8,
    }).catch(() => null);
  }

  async function dispatchRead({ provider, action, targetType, resourceId, connect = false }) {
    const task = makeTask({ principalRef, provider, action, targetType, resourceId, now });
    const digest = canonicalTaskDigest(task);
    if (typeof digest !== "string" || !DIGEST.test(digest)) throw new Error("JACKBOT_TASK_DIGEST_FAILED");
    const idempotencyKey = "kratt:" + task.task_id + ":" + digest.slice(7);
    const providerPayload = { task, principal: { id: principalRef } };
    const reserved = await outbox.reserveAuthorizedIntent({
      task,
      principal: { id: principalRef },
      approval: null,
      idempotencyKey,
      providerPayload,
      correlationId: task.task_id,
    });
    if (!reserved || reserved.ok !== true || typeof reserved.outbox_id !== "string") {
      throw new Error(safeCode(reserved?.reason ?? "OUTBOX_INTENT_RESERVATION_FAILED"));
    }

    const lease = await outbox.claimOutboxById({
      outboxId: reserved.outbox_id,
      workerId,
      leaseSeconds: 60,
    });
    if (!lease || lease.outbox_id !== reserved.outbox_id ||
        lease.provider !== provider || lease.idempotency_key !== idempotencyKey ||
        typeof lease.lease_token !== "string") {
      throw new Error("OUTBOX_RESERVED_INTENT_NOT_LEASED");
    }

    const payload = typeof lease.payload === "string" ? JSON.parse(lease.payload) : lease.payload;
    const dispatchInput = {
      payload,
      idempotencyKey,
      execution: {
        outboxId: lease.outbox_id,
        leaseToken: lease.lease_token,
        workerId,
        provider,
        idempotencyKey,
        correlationId: lease.correlation_id ?? task.task_id,
      },
    };

    let result;
    try {
      if (connect) {
        result = await bridge.connect(provider, dispatchInput);
        if (result?.status !== "OK") throw new Error(safeCode(result?.reason ?? "PROVIDER_IDENTITY_PROBE_FAILED"));
        const finished = await outbox.finishOutbox({
          outboxId: lease.outbox_id,
          leaseToken: lease.lease_token,
          actorId: principalRef,
          taskId: task.task_id,
          outcome: { status: "COMPLETED" },
        });
        if (!finished || finished.ok !== true) throw new Error("OUTBOX_COMPLETION_NOT_RECORDED");
        return Object.freeze({ task, result, data: null, lease: lease.outbox_id });
      }

      result = await bridge.read({
        providerId: provider,
        capability: action,
        input: dispatchInput,
        correlationId: task.task_id,
      });
      if (result?.status !== "OK" || result.output?.evidenceVerified !== true ||
          typeof result.output.resultRef !== "string" || !ID.test(result.output.resultRef)) {
        throw new Error(safeCode(result?.reason ?? "GOVERNED_READ_FAILED"));
      }

      const resolved = await resultResolver({
        resultRef: result.output.resultRef,
        provider,
        operationId: action,
        target: resourceId,
        principalRef,
        requestDigest: result.output.requestDigest,
        responseDigest: result.output.responseDigest,
        evidenceRef: result.output.evidenceRef,
      });
      const data = resolved && resolved.ok === true && Object.hasOwn(resolved, "data")
        ? resolved.data
        : null;
      if (data === null || data === undefined) throw new Error("READ_RESULT_RESOLUTION_FAILED");

      const finished = await outbox.finishOutbox({
        outboxId: lease.outbox_id,
        leaseToken: lease.lease_token,
        actorId: principalRef,
        taskId: task.task_id,
        outcome: { status: "COMPLETED" },
      });
      if (!finished || finished.ok !== true) throw new Error("OUTBOX_COMPLETION_NOT_RECORDED");
      return Object.freeze({ task, result, data, lease: lease.outbox_id });
    } catch (error) {
      await retryLease(lease, error?.message ?? "JACKBOT_PROVIDER_READ_FAILED");
      throw error;
    }
  }

  async function probeConnection(connection) {
    const adapterId = connection.provider + "-http";
    const adapter = bridge.snapshot().adapters.find(item => item.id === adapterId);
    if (!adapter || adapter.state === "DISABLED") throw new Error("PROVIDER_ADAPTER_DISABLED");
    if (adapter.state === "ERROR" || adapter.state === "CONNECTED_UNVERIFIED") {
      if (adapter.state === "CONNECTED_UNVERIFIED") {
        orchestrator.transitionAdapter(adapterId, "ERROR", { reason: "JACKBOT_PROBE_RESTART" });
      }
      const reset = orchestrator.transitionAdapter(adapterId, "DISCOVERED");
      if (reset?.status !== "OK") throw new Error("PROVIDER_ADAPTER_RESET_DENIED");
    }

    const identityRequest = {
      provider: connection.provider,
      action: connection.provider + ".identity.read",
      targetType: "provider-account",
      resourceId: "self",
    };
    const selectedSourceRefs = [...new Set(fabric.snapshot().bindings
      .filter(binding => binding.connectionId === connection.connectionId &&
        binding.state !== "DISABLED" && binding.state !== "ERROR")
      .map(binding => binding.sourceRef))].sort();
    const selectedTargets = connection.targets.filter(target => selectedSourceRefs.includes(target.targetRef));
    if (selectedTargets.length !== selectedSourceRefs.length) throw new Error("JACKBOT_BOUND_SOURCE_NOT_REGISTERED");
    if (adapter.state !== "VERIFIED_READ_ONLY") {
      const connected = await dispatchRead({ ...identityRequest, connect: true });
      if (connected?.result?.status !== "OK") throw new Error("PROVIDER_IDENTITY_CONNECTION_FAILED");
    }
    // Verify the actual authenticated provider identity after promotion. A
    // configured accountRef is a label, not proof that the credential resolved
    // to the intended GitHub user or GitLab account/namespace.
    const identity = await dispatchRead(identityRequest);
    let identityVerified = false;
    try {
      identityVerified = await verifyProviderIdentity(Object.freeze({
        provider: connection.provider,
        accountRef: connection.accountRef,
        targetRefs: Object.freeze(selectedSourceRefs),
        identity: identity.data,
        evidenceRef: identity.result?.output?.evidenceRef ?? null,
        resultRef: identity.result?.output?.resultRef ?? null,
        observedAt: identity.result?.output?.observedAt ?? null,
      })) === true;
    } catch {
      identityVerified = false;
    }
    if (!identityVerified) throw new Error("PROVIDER_IDENTITY_BINDING_FAILED");

    const operations = OPERATION_PLANS[connection.provider];
    if (!operations) throw new Error("JACKBOT_PROVIDER_UNSUPPORTED");
    if (!connection.readCapabilities.includes(identityRequest.action)) throw new Error("JACKBOT_READ_CAPABILITY_NOT_DECLARED");
    const sourceRefs = [...selectedSourceRefs];
    const verifiedCapabilities = [identityRequest.action];
    const evidenceRefs = [identity.result.output.evidenceRef];
    for (const target of selectedTargets) {
      const resourceId = targetId(target.targetRef, connection.provider);
      sourceRefs.push(target.targetRef);
      for (const operation of operations) {
        if (!connection.readCapabilities.includes(operation.action)) {
          throw new Error("JACKBOT_READ_CAPABILITY_NOT_DECLARED");
        }
        const read = await dispatchRead({
          provider: connection.provider,
          action: operation.action,
          targetType: operation.targetType,
          resourceId,
        });
        if (operation.eventType) verifiedCapabilities.push(operation.action);
        else verifiedCapabilities.push(operation.action);
        evidenceRefs.push(read.result.output.evidenceRef);
      }
    }

    const observedAt = isoNow(now);
    const expiresAt = new Date(Date.parse(observedAt) + maxProbeAgeMs).toISOString();
    const capabilities = [...new Set(verifiedCapabilities)].sort();
    const evidenceRef = "evidence:jackbot-probe:" + hash(canonical({
      connectionId: connection.connectionId,
      provider: connection.provider,
      accountRef: connection.accountRef,
      targetRefs: sourceRefs,
      capabilities,
      evidenceRefs: evidenceRefs.sort(),
      identityEvidence: identity.result?.output?.evidenceRef ?? null,
    })).slice(0, 32);
    const evidence = Object.freeze({
      schemaVersion: "jackbot-connection-evidence/v1",
      connectionId: connection.connectionId,
      provider: connection.provider,
      accountRef: connection.accountRef,
      targetRefs: sourceRefs,
      capabilities,
      observedAt,
      expiresAt,
      evidenceRef,
      adapterVersion: "1.0.0",
      transport: "HTTPS_GET",
    });
    verifiedProbeEvidence.set(evidenceRef, canonical({
      evidence,
      binding: {
        connectionId: connection.connectionId,
        provider: connection.provider,
        accountRef: connection.accountRef,
        targetRefs: sourceRefs,
        allowedCapabilities: connection.readCapabilities,
        writeCapabilities: [],
      },
    }));
    return Object.freeze({ evidence });
  }

  async function verifyConnectionEvidence(evidence, binding) {
    const stored = verifiedProbeEvidence.get(evidence?.evidenceRef);
    if (!stored) return false;
    try {
      return stored === canonical({ evidence, binding });
    } catch {
      return false;
    }
  }

  const fabric = createJackbotIntegrationFabric({
    store: fabricStore,
    now,
    probeConnection,
    verifyConnectionEvidence,
    maxProbeAgeMs,
  });

  async function pollBinding(input) {
    if (!intelligenceService) throw new Error("JACKBOT_GRAPH_INGESTOR_UNAVAILABLE");
    const plan = OPERATION_PLANS[input.provider];
    if (!plan) throw new Error("JACKBOT_PROVIDER_UNSUPPORTED");
    const allowedTypes = new Set(input.eventTypes);
    const selected = plan.filter(operation => operation.eventType && allowedTypes.has(operation.eventType));
    const watermarks = readCursor(input.cursor);
    const next = { version: 1, watermarks: { ...watermarks.watermarks } };
    const events = [];
    const observedAt = isoNow(now);
    const resourceId = targetId(input.sourceRef, input.provider);

    for (const operation of selected) {
      if (!input.requiredScopes.includes(operation.action)) {
        throw new Error("JACKBOT_BINDING_SCOPE_MISSING");
      }
      const read = await dispatchRead({
        provider: input.provider,
        action: operation.action,
        targetType: operation.targetType,
        resourceId,
      });
      const rows = dataList(read.data, operation.action);
      if (!rows) throw new Error("JACKBOT_PROVIDER_RESULT_SHAPE_INVALID");
      const prior = next.watermarks[operation.action] ?? null;
      let latest = prior;
      for (const row of rows) {
        const normalized = normalizeProviderRecord(input.provider, operation, row, observedAt);
        if (!normalized) continue;
        const tuple = { at: normalized.occurredAt, id: normalized.eventId };
        if (tupleAfter(tuple, latest)) latest = tuple;
        if (tupleAfter(tuple, prior)) {
          events.push(Object.freeze({
            eventId: normalized.eventId,
            eventType: normalized.eventType,
            correlationId: "corr-" + hash(input.bindingId + "\n" + normalized.eventId).slice(0, 32),
            occurredAt: normalized.occurredAt,
            payloadDigest: read.result.output.responseDigest,
            evidenceRef: read.result.output.evidenceRef,
          }));
        }
      }
      if (latest) next.watermarks[operation.action] = latest;
    }

    const unique = new Map();
    for (const event of events) unique.set(event.eventId, event);
    const ordered = [...unique.values()].sort((a, b) =>
      a.occurredAt === b.occurredAt
        ? a.eventId.localeCompare(b.eventId)
        : a.occurredAt.localeCompare(b.occurredAt)
    );
    return Object.freeze({
      events: Object.freeze(ordered),
      nextCursor: writeCursor(next),
      observedAt,
    });
  }

  const providerDeliverySink = deliveryTransport.deliverySink;
  const metadataEventSink = intelligenceService
    ? (event => intelligenceService.recordEvent(event))
    : eventStore
      ? (event => eventStore.append(event))
      : null;
  const deliverySink = Object.freeze({
    async publish(message) {
      if (!intelligenceService || !metadataEventSink) {
        throw new Error("JACKBOT_GRAPH_INGESTOR_UNAVAILABLE");
      }
      const sourceMatch = typeof message?.sourceRef === "string"
        ? message.sourceRef.match(/^(github|gitlab):(.+)$/)
        : null;
      if (!sourceMatch) throw new TypeError("JACKBOT_EVENT_SOURCE_REF_INVALID");
      const observedAt = isoNow(now);
      const provider = sourceMatch[1];
      const sourceId = sourceMatch[2];
      const sourcePath = provider === "gitlab" ? sourceId.slice(sourceId.indexOf("/") + 1) : sourceId;
      const persisted = await metadataEventSink({
        schemaVersion: "jackbot-event/v1",
        eventId: message.event.eventId,
        provider,
        sourceId,
        repositoryId: sourceId,
        eventType: message.event.eventType,
        occurredAt: message.event.occurredAt,
        observedAt,
        receivedAt: observedAt,
        correlationId: message.event.correlationId,
        actorRef: null,
        resourceRef: "event:" + message.event.eventId,
        payloadDigest: message.event.payloadDigest,
        evidenceRef: message.event.evidenceRef,
        sourceUrl: (provider === "github" ? "https://github.com/" : "https://gitlab.com/") + sourcePath,
        classification: "PRIVATE_METADATA",
      });
      if (!persisted || persisted.status !== "OK") {
        throw new Error("JACKBOT_EVENT_GRAPH_PERSISTENCE_NOT_CONFIRMED");
      }
      return providerDeliverySink.publish(message);
    },
  });

  const runtime = createJackbotRuntime({
    fabric,
    store: runtimeStore,
    pollBinding,
    deliverySink,
    verifyDeliveryEvidence: deliveryTransport.verifyDeliveryEvidence,
    now,
    intervalMs,
    maxEventsPerPoll,
  });

  async function open() {
    if (intelligenceService) await intelligenceService.open();
    else if (eventStore) await eventStore.open();
    return runtime.open();
  }

  return Object.freeze({
    open,
    snapshot: runtime.snapshot,
    runOnce: runtime.runOnce,
    start: runtime.start,
    stop: runtime.stop,
    fabric,
    runtime,
    bridge,
    orchestrator,
    outboxStore: outbox,
    intelligenceService,
  });
}
