import { listControlPlaneIntegrations } from "../../../kratt-core/src/control-plane-integrations.mjs";
import { INTEGRATION_STATES } from "../../../kratt-core/src/integration-registry.mjs";
import { getReadOnlyHttpProviderSpecs } from "./read-only-http-adapters.mjs";
import {
  getRemoteMcpAdapterSpecs,
} from "./remote-mcp-bridge.mjs";
import { getRemoteMcpProviderInfo } from "./remote-mcp-readonly.mjs";
import { OPENAI_RESPONSES_SPEC } from "./openai-responses-contract.mjs";

const SOURCE_REVISION = "8d49c5c3bc79bb3c77539c15430aa0ec565c5006";

function freezeDeep(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeDeep(child);
  }
  return value;
}

function addCapability(adapter, capabilityId, permissionLevel, executionStatus, method, endpoint, reason = null) {
  return {
    capabilityId,
    operation: "READ",
    permissionLevel,
    executionStatus,
    httpMethod: method,
    endpoint,
    authorizationRequirements: [
      "request-bound-authorization",
      "principal-and-provider-binding",
      "outbox-intent-verification",
    ],
    evidenceRequirements: [
      "request-fingerprint",
      "response-digest",
      "persisted-read-evidence",
      "trusted-evidence-verification",
      "audit-telemetry",
    ],
    reason,
    source: {
      type: "source-inspection",
      revision: SOURCE_REVISION,
      inspectedOn: "2026-12-03",
      liveVerifiedAt: null,
      verificationKind: "SOURCE_CODE_ONLY",
      files: adapter.sourceFiles,
    },
  };
}

/**
 * Provider identity is canonical and unique. Multiple transports/adapters
 * (for example GitLab REST and GitLab MCP) are attached to that provider,
 * never represented as duplicate provider identities.
 *
 * Only fixed HTTPS GET adapters are executable under the current Wave 7
 * network policy. MCP Streamable HTTP uses POST and is inventoried but blocked.
 * This registry reports implementation capability, not live authentication.
 */
export function listProviderCapabilityRecords() {
  const catalog = listControlPlaneIntegrations();
  const providers = new Map(catalog.map((item) => [item.integration_id, {
    providerId: item.integration_id,
    displayName: item.name,
    catalogState: item.state,
    connectionStatus: item.state === "ERROR"
      ? "FAILED"
      : item.state === "DISCOVERED"
        ? "NOT_CONNECTED"
        : "CONFIGURED_UNVERIFIED",
    adapters: [],
    capabilities: [],
  }]));

  function providerFor(providerId) {
    if (!providers.has(providerId)) {
      providers.set(providerId, {
        providerId,
        displayName: providerId,
        catalogState: "DISCOVERED",
        connectionStatus: "NOT_CONNECTED",
        adapters: [],
        capabilities: [],
      });
    }
    return providers.get(providerId);
  }

  for (const spec of getReadOnlyHttpProviderSpecs()) {
    const provider = providerFor(spec.providerId);
    const adapter = {
      adapterId: spec.adapterId,
      transportId: spec.transportId,
      authMethod: "host-credential-resolver",
      adapterStatus: "IMPLEMENTED",
      httpMethod: spec.httpMethod,
      endpoint: spec.endpoint,
      permissionLevel: spec.writeEnabled ? "MIXED" : "READ_ONLY",
      sourceFiles: [
        "packages/kratt-orchestrator/src/adapters/read-only-http-adapters.mjs",
        "packages/kratt-orchestrator/src/adapters/governed-read-only-http-bridge.mjs",
      ],
      capabilities: spec.capabilities.map((capabilityId) =>
        addCapability({
          sourceFiles: [
            "packages/kratt-orchestrator/src/adapters/read-only-http-adapters.mjs",
            "packages/kratt-orchestrator/src/adapters/governed-read-only-http-bridge.mjs",
          ],
        }, capabilityId, "READ", "AVAILABLE_IN_CODE", "GET", spec.endpoint)
      ),
      writeCapabilities: [],
    };
    provider.adapters.push(adapter);
    provider.capabilities.push(...adapter.capabilities.map((item) => ({
      adapterId: spec.adapterId, ...item,
    })));
  }

  for (const spec of getRemoteMcpAdapterSpecs()) {
    const info = getRemoteMcpProviderInfo(spec.providerId);
    const provider = providerFor(spec.providerId);
    const sourceFiles = [
      "packages/kratt-orchestrator/src/adapters/remote-mcp-bridge.mjs",
      "packages/kratt-orchestrator/src/adapters/remote-mcp-readonly.mjs",
    ];
    const adapter = {
      adapterId: spec.adapterId,
      transportId: "mcp-streamable-http",
      authMethod: "optional-host-token-provider",
      adapterStatus: "IMPLEMENTED_BUT_POLICY_BLOCKED",
      httpMethod: "POST",
      endpoint: info.endpoint,
      permissionLevel: "BLOCKED",
      blockReason: "GET_ONLY_NETWORK_POLICY",
      sourceFiles,
      capabilities: spec.capabilities.map((capabilityId) =>
        addCapability(
          { sourceFiles },
          capabilityId,
          "BLOCKED",
          "BLOCKED_BY_GET_ONLY_POLICY",
          "POST",
          info.endpoint,
          "MCP Streamable HTTP requires POST; Wave 7 permits external GET only."
        )
      ),
      writeCapabilities: [],
    };
    provider.adapters.push(adapter);
    provider.capabilities.push(...adapter.capabilities.map((item) => ({
      adapterId: spec.adapterId, ...item,
    })));
  }

  // OpenAI inference is a billable POST, not a READ capability.
  // A separate durable host exists; this GET-only registry grants no authority.
  const inferenceSources = [
    "packages/kratt-orchestrator/src/adapters/openai-responses-contract.mjs",
    "packages/kratt-orchestrator/src/adapters/openai-governed-inference.mjs",
    "packages/kratt-orchestrator/src/host/openai-inference-postgres.mjs",
  ];
  const openai = providerFor(OPENAI_RESPONSES_SPEC.providerId);
  const openaiCapability = {
    capabilityId: OPENAI_RESPONSES_SPEC.capabilityId,
    operation: "INFERENCE",
    permissionLevel: "BLOCKED",
    executionStatus: "BLOCKED_BY_GET_ONLY_POLICY",
    httpMethod: "POST",
    endpoint: OPENAI_RESPONSES_SPEC.endpoint,
    authorizationRequirements: [
      "request-bound-authorization", "principal-and-provider-binding",
      "outbox-intent-verification", "explicit-inference-admission",
      "durable-budget-reservation",
    ],
    evidenceRequirements: [
      "request-fingerprint", "response-digest", "provider-usage",
      "persisted-execution-evidence", "trusted-evidence-verification",
    ],
    reason: "Dedicated durable inference host is implemented, but this GET-only boundary cannot activate it.",
    source: {
      type: "source-inspection",
      revision: null,
      inspectedOn: null,
      liveVerifiedAt: null,
      verificationKind: "SOURCE_CODE_ONLY",
      files: inferenceSources,
    },
  };
  openai.adapters.push({
    adapterId: OPENAI_RESPONSES_SPEC.adapterId,
    transportId: "openai-responses-https",
    authMethod: "host-credential-resolver",
    adapterStatus: "IMPLEMENTED_BUT_POLICY_BLOCKED",
    httpMethod: "POST",
    endpoint: OPENAI_RESPONSES_SPEC.endpoint,
    permissionLevel: "BLOCKED",
    blockReason: "GET_ONLY_NETWORK_POLICY",
    sourceFiles: inferenceSources,
    capabilities: [openaiCapability],
    writeCapabilities: [],
  });
  openai.capabilities.push({ adapterId: OPENAI_RESPONSES_SPEC.adapterId, ...openaiCapability });

  return freezeDeep([...providers.values()].map((provider) => {
    const hasExecutableAdapter = provider.adapters.some((item) =>
      item.adapterStatus === "IMPLEMENTED" && item.httpMethod === "GET"
    );
    const hasOnlyBlockedAdapters = provider.adapters.length > 0 && !hasExecutableAdapter;

    // This registry is a source-code inventory, not a live connection store.
    // A provider with a known adapter is only DISCOVERED until a host-owned
    // probe persists current evidence. POST-only adapters are BLOCKED by
    // policy. Historical catalogue snapshots never promote runtime status.
    const state = hasOnlyBlockedAdapters
      ? "BLOCKED"
      : provider.adapters.length > 0
        ? "DISCOVERED"
        : provider.catalogState === "DISCOVERED"
          ? "DISCOVERED"
          : "UNKNOWN";
    if (!INTEGRATION_STATES.includes(state)) {
      throw new TypeError("PROVIDER_STATE_NOT_IN_CANONICAL_LIFECYCLE:" + state);
    }

    return {
      ...provider,
      state,
      connectionStatus: state,
      adapters: [...provider.adapters],
      capabilities: [...provider.capabilities],
    };
  }).sort((a, b) => a.providerId.localeCompare(b.providerId)));
}

const PROVIDERS = listProviderCapabilityRecords();
const BY_PROVIDER = new Map(PROVIDERS.map((record) => [record.providerId, record]));

/** Resolve a capability against actual provider, adapter, and transport policy. */
export function resolveProviderCapability({
  providerId, adapterId, capabilityId, permissionLevel = "READ",
} = {}) {
  const provider = BY_PROVIDER.get(providerId);
  if (!provider) return Object.freeze({ allowed: false, code: "PROVIDER_UNKNOWN" });
  const adapter = provider.adapters.find((item) => item.adapterId === adapterId);
  if (!adapter) return Object.freeze({ allowed: false, code: "ADAPTER_UNKNOWN" });
  const capability = adapter.capabilities.find((item) => item.capabilityId === capabilityId);
  if (!capability) return Object.freeze({ allowed: false, code: "CAPABILITY_UNKNOWN" });
  if (permissionLevel !== "READ" || capability.permissionLevel !== "READ") {
    return Object.freeze({ allowed: false, code: "PERMISSION_LEVEL_DENIED" });
  }
  if (capability.executionStatus !== "AVAILABLE_IN_CODE" ||
      capability.httpMethod !== "GET" ||
      !adapter.endpoint.startsWith("https://") ||
      adapter.adapterStatus !== "IMPLEMENTED") {
    return Object.freeze({ allowed: false, code: "TRANSPORT_POLICY_BLOCKED" });
  }
  return Object.freeze({
    allowed: true,
    code: "CAPABILITY_RESOLVED",
    providerId,
    adapterId,
    capabilityId,
    operation: capability.operation,
    permissionLevel: "READ",
    state: provider.state,
    connectionStatus: provider.state,
    liveVerified: false,
  });
}

export function getProviderCapabilityRegistrySourceRevision() {
  return SOURCE_REVISION;
}
