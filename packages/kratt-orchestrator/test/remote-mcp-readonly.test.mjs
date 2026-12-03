import test from "node:test";
import assert from "node:assert/strict";
import {
  RemoteMcpReadOnlyClient,
  RemoteMcpReadOnlyError,
  getRemoteMcpProviderInfo,
} from "../src/adapters/remote-mcp-readonly.mjs";

test("provider registry pins MCP endpoints and read-only tool allowlists", () => {
  const tinyfish = getRemoteMcpProviderInfo("tinyfish");
  const gitlab = getRemoteMcpProviderInfo("gitlab");
  assert.equal(tinyfish.endpoint, "https://agent.tinyfish.ai/mcp");
  assert.deepEqual(tinyfish.allowedTools, ["search", "fetch_content"]);
  assert.equal(gitlab.endpoint, "https://gitlab.com/api/v4/mcp");
  assert.ok(gitlab.allowedTools.includes("get_repository_file"));
  assert.ok(!gitlab.allowedTools.includes("add_commit"));
  assert.ok(!gitlab.allowedTools.includes("save_merge_request"));
  assert.throws(() => getRemoteMcpProviderInfo("arbitrary"), {
    code: "MCP_PROVIDER_UNSUPPORTED",
  });
});

test("MCP POST transport is blocked before credentials and fetch are accessed", async () => {
  const calls = { fetch: 0, token: 0, authorization: 0 };
  const client = new RemoteMcpReadOnlyClient({
    providerId: "gitlab",
    authorize: async () => {
      calls.authorization += 1;
      return true;
    },
    getAccessToken: async () => {
      calls.token += 1;
      return "test-token-never-used";
    },
    fetchImpl: async () => {
      calls.fetch += 1;
      return new Response();
    },
  });

  await assert.rejects(client.initialize(), (error) =>
    error instanceof RemoteMcpReadOnlyError &&
    error.code === "MCP_TRANSPORT_BLOCKED_BY_GET_ONLY_POLICY"
  );
  assert.equal(calls.authorization, 1);
  assert.equal(calls.token, 0);
  assert.equal(calls.fetch, 0);
  assert.equal(client.initialized, false);
});

test("direct MCP tool calls cannot bypass the uninitialized transport gate", async () => {
  let networkCalls = 0;
  const client = new RemoteMcpReadOnlyClient({
    providerId: "tinyfish",
    authorize: async () => true,
    fetchImpl: async () => {
      networkCalls += 1;
      return new Response();
    },
  });

  await assert.rejects(client.callTool("search", { query: "KRATT" }), {
    code: "MCP_NOT_INITIALIZED",
  });
  await assert.rejects(client.initialize(), {
    code: "MCP_TRANSPORT_BLOCKED_BY_GET_ONLY_POLICY",
  });
  assert.equal(networkCalls, 0);
});

test("requires a trusted authorizer and rejects unsupported provider IDs", () => {
  assert.throws(() => new RemoteMcpReadOnlyClient({
    providerId: "tinyfish",
    fetchImpl: async () => new Response(),
  }), { code: "MCP_TRUSTED_AUTHORIZER_REQUIRED" });

  assert.throws(() => new RemoteMcpReadOnlyClient({
    providerId: "unlisted",
    authorize: async () => true,
    fetchImpl: async () => new Response(),
  }), { code: "MCP_PROVIDER_UNSUPPORTED" });
});
