import test from "node:test";
import assert from "node:assert/strict";
import {
  authorizeIntegrationOperation,
  validateIntegrationRecord,
} from "../src/integration-registry.mjs";
import {
  getControlPlaneIntegration,
  getControlPlaneReadiness,
  listControlPlaneIntegrations,
} from "../src/control-plane-integrations.mjs";

const NOW = Date.parse("2026-11-30T00:00:00.000Z");

test("catalogue exposes the expected platform roles without credentials", () => {
  const integrations = listControlPlaneIntegrations();
  assert.equal(integrations.length, 8);
  assert.deepEqual(
    integrations.map((item) => item.integration_id).sort(),
    ["asana", "base44", "github", "higgsfield", "linear", "lovable", "netlify", "parallel"],
  );

  const serialized = JSON.stringify(integrations).toLowerCase();
  assert.equal(serialized.includes("api_key"), false);
  assert.equal(serialized.includes("access_token"), false);
  assert.equal(serialized.includes("refresh_token"), false);
  assert.equal(serialized.includes("client_secret"), false);
});

test("every catalogue entry matches the existing KRATT integration policy shape", () => {
  for (const item of listControlPlaneIntegrations()) {
    assert.deepEqual(validateIntegrationRecord({
      integration_id: item.integration_id,
      name: item.name,
      state: item.state,
      read_operations: [...item.read_operations],
      write_operations: [...item.write_operations],
    }), { ok: true }, item.integration_id);
  }
});

test("discovered, unverified and error integrations never receive read access", () => {
  for (const item of listControlPlaneIntegrations()) {
    if (item.state === "VERIFIED_READ_ONLY" ||
        item.state === "WRITE_PENDING_APPROVAL" ||
        item.state === "WRITE_ENABLED") continue;

    const operation = item.read_operations[0];
    const decision = authorizeIntegrationOperation({
      integration: {
        integration_id: item.integration_id,
        name: item.name,
        state: item.state,
        read_operations: [...item.read_operations],
        write_operations: [...item.write_operations],
      },
      request: {
        request_id: "catalogue-read-check",
        principal: "control-plane-test",
        operation,
        mode: "read",
        scope: "integration:" + item.integration_id,
        args_digest: "a".repeat(64),
      },
      now: NOW,
    });
    assert.equal(decision.allowed, false, item.integration_id);
  }
});

test("no catalogue integration has write enabled by default", () => {
  for (const item of listControlPlaneIntegrations()) {
    assert.notEqual(item.state, "WRITE_ENABLED", item.integration_id);
    if (item.write_operations.length > 0) {
      const decision = authorizeIntegrationOperation({
        integration: {
          integration_id: item.integration_id,
          name: item.name,
          state: item.state,
          read_operations: [...item.read_operations],
          write_operations: [...item.write_operations],
        },
        request: {
          request_id: "catalogue-write-check",
          principal: "control-plane-test",
          operation: item.write_operations[0],
          mode: "write",
          scope: "integration:" + item.integration_id,
          args_digest: "b".repeat(64),
        },
        now: NOW,
      });
      assert.equal(decision.allowed, false, item.integration_id);
    }
  }
});

test("parallel is research-only and Base44 remains blocked", () => {
  const parallel = getControlPlaneIntegration("parallel");
  assert.ok(parallel);
  assert.deepEqual(parallel.write_operations, []);
  assert.equal(parallel.state, "DISCOVERED");

  const base44 = getControlPlaneIntegration("base44");
  assert.ok(base44);
  assert.equal(base44.state, "ERROR");
});

test("lookup is case-insensitive and rejects invalid identifiers", () => {
  assert.equal(getControlPlaneIntegration("GITHUB")?.integration_id, "github");
  assert.equal(getControlPlaneIntegration("missing"), null);
  assert.equal(getControlPlaneIntegration(null), null);
});

test("readiness requires trusted time and reports expired evidence", () => {
  assert.deepEqual(getControlPlaneReadiness(), {
    ok: false,
    code: "TRUSTED_TIME_AND_MAX_AGE_REQUIRED",
  });

  const result = getControlPlaneReadiness({ now: NOW, maxAgeMs: 60_000 });
  assert.equal(result.ok, true);
  assert.equal(result.summary.total, 8);
  assert.equal(result.summary.writeEnabled.length, 0);
  assert.equal(result.summary.staleEvidence.length, 8);
});

test("historical provider evidence cannot leave stale integrations marked verified", () => {
  assert.ok(listControlPlaneIntegrations().every((item) =>
    !["VERIFIED_READ_ONLY", "WRITE_ENABLED"].includes(item.state)
  ));
});

test("catalogue records and nested capability arrays are immutable", () => {
  const item = getControlPlaneIntegration("github");
  assert.ok(Object.isFrozen(item));
  assert.ok(Object.isFrozen(item.read_operations));
  assert.ok(Object.isFrozen(item.evidence));
  assert.throws(() => item.read_operations.push("admin.delete"), TypeError);
});
