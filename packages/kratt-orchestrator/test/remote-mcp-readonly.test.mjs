import test from "node:test";
import assert from "node:assert/strict";
import {
  RemoteMcpReadOnlyClient,
  RemoteMcpReadOnlyError,
  getRemoteMcpProviderInfo,
} from "../src/adapters/remote-mcp-readonly.mjs";

function jsonResponse(payload, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  });
}

function responseForRequest(body) {
  const request = JSON.parse(body);
  if (request.method === "initialize") {
    return jsonResponse({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        protocolVersion: request.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "mock-mcp", version: "1.0.0" },
      },
    }, { "Mcp-Session-Id": "session-123" });
  }
  if (request.method === "notifications/initialized") return new Response(null, { status: 202 });
  if (request.method === "tools/list") {
    return jsonResponse({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        tools: [
          { name: "search", description: "read-only search", inputSchema: { type: "object" } },
          { name: "fetch_content", description: "read-only fetch", inputSchema: { type: "object" } },
          { name: "run_web_automation", description: "side-effecting tool", inputSchema: { type: "object" } },
        ],
      },
    });
  }
  if (request.method === "tools/call") {
    return jsonResponse({
      jsonrpc: "2.0",
      id: request.id,
      result: { content: [{ type: "text", text: "read result" }], isError: false },
    });
  }
  return jsonResponse({ jsonrpc: "2.0", id: request.id, error: { code: -32601 } });
}

test("provider registry pins endpoints and read-only allowlists", () => {
  const tinyfish = getRemoteMcpProviderInfo("tinyfish");
  const gitlab = getRemoteMcpProviderInfo("gitlab");
  assert.equal(tinyfish.endpoint, "https://agent.tinyfish.ai/mcp");
  assert.deepEqual(tinyfish.allowedTools, ["search", "fetch_content"]);
  assert.equal(gitlab.endpoint, "https://gitlab.com/api/v4/mcp");
  assert.ok(gitlab.allowedTools.includes("get_repository_file"));
  assert.ok(!gitlab.allowedTools.includes("add_commit"));
  assert.ok(!gitlab.allowedTools.includes("save_merge_request"));
  assert.throws(() => getRemoteMcpProviderInfo("arbitrary"), { code: "MCP_PROVIDER_UNSUPPORTED" });
});

test("initializes Streamable HTTP, carries session and protocol headers, filters writes", async () => {
  const calls = [];
  const client = new RemoteMcpReadOnlyClient({
    providerId: "tinyfish",
    authorize: async () => true,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return responseForRequest(options.body);
    },
  });
  await client.initialize();
  const tools = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name), ["search", "fetch_content"]);
  assert.ok(calls.every((call) => call.url === "https://agent.tinyfish.ai/mcp"));
  const requestHeaders = new Headers(calls[2].options.headers);
  assert.equal(requestHeaders.get("Mcp-Session-Id"), "session-123");
  assert.equal(requestHeaders.get("MCP-Protocol-Version"), "2025-06-18");
});

test("rejects unapproved tools and executes only advertised allowlisted tools", async () => {
  let count = 0;
  const client = new RemoteMcpReadOnlyClient({
    providerId: "tinyfish",
    authorize: async () => true,
    fetchImpl: async (_url, options) => {
      count += 1;
      return responseForRequest(options.body);
    },
  });
  await client.initialize();
  await assert.rejects(
    client.callTool("run_web_automation", { goal: "edit a repository" }),
    { code: "MCP_TOOL_NOT_ALLOWED" },
  );
  const result = await client.callTool("search", { query: "KRATT" });
  assert.equal(result.content[0].text, "read result");
  assert.equal(count, 4);
});

test("trusted authorization callback fails closed before the remote side effect", async () => {
  let networkCalls = 0;
  const client = new RemoteMcpReadOnlyClient({
    providerId: "tinyfish",
    authorize: async ({ operation }) => operation !== "mcp.tool.search",
    fetchImpl: async (_url, options) => {
      networkCalls += 1;
      return responseForRequest(options.body);
    },
  });
  await client.initialize();
  await assert.rejects(client.callTool("search", { query: "repo" }), {
    code: "MCP_OPERATION_DENIED",
  });
  assert.equal(networkCalls, 3);
});

test("GitLab token is injected server-side and read toolsets are selected", async () => {
  const seen = [];
  const client = new RemoteMcpReadOnlyClient({
    providerId: "gitlab",
    authorize: async () => true,
    getAccessToken: async () => "opaque-test-token",
    fetchImpl: async (url, options) => {
      seen.push({ url, headers: new Headers(options.headers) });
      return responseForRequest(options.body);
    },
  });
  await client.initialize();
  await client.listTools();
  assert.equal(seen[0].url, "https://gitlab.com/api/v4/mcp");
  assert.equal(seen[0].headers.get("authorization"), "Bearer opaque-test-token");
  assert.equal(seen[0].headers.get("X-Gitlab-Enabled-Mcp-Server-Toolsets"),
    "meta,core,merge_requests,work_items,repository,ci,wikis");
});

test("maps authentication and scope failures to safe errors", async () => {
  const unauthorized = new RemoteMcpReadOnlyClient({
    providerId: "gitlab",
    authorize: async () => true,
    fetchImpl: async () => new Response("do not echo this body", { status: 401 }),
  });
  await assert.rejects(unauthorized.initialize(), (error) =>
    error instanceof RemoteMcpReadOnlyError &&
    error.code === "MCP_AUTH_REQUIRED" &&
    !error.message.includes("echo")
  );

  const forbidden = new RemoteMcpReadOnlyClient({
    providerId: "gitlab",
    authorize: async () => true,
    fetchImpl: async () => new Response("do not echo this body", { status: 403 }),
  });
  await assert.rejects(forbidden.initialize(), { code: "MCP_SCOPE_DENIED" });
});

test("requires a trusted authorizer and rejects non-JSON arguments", async () => {
  assert.throws(() => new RemoteMcpReadOnlyClient({
    providerId: "tinyfish",
    fetchImpl: async () => new Response(),
  }), { code: "MCP_TRUSTED_AUTHORIZER_REQUIRED" });

  const client = new RemoteMcpReadOnlyClient({
    providerId: "tinyfish",
    authorize: async () => true,
    fetchImpl: async (_url, options) => responseForRequest(options.body),
  });
  await client.initialize();
  await assert.rejects(client.callTool("search", { invalid: undefined }), {
    code: "MCP_ARGUMENTS_NOT_JSON",
  });
});
