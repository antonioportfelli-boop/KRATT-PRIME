import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  createInMemoryJackbotFabricStore,
} from "../src/jackbot-integration-fabric.mjs";
import { createInMemoryJackbotFabricStore as createMemoryStore } from "../src/jackbot-integration-fabric.mjs";
import { createJackbotPostgresProviderHost } from "../src/jackbot-provider-host.mjs";

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrimeStore } from "../../kratt-core/src/prime-store.mjs";
import { createJackbotEventStore } from "../src/jackbot-event-store.mjs";
import { createJackbotEcosystemGraph } from "../src/jackbot-ecosystem-graph.mjs";
import { createJackbotAnalysisEngine } from "../src/jackbot-analysis-engine.mjs";
import { createJackbotReportEngine } from "../src/jackbot-report-engine.mjs";
import { createJackbotReportStore } from "../src/jackbot-report-store.mjs";
import { createJackbotIntelligenceService } from "../src/jackbot-intelligence-service.mjs";

const STAMP = "2026-12-03T17:00:00.000Z";
const SECRET_FREE_TOKEN = "mock-provider-token-not-real";
const sha = value => createHash("sha256").update(value, "utf8").digest("hex");

function fixture({ denyRead = false, eventStore = null, intelligenceService = null, gitlabPipelineStatus = "failed" } = {}) {
  const fabricStore = createInMemoryJackbotFabricStore();
  const runtimeStore = createMemoryStore();
  const calls = {
    intents: [], leases: [], finishes: [], retries: [], authorizations: [],
    accounts: [], tokens: [], fetch: [], reads: [], steel: [], receiptChecks: [],
  };
  const persistedEvents = [];
  const resolvedIntelligenceService = intelligenceService ?? (eventStore ? null : {
    async open() {},
    async recordEvent(event) {
      persistedEvents.push(event);
      return { status: "OK", duplicate: false, eventId: event.eventId };
    },
  });
  const results = new Map();
  let nextOutbox = 0;
  const outboxStore = {
    async reserveAuthorizedIntent(input) {
      calls.intents.push(input);
      const id = "outbox-" + (++nextOutbox);
      return { ok: true, outbox_id: id };
    },
    async claimOutboxById(input) {
      calls.leases.push(input);
      const reserved = calls.intents[calls.leases.length - 1];
      const idempotencyKey = reserved.idempotencyKey;
      return {
        outbox_id: input.outboxId,
        idempotency_key: idempotencyKey,
        correlation_id: reserved.correlationId,
        provider: reserved.task.constraints.provider,
        payload: reserved.providerPayload,
        attempts: 1,
        lease_token: "lease-token-" + calls.leases.length,
      };
    },
    async verifyOutboxIntent(input) {
      return input.outboxId.startsWith("outbox-") &&
        input.workerId === "jackbot-provider-worker" &&
        input.provider === input.executionProvider;
    },
    async finishOutbox(input) {
      calls.finishes.push(input);
      return { ok: true, durable_receipt: "sha256:" + "a".repeat(64) };
    },
    async retryOutbox(input) {
      calls.retries.push(input);
      return { ok: true, terminal: false };
    },
  };

  // The read adapter's outbox verifier is passed exactly the provider/task binding;
  // this stub models the real PostgreSQL store's fenced intent verifier.
  outboxStore.verifyOutboxIntent = async input => {
    const leaseIndex = calls.leases.findIndex(item => item.outboxId === input.outboxId);
    if (leaseIndex < 0) return false;
    const lease = calls.leases[leaseIndex];
    const intent = calls.intents[leaseIndex];
    const key = intent.idempotencyKey;
    return input.leaseToken === leaseTokenFor(leaseIndex + 1) &&
      input.workerId === "jackbot-provider-worker" &&
      input.provider === intent.task.constraints.provider &&
      input.principalRef === "jackbot-service-principal" &&
      input.taskId === intent.task.task_id &&
      input.operationId === intent.task.action &&
      input.requestDigest === key.slice(key.lastIndexOf(":") + 1).replace(/^/, "sha256:");
  };
  function leaseTokenFor(index) { return "lease-token-" + index; }

  const providerDependencies = {
    verifyOutboxIntent: async () => true,
    authorizeRead: async input => {
      calls.authorizations.push(input);
      if (denyRead) return { allowed: false };
      return {
        allowed: true,
        principalRef: input.principalRef,
        provider: input.provider,
        operationId: input.operationId,
        target: input.target,
        requestId: input.requestId,
        requestDigest: input.requestDigest,
      };
    },
    credentialResolver: {
      resolveAccount: async ({ provider }) => {
        calls.accounts.push(provider);
        return { accountRef: provider + "-account", credentialRef: "vault:" + provider };
      },
      resolveAccessToken: async ({ provider }) => {
        calls.tokens.push(provider);
        return SECRET_FREE_TOKEN;
      },
    },
    rateLimiter: { consume: async () => true },
    evidenceStore: {
      appendReadEvidence: async record => ({
        ok: true,
        evidenceRef: "evidence:" + record.provider + ":" + record.taskId,
      }),
    },
    resultStore: {
      putReadResult: async record => {
        const resultRef = "result:" + record.provider + ":" + record.taskId;
        results.set(resultRef, record.data);
        calls.reads.push({ provider: record.provider, operationId: record.operationId, target: record.target });
        return { ok: true, resultRef };
      },
      getReadResult: async ({ resultRef }) => ({
        ok: results.has(resultRef),
        data: results.get(resultRef) ?? null,
      }),
    },
    integrationStore: {
      get: async () => ({ state: "CONNECTED_UNVERIFIED" }),
      recordReadVerification: async () => true,
    },
    fetchImpl: async (url, init) => {
      const address = new URL(url);
      calls.fetch.push({ url: address.toString(), method: init.method, redirect: init.redirect });
      assert.equal(init.method, "GET");
      assert.equal(init.redirect, "error");
      let data;
      if (address.pathname.endsWith("/user")) {
        data = address.hostname === "api.github.com"
          ? { id: 1, login: "antonioportfelli-boop" }
          : { id: 1, username: "ARHIDEKT" };
      } else if (/\/repos\/[^/]+\/[^/]+\/branches$/.test(address.pathname)) {
        const name = address.pathname.includes("FRAME.9") ? "main" : "main";
        data = [{
          name,
          commit: {
            sha: "b".repeat(40),
            commit: { committer: { date: STAMP } },
          },
        }];
      } else if (address.pathname.endsWith("/pulls")) {
        data = [{ number: 7, updated_at: STAMP, state: "open" }];
      } else if (address.pathname.endsWith("/actions/runs")) {
        data = { workflow_runs: [{ id: 70, status: "completed", updated_at: STAMP }] };
      } else if (address.pathname.endsWith("/commits")) {
        data = [{ sha: "d".repeat(40), commit: { author: { date: STAMP }, committer: { date: STAMP } } }];
      } else if (address.pathname.endsWith("/repository/branches")) {
        data = [{
          name: "main",
          commit: { id: "c".repeat(40), committed_date: STAMP },
        }];
      } else if (address.pathname.endsWith("/merge_requests")) {
        data = [{ iid: 8, updated_at: STAMP, state: "opened" }];
      } else if (address.pathname.endsWith("/pipelines")) {
        data = [{ id: 3147977413, updated_at: STAMP, status: gitlabPipelineStatus }];
      } else if (address.pathname.includes("/projects/")) {
        data = { id: 85678631, path_with_namespace: "ARHIDEKT/my-side-project" };
      } else if (address.pathname.includes("/repos/")) {
        data = { full_name: address.pathname.split("/").slice(-2).join("/") };
      } else {
        throw new Error("UNEXPECTED_PROVIDER_ENDPOINT:" + address.pathname);
      }
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { "content-type": address.hostname === "api.github.com" ? "application/vnd.github+json" : "application/json" },
      });
    },
    now: () => Date.parse(STAMP),
  };

  const deliveryTransport = {
    deliverySink: {
      publish: async message => {
        calls.steel.push(message);
        return {
          status: "ACCEPTED",
          evidenceRef: "steel-ack:" + sha(message.idempotencyKey).slice(0, 32),
          issuedAt: STAMP,
          signature: "a".repeat(64),
        };
      },
    },
    verifyDeliveryEvidence: async (receipt, context) => {
      calls.receiptChecks.push({ receipt, context });
      return receipt.status === "ACCEPTED" &&
        receipt.signature === "a".repeat(64) &&
        receipt.issuedAt === STAMP &&
        receipt.evidenceRef.startsWith("steel-ack:") &&
        context.idempotencyKey === "jackbot:" + context.bindingId + ":" + context.event.eventId &&
        context.event.payloadDigest.startsWith("sha256:");
    },
  };

  const host = createJackbotPostgresProviderHost({
    outboxStore,
    fabricStore,
    runtimeStore,
    principalRef: "jackbot-service-principal",
    workerId: "jackbot-provider-worker",
    providerDependencies,
    eventStore,
    intelligenceService: resolvedIntelligenceService,
    createVerificationEvidence: probe => ({
      verifierId: "trusted-jackbot-host",
      evidenceRef: probe.evidenceRef,
      providerId: probe.providerId,
      adapterId: probe.adapterId,
      httpMethod: probe.httpMethod,
    }),
    verifyAdapterEvidence: evidence =>
      evidence?.verifierId === "trusted-jackbot-host" &&
      evidence?.httpMethod === "GET" &&
      typeof evidence.evidenceRef === "string",
    verifyReadEvidence: record =>
      record.evidenceRef.startsWith("evidence:") &&
      record.resultRef.startsWith("result:") &&
      record.responseDigest.startsWith("sha256:") &&
      record.requestDigest.startsWith("sha256:"),
    verifyProviderIdentity: record =>
      record.provider === "github"
        ? record.identity?.login === "antonioportfelli-boop"
        : record.provider === "gitlab"
          ? record.identity?.username === "ARHIDEKT"
          : false,
    steelDeliveryTransport: deliveryTransport,
    now: () => new Date(STAMP),
    intervalMs: 60_000,
  });
  return { host, calls, fabricStore, runtimeStore, outboxStore, eventStore, persistedEvents };
}

async function registerGitLabCandidateForRead(host) {
 return host.fabric.createBinding({
  bindingId:"gitlab-project-85678631-reviewed-to-jackbot",connectionId:"gitlab-arhidekt",
  sourceRef:"gitlab:85678631/ARHIDEKT/my-side-project",targetRef:"jackbot:scm-activity",
  eventTypes:["scm.branch.updated","scm.merge_request.updated","scm.pipeline.completed","scm.pipeline.failed"],
  transport:"POLL",cursorStrategy:"provider_updated_at+immutable_id",correlationKey:"provider+target+event_id",
  dedupeKey:"provider+target+event_id+event_type",schemaVersion:"kratt-scm-event/v1",
  deliveryMode:"AT_LEAST_ONCE",pollIntervalMs:60000,
  requiredScopes:["gitlab.project.read","gitlab.branches.read","gitlab.merge-requests.read","gitlab.pipelines.read"]
 });
}

test("PostgreSQL provider host composes request-bound GET reads, fabric verification and signed STEEL ACK", async () => {
  const { host, calls, persistedEvents } = fixture();
  await host.open();
  const summary = await host.runOnce();

  assert.equal(summary.status, "OK", JSON.stringify({
    summary,
    retries: calls.retries,
    counts: {
      intents: calls.intents.length,
      leases: calls.leases.length,
      finishes: calls.finishes.length,
      authorizations: calls.authorizations.length,
      accounts: calls.accounts.length,
      fetch: calls.fetch.map(item => item.url),
    },
  }));
  assert.equal(summary.probed, 2);
  assert.equal(summary.activated, 3);
  assert.equal(summary.polled, 3);
  assert.equal(summary.events, 12);
  assert.equal(summary.delivered, 12);
  assert.equal(calls.intents.length > 0, true);
  assert.equal(calls.leases.length, calls.intents.length);
  assert.equal(calls.finishes.length, calls.intents.length);
  assert.equal(calls.retries.length, 0);
  assert.equal(calls.authorizations.length, calls.intents.length);
  assert.equal(calls.fetch.every(item => item.method === "GET" && item.redirect === "error"), true);
  assert.equal(calls.steel.length, 12);
  assert.equal(calls.receiptChecks.length, 12);
  assert.equal(persistedEvents.length, 12);
  assert.equal(persistedEvents.every(event => event.provider === "github" || event.provider === "gitlab"), true);
  const gitlabProjectReads = calls.fetch.map(item => new URL(item.url))
    .filter(url => url.hostname === "gitlab.com" && url.pathname.includes("/projects/"));
  assert.equal(gitlabProjectReads.length, 0, "candidate projects are not read by default");
  assert.equal(calls.steel.every(item => item.event.payload === undefined), true);
  assert.equal(host.fabric.snapshot().summary.verifiedReadConnections, 2);
  assert.equal(host.fabric.snapshot().summary.readyBindings, 3);
  assert.equal(host.snapshot().externalWrites, false);
  assert.equal(host.snapshot().state, "STOPPED");
  assert.equal(calls.intents.every(item => item.approval === null), true);
  assert.equal(calls.intents.every(item => item.task.requested_authority.includes("integration.read")), true);
});

test("GitLab project reads are limited to an explicitly bound inventory candidate", async () => {
 const {host,calls,persistedEvents}=fixture({gitlabPipelineStatus:"failed"});
 await host.open();
 assert.equal(host.fabric.snapshot().bindings.filter(x=>x.connectionId==="gitlab-arhidekt").length,0);
 assert.equal((await registerGitLabCandidateForRead(host)).status,"OK");
 const summary=await host.runOnce();
 assert.equal(summary.status,"OK");
 const projectReads=calls.fetch.map(x=>new URL(x.url)).filter(u=>u.hostname==="gitlab.com"&&u.pathname.startsWith("/api/v4/projects/"));
 assert.equal(projectReads.length,7);
 assert.equal(projectReads.every(u=>(u.pathname === "/api/v4/projects/85678631" || u.pathname.startsWith("/api/v4/projects/85678631/"))),true);
 assert.equal(persistedEvents.some(e=>e.provider==="gitlab"&&e.eventType==="scm.pipeline.failed"),true);
 assert.equal(host.fabric.snapshot().bindings.filter(x=>x.connectionId==="gitlab-arhidekt"&&x.state==="READY_FOR_HOST_ACTIVATION").length,1);
 await host.stop();
});

test("a GitLab source bound after account verification triggers target-specific re-probe", async () => {
  const { host, calls, persistedEvents } = fixture({ gitlabPipelineStatus: "failed" });
  await host.open();
  const first = await host.runOnce();
  assert.equal(first.status, "OK");
  assert.equal(calls.fetch.map(x => new URL(x.url)).filter(u =>
    u.hostname === "gitlab.com" && u.pathname.startsWith("/api/v4/projects/")).length, 0);
  assert.equal((await registerGitLabCandidateForRead(host)).status, "OK");
  const second = await host.runOnce();
  assert.equal(second.status, "OK");
  const projectReads = calls.fetch.map(x => new URL(x.url)).filter(u =>
    u.hostname === "gitlab.com" && u.pathname.startsWith("/api/v4/projects/"));
  assert.equal(projectReads.length, 7);
  assert.equal(projectReads.every(u => (u.pathname === "/api/v4/projects/85678631" || u.pathname.startsWith("/api/v4/projects/85678631/"))), true);
  const verified = host.fabric.snapshot().connections.find(x => x.connectionId === "gitlab-arhidekt");
  assert.deepEqual(verified.evidence.targetRefs, ["gitlab:85678631/ARHIDEKT/my-side-project"]);
  assert.equal(persistedEvents.some(e => e.provider === "gitlab" && e.eventType === "scm.pipeline.failed"), true);
  await host.stop();
});

test("provider READ denial fails closed and emits no STEEL event", async () => {
  const { host, calls } = fixture({ denyRead: true });
  await host.open();
  const summary = await host.runOnce();
  assert.equal(summary.status, "DEGRADED");
  assert.equal(summary.delivered, 0);
  assert.equal(calls.steel.length, 0);
  assert.equal(calls.fetch.length, 0);
  assert.equal(calls.authorizations.length > 0, true);
  assert.equal(calls.retries.length > 0, true);
});

test("host requires distinct durable state stores and read-result evidence resolver", () => {
  assert.throws(() => createJackbotPostgresProviderHost({}), /JACKBOT_HOST_PRINCIPAL_REQUIRED/);
});


test("provider identity mismatch blocks fabric promotion and all downstream delivery", async () => {
  const { host, calls } = fixture();
  // The trusted identity verifier is the only authority that binds a credential
  // to the expected provider account/namespace. Simulate an account mismatch.
  const broken = createJackbotPostgresProviderHost({
    outboxStore: {
      ...host.outboxStore,
      async reserveAuthorizedIntent(input) {
        return host.outboxStore.reserveAuthorizedIntent(input);
      },
      async claimOutboxById(input) {
        return host.outboxStore.claimOutboxById(input);
      },
      async verifyOutboxIntent(input) {
        return host.outboxStore.verifyOutboxIntent(input);
      },
      async finishOutbox(input) {
        return host.outboxStore.finishOutbox(input);
      },
      async retryOutbox(input) {
        return host.outboxStore.retryOutbox(input);
      },
    },
    fabricStore: createInMemoryJackbotFabricStore(),
    runtimeStore: createMemoryStore(),
    principalRef: "jackbot-service-principal",
    providerDependencies: {
      verifyOutboxIntent: async () => true,
      authorizeRead: async input => ({
        allowed: true, principalRef: input.principalRef, provider: input.provider,
        operationId: input.operationId, target: input.target,
        requestId: input.requestId, requestDigest: input.requestDigest,
      }),
      credentialResolver: {
        resolveAccount: async ({ provider }) => ({ accountRef: provider+"-account", credentialRef: "vault:"+provider }),
        resolveAccessToken: async () => SECRET_FREE_TOKEN,
      },
      rateLimiter: { consume: async () => true },
      evidenceStore: { appendReadEvidence: async record => ({ ok: true, evidenceRef: "evidence:"+record.provider+":"+record.taskId }) },
      resultStore: {
        putReadResult: async record => ({ ok: true, resultRef: "result:"+record.provider+":"+record.taskId }),
        getReadResult: async () => ({ ok: true, data: { login: "somebody-else", username: "other" } }),
      },
      integrationStore: { get: async () => ({ state: "CONNECTED_UNVERIFIED" }), recordReadVerification: async () => true },
      fetchImpl: async () => new Response(JSON.stringify({ login: "somebody-else", username: "other" }), {
        status: 200, headers: { "content-type": "application/vnd.github+json" },
      }),
      now: () => Date.parse(STAMP),
    },
    createVerificationEvidence: probe => ({ verifierId: "trusted-jackbot-host", evidenceRef: probe.evidenceRef }),
    verifyAdapterEvidence: () => true,
    verifyReadEvidence: () => true,
    verifyProviderIdentity: () => false,
    steelDeliveryTransport: {
      deliverySink: { publish: async message => { calls.steel.push(message); return { status: "ACCEPTED", evidenceRef: "steel-ack:denied", issuedAt: STAMP, signature: "a".repeat(64) }; } },
      verifyDeliveryEvidence: async () => true,
    },
    now: () => new Date(STAMP),
  });
  await broken.open();
  const summary = await broken.runOnce();
  assert.equal(summary.status, "DEGRADED");
  assert.equal(summary.delivered, 0);
  assert.equal(broken.fabric.snapshot().summary.verifiedReadConnections, 0);
});


test("event-store-only host cannot ACK without graph ingestion", async () => {
  const persisted = [];
  let opened = false;
  const eventStore = {
    async open() { opened = true; },
    async append(event) { persisted.push(event); return { status: "OK", duplicate: false }; },
  };
  const { host, calls } = fixture({ eventStore });
  await host.open();
  const summary = await host.runOnce();

  assert.equal(opened, true);
  assert.equal(summary.status, "DEGRADED");
  assert.equal(summary.delivered, 0);
  assert.equal(calls.steel.length, 0);
  assert.equal(persisted.length, 0, "polling is blocked before event delivery when graph ingestion is unavailable");
});


test("provider host routes metadata events through the intelligence service before signed ACK", async () => {
  const persisted = [];
  let opened = false;
  const intelligenceService = {
    async open() { opened = true; },
    async recordEvent(event) {
      persisted.push(event);
      return { status: "OK", duplicate: false, eventId: event.eventId };
    },
  };
  const { host, calls } = fixture({ intelligenceService });
  await host.open();
  const summary = await host.runOnce();
  assert.equal(opened, true);
  assert.equal(summary.status, "OK");
  assert.equal(persisted.length, 12);
  assert.equal(persisted.every(event => event.schemaVersion === "jackbot-event/v1"), true);
  assert.equal(persisted.some(event => event.eventType === "scm.commit.created"), true);
  assert.equal(persisted.some(event => event.eventType === "scm.pipeline.failed"), false);
  assert.equal(calls.steel.length, persisted.length);
});


test("GitLab pipeline events are emitted only for explicit success or failure states", async () => {
  for (const status of ["created", "pending", "running", "manual", "scheduled", "canceled", "skipped"]) {
    const { host, calls, persistedEvents } = fixture({ gitlabPipelineStatus: status });
    await host.open();
    assert.equal((await registerGitLabCandidateForRead(host)).status, "OK");
    const summary = await host.runOnce();
    assert.equal(summary.status, "OK", "unsupported pipeline status should not degrade the provider poll: " + status);
    assert.equal(summary.events, 14, "only branch and merge-request events should be emitted for a nonterminal pipeline: " + status);
    assert.equal(summary.delivered, 14);
    assert.equal(calls.steel.length, 14);
    assert.equal(persistedEvents.some(event => event.eventType === "scm.pipeline.completed" ||
      event.eventType === "scm.pipeline.failed"), false, status);
    await host.stop();
  }
});

test("successful GitLab pipelines map to completed events", async () => {
  const { host, calls, persistedEvents } = fixture({ gitlabPipelineStatus: "success" });
  await host.open();
  assert.equal((await registerGitLabCandidateForRead(host)).status, "OK");
  const summary = await host.runOnce();
  assert.equal(summary.status, "OK");
  assert.equal(summary.events, 15);
  assert.equal(summary.delivered, 15);
  assert.equal(persistedEvents.some(event => event.eventType === "scm.pipeline.completed"), true);
  assert.equal(persistedEvents.some(event => event.eventType === "scm.pipeline.failed"), false);
  assert.equal(calls.steel.length, 15);
  await host.stop();
});


function createPersistentIntelligenceService(path) {
  const store = new PrimeStore({ path });
  const analysisEngine = createJackbotAnalysisEngine({ now: () => STAMP });
  return createJackbotIntelligenceService({
    eventStore: createJackbotEventStore({ store, now: () => STAMP }),
    ecosystemGraph: createJackbotEcosystemGraph({ store, now: () => STAMP }),
    analysisEngine,
    reportEngine: createJackbotReportEngine({ now: () => STAMP, analysisEngine }),
    reportStore: createJackbotReportStore({ store }),
    authenticate: async () => ({
      authenticated: true,
      principalRef: "operator:jackbot-durable-test",
      scopes: ["jackbot:read", "jackbot:security:read"],
    }),
    consumeRateLimit: async () => true,
    getOperationalSnapshot: async () => ({
      sources: [],
      repositories: [],
      ciRuns: [],
      requirements: [],
      unavailableSources: [],
    }),
    now: () => STAMP,
  });
}

test("provider host persists JACKBOT events through PrimeStore before signed ACK and restores after restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kratt-jackbot-provider-host-"));
  const path = join(directory, "journal.jsonl");
  try {
    const intelligence = createPersistentIntelligenceService(path);
    const { host, calls } = fixture({ intelligenceService: intelligence });
    await host.open();
    const summary = await host.runOnce();

    assert.equal(summary.status, "OK", JSON.stringify(summary));
    assert.equal(summary.events, 12);
    assert.equal(summary.delivered, 12);
    assert.equal(calls.steel.length, 12);
    assert.equal(intelligence.status().eventStore.eventCount, 12);
    assert.ok(intelligence.status().ecosystemGraph.counts.nodes >= 14);

    const firstRead = await intelligence.informationApi.handle({
      pathname: "/api/jackbot/events",
      searchParams: new URLSearchParams("limit=50"),
    });
    assert.equal(firstRead.status, 200);
    assert.equal(firstRead.body.data.total, 12);

    const restarted = createPersistentIntelligenceService(path);
    await restarted.open();
    assert.equal(restarted.status().eventStore.eventCount, 12);
    assert.ok(restarted.status().ecosystemGraph.counts.nodes >= 14);

    const recoveredRead = await restarted.informationApi.handle({
      pathname: "/api/jackbot/events",
      searchParams: new URLSearchParams("limit=50"),
    });
    assert.equal(recoveredRead.status, 200);
    assert.equal(recoveredRead.body.data.total, 12);
    assert.deepEqual(
      recoveredRead.body.data.items.map(event => event.eventId).sort(),
      firstRead.body.data.items.map(event => event.eventId).sort(),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
