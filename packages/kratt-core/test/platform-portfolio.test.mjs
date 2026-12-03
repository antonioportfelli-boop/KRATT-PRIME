import test from "node:test";
import assert from "node:assert/strict";
import { PLATFORM_PORTFOLIO, MATURITY, READINESS, OPERATION, validatePlatformPortfolio, evaluatePlatformIntegration } from "../src/platform-portfolio.mjs";

test("portfolio validates and is immutable", () => {
  assert.deepEqual(validatePlatformPortfolio(), { ok: true, errors: [] });
  assert.equal(Object.isFrozen(PLATFORM_PORTFOLIO), true);
  assert.equal(Object.isFrozen(PLATFORM_PORTFOLIO.systems[0]), true);
});
test("canonical repository ownership is explicit and unique", () => {
  const repos = PLATFORM_PORTFOLIO.systems.map(x => x.repository);
  assert.equal(new Set(repos).size, repos.length);
  assert.equal(PLATFORM_PORTFOLIO.systems.find(x => x.id === "kratt-prime").repository, "antonioportfelli-boop/KRATT-PRIME");
  assert.equal(PLATFORM_PORTFOLIO.systems.find(x => x.id === "steel").repository, "3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-");
});
test("GOLIATH OS has its own GitLab repository while the KRATT kernel specimen remains a separate component", () => {
  const system = PLATFORM_PORTFOLIO.systems.find(x => x.id === "goliath-os");
  const component = PLATFORM_PORTFOLIO.components.find(x => x.id === "goliath-kernel");
  assert.equal(system.repository, "goliath-os1/goliath-os");
  assert.equal(system.sourceHeadSha, "636062af523c4c27ba0c747b77b822c2163c1844");
  assert.equal(component.ownerSystem, "kratt-prime");
  assert.equal(component.repository, "antonioportfelli-boop/KRATT-PRIME");
  assert.equal(component.maturity, MATURITY.EXPERIMENTAL);
});
test("personal and organization KRATT histories are separately represented and the canonical owner decision remains open", () => {
  const personal = PLATFORM_PORTFOLIO.systems.find(x => x.id === "kratt-prime");
  const organization = PLATFORM_PORTFOLIO.systems.find(x => x.id === "kratt-prime-org");
  assert.notEqual(personal.repository, organization.repository);
  assert.equal(personal.canonicalDecision, "OWNER_DECISION_REQUIRED");
  assert.equal(organization.canonicalDecision, "OWNER_DECISION_REQUIRED");
  assert.equal(personal.sourceHeadSha, "8d49c5c3bc79bb3c77539c15430aa0ec565c5006");
  assert.equal(organization.sourceHeadSha, "e0f1510e4aec2c2437404b7c88030a189fb5a340");
});
test("product components retain repository-specific ownership", () => {
  const component = id => PLATFORM_PORTFOLIO.components.find(x => x.id === id);
  assert.equal(component("chiro-x").ownerSystem, "kratt-prime-org");
  assert.equal(component("arthause").ownerSystem, "kratt-prime-org");
  assert.equal(component("cerberus-trust-core").ownerSystem, "steel");
  assert.equal(component("pandora-ledger-ui").ownerSystem, "kratt-fabric");
});
test("all refreshed repository heads are well-formed commit identifiers", () => {
  for (const system of PLATFORM_PORTFOLIO.systems) {
    assert.match(system.sourceHeadSha, /^[0-9a-f]{40}$/);
  }
});
test("rejects duplicate system repository ownership", () => {
  const input = structuredClone(PLATFORM_PORTFOLIO);
  input.systems.push({ ...input.systems[0], id: "kratt-copy" });
  assert.ok(validatePlatformPortfolio(input).errors.includes("SYSTEM_REPOSITORY_DUPLICATE:antonioportfelli-boop/KRATT-PRIME"));
});
test("rejects unknown component owner and unsafe component path", () => {
  const input = structuredClone(PLATFORM_PORTFOLIO);
  const component = input.components.find(item => item.id === "goliath-kernel");
  assert.ok(component, "expected the KRATT kernel component fixture");
  component.ownerSystem = "missing-system";
  component.path = "../outside";
  const errors = validatePlatformPortfolio(input).errors;
  assert.ok(errors.includes("COMPONENT_OWNER_UNKNOWN:goliath-kernel"));
  assert.ok(errors.includes("COMPONENT_PATH_INVALID:goliath-kernel"));
});
test("rejects unknown integration endpoints and unapproved write policy", () => {
  const input = structuredClone(PLATFORM_PORTFOLIO);
  input.integrations[0].target = "unknown-system";
  input.integrations[0].externalWrites = "APPROVAL_GATED";
  input.integrations[0].approvalRequired = false;
  const errors = validatePlatformPortfolio(input).errors;
  assert.ok(errors.includes("INTEGRATION_ENDPOINT_UNKNOWN:kratt-steel-fabric"));
  assert.ok(errors.includes("INTEGRATION_APPROVAL_REQUIRED:kratt-steel-fabric"));
});
test("rejects secret-like fields in the portfolio", () => {
  const input = structuredClone(PLATFORM_PORTFOLIO);
  input.credentials = { apiKey: "never-store-here" };
  assert.ok(validatePlatformPortfolio(input).errors.includes("PORTFOLIO_SECRET_FIELD_FORBIDDEN"));
});
test("unverified cross-system reads fail closed", () => {
  for (const edge of PLATFORM_PORTFOLIO.integrations) {
    assert.ok([READINESS.DOCUMENTED, READINESS.CONTRACT, READINESS.DEMO].includes(edge.readiness));
    assert.deepEqual(evaluatePlatformIntegration({ integrationId: edge.id, operationClass: OPERATION.READ }), { allowed: false, code: "INTEGRATION_NOT_VERIFIED" });
  }
});
test("unverified cross-system writes fail closed even with a claimed approval", () => {
  for (const edge of PLATFORM_PORTFOLIO.integrations) {
    assert.deepEqual(evaluatePlatformIntegration({ integrationId: edge.id, operationClass: OPERATION.WRITE, approvalVerified: true }), { allowed: false, code: "EXTERNAL_WRITE_NOT_ENABLED" });
  }
});
test("unknown integrations and invalid operation classes fail closed", () => {
  assert.deepEqual(evaluatePlatformIntegration({ integrationId: "unknown-edge", operationClass: OPERATION.READ }), { allowed: false, code: "INTEGRATION_NOT_FOUND" });
  assert.deepEqual(evaluatePlatformIntegration({ integrationId: "kratt-steel-fabric", operationClass: "DEPLOY_TO_PRODUCTION" }), { allowed: false, code: "INVALID_INTEGRATION_REQUEST" });
});