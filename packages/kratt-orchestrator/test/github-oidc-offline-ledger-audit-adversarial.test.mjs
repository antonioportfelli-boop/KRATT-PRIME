import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile, symlink, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrimeStore } from "../../kratt-core/src/prime-store.mjs";
import { createGitHubOidcPrimeStoreLedger } from "../src/github-oidc-primestore-ledger.mjs";
import { runGitHubOidcOfflineLedgerAudit } from "../src/github-oidc-offline-ledger-audit.mjs";

const RUN = "51733606479", JOB = "159928079684", ARTIFACT = "17828122903";
const HEAD = "3c20adb5c175ef61b581baf0c7b7085d65e9a080";
const MERGE = "739605394fd7d573c711a0a016e8473f505b9168";

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "kratt-offline-hostile-"));
  const checkout = join(root, "checkout");
  const state = join(root, "state");
  await mkdir(checkout);
  await mkdir(state);
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, checkout, state, path: join(state, "ledger.ndjson") };
}
const evidence = () => ({
  schema: "3xtrinity.github-actions-oidc-evidence/v1", provider: "github",
  verification: "PROVIDER_VERIFIED", identityAssertionId: "github-oidc:" + "a".repeat(64),
  tokenSha256: "b".repeat(64), signingKeyId: "github-key", signatureAlgorithm: "RS256",
  repository: "antonioportfelli-boop/KRATT-PRIME", repositoryId: "1440426380",
  repositoryOwnerId: "301587961", issuer: "https://token.actions.githubusercontent.com",
  audience: "3xtrinity://kratt-prime/federation/v26.1",
  subject: "repo:antonioportfelli-boop/KRATT-PRIME:pull_request",
  eventName: "pull_request", workflow: "CI",
  workflowRef: "antonioportfelli-boop/KRATT-PRIME/.github/workflows/ci.yml@refs/pull/203/merge",
  runId: RUN, runAttempt: "1", checkRunId: JOB, runnerEnvironment: "github-hosted",
  mergeRef: "refs/pull/203/merge", mergeSha: MERGE,
  pullRequest: {
    number: 203, headBranch: "work/v26.1/github-oidc-provenance-20261225", headSha: HEAD,
    baseBranch: "work/v26/federated-repository-evidence-20261225",
    baseSha: "da95c9da369904249adbb770130fca5e4b9ce0ee",
  },
  issuedAt: "2026-12-25T05:40:00.000Z", expiresAt: "2026-12-25T05:50:00.000Z",
  verifiedAt: "2026-12-25T05:40:05.000Z", runtimeAuthority: "NONE", productionAdmission: "DENY",
  audiencePolicy: "3xtrinity://kratt-prime/federation/v26.1",
  evidenceScope: "GITHUB_ACTIONS_OIDC_PROOF_ONLY",
  remoteRegistryWrite: false, secretMaterialPersisted: false, exactRepositoryPin: "1440426380",
});
const run = () => ({
  id: Number(RUN), run_attempt: 1, status: "completed", conclusion: "success",
  event: "pull_request", head_branch: "work/v26.1/github-oidc-provenance-20261225",
  head_sha: HEAD, path: ".github/workflows/ci.yml", name: "CI",
  repository: { id: 1440426380, full_name: "antonioportfelli-boop/KRATT-PRIME" },
  head_repository: { id: 1440426380, full_name: "antonioportfelli-boop/KRATT-PRIME" },
});
const job = () => ({
  id: Number(JOB), run_id: Number(RUN), name: "GitHub Actions OIDC source identity proof",
  status: "completed", conclusion: "success", head_sha: HEAD,
});
const artifact = () => ({
  id: Number(ARTIFACT), name: "github-oidc-provenance-" + RUN, expired: false,
  digest: "sha256:" + "d".repeat(64),
  workflow_run: {
    id: Number(RUN), repository_id: 1440426380, head_repository_id: 1440426380,
    head_branch: "work/v26.1/github-oidc-provenance-20261225", head_sha: HEAD,
  },
});
async function appendValid(path) {
  const ledger = createGitHubOidcPrimeStoreLedger({
    store: new PrimeStore({ path }), now: () => Date.parse("2026-12-25T06:00:00.000Z"),
  });
  await ledger.open();
  return ledger.record({ evidence: evidence(), run: run(), job: job(), artifact: artifact() });
}
const audit = f => runGitHubOidcOfflineLedgerAudit({ storePath: f.path, repositoryRoot: f.checkout });
async function rejectWithoutMutation(f, pattern) {
  const before = await readFile(f.path);
  const first = await audit(f).then(() => "UNEXPECTED_PASS", error => error.message);
  const second = await audit(f).then(() => "UNEXPECTED_PASS", error => error.message);
  assert.notEqual(first, "UNEXPECTED_PASS");
  assert.equal(first, second, "failure code must be deterministic");
  if (pattern) assert.match(first, pattern);
  assert.deepEqual(await readFile(f.path), before, "audit must not rewrite or repair the journal");
}

test("offline audit uses no fetch, ignores inherited tokens and preserves bytes", async t => {
  const f = await setup(t);
  await appendValid(f.path);
  const before = await readFile(f.path);
  const oldFetch = globalThis.fetch;
  const env = {
    github: process.env.GITHUB_TOKEN, gh: process.env.GH_TOKEN,
    proxy: process.env.HTTPS_PROXY,
  };
  let networkCalls = 0;
  try {
    process.env.GITHUB_TOKEN = "fixture-not-a-secret";
    process.env.GH_TOKEN = "fixture-not-a-secret";
    process.env.HTTPS_PROXY = "http://127.0.0.1:9";
    globalThis.fetch = async () => { networkCalls++; throw new Error("NETWORK_FORBIDDEN"); };
    const first = await audit(f);
    const second = await audit(f);
    assert.equal(first.status, "VERIFIED");
    assert.deepEqual(first, second);
    assert.equal(networkCalls, 0);
    assert.equal(first.networkAccess, false);
    assert.equal(first.journalWrites, false);
    assert.equal(first.externalWrites, false);
    assert.equal(first.registryWrites, false);
    assert.equal(first.runtimeAuthority, "NONE");
    assert.equal(first.productionAdmission, "DENY");
    assert.deepEqual(await readFile(f.path), before);
  } finally {
    globalThis.fetch = oldFetch;
    if (env.github === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = env.github;
    if (env.gh === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = env.gh;
    if (env.proxy === undefined) delete process.env.HTTPS_PROXY; else process.env.HTTPS_PROXY = env.proxy;
  }
});

test("offline audit returns EMPTY for an existing empty journal without mutation", async t => {
  const f = await setup(t);
  await writeFile(f.path, "");
  const result = await audit(f);
  assert.equal(result.status, "EMPTY");
  assert.equal(result.journalEntries, 0);
  assert.equal(result.ledgerReceipts, 0);
  assert.deepEqual(await readFile(f.path), Buffer.alloc(0));
});

test("missing, directory, repository-local, symlinked file and symlinked parent are denied", async t => {
  const f = await setup(t);
  await writeFile(f.path, "");
  await assert.rejects(runGitHubOidcOfflineLedgerAudit({
    storePath: join(f.state, "missing.ndjson"), repositoryRoot: f.checkout,
  }), /STORE_FILE_NOT_FOUND/);
  await assert.rejects(runGitHubOidcOfflineLedgerAudit({
    storePath: f.checkout, repositoryRoot: f.checkout,
  }), /STORE_PATH_MUST_BE_OUTSIDE_REPOSITORY|STORE_FILE_TYPE_REJECTED/);
  await assert.rejects(runGitHubOidcOfflineLedgerAudit({
    storePath: join(f.checkout, "inside.ndjson"), repositoryRoot: f.checkout,
  }), /STORE_PATH_MUST_BE_OUTSIDE_REPOSITORY/);

  const linkedFile = join(f.state, "linked.ndjson");
  await symlink(f.path, linkedFile);
  await assert.rejects(audit({ ...f, path: linkedFile }), /STORE_FILE_TYPE_REJECTED/);

  const linkedDirectory = join(f.root, "linked-state");
  await symlink(f.state, linkedDirectory);
  await assert.rejects(runGitHubOidcOfflineLedgerAudit({
    storePath: join(linkedDirectory, "ledger.ndjson"), repositoryRoot: f.checkout,
  }), /STORE_PARENT_SYMLINK_REJECTED/);
});

test("tampered journal fails closed deterministically and cannot be auto-repaired", async t => {
  const f = await setup(t);
  await appendValid(f.path);
  const raw = await readFile(f.path, "utf8");
  await writeFile(f.path, raw.replace('"artifactDigest":"' + "d".repeat(64) + '"',
    '"artifactDigest":"' + "e".repeat(64) + '"'));
  await rejectWithoutMutation(f, /STORE_JOURNAL_INTEGRITY_FAILURE|STORE_JOURNAL_CORRUPT/);
});

test("invalid receipt schema and secret-bearing receipt fields are rejected", async t => {
  const f = await setup(t);
  const store = new PrimeStore({ path: f.path });
  await store.open();
  await store.put({
    idempotencyKey: "invalid-receipt", key: "github.oidc.binding",
    value: { schemaVersion: "attacker/v1", receiptId: "a".repeat(64), password: "redacted-test-fixture" },
  });
  await rejectWithoutMutation(f, /GITHUB_OIDC_PRIMESTORE_/);
});

test("read-only ledger mode rejects append and creates no writer lock", async t => {
  const f = await setup(t);
  await writeFile(f.path, "");
  const store = new PrimeStore({ path: f.path, readOnly: true });
  const ledger = createGitHubOidcPrimeStoreLedger({ store, readOnly: true });
  try {
    await ledger.open();
    await assert.rejects(ledger.record({}), /GITHUB_OIDC_PRIMESTORE_READ_ONLY_MODE/);
    await ledger.verify();
  } finally { await store.close(); }
  await assert.rejects(lstat(f.path + ".writer-lock"), { code: "ENOENT" });
  assert.deepEqual(await readFile(f.path), Buffer.alloc(0));
});
