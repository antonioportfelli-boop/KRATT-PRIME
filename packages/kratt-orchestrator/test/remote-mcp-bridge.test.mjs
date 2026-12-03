import test from "node:test";
import assert from "node:assert/strict";
import { createOrchestrator } from "../src/orchestrator.mjs";
import {
  registerRemoteMcpAdapters,
  getRemoteMcpAdapterSpecs,
} from "../src/adapters/remote-mcp-bridge.mjs";

const AT = "2026-11-29T12:00:00.000Z";

function setup() {
  const calls = { fetch: 0, token: 0, authorize: 0, evidence: 0 };
  const orchestrator = createOrchestrator({
    now: () => AT,
    verifyAdapterEvidence: () => true,
  });
  const bridge = registerRemoteMcpAdapters({
    orchestrator,
    authorize: async () => {
      calls.authorize += 1;
      return true;
    },
    createVerificationEvidence: () => {
      calls.evidence += 1;
      return { verifierId: "unused-test-verifier" };
    },
    getGitLabAccessToken: async () => {
      calls.token += 1;
      return "test-token-never-used";
    },
    getTinyFishAccessToken: async () => {
      calls.token += 1;
      return "test-token-never-used";
    },
    fetchImpl: async () => {
      calls.fetch += 1;
      return new Response();
    },
  });
  return { orchestrator, bridge, calls };
}

test("registers GitLab and TinyFish under read-only MCP contracts but marks POST transport blocked", () => {
  const { orchestrator, bridge } = setup();
  const specs = getRemoteMcpAdapterSpecs();
  assert.deepEqual(specs.map((spec) => spec.providerId), ["tinyfish", "gitlab"]);
  assert.ok(specs.every((spec) =>
    spec.writeEnabled === false &&
    spec.transportId === "mcp-streamable-http" &&
    spec.httpMethod === "POST" &&
    spec.executionStatus === "BLOCKED_BY_GET_ONLY_POLICY"
  ));

  const snapshot = orchestrator.snapshot();
  assert.deepEqual(snapshot.adapters.map((adapter) => adapter.id), [
    "tinyfish-mcp", "gitlab-mcp",
  ]);
  assert.ok(snapshot.adapters.every((adapter) =>
    adapter.state === "DISCOVERED" &&
    adapter.permissions.read === false &&
    adapter.permissions.write === false
  ));
  assert.deepEqual(bridge.snapshot(), {
    tinyfish: "DISCOVERED",
    gitlab: "DISCOVERED",
  });
});

test("TinyFish and GitLab connect attempts are blocked before any POST or credential lookup", async () => {
  const { orchestrator, bridge, calls } = setup();

  for (const providerId of ["tinyfish", "gitlab"]) {
    const result = await bridge.connect(providerId);
    assert.equal(result.status, "BLOCKED");
    assert.equal(result.state, "BLOCKED_BY_POLICY");
    assert.equal(result.reason, "GET_ONLY_NETWORK_POLICY");
    assert.ok(result.adapterId.endsWith("-mcp"));

    const read = await bridge.read({
      providerId,
      capability: providerId === "tinyfish"
        ? "tinyfish.search.read"
        : "gitlab.project.read",
      input: {},
    });
    assert.equal(read.status, "BLOCKED");
    assert.equal(read.state, "BLOCKED_BY_POLICY");
    assert.equal(read.reason, "GET_ONLY_NETWORK_POLICY");
  }

  assert.equal(calls.fetch, 0);
  assert.equal(calls.token, 0);
  assert.equal(calls.authorize, 0);
  assert.equal(calls.evidence, 0);
  assert.equal(bridge.snapshot().tinyfish, "BLOCKED_BY_POLICY");
  assert.equal(bridge.snapshot().gitlab, "BLOCKED_BY_POLICY");
  assert.equal(orchestrator.snapshot().adapters.every((item) =>
    item.state === "DISCOVERED" && item.permissions.read === false
  ), true);
});

test("direct orchestrator execution remains denied even after a trusted test promotion", async () => {
  const { orchestrator, calls } = setup();

  for (const adapterId of ["tinyfish-mcp", "gitlab-mcp"]) {
    assert.equal(orchestrator.transitionAdapter(adapterId, "CONNECTED_UNVERIFIED").status, "OK");
    assert.equal(orchestrator.transitionAdapter(adapterId, "VERIFIED_READ_ONLY", {
      verifierId: "trusted-test-verifier",
      evidenceRef: "test-evidence-" + adapterId,
    }).status, "OK");

    const result = await orchestrator.executeRead({
      adapterId,
      capability: adapterId === "tinyfish-mcp" ? "tinyfish.search.read" : "gitlab.project.read",
      input: { query: "must-not-execute" },
      correlationId: "blocked-" + adapterId,
    });
    assert.equal(result.status, "DENY");
    assert.equal(result.reason, "READ_CAPABILITY_NOT_GRANTED");
  }

  assert.equal(calls.fetch, 0);
  assert.equal(calls.token, 0);
  assert.equal(calls.authorize, 0);
  assert.equal(calls.evidence, 0);
});

test("unknown provider and all write-capability attempts remain denied", async () => {
  const { orchestrator, bridge } = setup();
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
