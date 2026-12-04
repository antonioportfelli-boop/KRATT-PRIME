import {
  createReadOnlyHttpProviderAdapters,
  getReadOnlyHttpProviderSpecs,
} from "./read-only-http-adapters.mjs";
import { resolveProviderCapability } from "./provider-capability-registry.mjs";

const safeCode = (value) =>
  typeof value === "string" && /^[A-Z0-9_:-]{1,96}$/.test(value)
    ? value
    : "READ_ONLY_HTTP_ADAPTER_FAILED";

/**
 * Compose the existing request-bound HTTP adapters with the existing KRATT
 * orchestrator. The HTTP adapters enforce outbox lease, principal binding,
 * authorizeRead, fixed HTTPS origins, GET-only transport, and evidence/result
 * persistence. This bridge adds trusted adapter promotion, per-read evidence
 * verification, executeRead provenance, and the orchestrator audit journal.
 *
 * The host must supply all trusted dependencies; no credentials or policy
 * decisions are inferred from provider metadata.
 */
export function registerGovernedReadOnlyHttpAdapters({
  orchestrator,
  dependencies,
  createVerificationEvidence,
  verifyReadEvidence,
} = {}) {
  if (!orchestrator ||
      typeof orchestrator.registerAdapter !== "function" ||
      typeof orchestrator.transitionAdapter !== "function" ||
      typeof orchestrator.executeRead !== "function" ||
      typeof orchestrator.snapshot !== "function") {
    throw new TypeError("KRATT_ORCHESTRATOR_CONTRACT_REQUIRED");
  }
  if (typeof createVerificationEvidence !== "function") {
    throw new TypeError("TRUSTED_ADAPTER_EVIDENCE_FACTORY_REQUIRED");
  }
  if (typeof verifyReadEvidence !== "function") {
    throw new TypeError("TRUSTED_READ_EVIDENCE_VERIFIER_REQUIRED");
  }

  const providers = createReadOnlyHttpProviderAdapters(dependencies);
  const specs = getReadOnlyHttpProviderSpecs();

  for (const spec of specs) {
    const providerAdapter = providers[spec.providerId];
    if (!providerAdapter) throw new TypeError("HTTP_PROVIDER_ADAPTER_MISSING:" + spec.providerId);
    orchestrator.registerAdapter({
      id: spec.adapterId,
      name: spec.providerId + " governed HTTPS read-only adapter",
      kind: "source-control",
      capabilities: [...spec.capabilities],
      permissions: { read: true, write: false },
    }, {
      read: async ({ capability, input, correlationId }) => {
        if (!spec.capabilities.includes(capability)) {
          throw new Error("READ_CAPABILITY_NOT_GRANTED");
        }
        const result = await providerAdapter.read(input);
        if (!result || result.status !== "completed") {
          throw new Error(safeCode(result?.code));
        }

        const verificationInput = Object.freeze({
          providerId: spec.providerId,
          adapterId: spec.adapterId,
          capability,
          operationId: result.operationId,
          requestDigest: result.requestDigest,
          responseDigest: result.responseDigest,
          evidenceRef: result.evidenceRef,
          resultRef: result.resultRef,
          observedAt: result.observedAt,
          correlationId,
        });
        let verified = false;
        try {
          verified = await verifyReadEvidence(verificationInput) === true;
        } catch {
          verified = false;
        }
        if (!verified) throw new Error("TRUSTED_READ_EVIDENCE_VERIFICATION_FAILED");

        return Object.freeze({
          providerId: spec.providerId,
          adapterId: spec.adapterId,
          capability,
          operationId: result.operationId,
          requestDigest: result.requestDigest,
          responseDigest: result.responseDigest,
          evidenceRef: result.evidenceRef,
          resultRef: result.resultRef,
          observedAt: result.observedAt,
          pages: Object.freeze((result.pages ?? []).map(page => Object.freeze({ ...page }))),
          pagination: result.pagination ?? Object.freeze({ page: 1, pagesFetched: 1, hasMore: false, nextCursor: null }),
          evidenceVerified: true,
          sideEffect: "NONE",
        });
      },
    });
  }

  async function connect(providerId, verificationInput) {
    const spec = specs.find((item) => item.providerId === providerId);
    const providerAdapter = providers[providerId];
    if (!spec || !providerAdapter) {
      return Object.freeze({ status: "NOT_FOUND", reason: "HTTP_PROVIDER_UNKNOWN" });
    }
    const transition = orchestrator.transitionAdapter(spec.adapterId, "CONNECTED_UNVERIFIED");
    if (transition?.status !== "OK") {
      return Object.freeze({
        status: "BLOCKED",
        reason: safeCode(transition?.reason ?? "ADAPTER_CONNECT_TRANSITION_DENIED"),
      });
    }

    let probe;
    try {
      probe = await providerAdapter.verifyReadAccess(verificationInput);
    } catch {
      probe = null;
    }
    if (!probe || probe.status !== "completed") {
      const reason = safeCode(probe?.code ?? "IDENTITY_PROBE_FAILED");
      orchestrator.transitionAdapter(spec.adapterId, "ERROR", { reason });
      return Object.freeze({ status: "ERROR", providerId, adapterId: spec.adapterId, reason });
    }

    let evidence;
    try {
      evidence = await createVerificationEvidence(Object.freeze({
        providerId,
        adapterId: spec.adapterId,
        httpMethod: "GET",
        operationId: probe.operationId,
        requestDigest: probe.requestDigest,
        responseDigest: probe.responseDigest,
        evidenceRef: probe.evidenceRef,
        observedAt: probe.observedAt,
      }));
    } catch {
      evidence = null;
    }
    if (!evidence || typeof evidence !== "object" ||
        typeof evidence.verifierId !== "string" || !evidence.verifierId.trim()) {
      orchestrator.transitionAdapter(spec.adapterId, "ERROR", {
        reason: "TRUSTED_ADAPTER_EVIDENCE_MISSING",
      });
      return Object.freeze({
        status: "ERROR",
        providerId,
        adapterId: spec.adapterId,
        reason: "TRUSTED_ADAPTER_EVIDENCE_MISSING",
      });
    }

    const promoted = orchestrator.transitionAdapter(spec.adapterId, "VERIFIED_READ_ONLY", evidence);
    if (promoted?.status !== "OK") {
      const reason = safeCode(promoted?.reason ?? "TRUSTED_ADAPTER_VERIFICATION_FAILED");
      orchestrator.transitionAdapter(spec.adapterId, "ERROR", { reason });
      return Object.freeze({ status: "ERROR", providerId, adapterId: spec.adapterId, reason });
    }

    return Object.freeze({
      status: "OK",
      providerId,
      adapterId: spec.adapterId,
      state: "VERIFIED_READ_ONLY",
      operationId: probe.operationId,
      evidenceRef: probe.evidenceRef,
      observedAt: probe.observedAt,
      httpMethod: "GET",
    });
  }

  async function read({ providerId, capability, input, correlationId } = {}) {
    const spec = specs.find((item) => item.providerId === providerId);
    if (!spec) return Object.freeze({ status: "NOT_FOUND", reason: "HTTP_PROVIDER_UNKNOWN" });
    const resolution = resolveProviderCapability({
      providerId,
      adapterId: spec.adapterId,
      capabilityId: capability,
      permissionLevel: "READ",
    });
    if (!resolution.allowed) {
      return Object.freeze({ status: "DENY", reason: resolution.code });
    }
    return orchestrator.executeRead({
      adapterId: spec.adapterId,
      capability,
      input,
      correlationId,
    });
  }

  function snapshot() {
    const current = orchestrator.snapshot();
    const ids = new Set(specs.map((spec) => spec.adapterId));
    return Object.freeze({
      adapters: Object.freeze((current.adapters ?? []).filter((item) => ids.has(item.id))),
      journal: current.journal ?? current.events ?? null,
    });
  }

  return Object.freeze({
    connect,
    read,
    snapshot,
    specs,
  });
}
