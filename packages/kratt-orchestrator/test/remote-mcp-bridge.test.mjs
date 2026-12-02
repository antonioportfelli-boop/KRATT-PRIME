import test from "node:test";
import assert from "node:assert/strict";
import { createOrchestrator } from "../src/orchestrator.mjs";
import {
  registerRemoteMcpAdapters,
  getRemoteMcpAdapterSpecs,
} from "../src/adapters/remote-mcp-bridge.mjs";

const AT = "2026-11-29T12:00:00.000Z";

function jsonResponse(payload, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  });
}

function mockMcpFetch({ providerTools, onRequest = () => {} }) {
  return async (url, options) => {
    const request = JSON.parse(options.body);
    onRequest({ url, options, request });

    if (request.method === "initialize") {
      return jsonResponse({
        jsonrpc: "2.0",
        id: request.id,
        result: {
          protocolVersion: request.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "mock-provider", version: "1.0.0" },
        },
      }, { "Mcp-Session-Id": "mock-session" });
    }
    if (request.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    if (request.method === "tools/list") {
      return jsonResponse({
        jsonrpc: "2.0",
        id: request.id,
        result: {
          tools: [
            ...providerTools.map(name => ({ name, inputSchema: { type: "object" } })),
            { name: "add_commit", inputSchema: { type: "object" } },
            { name: "run_web_automation", inputSchema: { type: "object" } },
          ],
        },
      });
    }
    if (request.method === "tools/call") {
      return jsonResponse({
        jsonrpc: "2.0",
        id: request.id,
        result: {
          isError: false,
          content: [{ type: "text", text: "mock read result" }],
        },
      });
    }
    throw new Error("UNEXPECTED_MCP_METHOD");
  };
}

function setup({
  authorize = async () => true,
  evidenceFactory = () => ({ verifierId: "trusted-host", evidenceId: "verified-response-1" }),
  verifier = evidence => evidence?.verifierId === "trusted-host" && evidence?.evidenceId === "verified-response-1",
  fetchImpl,
} = {}) {
  const orchestrator = createOrchestrator({
    now: () => AT,
    verifyAdapterEvidence: verifier,
  });
  const bridge = registerRemoteMcpAdapters({
    orchestrator,
    authorize,
    createVerificationEvidence: evidenceFactory,
    getGitLabAccessToken: async () => "opaque-gitlab-token",
    getTinyFishAccessToken: async () => "opaque-tinyfish-token",
    fetchImpl,
  });
  return { orchestrator, bridge };
}

test("registers both hosted MCP providers in the existing KRATT lifecycle as read-only", () => {
  const { orchestrator, bridge } = setup({
    fetchImpl: mockMcpFetch({ providerTools: ["search", "fetch_content", "get_repository_file"] }),
  });
  const specs = getRemoteMcpAdapterSpecs();
  assert.deepEqual(specs.map(spec => spec.providerId), ["tinyfish", "gitlab"]);
  assert.ok(specs.every(spec => spec.writeEnabled === false));

  const snapshot = orchestrator.snapshot();
  assert.deepEqual(snapshot.adapters.map(adapter => adapter.id), ["tinyfish-mcp", "gitlab-mcp"]);
  assert.ok(snapshot.adapters.every(adapter =>
    adapter.state === "DISCOVERED" &&
    adapter.permissions.read === true &&
    adapter.permissions.write === false
  ));
  assert.deepEqual(bridge.snapshot(), {
    tinyfish: "DISCOVERED",
    gitlab: "DISCOVERED",
  });
});

test("TinyFish connects through trusted promotion and reads through executeRead", async () => {
  const calls = [];
  const { orchestrator, bridge } = setup({
    fetchImpl: mockMcpFetch({
      providerTools: ["search", "fetch_content"],
      onRequest: detail => calls.push(detail),
    }),
  });

  const before = await bridge.read({
    providerId: "tinyfish",
    capability: "tinyfish.search.read",
    input: { query: "KRATT" },
  });
  assert.equal(before.status, "BLOCKED");
  assert.equal(before.reason, "ADAPTER_NOT_VERIFIED_READ_ONLY");

  const connected = await bridge.connect("tinyfish");
  assert.equal(connected.status, "OK");
  assert.equal(connected.state, "VERIFIED_READ_ONLY");
  assert.deepEqual(connected.advertisedTools, ["fetch_content", "search"]);

  const result = await bridge.read({
    providerId: "tinyfish",
    capability: "tinyfish.search.read",
    input: { query: "KRATT" },
    correlationId: "wave6-test-correlation",
  });
  assert.equal(result.status, "OK");
  assert.equal(result.reason, "READ_COMPLETED");
  assert.equal(result.output.content[0].text, "mock read result");
  assert.equal(result.provenance.capability, "tinyfish.search.read");
  assert.equal(result.provenance.correlationId, "wave6-test-correlation");
  assert.ok(calls.every(call => call.url === "https://agent.tinyfish.ai/mcp"));
  assert.equal(orchestrator.verifyJournal().status, "OK");
});

test("GitLab token is host-injected and only the mapped read operation reaches its MCP tool", async () => {
  const calls = [];
  const { bridge } = setup({
    fetchImpl: mockMcpFetch({
      providerTools: ["get_project", "get_repository_file", "list_repository_tree"],
      onRequest: detail => calls.push(detail),
    }),
  });

  const connected = await bridge.connect("gitlab");
  assert.equal(connected.status, "OK");
  assert.equal(connected.adapterId, "gitlab-mcp");

  const result = await bridge.read({
    providerId: "gitlab",
    capability: "gitlab.repository.file.read",
    input: { project_id: "ARHIDEKT/my-side-project", file_path: "README.md", ref: "main" },
  });
  assert.equal(result.status, "OK");
  const toolCall = calls.find(call => call.request.method === "tools/call");
  assert.equal(toolCall.url, "https://gitlab.com/api/v4/mcp");
  assert.equal(new Headers(toolCall.options.headers).get("authorization"), "Bearer opaque-gitlab-token");
  assert.equal(toolCall.request.params.name, "get_repository_file");
  assert.equal(toolCall.request.params.arguments.file_path, "README.md");
});

test("a failed trusted authorization check leaves the provider blocked in ERROR", async () => {
  const { orchestrator, bridge } = setup({
    authorize: async ({ operation }) => operation !== "mcp.initialize",
    fetchImpl: mockMcpFetch({ providerTools: ["search"] }),
  });
  const result = await bridge.connect("tinyfish");
  assert.equal(result.status, "ERROR");
  assert.equal(result.reason, "MCP_OPERATION_DENIED");
  assert.equal(bridge.snapshot().tinyfish, "ERROR");

  const read = await bridge.read({
    providerId: "tinyfish",
    capability: "tinyfish.search.read",
    input: { query: "denied" },
  });
  assert.equal(read.status, "BLOCKED");
  assert.equal(read.reason, "ADAPTER_NOT_VERIFIED_READ_ONLY");
  assert.equal(orchestrator.snapshot().adapters.find(adapter => adapter.id === "tinyfish-mcp").state, "ERROR");
});

test("an untrusted verification result cannot promote a connected MCP provider", async () => {
  const { orchestrator, bridge } = setup({
    evidenceFactory: () => ({ verifierId: "caller-claimed-verifier", evidenceId: "verified-response-1" }),
    verifier: () => false,
    fetchImpl: mockMcpFetch({ providerTools: ["search"] }),
  });
  const result = await bridge.connect("tinyfish");
  assert.equal(result.status, "ERROR");
  assert.equal(result.reason, "TRUSTED_ADAPTER_VERIFICATION_REQUIRED");
  assert.equal(orchestrator.snapshot().adapters.find(adapter => adapter.id === "tinyfish-mcp").state, "ERROR");
});

test("unknown provider and all write-capability attempts remain denied", async () => {
  const { orchestrator, bridge } = setup({
    fetchImpl: mockMcpFetch({ providerTools: ["search"] }),
  });
  assert.equal((await bridge.connect("unknown")).status, "NOT_FOUND");

  const result = await orchestrator.requestWrite({
    adapterId: "tinyfish-mcp",
    capability: "tinyfish.search.read",
    target: "external-resource",
    payload: { mutate: true },
    actor: "architect",
  });
  assert.equal(result.status, "DENY");
  assert.equal(result.reason, "WRITE_CAPABILITY_NOT_GRANTED");
});
