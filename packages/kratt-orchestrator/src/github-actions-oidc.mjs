import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";

export const GITHUB_ACTIONS_OIDC_ISSUER = "https://token.actions.githubusercontent.com";
export const GITHUB_ACTIONS_OIDC_JWKS_URL = GITHUB_ACTIONS_OIDC_ISSUER + "/.well-known/jwks";
export const GITHUB_ACTIONS_OIDC_AUDIENCE = "3xtrinity://kratt-prime/federation/v26.1";

export const GITHUB_OIDC_POLICY = Object.freeze({
  audience: GITHUB_ACTIONS_OIDC_AUDIENCE,
  repository: "antonioportfelli-boop/KRATT-PRIME",
  repositoryId: "1440426380",
  ownerId: "301587961",
  workflowPath: ".github/workflows/ci.yml",
  workflowName: "CI",
  baseBranch: "work/v26/federated-repository-evidence-20261225",
  baseSha: "da95c9da369904249adbb770130fca5e4b9ce0ee",
  candidateBranch: "work/v26.1/github-oidc-provenance-20261225",
  maxTokenAgeSeconds: 600,
  maxClockSkewSeconds: 60,
});

const SHA40 = /^[a-f0-9]{40}$/;
const NUMERIC = /^[1-9][0-9]{0,19}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const MAX_JWT_BYTES = 16_384;
const MAX_JWKS_BYTES = 256 * 1024;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function decodeSegment(segment, code) {
  if (typeof segment !== "string" || !BASE64URL.test(segment)) {
    throw new Error(code);
  }
  const bytes = Buffer.from(segment, "base64url");
  if (bytes.length === 0 || bytes.toString("base64url") !== segment) {
    throw new Error(code);
  }
  return bytes;
}

function parseJsonSegment(segment, code) {
  let value;
  try {
    value = JSON.parse(decodeSegment(segment, code).toString("utf8"));
  } catch {
    throw new Error(code);
  }
  if (!isRecord(value)) throw new Error(code);
  return value;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function safeString(value, pattern = /^.{1,512}$/) {
  return typeof value === "string" && pattern.test(value);
}

function validateEventBinding(event, context, policy) {
  if (!isRecord(event) || !isRecord(event.pull_request)) {
    throw new Error("GITHUB_OIDC_PULL_REQUEST_EVENT_REQUIRED");
  }
  const pull = event.pull_request;
  const head = pull.head;
  const base = pull.base;
  if (!isRecord(head) || !isRecord(base) ||
      !isRecord(head.repo) || !isRecord(base.repo) ||
      String(head.repo.id) !== policy.repositoryId ||
      String(base.repo.id) !== policy.repositoryId ||
      head.repo.full_name !== policy.repository ||
      base.repo.full_name !== policy.repository ||
      head.ref !== policy.candidateBranch ||
      base.ref !== policy.baseBranch ||
      base.sha !== policy.baseSha ||
      !SHA40.test(head.sha ?? "") ||
      !SHA40.test(base.sha ?? "") ||
      pull.draft !== true ||
      pull.state !== "open" ||
      pull.merged_at !== null ||
      !Number.isSafeInteger(pull.number) || pull.number < 1) {
    throw new Error("GITHUB_OIDC_PULL_REQUEST_BINDING_MISMATCH");
  }
  const expectedRef = `refs/pull/${pull.number}/merge`;
  if (context.eventName !== "pull_request" ||
      context.repository !== policy.repository ||
      context.ref !== expectedRef ||
      !SHA40.test(context.sha ?? "") ||
      context.workflow !== policy.workflowName ||
      typeof context.workflowRef !== "string" ||
      !context.workflowRef.startsWith(`${policy.repository}/${policy.workflowPath}@`) ||
      ![
        expectedRef,
        `refs/heads/${policy.baseBranch}`,
      ].includes(context.workflowRef.slice(`${policy.repository}/${policy.workflowPath}@`.length)) ||
      !NUMERIC.test(String(context.runId ?? "")) ||
      !NUMERIC.test(String(context.runAttempt ?? ""))) {
    throw new Error("GITHUB_OIDC_WORKFLOW_CONTEXT_MISMATCH");
  }
  return Object.freeze({
    number: pull.number,
    headBranch: head.ref,
    headSha: head.sha,
    baseBranch: base.ref,
    baseSha: base.sha,
    mergeRef: expectedRef,
    mergeSha: context.sha,
  });
}

function validateClaims(claims, context, binding, policy, nowSeconds) {
  const expectedSubjects = [
    `repo:antonioportfelli-boop/KRATT-PRIME:pull_request`,
    `repo:antonioportfelli-boop@301587961/KRATT-PRIME@1440426380:pull_request`,
  ];
  const audOk = claims.aud === policy.audience;
  const timeOk = Number.isSafeInteger(claims.iat) &&
    Number.isSafeInteger(claims.exp) &&
    Number.isSafeInteger(claims.nbf) &&
    claims.exp > nowSeconds &&
    claims.nbf <= nowSeconds + policy.maxClockSkewSeconds &&
    claims.iat <= nowSeconds + policy.maxClockSkewSeconds &&
    nowSeconds - claims.iat <= policy.maxTokenAgeSeconds &&
    claims.exp > claims.iat &&
    claims.exp - claims.iat <= 3600;
  if (claims.iss !== GITHUB_ACTIONS_OIDC_ISSUER ||
      !audOk ||
      typeof claims.sub !== "string" || !expectedSubjects.includes(claims.sub) ||
      String(claims.repository_id ?? "") !== policy.repositoryId ||
      claims.repository !== policy.repository ||
      String(claims.repository_owner_id ?? "") !== policy.ownerId ||
      claims.event_name !== "pull_request" ||
      claims.ref !== binding.mergeRef ||
      claims.sha !== context.sha ||
      claims.base_ref !== policy.baseBranch ||
      claims.head_ref !== policy.candidateBranch ||
      claims.workflow !== policy.workflowName ||
      claims.workflow_ref !== context.workflowRef ||
      claims.runner_environment !== "github-hosted" ||
      !NUMERIC.test(String(claims.run_id ?? "")) ||
      String(claims.run_id) !== String(context.runId) ||
      !NUMERIC.test(String(claims.run_attempt ?? "")) ||
      String(claims.run_attempt) !== String(context.runAttempt) ||
      !NUMERIC.test(String(claims.check_run_id ?? "")) ||
      !safeString(claims.jti, /^[A-Za-z0-9._:-]{8,256}$/) ||
      !timeOk) {
    throw new Error("GITHUB_OIDC_CLAIMS_MISMATCH");
  }
  return Object.freeze({
    issuer: claims.iss,
    audience: claims.aud,
    subject: claims.sub,
    repository: claims.repository,
    repositoryId: String(claims.repository_id),
    repositoryOwnerId: String(claims.repository_owner_id),
    eventName: claims.event_name,
    ref: claims.ref,
    mergeSha: claims.sha,
    workflow: claims.workflow,
    workflowRef: claims.workflow_ref,
    runId: String(claims.run_id),
    runAttempt: String(claims.run_attempt),
    checkRunId: String(claims.check_run_id),
    runnerEnvironment: claims.runner_environment,
    issuedAt: new Date(claims.iat * 1000).toISOString(),
    expiresAt: new Date(claims.exp * 1000).toISOString(),
    jtiDigest: sha256(claims.jti),
  });
}

async function readJsonResponse(response, maxBytes, errorCode) {
  if (!response || response.status !== 200 || response.redirected === true) {
    throw new Error(errorCode);
  }
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) throw new Error(errorCode);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(errorCode);
  }
}

async function resolveSigningKey(fetchImpl, kid) {
  let response;
  try {
    response = await fetchImpl(GITHUB_ACTIONS_OIDC_JWKS_URL, {
      method: "GET",
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new Error("GITHUB_OIDC_JWKS_UNAVAILABLE");
  }
  const jwks = await readJsonResponse(response, MAX_JWKS_BYTES, "GITHUB_OIDC_JWKS_INVALID");
  if (!isRecord(jwks) || !Array.isArray(jwks.keys)) {
    throw new Error("GITHUB_OIDC_JWKS_INVALID");
  }
  const matches = jwks.keys.filter(key => key && key.kid === kid);
  if (matches.length !== 1) throw new Error("GITHUB_OIDC_SIGNING_KEY_NOT_FOUND");
  const key = matches[0];
  if (key.kty !== "RSA" || (key.use !== undefined && key.use !== "sig") ||
      (key.alg !== undefined && key.alg !== "RS256") ||
      (Array.isArray(key.key_ops) && !key.key_ops.includes("verify")) ||
      typeof key.n !== "string" || typeof key.e !== "string") {
    throw new Error("GITHUB_OIDC_SIGNING_KEY_INVALID");
  }
  try {
    return createPublicKey({ key, format: "jwk" });
  } catch {
    throw new Error("GITHUB_OIDC_SIGNING_KEY_INVALID");
  }
}

export function createGitHubActionsOidcVerifier({
  fetchImpl = globalThis.fetch,
  policy = GITHUB_OIDC_POLICY,
  now = () => Date.now(),
} = {}) {
  if (typeof fetchImpl !== "function" || !isRecord(policy) ||
      typeof policy.audience !== "string" || policy.audience.length < 8 ||
      !NUMERIC.test(String(policy.repositoryId)) ||
      !NUMERIC.test(String(policy.ownerId)) ||
      typeof policy.repository !== "string" ||
      typeof policy.workflowPath !== "string" ||
      typeof now !== "function") {
    throw new TypeError("GITHUB_OIDC_VERIFIER_CONFIGURATION_INVALID");
  }

  return Object.freeze({
    async verify(token, event, context) {
      if (typeof token !== "string" || Buffer.byteLength(token, "utf8") > MAX_JWT_BYTES) {
        throw new Error("GITHUB_OIDC_TOKEN_INVALID");
      }
      const parts = token.split(".");
      if (parts.length !== 3) throw new Error("GITHUB_OIDC_TOKEN_INVALID");
      const header = parseJsonSegment(parts[0], "GITHUB_OIDC_HEADER_INVALID");
      const claims = parseJsonSegment(parts[1], "GITHUB_OIDC_CLAIMS_INVALID");
      const signature = decodeSegment(parts[2], "GITHUB_OIDC_SIGNATURE_INVALID");
      if (header.alg !== "RS256" || header.typ !== "JWT" ||
          !safeString(header.kid, /^[A-Za-z0-9_-]{1,128}$/)) {
        throw new Error("GITHUB_OIDC_HEADER_INVALID");
      }

      const publicKey = await resolveSigningKey(fetchImpl, header.kid);
      let signatureValid = false;
      try {
        signatureValid = verifySignature(
          "RSA-SHA256",
          Buffer.from(parts[0] + "." + parts[1], "ascii"),
          publicKey,
          signature,
        );
      } catch {
        signatureValid = false;
      }
      if (!signatureValid) throw new Error("GITHUB_OIDC_SIGNATURE_VERIFICATION_FAILED");

      const binding = validateEventBinding(event, context, policy);
      const nowSeconds = Math.floor(now() / 1000);
      if (!Number.isSafeInteger(nowSeconds)) throw new Error("GITHUB_OIDC_CLOCK_INVALID");
      const safeClaims = validateClaims(claims, context, binding, policy, nowSeconds);
      const tokenSha256 = sha256(token);
      const assertionDigest = sha256(JSON.stringify({
        tokenSha256,
        candidateHeadSha: binding.headSha,
        candidateBaseSha: binding.baseSha,
        pullRequestNumber: binding.number,
      }));
      return Object.freeze({
        schema: "3xtrinity.github-actions-oidc-evidence/v1",
        provider: "github",
        verification: "PROVIDER_VERIFIED",
        identityAssertionId: "github-oidc:" + assertionDigest,
        tokenSha256,
        signingKeyId: header.kid,
        signatureAlgorithm: header.alg,
        repository: safeClaims.repository,
        repositoryId: safeClaims.repositoryId,
        repositoryOwnerId: safeClaims.repositoryOwnerId,
        issuer: safeClaims.issuer,
        audience: safeClaims.audience,
        subject: safeClaims.subject,
        eventName: safeClaims.eventName,
        workflow: safeClaims.workflow,
        workflowRef: safeClaims.workflowRef,
        runId: safeClaims.runId,
        runAttempt: safeClaims.runAttempt,
        checkRunId: safeClaims.checkRunId,
        runnerEnvironment: safeClaims.runnerEnvironment,
        mergeRef: binding.mergeRef,
        mergeSha: binding.mergeSha,
        pullRequest: {
          number: binding.number,
          headBranch: binding.headBranch,
          headSha: binding.headSha,
          baseBranch: binding.baseBranch,
          baseSha: binding.baseSha,
        },
        issuedAt: safeClaims.issuedAt,
        expiresAt: safeClaims.expiresAt,
        verifiedAt: new Date(now()).toISOString(),
        runtimeAuthority: "NONE",
        productionAdmission: "DENY",
      });
    },
  });
}

export async function requestGitHubActionsOidcToken({
  env = process.env,
  fetchImpl = globalThis.fetch,
  audience = GITHUB_ACTIONS_OIDC_AUDIENCE,
} = {}) {
  const requestUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (typeof requestUrl !== "string" || typeof requestToken !== "string" ||
      requestToken.length < 20 || typeof fetchImpl !== "function") {
    throw new Error("GITHUB_OIDC_REQUEST_CONTEXT_UNAVAILABLE");
  }
  let url;
  try {
    url = new URL(requestUrl);
  } catch {
    throw new Error("GITHUB_OIDC_REQUEST_URL_INVALID");
  }
  const approvedActionsHost = url.hostname === "actions.githubusercontent.com" ||
    url.hostname.endsWith(".actions.githubusercontent.com");
  if (url.protocol !== "https:" || !approvedActionsHost ||
      url.port !== "" || url.username || url.password) {
    throw new Error("GITHUB_OIDC_REQUEST_URL_INVALID");
  }
  url.searchParams.set("audience", audience);
  let response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { accept: "application/json", authorization: "Bearer " + requestToken },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new Error("GITHUB_OIDC_REQUEST_FAILED");
  }
  const payload = await readJsonResponse(response, 64 * 1024, "GITHUB_OIDC_REQUEST_RESPONSE_INVALID");
  if (!isRecord(payload) || typeof payload.value !== "string" ||
      payload.value.length < 100 || payload.value.length > MAX_JWT_BYTES) {
    throw new Error("GITHUB_OIDC_TOKEN_MISSING");
  }
  return payload.value;
}