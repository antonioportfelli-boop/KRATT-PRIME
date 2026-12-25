import test from "node:test";
import assert from "node:assert/strict";
import {
  createInMemoryJackbotFabricStore,
  createJackbotIntegrationFabric,
} from "../src/jackbot-integration-fabric.mjs";

const stamp = "2026-12-03T15:00:00.000Z";
const githubEvidence = {
  schemaVersion: "jackbot-connection-evidence/v1",
  connectionId: "github-main",
  provider: "github",
  accountRef: "github-account:antonioportfelli-boop",
  targetRefs: ["github:antonioportfelli-boop/KRATT-PRIME"],
  capabilities: ["github.identity.read", "github.repository.read"],
  observedAt: stamp,
  expiresAt: "2026-12-03T15:10:00.000Z",
  evidenceRef: "evidence:github-probe-1",
  adapterVersion: "1.0.0",
  transport: "HTTPS_GET",
};

test("JACKBOT fabric seeds verified resource identities as unverified runtime connections", async () => {
  const store = createInMemoryJackbotFabricStore();
  const fabric = createJackbotIntegrationFabric({ store, now: () => stamp });
  const snapshot = await fabric.open();

  assert.equal(snapshot.mode, "READ_ONLY_REGISTRY");
  assert.equal(snapshot.connections.length, 2);
  assert.equal(snapshot.bindings.length, 4);
  const gitlab = snapshot.connections.find(item => item.connectionId === "gitlab-arhidekt");
  assert.equal(gitlab.targets.length, 11);
  assert.equal(snapshot.bindings.filter(item => item.connectionId === "gitlab-arhidekt").length, 1);
  const goliathBinding = snapshot.bindings.find(item => item.bindingId === "gitlab-goliath-to-jackbot");
  assert.equal(goliathBinding.sourceRef, "gitlab:86121543/goliath-os1/goliath-os");
  assert.equal(goliathBinding.readiness, "WAITING_FOR_CONNECTION_VERIFICATION");
  assert.equal(goliathBinding.active, false);
  assert.equal(new Set(gitlab.targets.map(item => item.targetRef)).size, 11);
  assert.equal(new Set(snapshot.bindings.map(item => item.bindingId)).size, 4);
  assert.equal(snapshot.connections.find(item => item.connectionId === "github-main").state, "DISCOVERED");
  assert.equal(snapshot.connections.find(item => item.connectionId === "gitlab-arhidekt").state, "DISCOVERED");
  assert.equal(snapshot.summary.verifiedReadConnections, 0);
  assert.ok(snapshot.bindings.every(item => item.readiness === "WAITING_FOR_CONNECTION_VERIFICATION"));
  assert.equal(snapshot.externalConnections, false);
  assert.equal(snapshot.externalWrites, false);
  assert.equal(gitlab.targets.length, 11, "owned projects remain inventory candidates");
  assert.equal(snapshot.connections.flatMap(item => item.targets).some(item =>
    item.targetRef.includes("KRATT-PRIME")), true);
  const steelTarget = snapshot.connections.find(item => item.connectionId === "github-main").targets.find(item => item.targetRef.includes("STEEL-3XTRINITY"));
  assert.equal(steelTarget.targetRef, "github:3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-");
  assert.equal(steelTarget.visibility, "public");
  assert.equal(JSON.stringify(snapshot).includes("token"), false);
});

test("GitLab account identity can be verified without promoting a candidate project", async () => {
 const evidence={...githubEvidence,connectionId:"gitlab-arhidekt",provider:"gitlab",accountRef:"gitlab-namespace:ARHIDEKT",targetRefs:[],capabilities:["gitlab.identity.read"],evidenceRef:"evidence:gitlab-account-only"};
 const fabric=createJackbotIntegrationFabric({store:createInMemoryJackbotFabricStore(),now:()=>stamp,
  verifyConnectionEvidence:async(_e,b)=>b.targetRefs.length===0&&b.writeCapabilities.length===0});
 await fabric.open();
 const result=await fabric.recordProbe({connectionId:"gitlab-arhidekt",evidence});
 assert.equal(result.status,"OK");
 assert.equal(fabric.snapshot().connections.find(x=>x.connectionId==="gitlab-arhidekt").readReady,true);
 assert.equal(fabric.snapshot().bindings.filter(x=>x.connectionId==="gitlab-arhidekt").length,0);
});

test("a verified GitLab account cannot activate a project until that project has its own evidence", async () => {
  const evidence = {
    schemaVersion: "jackbot-connection-evidence/v1",
    connectionId: "gitlab-arhidekt",
    provider: "gitlab",
    accountRef: "gitlab-namespace:ARHIDEKT",
    targetRefs: [],
    capabilities: ["gitlab.identity.read"],
    observedAt: stamp,
    expiresAt: "2026-12-03T15:10:00.000Z",
    evidenceRef: "evidence:gitlab-account-only",
    adapterVersion: "1.0.0",
    transport: "HTTPS_GET",
  };
  const fabric = createJackbotIntegrationFabric({
    store: createInMemoryJackbotFabricStore(),
    now: () => stamp,
    verifyConnectionEvidence: async () => true,
  });
  await fabric.open();
  assert.equal((await fabric.recordProbe({ connectionId: "gitlab-arhidekt", evidence })).status, "OK");
  const created = await fabric.createBinding({
    bindingId: "gitlab-project-explicit-source",
    connectionId: "gitlab-arhidekt",
    sourceRef: "gitlab:85678631/ARHIDEKT/my-side-project",
    targetRef: "jackbot:scm-activity",
    eventTypes: ["scm.branch.updated"],
    transport: "POLL",
    cursorStrategy: "provider_updated_at+immutable_id",
    correlationKey: "provider+target+event_id",
    dedupeKey: "provider+target+event_id+event_type",
    schemaVersion: "kratt-scm-event/v1",
    deliveryMode: "AT_LEAST_ONCE",
    pollIntervalMs: 60_000,
    requiredScopes: ["gitlab.project.read", "gitlab.branches.read"],
    state: "READY_FOR_HOST_ACTIVATION",
  });
  assert.equal(created.status, "OK");
  assert.equal(fabric.snapshot().bindings.find(item => item.bindingId === "gitlab-project-explicit-source").readiness,
    "WAITING_FOR_SOURCE_VERIFICATION");
  const denied = await fabric.activateBinding("gitlab-project-explicit-source");
  assert.equal(denied.status, "BLOCKED");
  assert.equal(denied.reason, "JACKBOT_SOURCE_NOT_VERIFIED");
});

test("JACKBOT fabric survives a new instance when backed by an append-only host store", async () => {
  const store = createInMemoryJackbotFabricStore();
  const first = createJackbotIntegrationFabric({ store, now: () => stamp });
  await first.open();
  const result = await first.createBinding({
    bindingId: "github-kratt-to-jackbot-v2",
    connectionId: "github-main",
    sourceRef: "github:antonioportfelli-boop/KRATT-PRIME",
    targetRef: "jackbot:integration-events",
    eventTypes: ["scm.commit.created"],
    transport: "POLL",
    cursorStrategy: "provider_updated_at+immutable_id",
    correlationKey: "provider+target+event_id",
    dedupeKey: "provider+target+event_id+event_type",
    schemaVersion: "kratt-scm-event/v1",
    deliveryMode: "AT_LEAST_ONCE",
    pollIntervalMs: 30_000,
    requiredScopes: ["github.repository.read"],
  });
  assert.equal(result.status, "OK");

  const second = createJackbotIntegrationFabric({ store, now: () => stamp });
  const restored = await second.open();
  assert.equal(restored.revision, 2);
  assert.equal(restored.bindings.some(item => item.bindingId === "github-kratt-to-jackbot-v2"), true);
});

test("JACKBOT cannot store token material or grant write capabilities in connector records", async () => {
  const fabric = createJackbotIntegrationFabric({
    store: createInMemoryJackbotFabricStore(),
    now: () => stamp,
  });
  await fabric.open();
  const secretAttempt = await fabric.registerConnection({
    connectionId: "new-github",
    provider: "github",
    accountRef: "github-account:test",
    displayName: "Test",
    apiOrigin: "https://api.github.com",
    state: "DISCOVERED",
    readCapabilities: ["github.repository.read"],
    writeCapabilities: [],
    targets: [{ targetRef: "github:test/project", kind: "repository", defaultBranch: "main", visibility: "private" }],
    accessToken: "not-allowed",
  });
  assert.equal(secretAttempt.status, "DENY");

  const writeAttempt = await fabric.registerConnection({
    connectionId: "new-github",
    provider: "github",
    accountRef: "github-account:test",
    displayName: "Test",
    apiOrigin: "https://api.github.com",
    state: "DISCOVERED",
    readCapabilities: ["github.repository.read"],
    writeCapabilities: ["github.repository.write"],
    targets: [{ targetRef: "github:test/project", kind: "repository", defaultBranch: "main", visibility: "private" }],
  });
  assert.equal(writeAttempt.status, "DENY");
});

test("connection promotion requires independent verifier evidence, not caller booleans", async () => {
  let clock = stamp;
  const fabric = createJackbotIntegrationFabric({
    store: createInMemoryJackbotFabricStore(),
    now: () => clock,
    verifyConnectionEvidence: async (evidence, binding) =>
      evidence.evidenceRef === "evidence:github-probe-1" &&
      binding.connectionId === evidence.connectionId &&
      binding.writeCapabilities.length === 0,
  });
  await fabric.open();

  const forged = await fabric.recordProbe({
    connectionId: "github-main",
    evidence: { ...githubEvidence, verified: true },
  });
  assert.equal(forged.status, "DENY");

  const accepted = await fabric.recordProbe({
    connectionId: "github-main",
    evidence: githubEvidence,
  });
  assert.equal(accepted.status, "OK");

  const current = fabric.snapshot();
  const connection = current.connections.find(item => item.connectionId === "github-main");
  assert.equal(connection.state, "VERIFIED_READ_ONLY");
  assert.equal(connection.readReady, true);
  assert.equal(connection.writeReady, false);

  clock = "2026-12-03T15:11:00.000Z";
  const stale = fabric.snapshot().connections.find(item => item.connectionId === "github-main");
  assert.equal(stale.health, "STALE");
  assert.equal(stale.readReady, false);
});


test("persisted VERIFIED_READ_ONLY state is revalidated by the trusted verifier on restore", async () => {
  const store = createInMemoryJackbotFabricStore();
  const first = createJackbotIntegrationFabric({
    store,
    now: () => stamp,
    verifyConnectionEvidence: async (evidence, binding) =>
      evidence.evidenceRef === "evidence:github-probe-1" &&
      evidence.connectionId === "github-main" &&
      evidence.provider === "github" &&
      evidence.accountRef === "github-account:antonioportfelli-boop" &&
      binding.targetRefs.includes("github:antonioportfelli-boop/KRATT-PRIME"),
  });
  await first.open();
  assert.equal((await first.recordProbe({ connectionId: "github-main", evidence: githubEvidence })).status, "OK");
  assert.equal(first.snapshot().connections.find(item => item.connectionId === "github-main").readReady, true);

  const trustedRestart = createJackbotIntegrationFabric({
    store,
    now: () => stamp,
    verifyConnectionEvidence: async (evidence, binding) =>
      evidence.evidenceRef === "evidence:github-probe-1" &&
      evidence.connectionId === "github-main" &&
      evidence.provider === "github" &&
      evidence.accountRef === "github-account:antonioportfelli-boop" &&
      binding.targetRefs.includes("github:antonioportfelli-boop/KRATT-PRIME"),
  });
  const verified = await trustedRestart.open();
  assert.equal(verified.connections.find(item => item.connectionId === "github-main").readReady, true);
  assert.equal(verified.revision, 2, "successful revalidation must not append unnecessary state");

  const untrustedRestart = createJackbotIntegrationFabric({
    store,
    now: () => stamp,
    verifyConnectionEvidence: async () => false,
  });
  const downgraded = await untrustedRestart.open();
  const connection = downgraded.connections.find(item => item.connectionId === "github-main");
  assert.equal(connection.state, "CONNECTED_UNVERIFIED");
  assert.equal(connection.health, "CONNECTED_UNVERIFIED");
  assert.equal(connection.readReady, false);
  assert.equal(downgraded.summary.verifiedReadConnections, 0);
  assert.equal(downgraded.revision, 3, "failed evidence revalidation must be durably recorded");
  assert.equal(downgraded.bindings.find(item => item.bindingId === "github-kratt-to-jackbot").readiness,
    "WAITING_FOR_CONNECTION_VERIFICATION");
});

test("probe is unavailable until the host injects a governed provider probe", async () => {
  const fabric = createJackbotIntegrationFabric({
    store: createInMemoryJackbotFabricStore(),
    now: () => stamp,
  });
  await fabric.open();
  const result = await fabric.probe("github-main");
  assert.equal(result.status, "UNAVAILABLE");
  assert.equal(result.reason, "HOST_PROVIDER_PROBE_NOT_CONFIGURED");
});

test("ACK outcomes require durable evidence and delivery attempts are idempotent", async () => {
  const fabric = createJackbotIntegrationFabric({
    store: createInMemoryJackbotFabricStore(),
    now: () => stamp,
  });
  await fabric.open();

  const missingEvidence = await fabric.recordDelivery({
    bindingId: "github-kratt-to-jackbot",
    eventId: "workflow-123",
    correlationId: "corr-123",
    payloadDigest: "sha256:" + "a".repeat(64),
    attempt: 1,
    outcome: "ACKED",
  });
  assert.equal(missingEvidence.status, "DENY");

  const recorded = await fabric.recordDelivery({
    bindingId: "github-kratt-to-jackbot",
    eventId: "workflow-123",
    correlationId: "corr-123",
    payloadDigest: "sha256:" + "a".repeat(64),
    attempt: 1,
    outcome: "ACKED",
    evidenceRef: "evidence:delivery-123",
  });
  assert.equal(recorded.status, "OK");

  const replay = await fabric.recordDelivery({
    bindingId: "github-kratt-to-jackbot",
    eventId: "workflow-123",
    correlationId: "corr-123",
    payloadDigest: "sha256:" + "a".repeat(64),
    attempt: 1,
    outcome: "ACKED",
    evidenceRef: "evidence:delivery-123",
  });
  assert.equal(replay.duplicate, true);
});


test("fabric persists through the production PrimeStore append-only journal", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { PrimeStore } = await import("../../kratt-core/src/prime-store.mjs");
  const directory = await mkdtemp(join(tmpdir(), "jackbot-fabric-"));
  const path = join(directory, "fabric.journal");
  try {
    const firstStore = new PrimeStore({ path });
    const first = createJackbotIntegrationFabric({ store: firstStore, now: () => stamp });
    await first.open();
    const created = await first.createBinding({
      bindingId: "gitlab-project-to-jackbot-v2",
      connectionId: "gitlab-arhidekt",
      sourceRef: "gitlab:85678631/ARHIDEKT/my-side-project",
      targetRef: "jackbot:integration-events",
      eventTypes: ["scm.merge_request.updated"],
      transport: "POLL",
      cursorStrategy: "provider_updated_at+immutable_id",
      correlationKey: "provider+target+event_id",
      dedupeKey: "provider+target+event_id+event_type",
      schemaVersion: "kratt-scm-event/v1",
      deliveryMode: "AT_LEAST_ONCE",
      pollIntervalMs: 60_000,
      requiredScopes: ["gitlab.project.read", "gitlab.merge-requests.read"],
    });
    assert.equal(created.status, "OK");
    assert.equal((await firstStore.verify()).ok, true);

    const secondStore = new PrimeStore({ path });
    const second = createJackbotIntegrationFabric({ store: secondStore, now: () => stamp });
    const restored = await second.open();
    assert.equal(restored.revision, 2);
    assert.equal(restored.bindings.some(item => item.bindingId === "gitlab-project-to-jackbot-v2"), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("binding activation is denied until independent read-only connection evidence is verified", async () => {
  const fabric = createJackbotIntegrationFabric({
    store: createInMemoryJackbotFabricStore(),
    now: () => stamp,
    verifyConnectionEvidence: async evidence => evidence.evidenceRef === "evidence:github-probe-1",
  });
  await fabric.open();
  const blocked = await fabric.activateBinding("github-kratt-to-jackbot");
  assert.equal(blocked.status, "BLOCKED");
  assert.equal(blocked.reason, "JACKBOT_CONNECTION_NOT_VERIFIED");

  const probed = await fabric.recordProbe({
    connectionId: "github-main",
    evidence: githubEvidence,
  });
  assert.equal(probed.status, "OK");
  const activated = await fabric.activateBinding("github-kratt-to-jackbot");
  assert.equal(activated.status, "OK");
  const binding = fabric.snapshot().bindings.find(item => item.bindingId === "github-kratt-to-jackbot");
  assert.equal(binding.readiness, "READY_FOR_HOST_ACTIVATION");
  assert.equal(binding.active, false);
});


test("fabric upgrades legacy STEEL identity and provider scopes on journal restore", async () => {
  const legacy = "github:antonioportfelli-boop/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-";
  const canonical = "github:3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-";
  const base = {
    connectionId: "github-main", provider: "github", accountRef: "github-account:antonioportfelli-boop",
    displayName: "GitHub — antonioportfelli-boop", apiOrigin: "https://api.github.com",
    state: "DISCOVERED", readCapabilities: ["github.identity.read", "github.repository.read", "github.branches.read", "github.pull-requests.read", "github.workflow-runs.read"],
    writeCapabilities: [], credentialRef: null, evidence: null, disabledReason: null,
  };
  const gitlab = {
    connectionId: "gitlab-arhidekt", provider: "gitlab", accountRef: "gitlab-namespace:ARHIDEKT",
    displayName: "GitLab — ARHIDEKT", apiOrigin: "https://gitlab.com", state: "DISCOVERED",
    readCapabilities: ["gitlab.identity.read", "gitlab.project.read", "gitlab.branches.read", "gitlab.merge-requests.read"],
    writeCapabilities: [], credentialRef: null, evidence: null, disabledReason: null,
    targets: [{ targetRef: "gitlab:85678631/ARHIDEKT/my-side-project", kind: "gitlab-project", defaultBranch: "main", visibility: "private" }],
  };
  const ghTargets = [
    "github:antonioportfelli-boop/KRATT-PRIME",
    "github:antonioportfelli-boop/FRAME.9",
    legacy,
  ].map(targetRef => ({ targetRef, kind: "repository", defaultBranch: "main", visibility: targetRef === legacy ? "private" : "public" }));
  const common = {
    targetRef: "jackbot:scm-activity", transport: "POLL",
    cursorStrategy: "provider_updated_at+immutable_id", correlationKey: "provider+target+event_id",
    dedupeKey: "provider+target+event_id+event_type", schemaVersion: "kratt-scm-event/v1",
    deliveryMode: "AT_LEAST_ONCE", pollIntervalMs: 60_000, state: "WAITING_FOR_CONNECTION_VERIFICATION",
  };
  const githubBindings = ghTargets.map((target, i) => ({
    ...common, bindingId: ["github-kratt-to-jackbot", "github-frame9-to-jackbot", "github-steel-to-jackbot"][i],
    connectionId: "github-main", sourceRef: target.targetRef,
    eventTypes: ["scm.branch.updated", "scm.pull_request.updated", "scm.workflow_run.completed"],
    requiredScopes: ["github.repository.read", "github.branches.read", "github.pull-requests.read", "github.workflow-runs.read"],
  }));
  const oldGitlabBinding = {
    ...common, bindingId: "gitlab-arhidekt-to-jackbot", connectionId: "gitlab-arhidekt",
    sourceRef: gitlab.targets[0].targetRef, eventTypes: ["scm.branch.updated", "scm.merge_request.updated"],
    requiredScopes: ["gitlab.project.read", "gitlab.branches.read", "gitlab.merge-requests.read"],
  };
  const legacyDelivery = {
    deliveryId: "gitlab-arhidekt-to-jackbot:event-legacy:1",
    bindingId: "gitlab-arhidekt-to-jackbot",
    eventId: "event-legacy",
    correlationId: "corr-legacy",
    payloadDigest: "sha256:" + "a".repeat(64),
    attempt: 1,
    outcome: "RETRYABLE_FAILURE",
    observedAt: stamp,
    evidenceRef: null,
  };
  const state = {
    schemaVersion: "kratt-jackbot-fabric/v1", revision: 7, updatedAt: stamp,
    connections: [{ ...base, targets: ghTargets }, gitlab],
    bindings: [...githubBindings, oldGitlabBinding], deliveries: [legacyDelivery],
  };
  const entries = [{ key: "jackbot-fabric-state", value: state }];
  const store = {
    async open() {},
    async readAll() { return entries; },
    async put({ idempotencyKey, key, value }) { entries.push({ id: idempotencyKey, key, value }); return { ok: true }; },
  };
  const fabric = createJackbotIntegrationFabric({ store, now: () => stamp });
  const snapshot = await fabric.open();
  const github = snapshot.connections.find(item => item.connectionId === "github-main");
  const gl = snapshot.connections.find(item => item.connectionId === "gitlab-arhidekt");
  assert.ok(github.readCapabilities.includes("github.commits.read"));
  assert.equal(github.targets.some(item => item.targetRef === legacy), false);
  assert.equal(github.targets.some(item => item.targetRef === canonical && item.visibility === "public"), true);
  const steel = snapshot.bindings.find(item => item.bindingId === "github-steel-to-jackbot");
  assert.equal(steel.sourceRef, canonical);
  assert.ok(steel.eventTypes.includes("scm.commit.created"));
  assert.ok(steel.requiredScopes.includes("github.commits.read"));
  const gitlabBinding = snapshot.bindings.find(item => item.bindingId === "gitlab-arhidekt-to-jackbot");
  assert.equal(gitlabBinding.state, "DISABLED", "legacy generated binding is retained but disabled");
  assert.ok(gl.readCapabilities.includes("gitlab.pipelines.read"));
  assert.ok(gl.readCapabilities.includes("gitlab.commits.read"));
  const goliathBinding = snapshot.bindings.find(item => item.bindingId === "gitlab-goliath-to-jackbot");
  assert.equal(goliathBinding.sourceRef, "gitlab:86121543/goliath-os1/goliath-os");
  assert.equal(goliathBinding.state, "WAITING_FOR_CONNECTION_VERIFICATION");
  assert.equal(github.writeCapabilities.length, 0);
  assert.equal(snapshot.externalWrites, false);

  assert.equal(snapshot.schemaVersion, "kratt-jackbot-fabric/v2");
  assert.equal(snapshot.revision, 8);
  assert.equal(snapshot.deliveries.length, 1);
  assert.deepEqual(snapshot.deliveries[0], legacyDelivery);
  assert.equal(gl.targets.length, 11);
  assert.equal(snapshot.bindings.filter(item => item.connectionId === "gitlab-arhidekt").length, 2);
  assert.equal(snapshot.bindings.length, 5);
  assert.equal(new Set(snapshot.bindings.map(item => item.bindingId)).size, snapshot.bindings.length);
  assert.equal(entries.length, 2, "the upgraded snapshot is appended exactly once");

  const restarted = createJackbotIntegrationFabric({ store, now: () => stamp });
  const restoredAgain = await restarted.open();
  assert.equal(restoredAgain.revision, 8);
  assert.equal(restoredAgain.schemaVersion, "kratt-jackbot-fabric/v2");
  assert.equal(restoredAgain.bindings.length, snapshot.bindings.length);
  assert.equal(restoredAgain.deliveries.length, 1);
  assert.equal(entries.length, 2, "reopening a migrated journal must not append another migration row");

});
