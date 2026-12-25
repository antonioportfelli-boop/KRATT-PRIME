import test from "node:test";
import assert from "node:assert/strict";
import {
  createFederatedRepositoryBridge,
  createInMemoryFederationEvidenceStore,
  createGitHubReadOnlyCandidateProvider,
  createGitLabReadOnlyCandidateProvider,
  DEFAULT_FEDERATED_PINS,
} from "../src/federated-repository-bridge.mjs";

const stamp = "2026-12-25T01:00:00.000Z";
const gh = DEFAULT_FEDERATED_PINS.repositories.github;
const gl = DEFAULT_FEDERATED_PINS.repositories.gitlab;

function githubObservation({ candidate = {}, pipeline = {}, observedAt = stamp, ...identity } = {}) {
  return {
    schemaVersion: "3xtrinity.federated-repository-observation/v1",
    provider: "github",
    repositoryId: gh.repositoryId,
    repositoryPath: gh.repositoryPath,
    defaultBranch: "main",
    protectedMainSha: gh.protectedMainSha,
    candidate: {
      kind: "pull_request", number: 201, state: "open", draft: true, merged: false,
      branch: gh.candidate.branch, headSha: gh.candidate.sha,
      baseBranch: "main", baseSha: gh.candidate.baseSha, ...candidate,
    },
    pipeline: { id: null, sha: null, status: "NOT_OBSERVED", failureReason: null, ...pipeline },
    observedAt,
    ...identity,
  };
}

function gitlabObservation({ candidate = {}, pipeline = {}, observedAt = stamp, ...identity } = {}) {
  return {
    schemaVersion: "3xtrinity.federated-repository-observation/v1",
    provider: "gitlab",
    repositoryId: gl.repositoryId,
    repositoryPath: gl.repositoryPath,
    defaultBranch: "main",
    protectedMainSha: gl.protectedMainSha,
    candidate: {
      kind: "merge_request", number: 36, state: "open", draft: true, merged: false,
      branch: gl.candidate.branch, headSha: gl.candidate.sha,
      baseBranch: gl.candidate.baseBranch, baseSha: gl.candidate.baseSha, ...candidate,
    },
    pipeline: {
      id: "3245478694", sha: gl.candidate.sha, status: "FAILED",
      failureReason: "ci_quota_exceeded", ...pipeline,
    },
    observedAt,
    ...identity,
  };
}

function providerHost({ github = githubObservation(), gitlab = gitlabObservation() } = {}) {
  return {
    github: { async readCandidate() { return github; } },
    gitlab: { async readCandidate() { return gitlab; } },
  };
}

function makeBridge(options = {}) {
  return createFederatedRepositoryBridge({
    store: createInMemoryFederationEvidenceStore(),
    now: () => stamp,
    ...options,
  });
}

test("V26 exact pins keep the GitHub and GitLab repository identities independent", () => {
  assert.equal(gh.repositoryId, "1440426380");
  assert.equal(gh.repositoryPath, "antonioportfelli-boop/KRATT-PRIME");
  assert.equal(gh.protectedMainSha, "8c4eb1e12a714dfaddcd78401116675842c8f9a9");
  assert.equal(gl.repositoryId, "86121543");
  assert.equal(gl.repositoryPath, "goliath-os1/goliath-os");
  assert.equal(gl.protectedMainSha, "5a31451ce0a2257164cea234b17731a0e8c2ec84");
  assert.notEqual(gh.repositoryPath, gl.repositoryPath);
});

test("default bridge is fail-closed and exposes governance invariants", async () => {
  const bridge = makeBridge();
  const state = await bridge.open();
  assert.equal(state.status, "UNCONFIGURED");
  assert.equal(state.mode, "READ_ONLY_EVIDENCE_RECONCILIATION");
  assert.equal(state.externalWrites, false);
  assert.equal(state.runtimeAuthority, "NONE");
  assert.equal(state.productionAdmission, "DENY");
  assert.equal(state.summary.verifiedProviderObservations, 0);
});

test("missing read adapters cannot be mistaken for authenticated provider connections", async () => {
  const bridge = makeBridge();
  await bridge.open();
  const result = await bridge.reconcile();
  assert.equal(result.status, "PARTIAL");
  assert.equal(result.results.github.reason, "READ_PROVIDER_NOT_CONFIGURED");
  assert.equal(result.results.gitlab.reason, "READ_PROVIDER_NOT_CONFIGURED");
  assert.equal(bridge.snapshot().summary.verifiedProviderObservations, 0);
});

test("configured readers are not accepted without an independent provenance verifier", async () => {
  const bridge = makeBridge({ providers: providerHost() });
  await bridge.open();
  const result = await bridge.reconcile();
  assert.equal(result.results.github.reason, "INDEPENDENT_VERIFIER_NOT_CONFIGURED");
  assert.equal(result.results.gitlab.reason, "INDEPENDENT_VERIFIER_NOT_CONFIGURED");
  assert.equal(bridge.snapshot().summary.verifiedProviderObservations, 0);
});

test("exact-head evidence is persisted only after the independent verifier approves both providers", async () => {
  const bridge = makeBridge({
    providers: providerHost(),
    verifyObservation: async ({ provider, observation, pin }) =>
      observation.provider === provider &&
      observation.repositoryId === pin.repositoryId &&
      observation.candidate.headSha === pin.candidate.sha,
    verifierName: "TEST_PROVIDER_VERIFIER",
  });
  await bridge.open();
  const result = await bridge.reconcile();
  assert.equal(result.results.github.status, "VERIFIED");
  assert.equal(result.results.gitlab.status, "VERIFIED");
  assert.equal(result.results.gitlab.candidateStatus, "CI_BLOCKED");
  assert.equal(result.results.gitlab.failureReason, "ci_quota_exceeded");
  const snapshot = bridge.snapshot();
  assert.equal(snapshot.summary.verifiedProviderObservations, 2);
  assert.equal(snapshot.summary.pipelineBlocks, 1);
  assert.equal(snapshot.status, "RECONCILED_CI_BLOCKED");
  assert.equal(snapshot.externalWrites, false);
  assert.equal(snapshot.latestReceipts.gitlab.observation.candidate.headSha, gl.candidate.sha);
});

test("repeated observations are content-addressed and idempotent", async () => {
  const bridge = makeBridge({
    providers: providerHost(),
    verifyObservation: async () => true,
  });
  await bridge.open();
  const first = await bridge.reconcile();
  const second = await bridge.reconcile();
  assert.equal(first.results.github.duplicate, false);
  assert.equal(second.results.github.duplicate, true);
  assert.equal(bridge.snapshot().summary.verifiedProviderObservations, 2);
});

test("a mismatched source SHA fails closed without blocking the other provider", async () => {
  const bridge = makeBridge({
    providers: providerHost({
      github: githubObservation({ candidate: { headSha: "f".repeat(40) } }),
    }),
    verifyObservation: async () => true,
  });
  await bridge.open();
  const result = await bridge.reconcile();
  assert.deepEqual(result.results.github, { status: "DENY", reason: "CANDIDATE_PIN_MISMATCH" });
  assert.equal(result.results.gitlab.status, "VERIFIED");
  assert.equal(bridge.snapshot().summary.verifiedProviderObservations, 1);
});

test("repository ID, path, protected-main SHA and MR target pins are checked", async () => {
  const variants = [
    { repositoryId: "99999999" },
    { repositoryPath: "attacker/renamed-repo" },
    { protectedMainSha: "f".repeat(40) },
    { candidate: { baseBranch: "main" } },
    { candidate: { baseSha: "f".repeat(40) } },
  ];
  for (const variant of variants) {
    const bridge = makeBridge({
      providers: providerHost({ gitlab: gitlabObservation(variant) }),
      verifyObservation: async () => true,
    });
    await bridge.open();
    assert.equal((await bridge.reconcile()).results.gitlab.status, "DENY");
    assert.equal(bridge.snapshot().latestReceipts.gitlab, null);
  }
});

test("closed, merged or non-draft candidates cannot be recorded as pending candidates", async () => {
  for (const candidate of [
    { state: "closed" }, { merged: true }, { draft: false },
  ]) {
    const bridge = makeBridge({
      providers: providerHost({ github: githubObservation({ candidate }) }),
      verifyObservation: async () => true,
    });
    await bridge.open();
    assert.equal((await bridge.reconcile()).results.github.status, "DENY");
  }
});

test("pipeline evidence must belong to the exact candidate SHA and use a supported state", async () => {
  for (const pipeline of [
    { id: "42", sha: "f".repeat(40), status: "SUCCESS", failureReason: null },
    { id: "42", sha: gh.candidate.sha, status: "ALLOWED_FAILURE", failureReason: null },
    { id: "0", sha: gh.candidate.sha, status: "FAILED", failureReason: null },
  ]) {
    const bridge = makeBridge({
      providers: providerHost({ github: githubObservation({ pipeline }) }),
      verifyObservation: async () => true,
    });
    await bridge.open();
    assert.equal((await bridge.reconcile()).results.github.status, "DENY");
  }
});

test("secret-bearing provider payloads are rejected before evidence persistence", async () => {
  const observation = githubObservation();
  observation.access_token = "never-persist-this";
  const bridge = makeBridge({
    providers: providerHost({ github: observation }),
    verifyObservation: async () => true,
  });
  await bridge.open();
  const result = await bridge.reconcile();
  assert.equal(result.results.github.reason, "SECRET_FIELD_REJECTED");
  assert.equal(bridge.snapshot().latestReceipts.github, null);
});

test("stale and future-dated provider observations are rejected", async () => {
  for (const observedAt of ["2026-12-20T00:00:00.000Z", "2026-12-25T02:00:00.000Z"]) {
    const bridge = makeBridge({
      providers: providerHost({ github: githubObservation({ observedAt }) }),
      verifyObservation: async () => true,
    });
    await bridge.open();
    assert.equal((await bridge.reconcile()).results.github.status, "DENY");
  }
});

test("false verifier results and verifier exceptions never create receipts", async () => {
  for (const verifyObservation of [
    async () => false,
    async () => { throw new Error("host attestation unavailable"); },
  ]) {
    const bridge = makeBridge({ providers: providerHost(), verifyObservation });
    await bridge.open();
    assert.equal((await bridge.reconcile()).results.github.status, "DENY");
    assert.equal(bridge.snapshot().latestReceipts.github, null);
  }
});

test("GitHub adapter maps provider READ responses and never exposes a write method", async () => {
  const calls = [];
  const provider = createGitHubReadOnlyCandidateProvider({
    async readRepository(id) {
      calls.push(["repo", id]);
      return { id: Number(id), full_name: gh.repositoryPath, default_branch: "main" };
    },
    async readBranch(name) {
      calls.push(["branch", name]);
      return { name, commit: { sha: name === "main" ? gh.protectedMainSha : gh.candidate.sha } };
    },
    async readPullRequest(number) {
      calls.push(["pull", number]);
      return {
        number, state: "open", draft: true, merged: false,
        head: { ref: gh.candidate.branch, sha: gh.candidate.sha },
        base: { ref: "main", sha: gh.candidate.baseSha },
      };
    },
    async readWorkflowRuns() {
      return { workflow_runs: [{
        id: 7001, head_sha: gh.candidate.sha, status: "completed",
        conclusion: "success", updated_at: stamp,
      }] };
    },
  });
  const result = await provider.readCandidate(gh);
  assert.equal(result.protectedMainSha, gh.protectedMainSha);
  assert.equal(result.pipeline.status, "SUCCESS");
  assert.equal(result.pipeline.sha, gh.candidate.sha);
  assert.equal(typeof provider.writeRepository, "undefined");
  assert.equal(calls.length, 5);
});

test("GitLab adapter retains ci_quota_exceeded as a blocked pipeline result", async () => {
  const calls = [];
  const provider = createGitLabReadOnlyCandidateProvider({
    async readProject(id) {
      calls.push(["project", id]);
      return { id: Number(id), path_with_namespace: gl.repositoryPath, default_branch: "main" };
    },
    async readBranch(name) {
      calls.push(["branch", name]);
      const sha = name === "main" ? gl.protectedMainSha
        : name === gl.candidate.branch ? gl.candidate.sha : gl.candidate.baseSha;
      return { name, commit: { id: sha } };
    },
    async readMergeRequest(iid) {
      calls.push(["mr", iid]);
      return {
        iid, state: "opened", draft: true, merged_at: null,
        source_branch: gl.candidate.branch, target_branch: gl.candidate.baseBranch,
        sha: gl.candidate.sha,
        head_pipeline: { id: 3245478694, sha: gl.candidate.sha, status: "failed" },
      };
    },
    async readPipeline(id) {
      calls.push(["pipeline", id]);
      return { id, sha: gl.candidate.sha, status: "failed" };
    },
    async readPipelineJobs() {
      return [{ failure_reason: "ci_quota_exceeded" }];
    },
  });
  const result = await provider.readCandidate(gl);
  assert.equal(result.protectedMainSha, gl.protectedMainSha);
  assert.equal(result.pipeline.status, "FAILED");
  assert.equal(result.pipeline.failureReason, "ci_quota_exceeded");
  assert.equal(typeof provider.writeRepository, "undefined");
  assert.equal(calls.length, 6);
});

test("concurrent reconcile attempts do not run duplicate provider polling loops", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const providers = providerHost();
  providers.github.readCandidate = async () => {
    calls += 1;
    await gate;
    return githubObservation();
  };
  const bridge = makeBridge({
    providers,
    verifyObservation: async () => true,
  });
  await bridge.open();
  const first = bridge.reconcile();
  await new Promise(resolve => setImmediate(resolve));
  const second = await bridge.reconcile();
  assert.equal(second.status, "BUSY");
  release();
  await first;
  assert.equal(calls, 1);
});

test("PrimeStore restores the append-only cross-provider receipt checkpoint", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { PrimeStore } = await import("../../kratt-core/src/prime-store.mjs");
  const directory = await mkdtemp(join(tmpdir(), "federated-repository-"));
  const path = join(directory, "federation.journal");
  try {
    const first = createFederatedRepositoryBridge({
      store: new PrimeStore({ path }),
      providers: providerHost(),
      verifyObservation: async () => true,
      now: () => stamp,
    });
    await first.open();
    await first.reconcile();

    const second = createFederatedRepositoryBridge({
      store: new PrimeStore({ path }),
      now: () => stamp,
    });
    const restored = await second.open();
    assert.equal(restored.summary.verifiedProviderObservations, 2);
    assert.equal(restored.latestReceipts.gitlab.observation.pipeline.failureReason, "ci_quota_exceeded");
    assert.equal(restored.externalWrites, false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
