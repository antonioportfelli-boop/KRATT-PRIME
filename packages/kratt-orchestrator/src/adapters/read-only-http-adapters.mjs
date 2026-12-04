import { createHash } from "node:crypto";
import { validateTaskEnvelope } from "../../../kratt-core/src/contracts.mjs";
import { canonicalTaskDigest } from "../../../kratt-core/src/policy.mjs";

const ADAPTER_VERSION = "1.0.0";
const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/;
const SAFE_CODE = /^[A-Z0-9_:-]{1,96}$/;
const IDEMPOTENCY = /^kratt:[A-Za-z0-9][A-Za-z0-9._:-]{0,191}:[a-f0-9]{64}$/;
const VALID_STATES = new Set([
  "DISCOVERED", "AUTHENTICATED", "CONNECTED_UNVERIFIED", "VERIFIED_READ_ONLY",
  "WRITE_PENDING_APPROVAL", "WRITE_ENABLED", "DISABLED", "BLOCKED", "ERROR", "UNKNOWN",
]);

class ProviderAdapterError extends Error {
  constructor(code, { retryable = false, retryAfterMs = null } = {}) {
    super(code);
    this.name = "ProviderAdapterError";
    this.code = code;
    this.retryable = retryable;
    this.retryAfterMs = Number.isSafeInteger(retryAfterMs) && retryAfterMs >= 0
      ? Math.min(retryAfterMs, 3_600_000)
      : null;
  }
}

function failure(code) {
  return Object.freeze({ status: "failed", code: SAFE_CODE.test(code) ? code : "PROVIDER_REQUEST_FAILED" });
}

function validRef(value) {
  return typeof value === "string" && SAFE_REF.test(value);
}

export function createJackbotSourceReference({ provider, accountRef, operationId, resourceType, targetRef } = {}) {
  if (typeof provider !== "string" || !/^[a-z][a-z0-9_-]{1,31}$/.test(provider) ||
      !validRef(accountRef) ||
      typeof operationId !== "string" || !/^[a-z][a-z0-9._-]{1,95}$/.test(operationId) ||
      typeof resourceType !== "string" || !/^[a-z][a-z0-9_-]{1,63}$/.test(resourceType) ||
      typeof targetRef !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,254}$/.test(targetRef)) {
    throw new TypeError("JACKBOT_SOURCE_BINDING_INVALID");
  }
  const identity = JSON.stringify([provider, accountRef, operationId, resourceType, targetRef]);
  return "source:" + createHash("sha256").update(identity, "utf8").digest("hex");
}

function cursorBindingDigest(task) {
  const normalized = {
    ...task,
    task_id: "jackbot-cursor-bound-request",
    created_at: "2000-01-01T00:00:00.000Z",
    status: "PENDING",
    constraints: { ...task.constraints },
  };
  delete normalized.constraints.page;
  return canonicalTaskDigest(normalized);
}

function retryAfterMs(response, now) {
  const raw = response.headers?.get?.("retry-after");
  if (typeof raw !== "string" || raw.trim() === "" || raw.length > 128) return null;
  const value = raw.trim();
  let delay;
  if (/^[0-9]+(?:\\.[0-9]{1,3})?$/.test(value)) {
    delay = Number(value) * 1000;
  } else {
    const target = Date.parse(value);
    const current = now();
    const currentMs = current instanceof Date ? current.getTime() : current;
    if (!Number.isFinite(target) || !Number.isFinite(currentMs)) return null;
    delay = target - currentMs;
  }
  if (!Number.isFinite(delay) || delay < 0) return null;
  return Math.min(Math.ceil(delay), 3_600_000);
}

function parseGitHubRepository(value) {
  if (typeof value !== "string" || value.length > 201) return null;
  const parts = value.split("/");
  if (parts.length !== 2 || parts.some(part =>
    !/^[A-Za-z0-9_.-]{1,100}$/.test(part) || part === "." || part === ".."
  )) return null;
  return parts.map(encodeURIComponent);
}

function parseGitLabProject(value) {
  if (typeof value !== "string" || value.length > 255 ||
      !/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(value) ||
      value.split("/").some(part => part === "." || part === "..")) return null;
  return encodeURIComponent(value);
}

function parseNetlifySite(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)) return null;
  return encodeURIComponent(value);
}

const PROVIDER_DEFINITIONS = Object.freeze({
  github: Object.freeze({
    displayName: "GitHub",
    baseUrl: "https://api.github.com",
    headers(token) {
      return {
        authorization: "Bearer " + token,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
      };
    },
    operations: Object.freeze({
      "github.identity.read": Object.freeze({
        targetType: "provider-account", targetId: "self", requiredScopes: ["account.read"],
        path: () => "/user", verificationProbe: true,
      }),
      "github.repository.read": Object.freeze({
        targetType: "repository", requiredScopes: ["repo.metadata.read"],
        path: target => {
          const parts = parseGitHubRepository(target);
          return parts ? "/repos/" + parts[0] + "/" + parts[1] : null;
        },
      }),
      "github.branches.read": Object.freeze({
        targetType: "repository", requiredScopes: ["repo.branches.read"],
        path: target => {
          const parts = parseGitHubRepository(target);
          return parts ? "/repos/" + parts[0] + "/" + parts[1] + "/branches?per_page=30" : null;
        },
        pagination: true,
      }),
      "github.commits.read": Object.freeze({
        targetType: "repository", requiredScopes: ["repo.commits.read"],
        path: target => {
          const parts = parseGitHubRepository(target);
          return parts ? "/repos/" + parts[0] + "/" + parts[1] + "/commits?per_page=30" : null;
        },
        pagination: true,
      }),
      "github.workflow-runs.read": Object.freeze({
        targetType: "repository", requiredScopes: ["repo.actions.read"],
        path: target => {
          const parts = parseGitHubRepository(target);
          return parts ? "/repos/" + parts[0] + "/" + parts[1] + "/actions/runs?per_page=30" : null;
        },
        pagination: true,
      }),
      "github.pull-requests.read": Object.freeze({
        targetType: "repository", requiredScopes: ["repo.pull_requests.read"],
        path: target => {
          const parts = parseGitHubRepository(target);
          return parts ? "/repos/" + parts[0] + "/" + parts[1] + "/pulls?state=all&per_page=30" : null;
        },
        pagination: true,
      }),
    }),
  }),
  gitlab: Object.freeze({
    displayName: "GitLab",
    baseUrl: "https://gitlab.com/api/v4",
    headers(token) {
      return { "private-token": token, accept: "application/json" };
    },
    operations: Object.freeze({
      "gitlab.identity.read": Object.freeze({
        targetType: "provider-account", targetId: "self", requiredScopes: ["account.read"],
        path: () => "/user", verificationProbe: true,
      }),
      "gitlab.project.read": Object.freeze({
        targetType: "gitlab-project", requiredScopes: ["project.read"],
        path: target => {
          const project = parseGitLabProject(target);
          return project ? "/projects/" + project : null;
        },
      }),
      "gitlab.branches.read": Object.freeze({
        targetType: "gitlab-project", requiredScopes: ["project.repository.read"],
        path: target => {
          const project = parseGitLabProject(target);
          return project ? "/projects/" + project + "/repository/branches?per_page=30" : null;
        },
        pagination: true,
      }),
      "gitlab.merge-requests.read": Object.freeze({
        targetType: "gitlab-project", requiredScopes: ["project.merge_requests.read"],
        path: target => {
          const project = parseGitLabProject(target);
          return project ? "/projects/" + project + "/merge_requests?state=opened&per_page=30" : null;
        },
        pagination: true,
      }),
      "gitlab.pipelines.read": Object.freeze({
        targetType: "gitlab-project", requiredScopes: ["project.pipelines.read"],
        path: target => {
          const project = parseGitLabProject(target);
          return project ? "/projects/" + project + "/pipelines?per_page=30" : null;
        },
        pagination: true,
      }),
    }),
  }),
  netlify: Object.freeze({
    displayName: "Netlify",
    baseUrl: "https://api.netlify.com/api/v1",
    headers(token) {
      return { authorization: "Bearer " + token, accept: "application/json" };
    },
    operations: Object.freeze({
      "netlify.identity.read": Object.freeze({
        targetType: "provider-account", targetId: "self", requiredScopes: ["account.read"],
        path: () => "/user", verificationProbe: true,
      }),
      "netlify.site.read": Object.freeze({
        targetType: "netlify-site", requiredScopes: ["site.read"],
        path: target => {
          const site = parseNetlifySite(target);
          return site ? "/sites/" + site : null;
        },
      }),
      "netlify.deploys.read": Object.freeze({
        targetType: "netlify-site", requiredScopes: ["site.deploys.read"],
        path: target => {
          const site = parseNetlifySite(target);
          return site ? "/sites/" + site + "/deploys?per_page=30" : null;
        },
        pagination: true,
      }),
    }),
  }),
});

function validateDependencies(input) {
  const required = [
    ["verifyOutboxIntent", "function"],
    ["authorizeRead", "function"],
    ["credentialResolver", "object"],
    ["rateLimiter", "object"],
    ["evidenceStore", "object"],
    ["resultStore", "object"],
    ["integrationStore", "object"],
    ["now", "function"],
  ];
  for (const [key, kind] of required) {
    if (!input || typeof input[key] !== kind || input[key] === null) {
      throw new TypeError("READ_ONLY_PROVIDER_DEPENDENCY_REQUIRED:" + key);
    }
  }
  if (typeof input.credentialResolver.resolveAccount !== "function" ||
      typeof input.credentialResolver.resolveAccessToken !== "function") {
    throw new TypeError("CREDENTIAL_RESOLVER_CONTRACT_INVALID");
  }
  if (typeof input.rateLimiter.consume !== "function") throw new TypeError("RATE_LIMITER_CONTRACT_INVALID");
  if (typeof input.evidenceStore.appendReadEvidence !== "function") throw new TypeError("EVIDENCE_STORE_CONTRACT_INVALID");
  if (typeof input.resultStore.putReadResult !== "function") throw new TypeError("RESULT_STORE_CONTRACT_INVALID");
  if (typeof input.integrationStore.get !== "function" ||
      typeof input.integrationStore.recordReadVerification !== "function") {
    throw new TypeError("INTEGRATION_STORE_CONTRACT_INVALID");
  }
  if (input.ingestionStore !== undefined && input.ingestionStore !== null) {
    for (const method of ["createCursor", "findResumableCursor", "acquireCursor", "commitPage", "releaseCursor", "getCursor", "recordSourceFailure"]) {
      if (typeof input.ingestionStore[method] !== "function") {
        throw new TypeError("JACKBOT_INGESTION_STORE_CONTRACT_INVALID:" + method);
      }
    }
  }
}

async function readBoundedBody(response, maxBytes) {
  const declared = response.headers?.get?.("content-length");
  if (declared && Number.isFinite(Number(declared)) && Number(declared) > maxBytes) {
    throw new ProviderAdapterError("PROVIDER_RESPONSE_TOO_LARGE");
  }
  if (!response.body || typeof response.body.getReader !== "function") {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) throw new ProviderAdapterError("PROVIDER_RESPONSE_TOO_LARGE");
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      const chunk = Buffer.from(item.value);
      total += chunk.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ProviderAdapterError("PROVIDER_RESPONSE_TOO_LARGE");
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock?.();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

function redactProviderData(value, depth = 0) {
  if (depth > 16) return null;
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.slice(0, 1000).map(item => redactProviderData(item, depth + 1));
  const output = {};
  for (const [key, child] of Object.entries(value).slice(0, 1000)) {
    if (/(secret|token|password|private.?key|authorization|credential|cookie)/i.test(key)) continue;
    output[key] = redactProviderData(child, depth + 1);
  }
  return output;
}

function validExecution(execution, provider, idempotencyKey) {
  return execution && typeof execution === "object" &&
    validRef(execution.outboxId) &&
    typeof execution.leaseToken === "string" && execution.leaseToken.length >= 8 && execution.leaseToken.length <= 256 &&
    validRef(execution.workerId) &&
    execution.provider === provider &&
    execution.idempotencyKey === idempotencyKey;
}

function safeObservedAt(now) {
  const value = now();
  const milliseconds = value instanceof Date ? value.getTime() : value;
  if (!Number.isFinite(milliseconds)) throw new ProviderAdapterError("TRUSTED_CLOCK_UNAVAILABLE");
  return new Date(milliseconds).toISOString();
}

function buildProviderPageUrl(baseUrl, path, page) {
  const [pathname, query = ""] = path.split("?", 2);
  const url = new URL(baseUrl);
  url.pathname = url.pathname.replace(/\/+$/, "") + pathname;
  url.search = query ? "?" + query : "";
  if (page > 1) url.searchParams.set("page", String(page));
  return url;
}

function validateNextProviderPage(href, currentUrl, baseUrl, currentPage) {
  let nextUrl;
  try {
    nextUrl = new URL(href, currentUrl);
  } catch {
    throw new ProviderAdapterError("PROVIDER_PAGINATION_LINK_INVALID");
  }
  const base = new URL(baseUrl);
  if (nextUrl.origin !== base.origin || nextUrl.pathname !== currentUrl.pathname ||
      nextUrl.username || nextUrl.password || nextUrl.hash) {
    throw new ProviderAdapterError("PROVIDER_PAGINATION_LINK_INVALID");
  }
  const allowedQueryKeys = new Set(["page", "per_page", "state"]);
  for (const key of nextUrl.searchParams.keys()) {
    if (!allowedQueryKeys.has(key)) throw new ProviderAdapterError("PROVIDER_PAGINATION_LINK_INVALID");
  }
  for (const key of ["per_page", "state"]) {
    const currentValues = currentUrl.searchParams.getAll(key);
    const nextValues = nextUrl.searchParams.getAll(key);
    if (currentValues.length !== nextValues.length ||
        currentValues.some((value, index) => value !== nextValues[index])) {
      throw new ProviderAdapterError("PROVIDER_PAGINATION_LINK_INVALID");
    }
  }
  const pages = nextUrl.searchParams.getAll("page");
  if (pages.length !== 1 || !/^[1-9][0-9]{0,5}$/.test(pages[0])) {
    throw new ProviderAdapterError("PROVIDER_PAGINATION_LINK_INVALID");
  }
  const page = Number(pages[0]);
  if (!Number.isSafeInteger(page) || page <= currentPage || page > 100_000) {
    throw new ProviderAdapterError("PROVIDER_PAGINATION_LINK_INVALID");
  }
  return Object.freeze({ url: nextUrl, page });
}

function providerPageRows(operationId, data) {
  if (Array.isArray(data)) return data;
  if (operationId === "github.workflow-runs.read" && Array.isArray(data?.workflow_runs)) {
    return data.workflow_runs;
  }
  return null;
}

function nextProviderPage(response, currentUrl, baseUrl, currentPage, data) {
  const linkHeader = response.headers?.get?.("link") ?? null;
  if (linkHeader) {
    const parts = linkHeader.split(/,\s*(?=<)/);
    for (const part of parts) {
      const match = part.match(/^\s*<([^>]+)>\s*;\s*(.*)$/);
      if (match && /(?:^|;)\s*rel\s*=\s*"?next"?\s*(?:;|$)/i.test(match[2])) {
        return validateNextProviderPage(match[1], currentUrl, baseUrl, currentPage);
      }
    }
  }

  const gitlabNext = response.headers?.get?.("x-next-page") ?? null;
  if (gitlabNext !== null) {
    if (gitlabNext.trim() === "") return null;
    if (!/^[1-9][0-9]{0,5}$/.test(gitlabNext.trim())) {
      throw new ProviderAdapterError("PROVIDER_PAGINATION_LINK_INVALID");
    }
    const nextUrl = new URL(currentUrl);
    nextUrl.searchParams.set("page", gitlabNext.trim());
    return validateNextProviderPage(nextUrl.href, currentUrl, baseUrl, currentPage);
  }

  if (linkHeader !== null) return null;
  if (Array.isArray(data) && data.length === 30 && currentPage < 100_000) {
    const nextUrl = new URL(currentUrl);
    nextUrl.searchParams.set("page", String(currentPage + 1));
    return validateNextProviderPage(nextUrl.href, currentUrl, baseUrl, currentPage);
  }
  return null;
}

/**
 * Build read-only GitHub, GitLab and Netlify outbox adapters.
 *
 * Credentials, authorization, rate limiting, evidence, result persistence and
 * integration state are all server-owned dependencies. Provider URLs and
 * methods are fixed here; no task field can choose a host, verb or arbitrary path.
 * The returned adapters are suitable for createOutboxWorker({ adapters }).
 */
export function createReadOnlyHttpProviderAdapters(dependencies = {}) {
  validateDependencies(dependencies);
  const {
    verifyOutboxIntent,
    authorizeRead,
    credentialResolver,
    rateLimiter,
    evidenceStore,
    resultStore,
    integrationStore,
    fetchImpl = fetch,
    now = () => Date.now(),
    timeoutMs = 8_000,
    maxResponseBytes = 1_048_576,
    maxPaginationPages = 5,
    maxTotalResponseBytes = 5_000_000,
    ingestionStore = null,
    cursorTtlMs = 24 * 60 * 60 * 1000,
    freshnessThresholdMs = 5 * 60 * 1000,
  } = dependencies;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 50 || timeoutMs > 30_000) {
    throw new TypeError("PROVIDER_TIMEOUT_INVALID");
  }
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1_024 || maxResponseBytes > 5_000_000) {
    throw new TypeError("PROVIDER_RESPONSE_LIMIT_INVALID");
  }
  if (!Number.isSafeInteger(maxPaginationPages) || maxPaginationPages < 1 || maxPaginationPages > 10) {
    throw new TypeError("PROVIDER_PAGINATION_PAGE_LIMIT_INVALID");
  }
  if (!Number.isSafeInteger(maxTotalResponseBytes) || maxTotalResponseBytes < 1_024 ||
      maxTotalResponseBytes > 20_000_000) {
    throw new TypeError("PROVIDER_TOTAL_RESPONSE_LIMIT_INVALID");
  }
  if (!Number.isSafeInteger(cursorTtlMs) || cursorTtlMs < 60_000 || cursorTtlMs > 30 * 24 * 60 * 60 * 1000) {
    throw new TypeError("PROVIDER_CURSOR_TTL_INVALID");
  }
  if (!Number.isSafeInteger(freshnessThresholdMs) || freshnessThresholdMs < 1_000 ||
      freshnessThresholdMs > 30 * 24 * 60 * 60 * 1000) {
    throw new TypeError("PROVIDER_FRESHNESS_THRESHOLD_INVALID");
  }

  function makeAdapter(provider, definition) {
    async function dispatch({ payload, idempotencyKey, execution } = {}) {
      const taskCheck = validateTaskEnvelope(payload?.task);
      if (!taskCheck.ok) return failure("TASK_ENVELOPE_INVALID");
      const task = taskCheck.value;
      const principalRef = payload?.principal?.id;
      if (!validRef(principalRef) || principalRef !== task.actor) return failure("PRINCIPAL_BINDING_INVALID");
      if (task.constraints.provider !== provider) return failure("PROVIDER_BINDING_MISMATCH");

      const operation = definition.operations[task.action];
      if (!operation) return failure("READ_OPERATION_UNSUPPORTED");
      const durablePagination = operation.pagination === true && ingestionStore !== null;
      if (durablePagination && Object.hasOwn(task.constraints, "page")) {
        return failure("READ_PAGINATION_NUMERIC_CURSOR_DISABLED");
      }
      const startingPage = durablePagination ? 1 : task.constraints.page ?? 1;
      if (operation.pagination === true) {
        if (!Number.isSafeInteger(startingPage) || startingPage < 1 || startingPage > 100_000) {
          return failure("READ_PAGINATION_CURSOR_INVALID");
        }
      } else if (Object.hasOwn(task.constraints, "page")) {
        return failure("READ_PAGINATION_UNSUPPORTED");
      }
      if (operation.pagination !== true && (payload?.cursorRef !== undefined || payload?.continuationOf !== undefined)) {
        return failure("READ_PAGINATION_UNSUPPORTED");
      }
      if (!durablePagination && payload?.cursorRef !== undefined) {
        return failure("CURSOR_STORE_UNAVAILABLE");
      }
      if (task.target.resource_type !== operation.targetType ||
          (operation.targetId && task.target.resource_id !== operation.targetId)) {
        return failure("READ_TARGET_INVALID");
      }
      const path = operation.path(task.target.resource_id);
      if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.includes("\\") || path.includes("..")) {
        return failure("READ_TARGET_INVALID");
      }
      const taskDigest = canonicalTaskDigest(task);
      if (!taskDigest || !IDEMPOTENCY.test(idempotencyKey ?? "") ||
          idempotencyKey !== "kratt:" + task.task_id + ":" + taskDigest.slice(7)) {
        return failure("IDEMPOTENCY_KEY_MISMATCH");
      }
      if (!validExecution(execution, provider, idempotencyKey)) return failure("OUTBOX_EXECUTION_CONTEXT_INVALID");

      let intentVerified = false;
      try {
        intentVerified = await verifyOutboxIntent({
          outboxId: execution.outboxId,
          leaseToken: execution.leaseToken,
          workerId: execution.workerId,
          provider,
          principalRef,
          taskId: task.task_id,
          operationId: task.action,
          target: task.target,
          requestDigest: taskDigest,
          idempotencyKey,
        }) === true;
      } catch {
        intentVerified = false;
      }
      if (!intentVerified) return failure("OUTBOX_INTENT_NOT_VERIFIED");

      let account;
      try {
        account = await credentialResolver.resolveAccount({ principalRef, provider });
      } catch {
        return failure("PROVIDER_NOT_CONNECTED");
      }
      if (!account || !validRef(account.accountRef) || !validRef(account.credentialRef)) {
        return failure("PROVIDER_NOT_CONNECTED");
      }

      let authorization;
      try {
        authorization = await authorizeRead({
          principalRef,
          provider,
          accountRef: account.accountRef,
          operationId: task.action,
          target: task.target.resource_id,
          requestId: task.task_id,
          requestDigest: taskDigest,
          requiredScopes: [...operation.requiredScopes],
        });
      } catch {
        return failure("READ_AUTHORIZATION_UNAVAILABLE");
      }
      if (!authorization || authorization.allowed !== true ||
          authorization.principalRef !== principalRef ||
          authorization.provider !== provider ||
          authorization.operationId !== task.action ||
          authorization.target !== task.target.resource_id ||
          authorization.requestId !== task.task_id ||
          authorization.requestDigest !== taskDigest) {
        return failure("READ_AUTHORIZATION_DENIED");
      }

      let token;
      try {
        token = await credentialResolver.resolveAccessToken({
          principalRef,
          provider,
          accountRef: account.accountRef,
          credentialRef: account.credentialRef,
        });
      } catch {
        return failure("PROVIDER_CREDENTIAL_UNAVAILABLE");
      }
      if (typeof token !== "string" || token.length < 8 || token.length > 8192) {
        return failure("PROVIDER_NOT_AUTHENTICATED");
      }

      const pageLimit = operation.pagination === true ? maxPaginationPages : 1;
      const pageRecords = [];
      let totalResponseBytes = 0;
      let currentPage = operation.pagination === true ? startingPage : 1;
      let cursorRef = null;
      let originalTaskId = task.task_id;
      let originalRequestDigest = taskDigest;
      let cursorBinding = null;
      let cursorLease = null;
      let cursorClosed = false;
      let cursorFailureCode = "PROVIDER_READ_ABORTED";

      if (durablePagination) {
        const bindingDigest = cursorBindingDigest(task);
        const suppliedCursor = payload?.cursorRef ?? null;
        const continuationOf = payload?.continuationOf ?? null;
        if (suppliedCursor === null && continuationOf !== null) return failure("CURSOR_CONTEXT_INVALID");
        if (suppliedCursor !== null) {
          if (typeof suppliedCursor !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(suppliedCursor) ||
              !validRef(continuationOf)) return failure("CURSOR_CONTEXT_INVALID");
          let prior;
          try {
            prior = await ingestionStore.getCursor({ cursorRef: suppliedCursor, principalRef });
          } catch {
            return failure("CURSOR_PERSISTENCE_UNAVAILABLE");
          }
          if (!prior || prior.originalTaskId !== continuationOf || prior.bindingDigest !== bindingDigest) {
            return failure("CURSOR_INVALID");
          }
          cursorRef = suppliedCursor;
          originalTaskId = continuationOf;
          originalRequestDigest = prior.requestDigest;
        } else {
          const resumeBinding = {
            principalRef, provider, accountRef: account.accountRef,
            operationId: task.action, resourceType: task.target.resource_type,
            targetRef: task.target.resource_id, bindingDigest,
            sourceRef: createJackbotSourceReference({
              provider, accountRef: account.accountRef, operationId: task.action,
              resourceType: task.target.resource_type, targetRef: task.target.resource_id,
            }),
          };
          let resumable = null;
          try {
            resumable = await ingestionStore.findResumableCursor({ binding: resumeBinding });
          } catch {
            return failure("CURSOR_PERSISTENCE_FAILED");
          }
          if (resumable) {
            cursorRef = resumable.cursorRef;
            originalTaskId = resumable.originalTaskId;
            originalRequestDigest = resumable.requestDigest;
          } else {
            originalTaskId = task.task_id;
            originalRequestDigest = taskDigest;
            try {
              const created = await ingestionStore.createCursor({
                binding: {
                  ...resumeBinding, originalTaskId,
                  requestDigest: originalRequestDigest,
                  freshnessThresholdMs,
                },
                ttlMs: cursorTtlMs,
              });
              cursorRef = created?.cursorRef ?? null;
              if (validRef(created?.originalTaskId) && typeof created?.requestDigest === "string" &&
                  /^sha256:[a-f0-9]{64}$/.test(created.requestDigest)) {
                originalTaskId = created.originalTaskId;
                originalRequestDigest = created.requestDigest;
              }
            } catch {
              return failure("CURSOR_PERSISTENCE_FAILED");
            }
          }
          if (typeof cursorRef !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(cursorRef) ||
              !validRef(originalTaskId) || typeof originalRequestDigest !== "string" ||
              !/^sha256:[a-f0-9]{64}$/.test(originalRequestDigest)) {
            return failure("CURSOR_PERSISTENCE_FAILED");
          }
          cursorBinding = {
            ...resumeBinding, originalTaskId,
            requestDigest: originalRequestDigest,
            freshnessThresholdMs,
          };
        }
        if (!cursorBinding) {
          cursorBinding = {
            principalRef, provider, accountRef: account.accountRef,
            operationId: task.action, resourceType: task.target.resource_type,
            targetRef: task.target.resource_id, originalTaskId,
            requestDigest: originalRequestDigest, bindingDigest,
            sourceRef: createJackbotSourceReference({
              provider, accountRef: account.accountRef, operationId: task.action,
              resourceType: task.target.resource_type, targetRef: task.target.resource_id,
            }),
            freshnessThresholdMs,
          };
        }
        let acquired;
        try {
          acquired = await ingestionStore.acquireCursor({
            cursorRef, binding: cursorBinding, workerId: execution.workerId,
          });
        } catch {
          return failure("CURSOR_PERSISTENCE_FAILED");
        }
        if (!acquired || acquired.ok !== true || !Number.isSafeInteger(acquired.cursor?.currentPage) ||
            typeof acquired.leaseToken !== "string" || !Number.isSafeInteger(acquired.fencingToken)) {
          return failure(SAFE_CODE.test(acquired?.code ?? "") ? acquired.code : "CURSOR_NOT_RESUMABLE");
        }
        cursorLease = acquired;
        currentPage = acquired.cursor.currentPage;
      }
      const firstRequestedPage = currentPage;
      let currentUrl = buildProviderPageUrl(definition.baseUrl, path, currentPage);
      let nextCursor = null;

      try {
      for (let pageIndex = 0; pageIndex < pageLimit; pageIndex += 1) {
        let rateAllowed = false;
        try {
          rateAllowed = await rateLimiter.consume({
            provider,
            accountRef: account.accountRef,
            principalRef,
            operationId: task.action,
            page: currentPage,
            requestDigest: taskDigest,
          }) === true;
        } catch {
          return failure("PROVIDER_RATE_LIMITER_UNAVAILABLE");
        }
        if (!rateAllowed) throw new ProviderAdapterError("PROVIDER_RATE_LIMITED", { retryable: true });

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let response;
        let rawBody;
        try {
          response = await fetchImpl(currentUrl, {
            method: "GET",
            headers: definition.headers(token),
            redirect: "error",
            signal: controller.signal,
          });
          rawBody = await readBoundedBody(response, maxResponseBytes);
        } catch (error) {
          if (error instanceof ProviderAdapterError) {
            if (error.retryable) throw error;
            return failure(error.code);
          }
          if (controller.signal.aborted || error?.name === "AbortError" || error?.name === "TimeoutError") {
            throw new ProviderAdapterError("PROVIDER_TIMEOUT", { retryable: true });
          }
          throw new ProviderAdapterError("PROVIDER_NETWORK_UNAVAILABLE", { retryable: true });
        } finally {
          clearTimeout(timer);
        }

        if (response.status === 429 || response.status >= 500) {
          throw new ProviderAdapterError("PROVIDER_RETRYABLE_HTTP_STATUS", {
            retryable: true,
            retryAfterMs: response.status === 429 ? retryAfterMs(response, now) : null,
          });
        }
        if (response.status === 401 || response.status === 403) return failure("PROVIDER_AUTHORIZATION_FAILED");
        if (response.status === 404) return failure("PROVIDER_RESOURCE_NOT_FOUND");
        if (!response.ok) return failure("PROVIDER_REQUEST_REJECTED");
        const contentType = response.headers?.get?.("content-type") ?? "";
        if (!/^application\/(?:json|vnd\.github\+json)(?:\s*;|$)/i.test(contentType)) {
          return failure("PROVIDER_CONTENT_TYPE_INVALID");
        }

        let data;
        try {
          data = JSON.parse(rawBody);
        } catch {
          return failure("PROVIDER_RESPONSE_INVALID");
        }
        const pageRows = operation.pagination === true ? providerPageRows(task.action, data) : null;
        if (operation.pagination === true && pageRows === null) {
          return failure("PROVIDER_PAGINATION_RESPONSE_INVALID");
        }
        totalResponseBytes += Buffer.byteLength(rawBody, "utf8");
        if (totalResponseBytes > maxTotalResponseBytes) return failure("PROVIDER_RESPONSE_TOO_LARGE");

        let next = null;
        if (operation.pagination === true) {
          try {
            next = nextProviderPage(response, currentUrl, definition.baseUrl, currentPage, pageRows);
          } catch (error) {
            return failure(error instanceof ProviderAdapterError ? error.code : "PROVIDER_PAGINATION_LINK_INVALID");
          }
        }

        const observedAt = safeObservedAt(now);
        const responseDigest = "sha256:" + createHash("sha256").update(rawBody, "utf8").digest("hex");
        const pageRequestDigest = "sha256:" + createHash("sha256")
          .update((durablePagination ? cursorBindingDigest(task) : taskDigest) +
            "\\nGET\\n" + currentUrl.pathname + currentUrl.search, "utf8").digest("hex");
        const pageIdempotencyKey = "kratt:" + originalTaskId + ":" + pageRequestDigest.slice(7);
        const correlationId = validRef(execution.correlationId) ? execution.correlationId : task.task_id;

        let evidence;
        try {
          evidence = await evidenceStore.appendReadEvidence({
            idempotencyKey: pageIdempotencyKey,
            provider,
            accountRef: account.accountRef,
            principalRef,
            taskId: originalTaskId,
            operationId: task.action,
            target: task.target.resource_id,
            requestDigest: originalRequestDigest,
            pageRequestDigest,
            page: currentPage,
            nextPage: next?.page ?? null,
            responseDigest,
            observedAt,
            correlationId,
          });
        } catch {
          throw new ProviderAdapterError("READ_EVIDENCE_PERSISTENCE_FAILED", { retryable: true });
        }
        if (!evidence || evidence.ok !== true || !validRef(evidence.evidenceRef)) {
          throw new ProviderAdapterError("READ_EVIDENCE_PERSISTENCE_FAILED", { retryable: true });
        }

        let stored;
        try {
          stored = await resultStore.putReadResult({
            idempotencyKey: pageIdempotencyKey,
            provider,
            accountRef: account.accountRef,
            principalRef,
            taskId: originalTaskId,
            operationId: task.action,
            target: task.target.resource_id,
            requestDigest: originalRequestDigest,
            pageRequestDigest,
            page: currentPage,
            nextPage: next?.page ?? null,
            responseDigest,
            evidenceRef: evidence.evidenceRef,
            observedAt,
            data: redactProviderData(data),
          });
        } catch {
          throw new ProviderAdapterError("READ_RESULT_PERSISTENCE_FAILED", { retryable: true });
        }
        if (!stored || stored.ok !== true || !validRef(stored.resultRef)) {
          throw new ProviderAdapterError("READ_RESULT_PERSISTENCE_FAILED", { retryable: true });
        }

        if (durablePagination) {
          let committed;
          try {
            committed = await ingestionStore.commitPage({
              cursorRef, workerId: execution.workerId,
              leaseToken: cursorLease.leaseToken, fencingToken: cursorLease.fencingToken,
              page: currentPage, nextPage: next?.page ?? null,
              pageRequestDigest, responseDigest,
              resultRef: stored.resultRef, evidenceRef: evidence.evidenceRef, observedAt,
            });
          } catch {
            throw new ProviderAdapterError("CURSOR_PERSISTENCE_FAILED", { retryable: true });
          }
          if (!committed || committed.ok !== true) {
            throw new ProviderAdapterError("CURSOR_PERSISTENCE_FAILED", { retryable: true });
          }
        }

        pageRecords.push(Object.freeze({
          page: currentPage,
          resultRef: stored.resultRef,
          evidenceRef: evidence.evidenceRef,
          responseDigest,
          observedAt,
        }));

        if (operation.pagination !== true || next === null) {
          cursorClosed = durablePagination;
          break;
        }
        if (pageIndex === pageLimit - 1) {
          nextCursor = durablePagination ? cursorRef : next.page;
          break;
        }
        currentPage = next.page;
        currentUrl = next.url;
      }
      if (durablePagination && nextCursor !== null) {
        const released = await ingestionStore.releaseCursor({
          cursorRef, workerId: execution.workerId,
          leaseToken: cursorLease.leaseToken, fencingToken: cursorLease.fencingToken,
          state: "CURSOR_ADVANCED",
        });
        if (!released || released.ok !== true) {
          throw new ProviderAdapterError("CURSOR_PERSISTENCE_FAILED", { retryable: true });
        }
        cursorClosed = true;
      }
      } catch (error) {
        cursorFailureCode = SAFE_CODE.test(error?.code ?? "") ? error.code : "PROVIDER_DISPATCH_FAILED";
        throw error;
      } finally {
        if (durablePagination && !cursorClosed && cursorLease) {
          await ingestionStore.releaseCursor({
            cursorRef, workerId: execution.workerId,
            leaseToken: cursorLease.leaseToken, fencingToken: cursorLease.fencingToken,
            state: "CURSOR_RETRYABLE", errorCode: cursorFailureCode,
          }).catch(() => null);
          await ingestionStore.recordSourceFailure({ binding: cursorBinding, errorCode: cursorFailureCode }).catch(() => null);
        }
      }

      if (pageRecords.length === 0) return failure("PROVIDER_RESPONSE_INVALID");
      const firstPage = pageRecords[0];
      const lastPage = pageRecords[pageRecords.length - 1];
      const responseDigest = pageRecords.length === 1
        ? firstPage.responseDigest
        : "sha256:" + createHash("sha256")
          .update(pageRecords.map(item => item.responseDigest).join("\\n"), "utf8").digest("hex");

      if (operation.verificationProbe === true) {
        let recorded = false;
        try {
          recorded = await integrationStore.recordReadVerification({
            principalRef,
            provider,
            accountRef: account.accountRef,
            adapterVersion: ADAPTER_VERSION,
            lastSuccessfulProbeAt: firstPage.observedAt,
            evidenceRef: firstPage.evidenceRef,
          }) === true;
        } catch {
          recorded = false;
        }
        if (!recorded) throw new ProviderAdapterError("INTEGRATION_VERIFICATION_PERSISTENCE_FAILED", { retryable: true });
      }

      return Object.freeze({
        status: "completed",
        provider,
        operationId: task.action,
        resultRef: firstPage.resultRef,
        evidenceRef: firstPage.evidenceRef,
        responseDigest,
        requestDigest: taskDigest,
        observedAt: lastPage.observedAt,
        pages: Object.freeze(pageRecords.map(item => Object.freeze({ ...item }))),
        pagination: Object.freeze({
          page: firstRequestedPage,
          pagesFetched: pageRecords.length,
          hasMore: nextCursor !== null,
          nextCursor,
          ...(durablePagination ? {
            cursorState: nextCursor === null ? "CURSOR_COMPLETED" : "CURSOR_ADVANCED",
            cursorRef,
          } : {}),
        }),
      });
    }

    return Object.freeze({
      id: provider,
      adapterVersion: ADAPTER_VERSION,
      describe() {
        return Object.freeze({ provider, displayName: definition.displayName, adapterVersion: ADAPTER_VERSION, mode: "READ_ONLY" });
      },
      capabilities() {
        return Object.freeze({
          read: Object.freeze(Object.keys(definition.operations).sort()),
          write: Object.freeze([]),
        });
      },
      async health({ principalRef } = {}) {
        if (!validRef(principalRef)) {
          return Object.freeze({ provider, state: "UNKNOWN", readAccess: "UNKNOWN", writeAccess: "BLOCKED" });
        }
        try {
          const record = await integrationStore.get({ principalRef, provider });
          const state = VALID_STATES.has(record?.state) ? record.state : "UNKNOWN";
          return Object.freeze({
            provider,
            state,
            readAccess: state === "VERIFIED_READ_ONLY" || state === "WRITE_ENABLED" ? "VERIFIED" : "UNVERIFIED",
            writeAccess: "BLOCKED",
            lastSuccessfulProbeAt: record?.lastSuccessfulProbeAt ?? null,
            evidenceRef: record?.evidenceRef ?? null,
          });
        } catch {
          return Object.freeze({ provider, state: "UNKNOWN", readAccess: "UNKNOWN", writeAccess: "BLOCKED" });
        }
      },
      verifyReadAccess(input) {
        if (input?.payload?.task?.action !== provider + ".identity.read") {
          return Promise.resolve(failure("VERIFICATION_PROBE_REQUIRED"));
        }
        return dispatch(input);
      },
      read: dispatch,
      dispatch,
      proposeWrite() {
        return Object.freeze({ status: "BLOCKED", code: "READ_ONLY_ADAPTER" });
      },
      executeWrite() {
        return Object.freeze({ status: "BLOCKED", code: "READ_ONLY_ADAPTER" });
      },
      revoke() {
        return Object.freeze({ status: "BLOCKED", code: "CREDENTIAL_REVOCATION_REQUIRES_GOVERNED_CREDENTIAL_STORE" });
      },
    });
  }

  return Object.freeze(Object.fromEntries(
    Object.entries(PROVIDER_DEFINITIONS).map(([provider, definition]) => [provider, makeAdapter(provider, definition)])
  ));
}

/**
 * Stable adapter metadata used by the provider capability registry.
 * These are code-level capabilities, not evidence of live authentication.
 */
export function getReadOnlyHttpProviderSpecs() {
  return Object.freeze(Object.entries(PROVIDER_DEFINITIONS).map(([providerId, definition]) =>
    Object.freeze({
      providerId,
      adapterId: providerId + "-http",
      transportId: "https-rest",
      httpMethod: "GET",
      endpoint: definition.baseUrl,
      capabilities: Object.freeze(Object.keys(definition.operations).sort()),
      writeEnabled: false,
    })
  ));
}

export { ProviderAdapterError };
