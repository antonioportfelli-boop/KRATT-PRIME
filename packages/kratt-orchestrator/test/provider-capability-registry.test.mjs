import test from "node:test";
import assert from "node:assert/strict";
import { INTEGRATION_STATES } from "../../kratt-core/src/integration-registry.mjs";
import {
  listProviderCapabilityRecords,
  resolveProviderCapability,
  getProviderCapabilityRegistrySourceRevision,
} from "../src/adapters/provider-capability-registry.mjs";

test("provider IDs are unique and REST/MCP adapters share one GitLab provider identity", () => {
  const providers = listProviderCapabilityRecords();
  const ids = providers.map((item) => item.providerId);
  assert.equal(new Set(ids).size, ids.length);
  const gitlab = providers.find((item) => item.providerId === "gitlab");
  assert.ok(gitlab);
  assert.deepEqual(
    gitlab.adapters.map((item) => item.adapterId).sort(),
    ["gitlab-http", "gitlab-mcp"],
  );
});

test("HTTP adapter capabilities correspond to fixed HTTPS GET contracts and never enable writes", () => {
  for (const provider of listProviderCapabilityRecords()) {
    for (const adapter of provider.adapters) {
      assert.deepEqual(adapter.writeCapabilities, []);
      if (adapter.transportId === "https-rest") {
        assert.equal(adapter.httpMethod, "GET");
        assert.ok(adapter.endpoint.startsWith("https://"));
        assert.equal(adapter.permissionLevel, "READ_ONLY");
        assert.ok(adapter.capabilities.every((item) =>
          item.operation === "READ" &&
          item.permissionLevel === "READ" &&
          item.executionStatus === "AVAILABLE_IN_CODE"
        ));
      }
    }
  }
});

test("MCP providers are inventoried but blocked because their transport uses POST", () => {
  const providers = listProviderCapabilityRecords();
  for (const providerId of ["gitlab", "tinyfish"]) {
    const adapter = providers.find((item) => item.providerId === providerId)
      .adapters.find((item) => item.transportId === "mcp-streamable-http");
    assert.ok(adapter);
    assert.equal(adapter.httpMethod, "POST");
    assert.equal(adapter.permissionLevel, "BLOCKED");
    assert.equal(adapter.adapterStatus, "IMPLEMENTED_BUT_POLICY_BLOCKED");
    assert.ok(adapter.capabilities.every((item) =>
      item.executionStatus === "BLOCKED_BY_GET_ONLY_POLICY"
    ));
  }
});

test("capability resolution fails closed for unknown provider, adapter, capability and WRITE", () => {
  assert.deepEqual(resolveProviderCapability({ providerId: "missing" }), {
    allowed: false, code: "PROVIDER_UNKNOWN",
  });
  assert.deepEqual(resolveProviderCapability({
    providerId: "github", adapterId: "missing", capabilityId: "github.repository.read",
  }), { allowed: false, code: "ADAPTER_UNKNOWN" });
  assert.deepEqual(resolveProviderCapability({
    providerId: "github", adapterId: "github-http", capabilityId: "github.repository.write",
  }), { allowed: false, code: "CAPABILITY_UNKNOWN" });
  assert.deepEqual(resolveProviderCapability({
    providerId: "github", adapterId: "github-http",
    capabilityId: "github.repository.read", permissionLevel: "WRITE",
  }), { allowed: false, code: "PERMISSION_LEVEL_DENIED" });
});

test("supported GET capability resolution never asserts live authentication", () => {
  const result = resolveProviderCapability({
    providerId: "github",
    adapterId: "github-http",
    capabilityId: "github.repository.read",
  });
  assert.equal(result.allowed, true);
  assert.equal(result.state, "DISCOVERED");
  assert.equal(result.connectionStatus, "DISCOVERED");
  assert.equal(result.liveVerified, false);
  assert.equal(getProviderCapabilityRegistrySourceRevision(), "8d49c5c3bc79bb3c77539c15430aa0ec565c5006");
});

test("source-only status never promotes stale catalogue evidence to a live lifecycle state", () => {
  const providers = listProviderCapabilityRecords();
  const byId = id => providers.find(item => item.providerId === id);

  for (const provider of providers) {
    assert.ok(INTEGRATION_STATES.includes(provider.state), provider.providerId + " state must use canonical lifecycle");
    assert.equal(provider.connectionStatus, provider.state);
  }

  const lovable = byId("lovable");
  assert.equal(lovable.catalogState, "CONNECTED_UNVERIFIED");
  assert.equal(lovable.state, "UNKNOWN");
  assert.equal(lovable.adapters.length, 0);
  assert.equal(lovable.capabilities.length, 0);

  const github = byId("github");
  assert.equal(github.catalogState, "CONNECTED_UNVERIFIED");
  assert.equal(github.state, "DISCOVERED");

  const tinyfish = byId("tinyfish");
  assert.equal(tinyfish.state, "BLOCKED");
  const gitlab = byId("gitlab");
  assert.equal(gitlab.catalogState, "DISCOVERED");
  assert.equal(gitlab.state, "DISCOVERED");
  assert.equal(gitlab.adapters.some(item => item.transportId === "https-rest"), true);
  assert.equal(byId("base44").catalogState, "ERROR");
  assert.equal(byId("base44").state, "UNKNOWN");
});

test("the shared lifecycle defines every governed integration state", () => {
  assert.deepEqual(INTEGRATION_STATES, [
    "DISCOVERED",
    "AUTHENTICATED",
    "CONNECTED_UNVERIFIED",
    "VERIFIED_READ_ONLY",
    "WRITE_PENDING_APPROVAL",
    "WRITE_ENABLED",
    "DISABLED",
    "BLOCKED",
    "ERROR",
    "UNKNOWN",
  ]);
});


test("implemented OpenAI inference remains blocked in GET-only capability inventory",()=>{
  const provider=listProviderCapabilityRecords().find(p=>p.providerId==="openai");
  const adapter=provider.adapters.find(a=>a.adapterId==="openai-responses");
  assert.equal(adapter.adapterStatus,"IMPLEMENTED_BUT_POLICY_BLOCKED");
  assert.ok(adapter.sourceFiles.some(p=>p.endsWith("openai-inference-postgres.mjs")));
  assert.equal(provider.state,"BLOCKED");
  assert.equal(resolveProviderCapability({providerId:"openai",adapterId:"openai-responses",
    capabilityId:"openai.responses.generate",permissionLevel:"INFERENCE"}).allowed,false);
});
