const API_ORIGIN = "https://api.github.com";
const API_VERSION = "2026-03-10";
const REPOSITORY = "antonioportfelli-boop/KRATT-PRIME";
const OWNER = "antonioportfelli-boop";
const REPO = "KRATT-PRIME";
const REPOSITORY_ID = "1440426380";
const NUMERIC = /^[1-9][0-9]{0,19}$/;
const TOKEN = /^[A-Za-z0-9._-]{20,8192}$/;
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_ARCHIVE_BYTES = 1024 * 1024;
const MAX_PAGES = 10;
const REQUEST_TIMEOUT_MS = 8_000;
const REDIRECT_SUFFIXES = Object.freeze([
  ".blob.core.windows.net",
  ".githubusercontent.com",
]);

function fail(code) {
  throw new Error("GITHUB_ACTIONS_REST_READ_" + code);
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function validateNumericId(value, code = "ID_INVALID") {
  const id = String(value ?? "");
  if (!NUMERIC.test(id)) fail(code);
  return id;
}
function validateToken(value) {
  if (typeof value !== "string" || !TOKEN.test(value)) fail("TOKEN_PROVIDER_INVALID");
  return value;
}
function hasHeader(response, name) {
  return response?.headers && typeof response.headers.get === "function"
    ? response.headers.get(name) : null;
}
async function readBoundedBytes(response, maxBytes, code) {
  const contentLength = hasHeader(response, "content-length");
  if (contentLength !== null) {
    if (!/^[0-9]{1,12}$/.test(contentLength) || Number(contentLength) > maxBytes) fail(code);
  }
  const reader = response?.body?.getReader?.();
  if (!reader) fail("STREAMING_RESPONSE_REQUIRED");
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = next.value instanceof Uint8Array ? next.value : new Uint8Array(next.value);
      total += chunk.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* best effort */ }
        fail(code);
      }
      chunks.push(Buffer.from(chunk));
    }
  } catch (error) {
    if (error?.message?.startsWith("GITHUB_ACTIONS_REST_READ_")) throw error;
    fail(code);
  } finally {
    try { reader.releaseLock(); } catch { /* best effort */ }
  }
  return Buffer.concat(chunks, total);
}
function decodeJson(bytes) {
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail("JSON_UTF8_INVALID");
  }
  try {
    return JSON.parse(text);
  } catch {
    fail("JSON_INVALID");
  }
}
function safeApiUrl(url, expectedPath) {
  let parsed;
  try { parsed = new URL(url); } catch { fail("API_URL_INVALID"); }
  if (parsed.origin !== API_ORIGIN || parsed.pathname !== expectedPath ||
      parsed.username || parsed.password || parsed.hash) fail("API_URL_NOT_PINNED");
  return parsed;
}
function parseNextLink(header, currentUrl, expectedPath, pageNumber) {
  if (!header) return null;
  const nextLinks = [...header.matchAll(/<([^>]+)>\s*;\s*rel="?next"?/gi)];
  if (nextLinks.length > 1) fail("PAGINATION_LINK_AMBIGUOUS");
  if (nextLinks.length === 0) return null;
  const next = safeApiUrl(nextLinks[0][1], expectedPath);
  const current = new URL(currentUrl);
  const nextPage = Number(next.searchParams.get("page"));
  if (next.searchParams.get("per_page") !== "100" ||
      !Number.isSafeInteger(nextPage) || nextPage !== pageNumber + 1 ||
      current.searchParams.get("per_page") !== "100" ||
      [...next.searchParams.keys()].some(key => !["page", "per_page"].includes(key)) ||
      next.searchParams.getAll("page").length !== 1 ||
      next.searchParams.getAll("per_page").length !== 1) {
    fail("PAGINATION_LINK_NOT_PINNED");
  }
  return next.toString();
}
function validateRedirectUrl(location) {
  let url;
  try { url = new URL(location); } catch { fail("ARTIFACT_REDIRECT_INVALID"); }
  const host = url.hostname.toLowerCase();
  const allowed = REDIRECT_SUFFIXES.some(suffix => host.endsWith(suffix)) ||
    host === "blob.core.windows.net" || host === "githubusercontent.com";
  if (url.protocol !== "https:" || !allowed || url.port !== "" ||
      url.username || url.password || !url.pathname.startsWith("/") || url.hash) {
    fail("ARTIFACT_REDIRECT_HOST_REJECTED");
  }
  return url;
}
function validateRunIdentity(run, runId) {
  if (!isRecord(run) || String(run.id) !== runId ||
      String(run.repository?.id ?? "") !== REPOSITORY_ID ||
      run.repository?.full_name !== REPOSITORY) fail("RUN_REPOSITORY_IDENTITY_MISMATCH");
  return run;
}

/**
 * GitHub Actions REST adapter for read-only V26.4 host evidence intake.
 *
 * Required credential is a short-lived, read-only GitHub token supplied by
 * the host per request. The token is never returned, logged, written to disk,
 * or forwarded to artifact-storage redirects.
 *
 * The returned callbacks can be passed directly to
 * createGitHubOidcHostEvidenceReader({ ...adapter, ledger }).
 */
export function createGitHubActionsRestReadAdapter({
  getAccessToken,
  fetchImpl = globalThis.fetch,
  nowSignal = () => AbortSignal.timeout(REQUEST_TIMEOUT_MS),
} = {}) {
  if (typeof getAccessToken !== "function" || typeof fetchImpl !== "function" ||
      typeof nowSignal !== "function") {
    throw new TypeError("GITHUB_ACTIONS_REST_READ_CONFIGURATION_INVALID");
  }

  async function authenticatedRequest(url, { redirect = "error" } = {}) {
    const token = validateToken(await getAccessToken());
    let response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        headers: {
          accept: "application/vnd.github+json",
          authorization: "Bearer " + token,
          "x-github-api-version": API_VERSION,
        },
        redirect,
        signal: nowSignal(),
      });
    } catch {
      fail("API_REQUEST_FAILED");
    }
    if (!response || response.redirected === true) fail("API_REDIRECT_REJECTED");
    return response;
  }

  async function readJson(url) {
    const response = await authenticatedRequest(url);
    if (response.status !== 200) fail("API_STATUS_" + String(response.status));
    const bytes = await readBoundedBytes(response, MAX_JSON_BYTES, "API_JSON_TOO_LARGE");
    return decodeJson(bytes);
  }

  async function readCollection(path, collectionKey) {
    const first = new URL(API_ORIGIN + path);
    first.searchParams.set("per_page", "100");
    let current = first.toString();
    const all = [];
    const seen = new Set();

    for (let page = 1; page <= MAX_PAGES; page += 1) {
      if (seen.has(current)) fail("PAGINATION_LOOP");
      seen.add(current);
      const parsed = safeApiUrl(current, path);
      if (parsed.searchParams.get("per_page") !== "100" ||
          [...parsed.searchParams.keys()].some(key => !["page", "per_page"].includes(key))) {
        fail("PAGINATION_QUERY_INVALID");
      }
      const response = await authenticatedRequest(current);
      if (response.status !== 200) fail("API_STATUS_" + String(response.status));
      const bytes = await readBoundedBytes(response, MAX_JSON_BYTES, "API_JSON_TOO_LARGE");
      const payload = decodeJson(bytes);
      if (!isRecord(payload) || !Array.isArray(payload[collectionKey]) ||
          !Number.isSafeInteger(payload.total_count) || payload.total_count < 0) {
        fail("API_COLLECTION_SHAPE_INVALID");
      }
      all.push(...payload[collectionKey]);
      if (all.length > 1000 || all.length > payload.total_count) fail("API_COLLECTION_COUNT_INVALID");
      const next = parseNextLink(
        hasHeader(response, "link"),
        current,
        path,
        Number(parsed.searchParams.get("page") ?? 1),
      );
      if (!next) {
        if (all.length !== payload.total_count) fail("API_COLLECTION_INCOMPLETE");
        return all;
      }
      if (page === MAX_PAGES) fail("PAGINATION_LIMIT_EXCEEDED");
      current = next;
    }
    fail("PAGINATION_LIMIT_EXCEEDED");
  }

  async function readWorkflowRun(runId) {
    const id = validateNumericId(runId);
    const path = "/repos/" + OWNER + "/" + REPO + "/actions/runs/" + id;
    const payload = await readJson(API_ORIGIN + path);
    return validateRunIdentity(payload, id);
  }

  async function readWorkflowRunJobs(runId) {
    const id = validateNumericId(runId);
    const path = "/repos/" + OWNER + "/" + REPO + "/actions/runs/" + id + "/jobs";
    const jobs = await readCollection(path, "jobs");
    const ids = new Set();
    for (const job of jobs) {
      if (!isRecord(job) || String(job.run_id) !== id ||
          !NUMERIC.test(String(job.id ?? "")) || ids.has(String(job.id))) {
        fail("JOB_COLLECTION_IDENTITY_INVALID");
      }
      ids.add(String(job.id));
    }
    return Object.freeze({ total_count: jobs.length, jobs: Object.freeze(jobs) });
  }

  async function readWorkflowRunArtifacts(runId) {
    const id = validateNumericId(runId);
    const path = "/repos/" + OWNER + "/" + REPO + "/actions/runs/" + id + "/artifacts";
    const artifacts = await readCollection(path, "artifacts");
    const ids = new Set();
    for (const artifact of artifacts) {
      if (!isRecord(artifact) || !NUMERIC.test(String(artifact.id ?? "")) ||
          ids.has(String(artifact.id))) fail("ARTIFACT_COLLECTION_IDENTITY_INVALID");
      ids.add(String(artifact.id));
    }
    return Object.freeze({ total_count: artifacts.length, artifacts: Object.freeze(artifacts) });
  }

  async function downloadWorkflowArtifact(artifactId) {
    const id = validateNumericId(artifactId);
    const path = "/repos/" + OWNER + "/" + REPO + "/actions/artifacts/" + id + "/zip";
    const apiResponse = await authenticatedRequest(API_ORIGIN + path, { redirect: "manual" });
    if (apiResponse.status !== 302) {
      if (apiResponse.status === 410) fail("ARTIFACT_EXPIRED");
      fail("ARTIFACT_DOWNLOAD_STATUS_" + String(apiResponse.status));
    }
    const location = hasHeader(apiResponse, "location");
    if (!location) fail("ARTIFACT_REDIRECT_MISSING_LOCATION");
    const target = validateRedirectUrl(location);

    // Never forward the GitHub bearer token to the short-lived blob URL.
    let response;
    try {
      response = await fetchImpl(target, {
        method: "GET",
        headers: { accept: "application/zip" },
        redirect: "error",
        signal: nowSignal(),
      });
    } catch {
      fail("ARTIFACT_BLOB_DOWNLOAD_FAILED");
    }
    if (!response || response.status !== 200 || response.redirected === true) {
      fail("ARTIFACT_BLOB_STATUS_INVALID");
    }
    return readBoundedBytes(response, MAX_ARCHIVE_BYTES, "ARTIFACT_ARCHIVE_TOO_LARGE");
  }

  return Object.freeze({
    readWorkflowRun,
    readWorkflowRunJobs,
    readWorkflowRunArtifacts,
    downloadWorkflowArtifact,
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    apiVersion: API_VERSION,
    permissionRequired: "Actions: read",
    maxPages: MAX_PAGES,
    maxArchiveBytes: MAX_ARCHIVE_BYTES,
    runtimeAuthority: "NONE",
    productionAdmission: "DENY",
  });
}
