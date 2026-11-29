import {
  RemoteMcpReadOnlyClient,
  RemoteMcpReadOnlyError,
} from "./remote-mcp-readonly.mjs";

const PROVIDER_SPECS = Object.freeze({
  tinyfish: Object.freeze({
    adapterId: "tinyfish-mcp",
    name: "TinyFish hosted MCP",
    kind: "research",
    operations: Object.freeze({
      "tinyfish.search.read": "search",
      "tinyfish.page.fetch.read": "fetch_content",
    }),
  }),
  gitlab: Object.freeze({
    adapterId: "gitlab-mcp",
    name: "GitLab hosted MCP",
    kind: "source-control",
    operations: Object.freeze({
      "gitlab.project.read": "get_project",
      "gitlab.repository.file.read": "get_repository_file",
      "gitlab.repository.tree.read": "list_repository_tree",
      "gitlab.branches.list": "list_branches",
      "gitlab.commits.list": "list_commits",
      "gitlab.commit.read": "get_commit",
      "gitlab.merge-requests.list": "list_merge_requests",
      "gitlab.pipelines.list": "list_pipelines",
      "gitlab.work-items.list": "list_work_items",
    }),
  }),
});

/**
 * Register remote MCP providers with the existing KRATT orchestrator.
 *
 * This is the composition bridge, not a new policy engine. Reads are routed
 * through orchestrator.executeRead(), which requires VERIFIED_READ_ONLY.
 * The host must provide request-bound authorization and trusted evidence
 * verification when constructing the orchestrator.
 */
export function registerRemoteMcpAdapters({
  orchestrator,
  authorize,
  createVerificationEvidence,
  getGitLabAccessToken = null,
  getTinyFishAccessToken = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 20000,
} = {}) {
  if (!orchestrator ||
      typeof orchestrator.registerAdapter !== "function" ||
      typeof orchestrator.transitionAdapter !== "function" ||
      typeof orchestrator.executeRead !== "function") {
    throw new TypeError("KRATT_ORCHESTRATOR_CONTRACT_REQUIRED");
  }
  if (typeof authorize !== "function") throw new TypeError("TRUSTED_AUTHORIZER_REQUIRED");
  if (typeof createVerificationEvidence !== "function") {
    throw new TypeError("TRUSTED_VERIFICATION_EVIDENCE_FACTORY_REQUIRED");
  }

  const clients = new Map();
  const toolsets = new Map();
  const connectionStates = new Map();

  for (const providerId of Object.keys(PROVIDER_SPECS)) {
    const spec = PROVIDER_SPECS[providerId];
    const tokenProvider = providerId === "gitlab" ? getGitLabAccessToken : getTinyFishAccessToken;
    const client = new RemoteMcpReadOnlyClient({
      providerId,
      authorize,
      getAccessToken: tokenProvider,
      fetchImpl,
      timeoutMs,
    });
    clients.set(providerId, client);
    toolsets.set(providerId, new Set());
    connectionStates.set(providerId, "DISCOVERED");

    orchestrator.registerAdapter({
      id: spec.adapterId,
      name: spec.name,
      kind: spec.kind,
      capabilities: Object.keys(spec.operations),
      permissions: { read: true, write: false },
    }, {
      read: async ({ capability, input }) => {
        const tool = spec.operations[capability];
        if (!tool) throw new RemoteMcpReadOnlyError("MCP_CAPABILITY_NOT_ALLOWED");
        if (!toolsets.get(providerId).has(tool)) {
          throw new RemoteMcpReadOnlyError("MCP_TOOL_NOT_ADVERTISED");
        }
        return client.callTool(tool, input);
      },
      // Deliberately no write handler.
    });
  }

  async function connect(providerId) {
    const spec = PROVIDER_SPECS[providerId];
    const client = clients.get(providerId);
    if (!spec || !client) return Object.freeze({ status: "NOT_FOUND", reason: "MCP_PROVIDER_UNKNOWN" });
    if (connectionStates.get(providerId) !== "DISCOVERED") {
      return Object.freeze({ status: "BLOCKED", reason: "MCP_CONNECT_ALREADY_ATTEMPTED" });
    }

    const connected = orchestrator.transitionAdapter(spec.adapterId, "CONNECTED_UNVERIFIED");
    if (connected?.status !== "OK") {
      return Object.freeze({ status: "BLOCKED", reason: connected?.reason ?? "ADAPTER_CONNECT_TRANSITION_DENIED" });
    }
    connectionStates.set(providerId, "CONNECTED_UNVERIFIED");

    try {
      await client.initialize();
      const advertised = await client.listTools();
      const accepted = advertised
        .map((tool) => tool.name)
        .filter((name) => Object.values(spec.operations).includes(name));
      if (!accepted.length) throw new RemoteMcpReadOnlyError("MCP_NO_ALLOWED_TOOLS_ADVERTISED");
      toolsets.set(providerId, new Set(accepted));

      const evidence = createVerificationEvidence(Object.freeze({
        providerId,
        adapterId: spec.adapterId,
        endpoint: client.endpoint,
        protocolVersion: "2025-06-18",
        advertisedTools: Object.freeze([...accepted].sort()),
      }));
      if (!evidence || typeof evidence !== "object" ||
          typeof evidence.verifierId !== "string" || !evidence.verifierId.trim()) {
        throw new RemoteMcpReadOnlyError("MCP_TRUSTED_VERIFICATION_EVIDENCE_MISSING");
      }
      const verified = orchestrator.transitionAdapter(spec.adapterId, "VERIFIED_READ_ONLY", evidence);
      if (verified?.status !== "OK") {
        throw new RemoteMcpReadOnlyError(verified?.reason ?? "MCP_READ_ONLY_PROMOTION_DENIED");
      }
      connectionStates.set(providerId, "VERIFIED_READ_ONLY");
      return Object.freeze({
        status: "OK",
        providerId,
        adapterId: spec.adapterId,
        state: "VERIFIED_READ_ONLY",
        advertisedTools: Object.freeze([...accepted].sort()),
      });
    } catch (error) {
      connectionStates.set(providerId, "ERROR");
      orchestrator.transitionAdapter(spec.adapterId, "ERROR", {
        reason: error instanceof RemoteMcpReadOnlyError ? error.code : "MCP_CONNECT_FAILED",
      });
      return Object.freeze({
        status: "ERROR",
        providerId,
        adapterId: spec.adapterId,
        state: "ERROR",
        reason: error instanceof RemoteMcpReadOnlyError ? error.code : "MCP_CONNECT_FAILED",
      });
    }
  }

  async function read({ providerId, capability, input, correlationId } = {}) {
    const spec = PROVIDER_SPECS[providerId];
    if (!spec) return Object.freeze({ status: "NOT_FOUND", reason: "MCP_PROVIDER_UNKNOWN" });
    return orchestrator.executeRead({
      adapterId: spec.adapterId,
      capability,
      input,
      correlationId,
    });
  }

  return Object.freeze({
    connect,
    read,
    snapshot() {
      return Object.freeze(Object.fromEntries(connectionStates.entries()));
    },
  });
}

export function getRemoteMcpAdapterSpecs() {
  return Object.freeze(Object.entries(PROVIDER_SPECS).map(([providerId, spec]) =>
    Object.freeze({
      providerId,
      adapterId: spec.adapterId,
      name: spec.name,
      capabilities: Object.freeze(Object.keys(spec.operations)),
      writeEnabled: false,
    })
  ));
}
