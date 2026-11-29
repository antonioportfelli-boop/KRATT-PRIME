import { createHash } from "node:crypto";

const REGISTRY = Object.freeze({
  tinyfish: Object.freeze({
    endpoint: "https://agent.tinyfish.ai/mcp",
    protocolVersion: "2025-06-18",
    tools: Object.freeze(["search", "fetch_content"]),
    headers: Object.freeze({}),
  }),
  gitlab: Object.freeze({
    endpoint: "https://gitlab.com/api/v4/mcp",
    protocolVersion: "2025-06-18",
    tools: Object.freeze([
      "get_mcp_server_version", "get_project", "get_user", "get_group",
      "list_groups", "list_projects", "list_project_members", "list_todos",
      "list_user_events", "list_milestones", "search", "search_labels",
      "semantic_search", "get_pages_content", "get_merge_request",
      "list_merge_requests", "get_work_item", "get_work_item_types",
      "get_saved_view_work_items", "list_work_item_saved_views", "list_work_items",
      "list_branches", "get_repository_file", "list_repository_tree",
      "get_commit", "list_commits", "list_releases", "list_tags",
      "get_pipeline", "get_job", "get_artifact_file", "list_pipelines",
      "list_pipeline_schedules", "list_wiki_pages", "get_wiki_page",
    ]),
    headers: Object.freeze({
      "X-Gitlab-Enabled-Mcp-Server-Toolsets": "meta,core,merge_requests,work_items,repository,ci,wikis",
    }),
  }),
});

const MAX_ARGS = 64 * 1024;
const MAX_RESPONSE = 2 * 1024 * 1024;

export class RemoteMcpReadOnlyError extends Error {
  constructor(code, status) {
    super(code);
    this.name = "RemoteMcpReadOnlyError";
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

function normalize(value, depth = 0) {
  if (depth > 24) throw new RemoteMcpReadOnlyError("MCP_ARGUMENTS_TOO_DEEP");
  if (value === null || ["string", "boolean"].includes(typeof value)) return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    const out = [];
    for (let i = 0; i < value.length; i += 1) {
      if (!Object.hasOwn(value, i)) throw new RemoteMcpReadOnlyError("MCP_ARGUMENTS_ARRAY_HOLE");
      out.push(normalize(value[i], depth + 1));
    }
    return out;
  }
  if (!value || typeof value !== "object" ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new RemoteMcpReadOnlyError("MCP_ARGUMENTS_NOT_JSON");
  }
  const out = Object.create(null);
  for (const key of Object.keys(value).sort()) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
      throw new RemoteMcpReadOnlyError("MCP_ARGUMENTS_ACCESSOR_DENIED");
    }
    out[key] = normalize(descriptor.value, depth + 1);
  }
  return out;
}

function canonical(value) {
  const normalized = normalize(value);
  const json = JSON.stringify(normalized);
  if (Buffer.byteLength(json, "utf8") > MAX_ARGS) {
    throw new RemoteMcpReadOnlyError("MCP_ARGUMENTS_TOO_LARGE");
  }
  return { normalized, json };
}

function digest(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function decodeResponse(text, contentType, expectedId) {
  if (text.length > MAX_RESPONSE) throw new RemoteMcpReadOnlyError("MCP_RESPONSE_TOO_LARGE");
  let messages;
  if (contentType.toLowerCase().includes("text/event-stream")) {
    messages = text.split(/\r?\n\r?\n/).flatMap((block) => {
      const data = block.split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, "")).join("\n");
      if (!data || data === "[DONE]") return [];
      try { return [JSON.parse(data)]; }
      catch { throw new RemoteMcpReadOnlyError("MCP_SSE_PAYLOAD_INVALID"); }
    });
  } else {
    try { messages = [JSON.parse(text)]; }
    catch { throw new RemoteMcpReadOnlyError("MCP_RESPONSE_INVALID_JSON"); }
  }
  const message = messages.find((item) => item && item.id === expectedId);
  if (!message || message.jsonrpc !== "2.0") throw new RemoteMcpReadOnlyError("MCP_RESPONSE_ID_MISMATCH");
  if (message.error) throw new RemoteMcpReadOnlyError("MCP_REMOTE_ERROR");
  if (!Object.hasOwn(message, "result")) throw new RemoteMcpReadOnlyError("MCP_RESULT_MISSING");
  return message.result;
}

/**
 * Host-side transport only. It never accepts arbitrary URLs or exposes provider
 * write tools. The host must supply trusted authz and credential callbacks.
 */
export class RemoteMcpReadOnlyClient {
  #provider;
  #providerId;
  #fetch;
  #authorize;
  #getToken;
  #timeoutMs;
  #id = 0;
  #sessionId = null;
  #protocolVersion = null;
  #initialized = false;
  #advertised = new Set();

  constructor({ providerId, authorize, getAccessToken = null,
    fetchImpl = globalThis.fetch, timeoutMs = 20000 } = {}) {
    const provider = REGISTRY[providerId];
    if (!provider) throw new RemoteMcpReadOnlyError("MCP_PROVIDER_UNSUPPORTED");
    if (typeof authorize !== "function") throw new RemoteMcpReadOnlyError("MCP_TRUSTED_AUTHORIZER_REQUIRED");
    if (typeof fetchImpl !== "function") throw new RemoteMcpReadOnlyError("MCP_FETCH_UNAVAILABLE");
    if (getAccessToken !== null && typeof getAccessToken !== "function") {
      throw new RemoteMcpReadOnlyError("MCP_TOKEN_PROVIDER_INVALID");
    }
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120000) {
      throw new RemoteMcpReadOnlyError("MCP_TIMEOUT_INVALID");
    }
    this.#provider = provider;
    this.#providerId = providerId;
    this.#fetch = fetchImpl;
    this.#authorize = authorize;
    this.#getToken = getAccessToken;
    this.#timeoutMs = timeoutMs;
  }

  get endpoint() { return this.#provider.endpoint; }
  get initialized() { return this.#initialized; }

  async #permit(operation, argsJson) {
    let permitted = false;
    try {
      permitted = await this.#authorize(Object.freeze({
        providerId: this.#providerId,
        operation,
        argsDigest: digest(argsJson),
      }));
    } catch { permitted = false; }
    if (permitted !== true) throw new RemoteMcpReadOnlyError("MCP_OPERATION_DENIED");
  }

  async #send(method, params, notification = false) {
    const id = notification ? undefined : ++this.#id;
    const body = JSON.stringify({ jsonrpc: "2.0", ...(notification ? {} : { id }), method, params });
    const headers = new Headers({
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
      ...this.#provider.headers,
    });
    if (this.#sessionId) headers.set("Mcp-Session-Id", this.#sessionId);
    if (this.#protocolVersion) headers.set("MCP-Protocol-Version", this.#protocolVersion);

    if (this.#getToken) {
      let token;
      try { token = await this.#getToken(); }
      catch { throw new RemoteMcpReadOnlyError("MCP_CREDENTIAL_UNAVAILABLE"); }
      if (token !== null && token !== undefined) {
        if (typeof token !== "string" || !token.trim() || /[\r\n]/.test(token)) {
          throw new RemoteMcpReadOnlyError("MCP_CREDENTIAL_INVALID");
        }
        headers.set("Authorization", "Bearer " + token);
      }
    }

    let response;
    try {
      response = await this.#fetch(this.#provider.endpoint, {
        method: "POST", headers, body, redirect: "error",
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch { throw new RemoteMcpReadOnlyError("MCP_TRANSPORT_FAILED"); }

    const session = response.headers.get("Mcp-Session-Id");
    if (session) this.#sessionId = session;
    if (response.status === 401) throw new RemoteMcpReadOnlyError("MCP_AUTH_REQUIRED", 401);
    if (response.status === 403) throw new RemoteMcpReadOnlyError("MCP_SCOPE_DENIED", 403);
    if (notification && response.status === 202) return null;
    if (!response.ok) throw new RemoteMcpReadOnlyError("MCP_HTTP_ERROR", response.status);
    const text = await response.text();
    if (notification) return null;
    return decodeResponse(text, response.headers.get("content-type") || "application/json", id);
  }

  async initialize() {
    if (this.#initialized) return true;
    const empty = canonical({});
    await this.#permit("mcp.initialize", empty.json);
    const result = await this.#send("initialize", {
      protocolVersion: this.#provider.protocolVersion,
      capabilities: {},
      clientInfo: { name: "kratt-prime-readonly-mcp", version: "0.1.0" },
    });
    if (!result || result.protocolVersion !== this.#provider.protocolVersion) {
      throw new RemoteMcpReadOnlyError("MCP_NEGOTIATION_FAILED");
    }
    this.#protocolVersion = result.protocolVersion;
    await this.#send("notifications/initialized", {}, true);
    this.#initialized = true;
    return true;
  }

  async listTools() {
    if (!this.#initialized) throw new RemoteMcpReadOnlyError("MCP_NOT_INITIALIZED");
    const empty = canonical({});
    await this.#permit("mcp.tools.list", empty.json);
    const result = await this.#send("tools/list", {});
    if (!result || !Array.isArray(result.tools)) throw new RemoteMcpReadOnlyError("MCP_TOOLS_RESPONSE_INVALID");
    const tools = result.tools.filter((tool) =>
      tool && typeof tool.name === "string" && this.#provider.tools.includes(tool.name));
    this.#advertised = new Set(tools.map((tool) => tool.name));
    return Object.freeze(tools.map((tool) => Object.freeze({
      name: tool.name,
      description: typeof tool.description === "string" ? tool.description : "",
      inputSchema: tool.inputSchema || { type: "object" },
    })));
  }

  async callTool(name, args = {}) {
    if (!this.#initialized) throw new RemoteMcpReadOnlyError("MCP_NOT_INITIALIZED");
    if (typeof name !== "string" || !this.#provider.tools.includes(name)) {
      throw new RemoteMcpReadOnlyError("MCP_TOOL_NOT_ALLOWED");
    }
    if (!this.#advertised.size) await this.listTools();
    if (!this.#advertised.has(name)) throw new RemoteMcpReadOnlyError("MCP_TOOL_NOT_ADVERTISED");
    const input = canonical(args);
    await this.#permit("mcp.tool." + name, input.json);
    const result = await this.#send("tools/call", { name, arguments: input.normalized });
    if (result && result.isError === true) throw new RemoteMcpReadOnlyError("MCP_TOOL_ERROR");
    return result;
  }
}

export function getRemoteMcpProviderInfo(providerId) {
  const provider = REGISTRY[providerId];
  if (!provider) throw new RemoteMcpReadOnlyError("MCP_PROVIDER_UNSUPPORTED");
  return Object.freeze({
    providerId,
    endpoint: provider.endpoint,
    protocolVersion: provider.protocolVersion,
    allowedTools: provider.tools,
  });
}
