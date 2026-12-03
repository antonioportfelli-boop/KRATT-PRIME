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
    if (!spec) return Object.freeze({ status: "NOT_FOUND", reason: "MCP_PROVIDER_UNKNOWN" });

    // Both registered MCP providers use Streamable HTTP JSON-RPC POST.
    // Wave 7's external adapter policy permits GET only; do not attempt a
    // token lookup, authorization promotion, or network request here.
    connectionStates.set(providerId, "BLOCKED_BY_POLICY");
    return Object.freeze({
      status: "BLOCKED",
      providerId,
      adapterId: spec.adapterId,
      state: "BLOCKED_BY_POLICY",
      reason: "GET_ONLY_NETWORK_POLICY",
    });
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
      transportId: "mcp-streamable-http",
      httpMethod: "POST",
      executionStatus: "BLOCKED_BY_GET_ONLY_POLICY",
      writeEnabled: false,
    })
  ));
}
