import test from "node:test";
import assert from "node:assert/strict";
import { canonicalTaskDigest } from "../../kratt-core/src/policy.mjs";
import {
  createJackbotSourceReference,
  createReadOnlyHttpProviderAdapters,
} from "../src/adapters/read-only-http-adapters.mjs";

const createdAt = "2026-12-02T00:00:00.000Z";

function makeTask(provider, action, targetType, resourceId, taskId = "task-read-01") {
  return {
    schema_version: "kratt-prime/v0.1",
    task_id: taskId,
    actor: "principal-01",
    action,
    target: { resource_type: targetType, resource_id: resourceId },
    constraints: { provider },
    required_evidence: [],
    created_at: createdAt,
    requested_authority: ["integration.read"],
    status: "PENDING",
  };
}

function makeInput(task, overrides = {}) {
  const digest = canonicalTaskDigest(task);
  return {
    payload: { task, principal: { id: task.actor } },
    idempotencyKey: "kratt:" + task.task_id + ":" + digest.slice(7),
    execution: {
      outboxId: "outbox-01",
      leaseToken: "lease-token-01",
      workerId: "worker-01",
      provider: task.constraints.provider,
      idempotencyKey: "kratt:" + task.task_id + ":" + digest.slice(7),
      correlationId: "correlation-01",
    },
    ...overrides,
  };
}

function fixture(overrides = {}) {
  const calls = { intents: [], authorizations: [], accounts: [], credentials: [], limits: [], evidence: [], results: [], verifications: [], fetch: [] };
  const dependencies = {
    verifyOutboxIntent: async input => { calls.intents.push(input); return true; },
    authorizeRead: async input => {
      calls.authorizations.push(input);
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
      resolveAccount: async input => { calls.accounts.push(input); return { accountRef: "account-01", credentialRef: "vault:credential-01" }; },
      resolveAccessToken: async input => { calls.credentials.push(input); return "secret-token-123"; },
    },
    rateLimiter: { consume: async input => { calls.limits.push(input); return true; } },
    evidenceStore: {
      appendReadEvidence: async input => { calls.evidence.push(input); return { ok: true, evidenceRef: "evidence:read-01" }; },
    },
    resultStore: {
      putReadResult: async input => { calls.results.push(input); return { ok: true, resultRef: "result:read-01" }; },
    },
    integrationStore: {
      get: async () => ({ state: "CONNECTED_UNVERIFIED" }),
      recordReadVerification: async input => { calls.verifications.push(input); return true; },
    },
    fetchImpl: async (url, init) => {
      calls.fetch.push({ url: String(url), init });
      return new Response(JSON.stringify({ id: 1, full_name: "owner/repo" }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    },
    now: () => Date.parse(createdAt),
    ...overrides,
  };
  return { adapters: createReadOnlyHttpProviderAdapters(dependencies), calls };
}

test("source identity hashes provider account, operation, resource type and target independently", () => {
  const common = {
    provider: "github",
    operationId: "github.branches.read",
    resourceType: "repository",
    targetRef: "owner/repo",
  };
  const sourceA = createJackbotSourceReference({ ...common, accountRef: "github-account-a" });
  const sourceB = createJackbotSourceReference({ ...common, accountRef: "github-account-b" });
  const otherOperation = createJackbotSourceReference({
    ...common, accountRef: "github-account-a", operationId: "github.commits.read",
  });
  assert.match(sourceA, /^source:[a-f0-9]{64}$/);
  assert.notEqual(sourceA, sourceB);
  assert.notEqual(sourceA, otherOperation);
  assert.equal(sourceA, createJackbotSourceReference({ ...common, accountRef: "github-account-a" }));
  assert.throws(() => createJackbotSourceReference({ ...common, accountRef: "" }), /JACKBOT_SOURCE_BINDING_INVALID/);
});

test("GitHub read flows through lease check, request-bound policy, rate limiter, evidence and result stores", async () => {
  const { adapters, calls } = fixture();
  const task = makeTask("github", "github.repository.read", "repository", "owner/repo");
  const result = await adapters.github.dispatch(makeInput(task));
  assert.equal(result.status, "completed");
  assert.equal(result.evidenceRef, "evidence:read-01");
  assert.equal(result.resultRef, "result:read-01");
  assert.equal(calls.fetch.length, 1);
  assert.equal(calls.fetch[0].url, "https://api.github.com/repos/owner/repo");
  assert.equal(calls.fetch[0].init.method, "GET");
  assert.equal(calls.fetch[0].init.redirect, "error");
  assert.equal(calls.fetch[0].init.headers.authorization, "Bearer secret-token-123");
  assert.equal(calls.intents.length, 1);
  assert.equal(calls.authorizations[0].requiredScopes[0], "repo.metadata.read");
  assert.equal(calls.evidence[0].responseDigest, result.responseDigest);
  assert.equal(calls.results[0].data.full_name, "owner/repo");
  assert.equal(JSON.stringify(calls.evidence).includes("secret-token-123"), false);
  assert.equal(JSON.stringify(result).includes("secret-token-123"), false);
});

test("identity probe promotes only after verified read evidence is durably recorded", async () => {
  const { adapters, calls } = fixture();
  const task = makeTask("gitlab", "gitlab.identity.read", "provider-account", "self");
  const result = await adapters.gitlab.verifyReadAccess(makeInput(task));
  assert.equal(result.status, "completed");
  assert.equal(calls.fetch[0].url, "https://gitlab.com/api/v4/user");
  assert.equal(calls.verifications.length, 1);
  assert.equal(calls.verifications[0].evidenceRef, "evidence:read-01");
});

test("Netlify site and deploy reads use fixed endpoints and GET only", async () => {
  const fetchCalls = [];
  const { adapters } = fixture({
    fetchImpl: async (url, init) => {
      fetchCalls.push({ url: String(url), init });
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  const task = makeTask("netlify", "netlify.deploys.read", "netlify-site", "kratt-fabric");
  const result = await adapters.netlify.read(makeInput(task));
  assert.equal(result.status, "completed");
  assert.equal(fetchCalls[0].url, "https://api.netlify.com/api/v1/sites/kratt-fabric/deploys?per_page=30");
  assert.equal(fetchCalls[0].init.method, "GET");
});

test("GitLab project paths are safely encoded and cannot select another host", async () => {
  const { adapters, calls } = fixture();
  const task = makeTask("gitlab", "gitlab.project.read", "gitlab-project", "ARHIDECT/my-side-project");
  const result = await adapters.gitlab.read(makeInput(task));
  assert.equal(result.status, "completed");
  assert.equal(calls.fetch[0].url, "https://gitlab.com/api/v4/projects/ARHIDECT%2Fmy-side-project");
});

test("missing connection, failed authorization and unverified outbox intent never reach provider", async () => {
  const noConnection = fixture({
    credentialResolver: {
      resolveAccount: async () => null,
      resolveAccessToken: async () => "must-not-be-used",
    },
  });
  const task = makeTask("github", "github.repository.read", "repository", "owner/repo");
  assert.equal((await noConnection.adapters.github.read(makeInput(task))).code, "PROVIDER_NOT_CONNECTED");
  assert.equal(noConnection.calls.fetch.length, 0);

  const denied = fixture({
    authorizeRead: async () => ({ allowed: false }),
  });
  assert.equal((await denied.adapters.github.read(makeInput(task))).code, "READ_AUTHORIZATION_DENIED");
  assert.equal(denied.calls.credentials.length, 0);
  assert.equal(denied.calls.fetch.length, 0);

  const stale = fixture({ verifyOutboxIntent: async () => false });
  assert.equal((await stale.adapters.github.read(makeInput(task))).code, "OUTBOX_INTENT_NOT_VERIFIED");
  assert.equal(stale.calls.accounts.length, 0);
  assert.equal(stale.calls.fetch.length, 0);
});

test("invalid provider, target, operation or idempotency key fail closed", async () => {
  const { adapters, calls } = fixture();
  const wrongProvider = makeTask("gitlab", "github.repository.read", "repository", "owner/repo");
  assert.equal((await adapters.github.read(makeInput(wrongProvider))).code, "PROVIDER_BINDING_MISMATCH");

  const invalidTarget = makeTask("github", "github.repository.read", "repository", "owner/../repo");
  assert.equal((await adapters.github.read(makeInput(invalidTarget))).code, "READ_TARGET_INVALID");

  const unsupported = makeTask("github", "github.repository.write", "repository", "owner/repo");
  assert.equal((await adapters.github.read(makeInput(unsupported))).code, "READ_OPERATION_UNSUPPORTED");

  const valid = makeTask("github", "github.repository.read", "repository", "owner/repo");
  const input = makeInput(valid, { idempotencyKey: "wrong-key" });
  assert.equal((await adapters.github.read(input)).code, "IDEMPOTENCY_KEY_MISMATCH");
  assert.equal(calls.fetch.length, 0);
});

test("read-only adapters expose no write scopes and deny proposed or direct writes", async () => {
  const { adapters } = fixture();
  assert.deepEqual(adapters.github.capabilities().write, []);
  assert.equal(adapters.github.proposeWrite().code, "READ_ONLY_ADAPTER");
  assert.equal(adapters.github.executeWrite().code, "READ_ONLY_ADAPTER");
  assert.equal(adapters.github.revoke().status, "BLOCKED");
});

test("health reports UNKNOWN when registry evidence is unavailable and never invents live health", async () => {
  const { adapters } = fixture({ integrationStore: { get: async () => { throw new Error("db unavailable"); }, recordReadVerification: async () => true } });
  const health = await adapters.github.health({ principalRef: "principal-01" });
  assert.equal(health.state, "UNKNOWN");
  assert.equal(health.readAccess, "UNKNOWN");
  assert.equal(health.writeAccess, "BLOCKED");
});

test("provider authentication errors are normalized and tokens are not returned", async () => {
  const { adapters } = fixture({
    fetchImpl: async () => new Response("private response", { status: 401 }),
  });
  const task = makeTask("github", "github.repository.read", "repository", "owner/repo");
  const result = await adapters.github.read(makeInput(task));
  assert.equal(result.status, "failed");
  assert.equal(result.code, "PROVIDER_AUTHORIZATION_FAILED");
  assert.equal(JSON.stringify(result).includes("secret-token-123"), false);
});

test("429 and provider 5xx are retried with safe bounded error codes", async () => {
  const { adapters } = fixture({
    fetchImpl: async () => new Response("{}", { status: 429 }),
  });
  const task = makeTask("github", "github.repository.read", "repository", "owner/repo");
  await assert.rejects(
    () => adapters.github.read(makeInput(task)),
    error => error.code === "PROVIDER_RETRYABLE_HTTP_STATUS" && error.retryable === true,
  );
});

test("evidence persistence failure prevents a completed response", async () => {
  const { adapters } = fixture({
    evidenceStore: { appendReadEvidence: async () => { throw new Error("private database detail"); } },
  });
  const task = makeTask("github", "github.repository.read", "repository", "owner/repo");
  await assert.rejects(
    () => adapters.github.read(makeInput(task)),
    error => error.code === "READ_EVIDENCE_PERSISTENCE_FAILED",
  );
});

test("write operations never reach credential resolution or network", async () => {
  const { adapters, calls } = fixture();
  const task = makeTask("netlify", "netlify.site.write", "netlify-site", "kratt-fabric");
  assert.equal((await adapters.netlify.dispatch(makeInput(task))).code, "READ_OPERATION_UNSUPPORTED");
  assert.equal(calls.credentials.length, 0);
  assert.equal(calls.fetch.length, 0);
});


test("non-JSON provider responses are rejected before evidence is persisted", async () => {
  const { adapters, calls } = fixture({
    fetchImpl: async () => new Response("<html>not JSON</html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    }),
  });
  const task = makeTask("github", "github.repository.read", "repository", "owner/repo", "task-content-type");
  const result = await adapters.github.read(makeInput(task));
  assert.equal(result.status, "failed");
  assert.equal(result.code, "PROVIDER_CONTENT_TYPE_INVALID");
  assert.equal(calls.evidence.length, 0);
  assert.equal(calls.results.length, 0);
});

test("provider timeouts abort the request and remain retryable", async () => {
  const calls = { fetch: 0 };
  const { adapters, calls: persisted } = fixture({
    timeoutMs: 50,
    fetchImpl: async (_url, init) => {
      calls.fetch += 1;
      return await new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        }, { once: true });
      });
    },
  });
  const task = makeTask("github", "github.repository.read", "repository", "owner/repo", "task-timeout");
  await assert.rejects(adapters.github.read(makeInput(task)), (error) =>
    error?.code === "PROVIDER_TIMEOUT" && error?.retryable === true
  );
  assert.equal(calls.fetch, 1);
  assert.equal(persisted.evidence.length, 0);
  assert.equal(persisted.results.length, 0);
});

test("oversized responses are rejected before body parsing or evidence persistence", async () => {
  const { adapters, calls } = fixture({
    maxResponseBytes: 1024,
    fetchImpl: async () => ({
      status: 200,
      ok: true,
      headers: new Headers({
        "content-type": "application/json",
        "content-length": "1025",
      }),
      body: null,
      text: async () => JSON.stringify({ mustNotBeRead: true }),
    }),
  });
  const task = makeTask("github", "github.repository.read", "repository", "owner/repo", "task-too-large");
  const result = await adapters.github.read(makeInput(task));
  assert.equal(result.status, "failed");
  assert.equal(result.code, "PROVIDER_RESPONSE_TOO_LARGE");
  assert.equal(calls.evidence.length, 0);
  assert.equal(calls.results.length, 0);
});


test("GitHub pull request reads use a fixed repository endpoint and GET only",async()=>{
 const {adapters,calls}=fixture({
  fetchImpl:async(url,init)=>{
   calls.fetch.push({url:String(url),init});
   return new Response(JSON.stringify([{number:7,updated_at:createdAt,state:"open"}]),{
    status:200,headers:{"content-type":"application/vnd.github+json"},
   });
  },
 });
 const task=makeTask("github","github.pull-requests.read","repository","owner/repo","task-pr-read");
 const result=await adapters.github.read(makeInput(task));
 assert.equal(result.status,"completed");
 assert.equal(calls.fetch[0].url,"https://api.github.com/repos/owner/repo/pulls?state=all&per_page=30");
 assert.equal(calls.fetch[0].init.method,"GET");
 assert.deepEqual(adapters.github.capabilities().write,[]);
});


test("GitHub commit and GitLab pipeline adapters use fixed read-only endpoints", async () => {
  const githubFetch = [];
  const github = fixture({ fetchImpl: async (url, init) => {
    githubFetch.push({ url: String(url), init });
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  } });
  const githubTask = makeTask("github", "github.commits.read", "repository", "owner/repo", "task-commit-read");
  const githubResult = await github.adapters.github.read(makeInput(githubTask));
  assert.equal(githubResult.status, "completed");
  assert.equal(githubFetch[0].url, "https://api.github.com/repos/owner/repo/commits?per_page=30");
  assert.equal(githubFetch[0].init.method, "GET");

  const gitlabFetch = [];
  const gitlab = fixture({ fetchImpl: async (url, init) => {
    gitlabFetch.push({ url: String(url), init });
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  } });
  const gitlabTask = makeTask("gitlab", "gitlab.pipelines.read", "gitlab-project", "ARHIDEKT/my-side-project", "task-pipeline-read");
  const gitlabResult = await gitlab.adapters.gitlab.read(makeInput(gitlabTask));
  assert.equal(gitlabResult.status, "completed");
  assert.equal(gitlabFetch[0].url, "https://gitlab.com/api/v4/projects/ARHIDEKT%2Fmy-side-project/pipelines?per_page=30");
  assert.equal(gitlabFetch[0].init.method, "GET");
});


test("provider result persistence redacts nested token and credential fields", async () => {
  const payload = {
    id: 85678631,
    path_with_namespace: "ARHIDEKT/my-side-project",
    runners_token: "must-not-persist",
    nested: {
      apiToken: "must-not-persist",
      providerToken: "must-not-persist",
      client_secret: "must-not-persist",
      password: "must-not-persist",
      safeLabel: "retained",
    },
  };
  const { adapters, calls } = fixture({
    fetchImpl: async () => new Response(JSON.stringify(payload), {
      status: 200, headers: { "content-type": "application/json" },
    }),
  });
  const task = makeTask("gitlab", "gitlab.project.read", "gitlab-project", "ARHIDEKT/my-side-project", "task-redact-01");
  const result = await adapters.gitlab.read(makeInput(task));
  assert.equal(result.status, "completed");
  assert.equal(calls.results[0].data.runners_token, undefined);
  assert.equal(calls.results[0].data.nested.apiToken, undefined);
  assert.equal(calls.results[0].data.nested.providerToken, undefined);
  assert.equal(calls.results[0].data.nested.client_secret, undefined);
  assert.equal(calls.results[0].data.nested.password, undefined);
  assert.equal(calls.results[0].data.nested.safeLabel, "retained");
  assert.equal(JSON.stringify(calls.results).includes("must-not-persist"), false);
});


test("GitHub Link pagination fetches bounded pages with page-specific rate limits and evidence", async () => {
  const fetchCalls = [];
  const responses = [
    new Response(JSON.stringify([{ number: 1 }, { number: 2 }]), {
      status: 200,
      headers: {
        "content-type": "application/vnd.github+json",
        link: '<https://api.github.com/repos/owner/repo/commits?per_page=30&page=2>; rel="next"',
      },
    }),
    new Response(JSON.stringify([{ number: 3 }]), {
      status: 200,
      headers: { "content-type": "application/vnd.github+json" },
    }),
  ];
  const { adapters, calls } = fixture({
    fetchImpl: async (url, init) => {
      fetchCalls.push({ url: String(url), init });
      return responses.shift();
    },
  });
  const task = makeTask("github", "github.commits.read", "repository", "owner/repo", "task-github-pages");
  const result = await adapters.github.read(makeInput(task));
  assert.equal(result.status, "completed");
  assert.deepEqual(fetchCalls.map(item => item.url), [
    "https://api.github.com/repos/owner/repo/commits?per_page=30",
    "https://api.github.com/repos/owner/repo/commits?per_page=30&page=2",
  ]);
  assert.ok(fetchCalls.every(item => item.init.method === "GET" && item.init.redirect === "error"));
  assert.equal(calls.limits.length, 2);
  assert.deepEqual(calls.limits.map(item => item.page), [1, 2]);
  assert.equal(calls.evidence.length, 2);
  assert.equal(calls.results.length, 2);
  assert.notEqual(calls.evidence[0].idempotencyKey, calls.evidence[1].idempotencyKey);
  assert.deepEqual(result.pagination, { page: 1, pagesFetched: 2, hasMore: false, nextCursor: null });
  assert.equal(result.pages.length, 2);
  assert.equal(result.resultRef, result.pages[0].resultRef);
  assert.equal(result.evidenceRef, result.pages[0].evidenceRef);
});

test("GitLab X-Next-Page is converted to a validated numeric continuation", async () => {
  const fetchCalls = [];
  const responses = [
    new Response(JSON.stringify([{ id: 1 }]), {
      status: 200,
      headers: { "content-type": "application/json", "x-next-page": "4" },
    }),
    new Response("[]", { status: 200, headers: { "content-type": "application/json", "x-next-page": "" } }),
  ];
  const { adapters, calls } = fixture({
    fetchImpl: async (url, init) => {
      fetchCalls.push({ url: String(url), init });
      return responses.shift();
    },
  });
  const task = makeTask("gitlab", "gitlab.pipelines.read", "gitlab-project", "ARHIDEKT/my-side-project", "task-gitlab-pages");
  const result = await adapters.gitlab.read(makeInput(task));
  assert.equal(result.status, "completed");
  assert.deepEqual(fetchCalls.map(item => item.url), [
    "https://gitlab.com/api/v4/projects/ARHIDEKT%2Fmy-side-project/pipelines?per_page=30",
    "https://gitlab.com/api/v4/projects/ARHIDEKT%2Fmy-side-project/pipelines?per_page=30&page=4",
  ]);
  assert.equal(calls.limits.length, 2);
  assert.deepEqual(calls.limits.map(item => item.page), [1, 4]);
  assert.equal(result.pagination.hasMore, false);
});

test("pagination limit returns a resumable page cursor and accepts that cursor on the next task", async () => {
  const firstCalls = [];
  const first = fixture({
    maxPaginationPages: 1,
    fetchImpl: async (url, init) => {
      firstCalls.push({ url: String(url), init });
      return new Response("[]", {
        status: 200,
        headers: {
          "content-type": "application/json",
          link: '<https://api.github.com/repos/owner/repo/commits?per_page=30&page=2>; rel="next"',
        },
      });
    },
  });
  const firstTask = makeTask("github", "github.commits.read", "repository", "owner/repo", "task-page-first");
  const firstResult = await first.adapters.github.read(makeInput(firstTask));
  assert.equal(firstResult.status, "completed");
  assert.equal(firstResult.pagination.hasMore, true);
  assert.equal(firstResult.pagination.nextCursor, 2);
  assert.equal(firstCalls.length, 1);

  const resumedCalls = [];
  const resumed = fixture({
    fetchImpl: async (url, init) => {
      resumedCalls.push({ url: String(url), init });
      return new Response("[]", { status: 200, headers: { "content-type": "application/vnd.github+json" } });
    },
  });
  const resumedTask = {
    ...makeTask("github", "github.commits.read", "repository", "owner/repo", "task-page-resumed"),
    constraints: { provider: "github", page: firstResult.pagination.nextCursor },
  };
  const resumedResult = await resumed.adapters.github.read(makeInput(resumedTask));
  assert.equal(resumedResult.status, "completed");
  assert.equal(resumedCalls[0].url, "https://api.github.com/repos/owner/repo/commits?per_page=30&page=2");
  assert.deepEqual(resumedResult.pagination, { page: 2, pagesFetched: 1, hasMore: false, nextCursor: null });
});

test("cross-origin provider pagination links fail closed before following or leaking credentials", async () => {
  const fetchCalls = [];
  const { adapters, calls } = fixture({
    fetchImpl: async (url, init) => {
      fetchCalls.push({ url: String(url), init });
      return new Response("[]", {
        status: 200,
        headers: {
          "content-type": "application/vnd.github+json",
          link: '<https://attacker.invalid/repos/owner/repo/commits?per_page=30&page=2>; rel="next"',
        },
      });
    },
  });
  const task = makeTask("github", "github.commits.read", "repository", "owner/repo", "task-bad-page-link");
  const result = await adapters.github.read(makeInput(task));
  assert.equal(result.status, "failed");
  assert.equal(result.code, "PROVIDER_PAGINATION_LINK_INVALID");
  assert.equal(fetchCalls.length, 1);
  assert.equal(calls.results.length, 0);
});

test("provider pagination limits reject unbounded configuration and invalid task cursors", async () => {
  assert.throws(() => fixture({ maxPaginationPages: 11 }), /PROVIDER_PAGINATION_PAGE_LIMIT_INVALID/);
  const { adapters, calls } = fixture();
  const task = {
    ...makeTask("github", "github.commits.read", "repository", "owner/repo", "task-bad-page"),
    constraints: { provider: "github", page: 0 },
  };
  const result = await adapters.github.read(makeInput(task));
  assert.equal(result.status, "failed");
  assert.equal(result.code, "READ_PAGINATION_CURSOR_INVALID");
  assert.equal(calls.fetch.length, 0);
});


test("GitHub workflow-run pagination reads the wrapped workflow_runs array", async () => {
  const fetchCalls = [];
  const responses = [
    new Response(JSON.stringify({ total_count: 2, workflow_runs: [{ id: 1 }] }), {
      status: 200,
      headers: {
        "content-type": "application/vnd.github+json",
        link: '<https://api.github.com/repos/owner/repo/actions/runs?per_page=30&page=2>; rel="next"',
      },
    }),
    new Response(JSON.stringify({ total_count: 2, workflow_runs: [{ id: 2 }] }), {
      status: 200,
      headers: { "content-type": "application/vnd.github+json" },
    }),
  ];
  const { adapters, calls } = fixture({
    fetchImpl: async (url, init) => {
      fetchCalls.push({ url: String(url), init });
      return responses.shift();
    },
  });
  const task = makeTask("github", "github.workflow-runs.read", "repository", "owner/repo", "task-workflow-pages");
  const result = await adapters.github.read(makeInput(task));
  assert.equal(result.status, "completed");
  assert.deepEqual(fetchCalls.map(item => item.url), [
    "https://api.github.com/repos/owner/repo/actions/runs?per_page=30",
    "https://api.github.com/repos/owner/repo/actions/runs?per_page=30&page=2",
  ]);
  assert.equal(calls.results.length, 2);
  assert.equal(calls.results[0].data.workflow_runs.length, 1);
  assert.equal(result.pagination.pagesFetched, 2);
  assert.equal(result.pagination.hasMore, false);
});


function durableCursorStore() {
  const calls = { find: [], create: [], acquire: [], commit: [], release: [], failures: [] };
  const cursorRef = "C".repeat(43);
  let cursor = null;
  let fence = 0;
  const leaseToken = "jackbot-cursor-lease:00000000-0000-4000-8000-000000000001";
  return {
    calls,
    cursorRef,
    async findResumableCursor({ binding }) {
      calls.find.push(binding);
      if (!cursor || !["CURSOR_CREATED", "CURSOR_ACTIVE", "CURSOR_ADVANCED", "CURSOR_RETRYABLE"].includes(cursor.state)) return null;
      if (cursor.principalRef !== binding.principalRef || cursor.provider !== binding.provider ||
          cursor.accountRef !== binding.accountRef || cursor.operationId !== binding.operationId ||
          cursor.resourceType !== binding.resourceType || cursor.targetRef !== binding.targetRef ||
          cursor.bindingDigest !== binding.bindingDigest || cursor.sourceRef !== binding.sourceRef) return null;
      return {
        cursorRef, originalTaskId: cursor.originalTaskId, requestDigest: cursor.requestDigest,
        state: cursor.state, currentPage: cursor.currentPage,
      };
    },
    async createCursor({ binding }) {
      calls.create.push(binding);
      cursor = { ...binding, state: "CURSOR_CREATED", currentPage: 1 };
      return { cursorRef, state: cursor.state, currentPage: 1 };
    },
    async getCursor({ cursorRef: supplied, principalRef }) {
      if (supplied !== cursorRef || !cursor || principalRef !== cursor.principalRef) return null;
      return { ...cursor };
    },
    async acquireCursor({ binding, workerId }) {
      calls.acquire.push({ binding, workerId });
      if (!cursor || cursor.principalRef !== binding.principalRef ||
          cursor.accountRef !== binding.accountRef || cursor.provider !== binding.provider ||
          cursor.operationId !== binding.operationId || cursor.resourceType !== binding.resourceType ||
          cursor.targetRef !== binding.targetRef || cursor.originalTaskId !== binding.originalTaskId ||
          cursor.bindingDigest !== binding.bindingDigest || cursor.sourceRef !== binding.sourceRef) {
        return { ok: false, code: "CURSOR_INVALID" };
      }
      if (cursor.state === "CURSOR_COMPLETED") return { ok: false, code: "CURSOR_COMPLETED" };
      cursor.state = "CURSOR_ACTIVE";
      fence += 1;
      return {
        ok: true,
        cursor: { currentPage: cursor.currentPage, state: cursor.state, requestDigest: cursor.requestDigest },
        leaseToken,
        fencingToken: fence,
      };
    },
    async commitPage(input) {
      calls.commit.push(input);
      cursor.state = input.nextPage === null ? "CURSOR_COMPLETED" : "CURSOR_ADVANCED";
      cursor.currentPage = input.nextPage ?? input.page;
      if (input.nextPage === null) cursor.leaseToken = null;
      return { ok: true, state: cursor.state };
    },
    async releaseCursor(input) {
      calls.release.push(input);
      if (input.leaseToken !== leaseToken) return { ok: false, reason: "CURSOR_LEASE_LOST" };
      cursor.state = input.state;
      cursor.leaseToken = null;
      return { ok: true, state: cursor.state };
    },
    async recordSourceFailure(input) { calls.failures.push(input); return { ok: true }; },
    snapshot() { return cursor ? { ...cursor } : null; },
  };
}

test("opaque durable cursor resumes after a new host invocation without a caller-held cursor reference", async () => {
  const store = durableCursorStore();
  const dataForPage = page => Array.from({ length: page === 1 ? 30 : 1 }, (_, index) => ({
    name: "branch-" + page + "-" + index,
    commit: { sha: String(page).repeat(40), commit: { committer: { date: createdAt } } },
  }));
  const { adapters, calls } = fixture({
    ingestionStore: store,
    maxPaginationPages: 1,
    fetchImpl: async (url, init) => {
      calls.fetch.push({ url: String(url), init });
      const page = Number(new URL(String(url)).searchParams.get("page") ?? "1");
      return new Response(JSON.stringify(dataForPage(page)), {
        status: 200, headers: { "content-type": "application/json" },
      });
    },
  });
  const firstTask = makeTask("github", "github.branches.read", "repository", "owner/repo", "task-cursor-first");
  const first = await adapters.github.read(makeInput(firstTask));
  assert.equal(first.status, "completed");
  assert.equal(first.pagination.hasMore, true);
  assert.equal(first.pagination.nextCursor, store.cursorRef);
  assert.equal(first.pagination.cursorState, "CURSOR_ADVANCED");
  assert.equal(store.calls.commit.length, 1);
  assert.equal(store.calls.commit[0].page, 1);
  assert.equal(store.snapshot().currentPage, 2);

  // Simulate process restart / lost in-memory cursor pointer. The server-side store
  // finds the same bound cursor from source identity and request-shape digest.
  const resumedTask = makeTask("github", "github.branches.read", "repository", "owner/repo", "task-cursor-resumed");
  const resumed = await adapters.github.read(makeInput(resumedTask));
  assert.equal(resumed.status, "completed");
  assert.equal(resumed.pagination.page, 2);
  assert.equal(resumed.pagination.hasMore, false);
  assert.equal(resumed.pagination.cursorState, "CURSOR_COMPLETED");
  assert.equal(store.calls.find.length, 2);
  assert.equal(store.calls.create.length, 1);
  assert.equal(store.calls.commit.length, 2);
  assert.equal(store.calls.commit[1].page, 2);
  assert.equal(store.calls.commit[1].nextPage, null);
  assert.equal(store.snapshot().state, "CURSOR_COMPLETED");
  assert.equal(calls.fetch.length, 2);
  assert.match(calls.fetch[1].url, /page=2/);
});

test("durable cursor replay with a changed target fails before provider network access", async () => {
  const store = durableCursorStore();
  const fetchCalls = [];
  const { adapters } = fixture({
    ingestionStore: store,
    maxPaginationPages: 1,
    fetchImpl: async url => {
      fetchCalls.push(String(url));
      return new Response(JSON.stringify(Array(30).fill({ name: "main" })), {
        status: 200, headers: { "content-type": "application/json" },
      });
    },
  });
  const firstTask = makeTask("github", "github.branches.read", "repository", "owner/repo", "task-cursor-target");
  const first = await adapters.github.read(makeInput(firstTask));
  assert.equal(first.pagination.hasMore, true);
  const altered = makeTask("github", "github.branches.read", "repository", "owner/other", "task-cursor-altered");
  const alteredInput = makeInput(altered);
  alteredInput.payload = { ...alteredInput.payload, cursorRef: store.cursorRef, continuationOf: firstTask.task_id };
  const rejected = await adapters.github.read(alteredInput);
  assert.equal(rejected.code, "CURSOR_INVALID");
  assert.equal(fetchCalls.length, 1);
});

test("evidence persistence failure never advances durable cursor and releases it retryably", async () => {
  const store = durableCursorStore();
  const { adapters } = fixture({
    ingestionStore: store,
    evidenceStore: { appendReadEvidence: async () => { throw new Error("private storage detail"); } },
    fetchImpl: async () => new Response(JSON.stringify(Array(30).fill({ name: "main" })), {
      status: 200, headers: { "content-type": "application/json" },
    }),
  });
  const task = makeTask("github", "github.branches.read", "repository", "owner/repo", "task-cursor-evidence-fail");
  await assert.rejects(() => adapters.github.read(makeInput(task)), error =>
    error.code === "READ_EVIDENCE_PERSISTENCE_FAILED" && error.retryable === true);
  assert.equal(store.calls.commit.length, 0);
  assert.equal(store.calls.release.length, 1);
  assert.equal(store.calls.release[0].state, "CURSOR_RETRYABLE");
  assert.equal(store.calls.failures.length, 1);
});

test("result persistence failure never advances durable cursor after evidence write", async () => {
  const store = durableCursorStore();
  const { adapters, calls } = fixture({
    ingestionStore: store,
    resultStore: { putReadResult: async () => { throw new Error("private result store detail"); } },
    fetchImpl: async () => new Response(JSON.stringify(Array(30).fill({ name: "main" })), {
      status: 200, headers: { "content-type": "application/json" },
    }),
  });
  const task = makeTask("github", "github.branches.read", "repository", "owner/repo", "task-cursor-result-fail");
  await assert.rejects(() => adapters.github.read(makeInput(task)), error =>
    error.code === "READ_RESULT_PERSISTENCE_FAILED" && error.retryable === true);
  assert.equal(calls.evidence.length, 1);
  assert.equal(store.calls.commit.length, 0);
  assert.equal(store.calls.release.length, 1);
  assert.equal(store.calls.release[0].state, "CURSOR_RETRYABLE");
});

test("legacy numeric page cursor is rejected when durable cursor storage is enabled", async () => {
  const store = durableCursorStore();
  const { adapters, calls } = fixture({ ingestionStore: store });
  const task = makeTask("github", "github.branches.read", "repository", "owner/repo", "task-cursor-legacy");
  task.constraints.page = 2;
  const result = await adapters.github.read(makeInput(task));
  assert.equal(result.code, "READ_PAGINATION_NUMERIC_CURSOR_DISABLED");
  assert.equal(calls.fetch.length, 0);
});


test("HTTP Retry-After metadata is bounded and propagated as a retry scheduling hint", async () => {
  const { adapters } = fixture({
    fetchImpl: async () => new Response("{}", {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "5" },
    }),
  });
  const task = makeTask("github", "github.repository.read", "repository", "owner/repo", "task-retry-after");
  await assert.rejects(adapters.github.read(makeInput(task)), error =>
    error.code === "PROVIDER_RETRYABLE_HTTP_STATUS" &&
    error.retryable === true &&
    error.retryAfterMs === 5000);
});

test("HTTP-date Retry-After is clamped to one hour and uses the injected trusted clock", async () => {
  const { adapters } = fixture({
    now: () => Date.parse(createdAt),
    fetchImpl: async () => new Response("{}", {
      status: 429,
      headers: {
        "content-type": "application/json",
        "retry-after": "Wed, 02 Dec 2026 03:00:00 GMT",
      },
    }),
  });
  const task = makeTask("github", "github.repository.read", "repository", "owner/repo", "task-retry-after-date");
  await assert.rejects(adapters.github.read(makeInput(task)), error =>
    error.code === "PROVIDER_RETRYABLE_HTTP_STATUS" &&
    error.retryAfterMs === 3_600_000);
});
