import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as signBytes } from "node:crypto";
import {
  createGitHubActionsOidcVerifier,
  requestGitHubActionsOidcToken,
  GITHUB_ACTIONS_OIDC_AUDIENCE,
  GITHUB_ACTIONS_OIDC_ISSUER,
  GITHUB_ACTIONS_OIDC_JWKS_URL,
  GITHUB_OIDC_POLICY,
} from "../src/github-actions-oidc.mjs";

const now = Date.parse("2026-12-25T05:00:00.000Z");
const baseSha = GITHUB_OIDC_POLICY.baseSha;
const headSha = "a".repeat(40);
const mergeSha = "b".repeat(40);
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "github-key-1", alg: "RS256", use: "sig", key_ops: ["verify"] };

function makeEvent(overrides = {}) {
  return {
    action: "synchronize",
    pull_request: {
      number: 203,
      draft: true,
      state: "open",
      merged_at: null,
      head: {
        ref: GITHUB_OIDC_POLICY.candidateBranch,
        sha: headSha,
        repo: { id: Number(GITHUB_OIDC_POLICY.repositoryId), full_name: GITHUB_OIDC_POLICY.repository },
      },
      base: {
        ref: GITHUB_OIDC_POLICY.baseBranch,
        sha: baseSha,
        repo: { id: Number(GITHUB_OIDC_POLICY.repositoryId), full_name: GITHUB_OIDC_POLICY.repository },
      },
      ...overrides.pull_request,
    },
  };
}

function makeContext(overrides = {}) {
  return {
    eventName: "pull_request",
    repository: GITHUB_OIDC_POLICY.repository,
    ref: "refs/pull/203/merge",
    sha: mergeSha,
    workflow: "CI",
    workflowRef: `${GITHUB_OIDC_POLICY.repository}/.github/workflows/ci.yml@refs/pull/203/merge`,
    runId: "51710001001",
    runAttempt: "1",
    ...overrides,
  };
}

function makeClaims(overrides = {}) {
  return {
    iss: GITHUB_ACTIONS_OIDC_ISSUER,
    aud: GITHUB_ACTIONS_OIDC_AUDIENCE,
    sub: "repo:antonioportfelli-boop@301587961/KRATT-PRIME@1440426380:pull_request",
    repository: GITHUB_OIDC_POLICY.repository,
    repository_id: GITHUB_OIDC_POLICY.repositoryId,
    repository_owner_id: GITHUB_OIDC_POLICY.ownerId,
    event_name: "pull_request",
    ref: "refs/pull/203/merge",
    sha: mergeSha,
    base_ref: GITHUB_OIDC_POLICY.baseBranch,
    head_ref: GITHUB_OIDC_POLICY.candidateBranch,
    workflow: "CI",
    workflow_ref: `${GITHUB_OIDC_POLICY.repository}/.github/workflows/ci.yml@refs/pull/203/merge`,
    workflow_sha: mergeSha,
    run_id: "51710001001",
    run_attempt: "1",
    check_run_id: "19310001001",
    runner_environment: "github-hosted",
    jti: "github-actions-jti-20261225-0001",
    iat: Math.floor(now / 1000) - 30,
    nbf: Math.floor(now / 1000) - 30,
    exp: Math.floor(now / 1000) + 300,
    ...overrides,
  };
}

function signToken(claims = makeClaims(), headerOverrides = {}) {
  const header = { alg: "RS256", typ: "JWT", kid: jwk.kid, ...headerOverrides };
  const encodedHeader = Buffer.from(JSON.stringify(header)).toString("base64url");
  const encodedClaims = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signingInput = encodedHeader + "." + encodedClaims;
  const signature = signBytes("RSA-SHA256", Buffer.from(signingInput, "ascii"), privateKey);
  return signingInput + "." + signature.toString("base64url");
}

function makeFetcher({ keys = [jwk], status = 200, redirected = false } = {}) {
  return async url => {
    assert.equal(String(url), GITHUB_ACTIONS_OIDC_JWKS_URL);
    return {
      status,
      redirected,
      async text() { return JSON.stringify({ keys }); },
    };
  };
}

function verifier(options = {}) {
  return createGitHubActionsOidcVerifier({
    fetchImpl: makeFetcher(),
    now: () => now,
    ...options,
  });
}

test("GitHub Actions OIDC verifier validates a real RS256 signature and binds the candidate PR", async () => {
  const token = signToken();
  const result = await verifier().verify(token, makeEvent(), makeContext());
  assert.equal(result.provider, "github");
  assert.equal(result.verification, "PROVIDER_VERIFIED");
  assert.equal(result.repositoryId, "1440426380");
  assert.equal(result.pullRequest.headSha, headSha);
  assert.equal(result.pullRequest.baseSha, baseSha);
  assert.equal(result.mergeSha, mergeSha);
  assert.equal(result.runtimeAuthority, "NONE");
  assert.equal(result.productionAdmission, "DENY");
  assert.match(result.identityAssertionId, /^github-oidc:[a-f0-9]{64}$/);
  assert.equal(result.tokenSha256.length, 64);
  assert.equal(JSON.stringify(result).includes(token), false);
});

test("legacy mutable and immutable GitHub subject formats are accepted only for the pinned repository", async () => {
  const verifierInstance = verifier();
  const legacy = signToken(makeClaims({
    sub: "repo:antonioportfelli-boop/KRATT-PRIME:pull_request",
  }));
  assert.equal((await verifierInstance.verify(legacy, makeEvent(), makeContext())).verification, "PROVIDER_VERIFIED");
  const wrongRepository = signToken(makeClaims({
    sub: "repo:antonioportfelli-boop@301587961/OTHER@1440426380:pull_request",
  }));
  await assert.rejects(() => verifierInstance.verify(wrongRepository, makeEvent(), makeContext()),
    /GITHUB_OIDC_CLAIMS_MISMATCH/);
});

test("tampered JWT signatures, unknown kids and duplicate kid entries are rejected", async () => {
  const parts = signToken().split(".");
  parts[1] = Buffer.from(JSON.stringify(makeClaims({ repository_id: "999999" }))).toString("base64url");
  const tampered = parts.join(".");
  await assert.rejects(() => verifier().verify(tampered, makeEvent(), makeContext()),
    /GITHUB_OIDC_SIGNATURE_VERIFICATION_FAILED/);
  await assert.rejects(() => verifier({ fetchImpl: makeFetcher({ keys: [] }) })
    .verify(signToken(), makeEvent(), makeContext()), /GITHUB_OIDC_SIGNING_KEY_NOT_FOUND/);
  await assert.rejects(() => verifier({ fetchImpl: makeFetcher({ keys: [jwk, jwk] }) })
    .verify(signToken(), makeEvent(), makeContext()), /GITHUB_OIDC_SIGNING_KEY_NOT_FOUND/);
});

test("wrong audience, issuer, repository ID, workflow, ref or run identity fails closed", async () => {
  const variants = [
    { aud: "https://github.com/antonioportfelli-boop" },
    { iss: "https://attacker.example.invalid" },
    { repository_id: "1440426381" },
    { workflow: "Untrusted workflow" },
    { ref: "refs/heads/main" },
    { run_id: "51710001002" },
    { runner_environment: "self-hosted" },
  ];
  for (const claims of variants) {
    await assert.rejects(() => verifier().verify(
      signToken(makeClaims(claims)), makeEvent(), makeContext(),
    ), /GITHUB_OIDC_CLAIMS_MISMATCH/);
  }
});

test("expired, stale, future-issued and malformed JWTs are rejected", async () => {
  const expired = signToken(makeClaims({ exp: Math.floor(now / 1000) - 1 }));
  const stale = signToken(makeClaims({ iat: Math.floor(now / 1000) - 700 }));
  const future = signToken(makeClaims({ iat: Math.floor(now / 1000) + 120 }));
  await assert.rejects(() => verifier().verify(expired, makeEvent(), makeContext()),
    /GITHUB_OIDC_CLAIMS_MISMATCH/);
  await assert.rejects(() => verifier().verify(stale, makeEvent(), makeContext()),
    /GITHUB_OIDC_CLAIMS_MISMATCH/);
  await assert.rejects(() => verifier().verify(future, makeEvent(), makeContext()),
    /GITHUB_OIDC_CLAIMS_MISMATCH/);
  await assert.rejects(() => verifier().verify("not-a-jwt", makeEvent(), makeContext()),
    /GITHUB_OIDC_TOKEN_INVALID/);
});

test("forked repositories, substituted candidate branches and changed base pins are denied", async () => {
  const fork = makeEvent({
    pull_request: {
      head: { ref: GITHUB_OIDC_POLICY.candidateBranch, sha: headSha,
        repo: { id: 700, full_name: "attacker/fork" } },
    },
  });
  await assert.rejects(() => verifier().verify(signToken(), fork, makeContext()),
    /GITHUB_OIDC_PULL_REQUEST_BINDING_MISMATCH/);
  const wrongBranch = makeEvent({
    pull_request: { head: { ref: "work/evil", sha: headSha,
      repo: { id: 1440426380, full_name: GITHUB_OIDC_POLICY.repository } } },
  });
  await assert.rejects(() => verifier().verify(signToken(), wrongBranch, makeContext()),
    /GITHUB_OIDC_PULL_REQUEST_BINDING_MISMATCH/);
  const wrongBase = makeEvent({
    pull_request: { base: { ref: GITHUB_OIDC_POLICY.baseBranch, sha: "c".repeat(40),
      repo: { id: 1440426380, full_name: GITHUB_OIDC_POLICY.repository } } },
  });
  await assert.rejects(() => verifier().verify(signToken(), wrongBase, makeContext()),
    /GITHUB_OIDC_PULL_REQUEST_BINDING_MISMATCH/);
});

test("future or merged PR refs and workflow-path substitutions are rejected", async () => {
  const wrongWorkflow = makeContext({
    workflowRef: `${GITHUB_OIDC_POLICY.repository}/.github/workflows/deploy.yml@refs/pull/203/merge`,
  });
  await assert.rejects(() => verifier().verify(signToken(), makeEvent(), wrongWorkflow),
    /GITHUB_OIDC_WORKFLOW_CONTEXT_MISMATCH/);
  const wrongRef = makeContext({ ref: "refs/heads/main" });
  await assert.rejects(() => verifier().verify(signToken(), makeEvent(), wrongRef),
    /GITHUB_OIDC_WORKFLOW_CONTEXT_MISMATCH/);
  const mergedEvent = makeEvent({ pull_request: { merged_at: "2026-12-25T04:00:00Z" } });
  await assert.rejects(() => verifier().verify(signToken(), mergedEvent, makeContext()),
    /GITHUB_OIDC_PULL_REQUEST_BINDING_MISMATCH/);
});

test("JWKS redirects, server errors and malformed keys never verify a token", async () => {
  await assert.rejects(() => verifier({ fetchImpl: makeFetcher({ redirected: true }) })
    .verify(signToken(), makeEvent(), makeContext()), /GITHUB_OIDC_JWKS_INVALID/);
  await assert.rejects(() => verifier({ fetchImpl: makeFetcher({ status: 503 }) })
    .verify(signToken(), makeEvent(), makeContext()), /GITHUB_OIDC_JWKS_INVALID/);
  const invalidJwk = { ...jwk, kty: "EC" };
  await assert.rejects(() => verifier({ fetchImpl: makeFetcher({ keys: [invalidJwk] }) })
    .verify(signToken(), makeEvent(), makeContext()), /GITHUB_OIDC_SIGNING_KEY_INVALID/);
});

test("OIDC token endpoint request is HTTPS-only, audience-pinned and never returns request credentials", async () => {
  let captured;
  const token = signToken();
  const returned = await requestGitHubActionsOidcToken({
    env: {
      ACTIONS_ID_TOKEN_REQUEST_URL: "https://pipelines.actions.githubusercontent.com/test?api-version=2.0",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-bearer-not-a-jwt-value",
    },
    fetchImpl: async (url, options) => {
      captured = { url: String(url), options };
      return { status: 200, redirected: false, async text() { return JSON.stringify({ value: token }); } };
    },
  });
  assert.equal(returned, token);
  const requested = new URL(captured.url);
  assert.equal(requested.searchParams.get("audience"), GITHUB_ACTIONS_OIDC_AUDIENCE);
  assert.equal(captured.options.headers.authorization, "Bearer request-bearer-not-a-jwt-value");
  await assert.rejects(() => requestGitHubActionsOidcToken({
    env: {
      ACTIONS_ID_TOKEN_REQUEST_URL: "http://pipelines.actions.githubusercontent.com/test",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-bearer-not-a-jwt-value",
    },
    fetchImpl: async () => { throw new Error("must not fetch"); },
  }), /GITHUB_OIDC_REQUEST_URL_INVALID/);
});

test("empty OIDC request context fails without network access", async () => {
  await assert.rejects(() => requestGitHubActionsOidcToken({
    env: {}, fetchImpl: async () => { throw new Error("must not fetch"); },
  }), /GITHUB_OIDC_REQUEST_CONTEXT_UNAVAILABLE/);
});
