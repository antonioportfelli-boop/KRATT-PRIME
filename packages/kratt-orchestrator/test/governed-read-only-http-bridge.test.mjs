import test from "node:test";
import assert from "node:assert/strict";
import { canonicalTaskDigest } from "../../kratt-core/src/policy.mjs";
import { createOrchestrator } from "../src/orchestrator.mjs";
import { registerGovernedReadOnlyHttpAdapters } from "../src/adapters/governed-read-only-http-bridge.mjs";

const AT = "2026-12-03T00:00:00.000Z";

function task(provider, action, resourceType, resourceId, taskId) {
  return {
    schema_version: "kratt-prime/v0.1",
    task_id: taskId,
    actor: "principal-01",
    action,
    target: { resource_type: resourceType, resource_id: resourceId },
    constraints: { provider },
    required_evidence: [],
    created_at: AT,
    requested_authority: ["integration.read"],
    status: "PENDING",
  };
}

function input(value, suffix) {
  const digest = canonicalTaskDigest(value);
  const idempotencyKey = "kratt:" + value.task_id + ":" + digest.slice(7);
  return {
    payload: { task: value, principal: { id: value.actor } },
    idempotencyKey,
    execution: {
      outboxId: "outbox-" + suffix,
      leaseToken: "lease-token-" + suffix,
      workerId: "worker-01",
      provider: value.constraints.provider,
      idempotencyKey,
      correlationId: "correlation-" + suffix,
    },
  };
}

function setup({ denyRead = false, denyEvidence = false, denyPromotion = false } = {}) {
  const calls = { fetch: [], auth: [], evidence: [], verification: [] };
  const dependencies = {
    verifyOutboxIntent: async () => true,
    authorizeRead: async (request) => {
      calls.auth.push(request);
      if (denyRead) return { allowed: false };
      return {
        allowed: true,
        principalRef: request.principalRef,
        provider: request.provider,
        operationId: request.operationId,
        target: request.target,
        requestId: request.requestId,
        requestDigest: request.requestDigest,
      };
    },
    credentialResolver: {
      resolveAccount: async ({ provider }) => ({
        accountRef: provider + "-account",
        credentialRef: "vault:" + provider,
      }),
      resolveAccessToken: async () => "mock-only-token-123",
    },
    rateLimiter: { consume: async () => true },
    evidenceStore: {
      appendReadEvidence: async (record) => {
        calls.evidence.push(record);
        return { ok: true, evidenceRef: "evidence:" + record.provider + ":" + record.taskId };
      },
    },
    resultStore: {
      putReadResult: async (record) => ({
        ok: true,
        resultRef: "result:" + record.provider + ":" + record.taskId,
      }),
    },
    integrationStore: {
      get: async () => ({ state: "CONNECTED_UNVERIFIED" }),
      recordReadVerification: async (record) => {
        calls.verification.push(record);
        return true;
      },
    },
    fetchImpl: async (url, options) => {
      calls.fetch.push({ url: String(url), method: options.method, redirect: options.redirect });
      return new Response(JSON.stringify({ ok: true, providerData: "mock" }), {
        status: 200,
        headers: {
          "content-type": String(url).includes("api.github.com")
            ? "application/vnd.github+json"
            : "application/json",
        },
      });
    },
    now: () => Date.parse(AT),
  };
  const orchestrator = createOrchestrator({
    now: () => AT,
    verifyAdapterEvidence: (evidence) =>
      !denyPromotion &&
      evidence?.verifierId === "trusted-test-host" &&
      evidence?.evidenceRef?.startsWith("evidence:"),
  });
  const bridge = registerGovernedReadOnlyHttpAdapters({
    orchestrator,
    dependencies,
    createVerificationEvidence: (probe) => ({
      verifierId: "trusted-test-host",
      evidenceRef: probe.evidenceRef,
      providerId: probe.providerId,
      adapterId: probe.adapterId,
      httpMethod: probe.httpMethod,
    }),
    verifyReadEvidence: async (record) => {
      return !denyEvidence &&
        record.httpMethod === undefined &&
        record.evidenceRef.startsWith("evidence:") &&
        record.resultRef.startsWith("result:") &&
        /^sha256:[a-f0-9]{64}$/.test(record.requestDigest) &&
        /^sha256:[a-f0-9]{64}$/.test(record.responseDigest);
    },
  });
  return { bridge, orchestrator, calls };
}

test("GitHub identity verification promotes only with trusted evidence, then repository reads run through executeRead", async () => {
  const { bridge, orchestrator, calls } = setup();
  const probe = input(task("github", "github.identity.read", "provider-account", "self", "github-probe"), "gh-probe");
  const connected = await bridge.connect("github", probe);
  assert.equal(connected.status, "OK");
  assert.equal(connected.state, "VERIFIED_READ_ONLY");

  const request = input(task("github", "github.repository.read", "repository", "owner/repo", "github-read"), "gh-read");
  const result = await bridge.read({
    providerId: "github",
    capability: "github.repository.read",
    input: request,
    correlationId: "github-read-correlation",
  });
  assert.equal(result.status, "OK");
  assert.equal(result.reason, "READ_COMPLETED");
  assert.equal(result.output.evidenceVerified, true);
  assert.ok(result.output.evidenceRef.startsWith("evidence:github:"));
  assert.ok(result.output.requestDigest);
  assert.ok(result.provenance.outputDigest.startsWith("sha256:"));
  assert.equal(calls.fetch.length, 2);
  assert.ok(calls.fetch.every((call) => call.method === "GET" && call.redirect === "error"));
  assert.equal(orchestrator.verifyJournal().status, "OK");
});

test("GitLab project reads use the same governed executeRead path and a single provider identity", async () => {
  const { bridge, orchestrator, calls } = setup();
  const probe = input(task("gitlab", "gitlab.identity.read", "provider-account", "self", "gitlab-probe"), "gl-probe");
  assert.equal((await bridge.connect("gitlab", probe)).status, "OK");

  const request = input(task("gitlab", "gitlab.project.read", "gitlab-project", "ARHIDEKT/my-side-project", "gitlab-read"), "gl-read");
  const result = await bridge.read({
    providerId: "gitlab",
    capability: "gitlab.project.read",
    input: request,
    correlationId: "gitlab-read-correlation",
  });
  assert.equal(result.status, "OK");
  assert.equal(result.output.providerId, "gitlab");
  assert.equal(result.output.evidenceVerified, true);
  assert.ok(calls.fetch.every((call) => call.method === "GET"));
  assert.equal(orchestrator.snapshot().adapters.filter((item) => item.id.startsWith("gitlab-")).length, 1);
  assert.equal(orchestrator.verifyJournal().status, "OK");
});

test("missing request-bound authorization blocks before provider fetch", async () => {
  const { bridge, calls } = setup({ denyRead: true });
  const probe = input(task("github", "github.identity.read", "provider-account", "self", "github-denied"), "gh-denied");
  const result = await bridge.connect("github", probe);
  assert.equal(result.status, "ERROR");
  assert.equal(result.reason, "READ_AUTHORIZATION_DENIED");
  assert.equal(calls.fetch.length, 0);
});

test("unverified read evidence fails closed after the provider response", async () => {
  const { bridge, calls } = setup({ denyEvidence: true });
  const probe = input(task("github", "github.identity.read", "provider-account", "self", "github-evidence"), "gh-evidence");
  assert.equal((await bridge.connect("github", probe)).status, "OK");
  const request = input(task("github", "github.repository.read", "repository", "owner/repo", "github-untrusted"), "gh-untrusted");
  const result = await bridge.read({
    providerId: "github",
    capability: "github.repository.read",
    input: request,
  });
  assert.equal(result.status, "ERROR");
  assert.equal(result.reason, "ADAPTER_HANDLER_FAILED");
  assert.equal(calls.fetch.length, 2);
});

test("adapter promotion failure cannot expose a read capability", async () => {
  const { bridge, calls } = setup({ denyPromotion: true });
  const probe = input(task("gitlab", "gitlab.identity.read", "provider-account", "self", "gitlab-untrusted"), "gl-untrusted");
  const connected = await bridge.connect("gitlab", probe);
  assert.equal(connected.status, "ERROR");
  assert.equal(connected.reason, "TRUSTED_ADAPTER_VERIFICATION_REQUIRED");
  const read = await bridge.read({
    providerId: "gitlab",
    capability: "gitlab.project.read",
    input: input(task("gitlab", "gitlab.project.read", "gitlab-project", "group/project", "gitlab-blocked"), "gl-blocked"),
  });
  assert.equal(read.status, "BLOCKED");
  assert.equal(read.reason, "ADAPTER_NOT_VERIFIED_READ_ONLY");
  assert.equal(calls.fetch.length, 1);
});

test("capability registry is consulted before executeRead and unregistered capabilities fail closed", async () => {
  const { bridge, calls } = setup();
  assert.equal((await bridge.read({ providerId: "tinyfish", capability: "tinyfish.search.read" })).status, "NOT_FOUND");
  const connected = await bridge.connect("netlify", input(task("netlify", "netlify.identity.read", "provider-account", "self", "netlify-probe"), "netlify-probe"));
  assert.equal(connected.status, "OK");
  const result = await bridge.read({
    providerId: "netlify",
    capability: "netlify.site.write",
    input: input(task("netlify", "netlify.site.write", "netlify-site", "kratt-fabric", "netlify-write"), "netlify-write"),
  });
  assert.equal(result.status, "DENY");
  assert.equal(result.reason, "CAPABILITY_UNKNOWN");
  assert.equal(calls.fetch.length, 1);
});
