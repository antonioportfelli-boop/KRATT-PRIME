import test from "node:test";
import assert from "node:assert/strict";
import {
  createFederatedRepositoryBridge,
  createInMemoryFederationEvidenceStore,
  createGitHubReadOnlyCandidateProvider,
  createGitLabReadOnlyCandidateProvider,
  createGoliathFederationRegistryWriter,
  createGoliathFederationRegistryWriterFromEnvironment,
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
    pipeline: { id: null, jobId: null, sha: null, status: "NOT_OBSERVED", failureReason: null, ...pipeline },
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
      id: "3245597803", jobId: "19302293800", sha: gl.candidate.sha, status: "FAILED",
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
    async readWorkflowRunJobs(runId) {
      calls.push(["workflow-jobs", runId]);
      return { jobs: [{
        id: 7002, name: "test-and-build", status: "completed",
        conclusion: "success", allow_failure: false,
      }] };
    },
  });
  const result = await provider.readCandidate(gh);
  assert.equal(result.protectedMainSha, gh.protectedMainSha);
  assert.equal(result.pipeline.status, "SUCCESS");
  assert.equal(result.pipeline.id, "7001");
  assert.equal(result.pipeline.jobId, "7002");
  assert.equal(result.pipeline.sha, gh.candidate.sha);
  assert.equal(typeof provider.writeRepository, "undefined");
  assert.equal(calls.length, 6);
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
        head_pipeline: { id: 3245597803, sha: gl.candidate.sha, status: "failed" },
      };
    },
    async readPipeline(id) {
      calls.push(["pipeline", id]);
      return { id, sha: gl.candidate.sha, status: "failed" };
    },
    async readPipelineJobs() {
      // Deliberately put the PostgreSQL job first: provider response ordering
      // must not change which job is bound to the GitLab OIDC assertion.
      return [
        { id: 19302293799, name: "wp05_authority_pg17", status: "failed",
          failure_reason: "ci_quota_exceeded", allow_failure: false },
        { id: 19302293800, name: "wp05_v256_live_oidc_identity", status: "failed",
          failure_reason: "ci_quota_exceeded", allow_failure: false },
      ];
    },
  });
  const result = await provider.readCandidate(gl);
  assert.equal(result.protectedMainSha, gl.protectedMainSha);
  assert.equal(result.pipeline.status, "FAILED");
  assert.equal(result.pipeline.id, "3245597803");
  assert.equal(result.pipeline.jobId, "19302293800");
  assert.equal(result.pipeline.failureReason, "ci_quota_exceeded");
  assert.equal(typeof provider.writeRepository, "undefined");
  assert.equal(calls.length, 6);
});


test("GitLab adapter fails closed when the pinned OIDC identity job is absent", async () => {
  const provider = createGitLabReadOnlyCandidateProvider({
    async readProject(id) {
      return { id: Number(id), path_with_namespace: gl.repositoryPath, default_branch: "main" };
    },
    async readBranch(name) {
      const sha = name === "main" ? gl.protectedMainSha
        : name === gl.candidate.branch ? gl.candidate.sha : gl.candidate.baseSha;
      return { name, commit: { id: sha } };
    },
    async readMergeRequest(iid) {
      return {
        iid, state: "opened", draft: true, merged_at: null,
        source_branch: gl.candidate.branch, target_branch: gl.candidate.baseBranch,
        sha: gl.candidate.sha,
        head_pipeline: { id: 3245597803, sha: gl.candidate.sha, status: "failed" },
      };
    },
    async readPipeline(id) {
      return { id, sha: gl.candidate.sha, status: "failed" };
    },
    async readPipelineJobs() {
      return [{ id: 19302293799, name: "wp05_authority_pg17", status: "failed",
        failure_reason: "ci_quota_exceeded", allow_failure: false }];
    },
  });
  const result = await provider.readCandidate(gl);
  assert.deepEqual(result.pipeline, {
    id: null, jobId: null, sha: null, status: "NOT_OBSERVED", failureReason: null,
  });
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


test("GOLIATH registry writer uses only parameterized registration functions and pins GitHub unverified", async () => {
  const calls = [];
  const pool = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes("session_user::text AS session_user")) {
        return { rows: [{
          session_user: "kratt_federation_writer",
          current_user: "kratt_federation_writer",
          server_version_num: 170012,
          tls_enabled: true,
          can_login: true,
          is_superuser: false,
          can_createdb: false,
          can_createrole: false,
          can_inherit: true,
          trust_gateway_member: true,
          can_register_observation: true,
          can_register_pair: true,
          no_observation_table_read: true,
          no_observation_table_insert: true,
          no_pair_table_read: true,
          no_pair_table_insert: true,
        }] };
      }
      const record = JSON.parse(params[0]);
      if (sql.includes("register_federated_repository_observation_v1")) {
        return { rows: [{ result: {
          verdict: "ACCEPTED",
          verification_status: record.verification_status,
          pipeline_status: record.pipeline_status,
          idempotent: true,
        } }] };
      }
      return { rows: [{ result: {
        verdict: "ACCEPTED",
        pair_status: "GITLAB_VERIFIED_GITHUB_PINNED_UNVERIFIED",
        idempotent: true,
      } }] };
    },
  };
  const writer = createGoliathFederationRegistryWriter({ pool });
  const sha = "a".repeat(64);
  const github = await writer.recordObservation({
    provider: "github",
    pin: gh,
    observation: githubObservation({
      pipeline: {
        id: "7001",
        jobId: "7002",
        sha: gh.candidate.sha,
        status: "SUCCESS",
        failureReason: null,
      },
    }),
    observationDigest: sha,
    receiptId: "b".repeat(64),
    verifier: "HOST_VERIFIER_V26",
    identityAssertionId: "oidc:should-not-be-used",
  });
  assert.equal(github.status, "ACCEPTED");
  // The verification handshake has no parameter array; the only parameterized
  // calls in this test are the two observation inserts and the pair insert.
  const observationCalls = calls.filter(call => Array.isArray(call.params));
  const githubRecord = JSON.parse(observationCalls[0].params[0]);
  assert.equal(githubRecord.verification_status, "PINNED_UNVERIFIED");
  assert.equal(githubRecord.identity_assertion_id, "");
  assert.equal(githubRecord.pipeline_id, "");
  assert.equal(githubRecord.pipeline_job_id, "");
  assert.equal(githubRecord.pipeline_sha, "");
  assert.equal(githubRecord.pipeline_status, "NOT_OBSERVED");
  assert.equal(githubRecord.verification_status, "PINNED_UNVERIFIED");

  const gitlab = await writer.recordObservation({
    provider: "gitlab",
    pin: gl,
    observation: gitlabObservation(),
    observationDigest: "c".repeat(64),
    receiptId: "d".repeat(64),
    verifier: "HOST_VERIFIER_V26",
    identityAssertionId: null,
  });
  assert.equal(gitlab.status, "ACCEPTED");
  const gitlabCall = calls.filter(call => Array.isArray(call.params))[1];
  const gitlabRecord = JSON.parse(gitlabCall.params[0]);
  assert.equal(gitlabRecord.pipeline_job_id, "19302293800");
  assert.equal(gitlabRecord.pipeline_sha, gl.candidate.sha);
  assert.equal(gitlabRecord.verification_status, "PINNED_UNVERIFIED");

  await writer.recordPair({
    checkpoint: "OMEGA-V25.6",
    githubObservationId: github.observationId,
    gitlabObservationId: gitlab.observationId,
    githubReceiptId: "b".repeat(64),
    gitlabReceiptId: "d".repeat(64),
    verifier: "HOST_VERIFIER_V26",
  });
  const registrationCalls = calls.filter(call =>
    Array.isArray(call.params) && call.sql.includes("$1::jsonb")
  );
  assert.equal(registrationCalls.length, 3);
  assert.ok(registrationCalls[2].sql.includes("register_federated_repository_pair_v1"));
  assert.equal(calls.filter(call => call.sql.includes("session_user::text")).length, 1);
});

test("GOLIATH registry writer fails closed when provider pipeline job ID is absent", async () => {
  const writer = createGoliathFederationRegistryWriter({
    pool: { async query() { throw new Error("must not query"); } },
  });
  await assert.rejects(() => writer.recordObservation({
    provider: "gitlab",
    pin: gl,
    observation: gitlabObservation({
      pipeline: { jobId: null },
    }),
    observationDigest: "a".repeat(64),
    receiptId: "b".repeat(64),
    verifier: "HOST_VERIFIER_V26",
  }), /GOLIATH_FEDERATION_PIPELINE_JOB_BINDING_REQUIRED/);
});


test("bridge writes exact provider observations and a pair through an injected GOLIATH registry writer", async () => {
  const calls = [];
  const registryWriter = {
    async recordObservation(input) {
      calls.push({ type: "observation", ...input });
      return {
        status: "ACCEPTED",
        observationId: "obs:" + input.provider + ":" + input.observationDigest,
      };
    },
    async recordPair(input) {
      calls.push({ type: "pair", ...input });
      return {
        status: "ACCEPTED",
        pairId: "pair:v26:" + "f".repeat(64),
        pairStatus: "GITLAB_VERIFIED_GITHUB_PINNED_UNVERIFIED",
      };
    },
  };
  const bridge = makeBridge({
    providers: providerHost(),
    verifyObservation: async ({ provider }) => provider === "gitlab"
      ? { verified: true, provider: "gitlab", identityAssertionId: "oidc:fixture-v26" }
      : { verified: true, provider: "github" },
    registryWriter,
  });
  const opened = await bridge.open();
  assert.equal(opened.goliathRegistryConfigured, true);
  assert.equal(opened.externalEvidenceRegistryWrites, true);
  assert.equal(opened.externalWrites, false);
  await bridge.reconcile();
  const observations = calls.filter(item => item.type === "observation");
  const pair = calls.find(item => item.type === "pair");
  assert.equal(observations.length, 2);
  assert.equal(observations.find(item => item.provider === "github").identityAssertionId, null);
  assert.equal(observations.find(item => item.provider === "gitlab").identityAssertionId, "oidc:fixture-v26");
  assert.ok(pair.githubObservationId.startsWith("obs:github:"));
  assert.ok(pair.gitlabObservationId.startsWith("obs:gitlab:"));
});


test("GOLIATH PostgreSQL sink requires explicit TLS and verifies a least-privilege PG17 session", async () => {
  let constructed = 0;
  let closed = 0;
  let poolOptions = null;
  class MockPool {
    constructor(options) {
      constructed += 1;
      poolOptions = options;
    }
    async query(sql) {
      assert.ok(sql.includes("session_user::text"));
      return { rows: [{
        session_user: "kratt_federation_writer",
        current_user: "kratt_federation_writer",
        server_version_num: 170012,
        tls_enabled: true,
        can_login: true,
        is_superuser: false,
        can_createdb: false,
        can_createrole: false,
        can_inherit: true,
        trust_gateway_member: true,
        can_register_observation: true,
        can_register_pair: true,
        no_observation_table_read: true,
        no_observation_table_insert: true,
        no_pair_table_read: true,
        no_pair_table_insert: true,
      }] };
    }
    async end() { closed += 1; }
  }

  const disabled = await createGoliathFederationRegistryWriterFromEnvironment({
    env: {},
    Pool: MockPool,
  });
  assert.equal(disabled, null);
  assert.equal(constructed, 0);

  await assert.rejects(() =>
    createGoliathFederationRegistryWriterFromEnvironment({
      env: {
        KRATT_ENABLE_GOLIATH_EVIDENCE_SINK: "true",
        GOLIATH_DATABASE_URL: "postgresql://writer:secret@db.example.invalid/goliath",
      },
      Pool: MockPool,
    }),
  /GOLIATH_FEDERATION_DB_ENVIRONMENT_INVALID/);
  assert.equal(constructed, 0);

  const writer = await createGoliathFederationRegistryWriterFromEnvironment({
    env: {
      KRATT_ENABLE_GOLIATH_EVIDENCE_SINK: "true",
      GOLIATH_DATABASE_URL: "postgresql://writer:secret@db.example.invalid/goliath",
      GOLIATH_DATABASE_TLS: "require",
    },
    Pool: MockPool,
  });
  assert.equal(writer.connection.verified, true);
  assert.equal(writer.connection.postgresMajor, 17);
  assert.equal(writer.connection.tlsEnabled, true);
  assert.equal(writer.connection.directTableAccess, false);
  assert.equal(poolOptions.ssl.rejectUnauthorized, true);
  assert.equal(poolOptions.max, 2);
  assert.equal(typeof writer.recordObservation, "function");
  await writer.close();
  assert.equal(closed, 1);
});

test("GOLIATH PostgreSQL sink rejects a broad database login and closes its pool", async () => {
  let closed = 0;
  class UnsafePool {
    constructor() {}
    async query() {
      return { rows: [{
        session_user: "postgres",
        current_user: "postgres",
        server_version_num: 170012,
        tls_enabled: true,
        can_login: true,
        is_superuser: true,
        can_createdb: true,
        can_createrole: true,
        can_inherit: true,
        trust_gateway_member: false,
        can_register_observation: true,
        can_register_pair: true,
        no_observation_table_read: false,
        no_observation_table_insert: false,
        no_pair_table_read: false,
        no_pair_table_insert: false,
      }] };
    }
    async end() { closed += 1; }
  }
  await assert.rejects(() =>
    createGoliathFederationRegistryWriterFromEnvironment({
      env: {
        KRATT_ENABLE_GOLIATH_EVIDENCE_SINK: "true",
        GOLIATH_DATABASE_URL: "postgresql://postgres:secret@db.example.invalid/goliath",
        GOLIATH_DATABASE_TLS: "require",
      },
      Pool: UnsafePool,
    }),
  /GOLIATH_FEDERATION_DB_BOOTSTRAP_FAILED/);
  assert.equal(closed, 1);
});
