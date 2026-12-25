import test from "node:test";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile, symlink, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PrimeStore } from "../../kratt-core/src/prime-store.mjs";
import { createGitHubOidcPrimeStoreLedger } from "../src/github-oidc-primestore-ledger.mjs";
import { runGitHubOidcOfflineLedgerAudit } from "../src/github-oidc-offline-ledger-audit.mjs";
import { verifyGitHubOidcArtifactBinding } from "../src/github-oidc-evidence-binding.mjs";

const RUN = "51733606479", JOB = "159928079684", ARTIFACT = "17828122903";
const HEAD = "3c20adb5c175ef61b581baf0c7b7085d65e9a080";
const MERGE = "739605394fd7d573c711a0a016e8473f505b9168";
const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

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
const digest = value => createHash("sha256").update(value).digest("hex");
function bindingInput({ assertion = "a", runId = RUN, jobId = JOB, artifactId = ARTIFACT, artifactDigest = "d".repeat(64) } = {}) {
  const e = evidence();
  e.identityAssertionId = "github-oidc:" + assertion.repeat(64);
  e.runId = String(runId);
  e.checkRunId = String(jobId);
  const r = run();
  r.id = Number(runId);
  const j = job();
  j.id = Number(jobId);
  j.run_id = Number(runId);
  const a = artifact();
  a.id = Number(artifactId);
  a.name = "github-oidc-provenance-" + runId;
  a.digest = "sha256:" + artifactDigest;
  a.workflow_run.id = Number(runId);
  return { evidence: e, run: r, job: j, artifact: a };
}
function makeReceipt(input) {
  const binding = verifyGitHubOidcArtifactBinding({
    ...input,
    now: () => Date.parse("2026-12-25T06:00:00.000Z"),
  });
  const bindingDigest = binding.bindingDigest;
  return {
    schemaVersion: "3xtrinity.github-actions-oidc-primestore-receipt/v1",
    receiptId: digest("github-oidc-binding\n" + bindingDigest),
    bindingDigest,
    binding,
    recordedAt: "2026-12-25T06:00:00.000Z",
  };
}
async function appendReceipts(path, inputs) {
  const store = new PrimeStore({ path });
  await store.open();
  for (const input of inputs) {
    const receipt = makeReceipt(input);
    await store.put({
      idempotencyKey: "github-oidc-binding:" + receipt.receiptId,
      key: "github.oidc.binding",
      value: receipt,
    });
  }
}
async function rehashSingleRecord(path, mutate) {
  const records = (await readFile(path, "utf8")).trimEnd().split("\n");
  assert.equal(records.length, 1);
  const entry = JSON.parse(records[0]);
  mutate(entry.value);
  const payload = {
    sequence: entry.sequence,
    id: entry.id,
    key: entry.key,
    value: entry.value,
    previousHash: entry.previousHash,
  };
  entry.hash = digest(JSON.stringify(payload));
  await writeFile(path, JSON.stringify(entry) + "\n", "utf8");
}

async function rejectWithoutMutation(f, pattern) {
  const before = await readFile(f.path);
  const oldFetch = globalThis.fetch;
  const oldGithub = process.env.GITHUB_TOKEN;
  const oldGh = process.env.GH_TOKEN;
  let networkCalls = 0;
  try {
    process.env.GITHUB_TOKEN = "fixture-not-a-secret";
    process.env.GH_TOKEN = "fixture-not-a-secret";
    globalThis.fetch = async () => { networkCalls++; throw new Error("NETWORK_FORBIDDEN"); };
    const first = await audit(f).then(() => "UNEXPECTED_PASS", error => error.message);
    const second = await audit(f).then(() => "UNEXPECTED_PASS", error => error.message);
    assert.notEqual(first, "UNEXPECTED_PASS");
    assert.equal(first, second, "failure code must be deterministic");
    if (pattern) assert.match(first, pattern);
    assert.equal(networkCalls, 0, "offline audit must not issue a network request");
    assert.deepEqual(await readFile(f.path), before, "failed audit must not mutate or repair the journal");
  } finally {
    globalThis.fetch = oldFetch;
    if (oldGithub === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = oldGithub;
    if (oldGh === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = oldGh;
  }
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


test("offline audit rejects invalid binding and receipt digests without repairing bytes", async t => {
  const cases = [
    ["binding digest", value => { value.binding.bindingDigest = "e".repeat(64); },
      /GITHUB_OIDC_PRIMESTORE_BINDING_DIGEST_INVALID/],
    ["receipt digest", value => { value.receiptId = "f".repeat(64); },
      /GITHUB_OIDC_PRIMESTORE_RECEIPT_DIGEST_INVALID/],
  ];
  for (const [name, mutate, pattern] of cases) {
    const f = await setup(t);
    await appendValid(f.path);
    await rehashSingleRecord(f.path, mutate);
    await rejectWithoutMutation(f, pattern);
  }
});

test("offline audit rebuilds assertion, run/job and artifact equivocation indexes", async t => {
  const cases = [
    ["assertion", [
      bindingInput({ assertion: "a", artifactDigest: "d".repeat(64) }),
      bindingInput({ assertion: "a", artifactDigest: "e".repeat(64) }),
    ], /GITHUB_OIDC_PRIMESTORE_ASSERTION_EQUIVOCATION/],
    ["run/job", [
      bindingInput({ assertion: "a" }),
      bindingInput({ assertion: "c", artifactId: "17828122904" }),
    ], /GITHUB_OIDC_PRIMESTORE_RUN_REPLAY_EQUIVOCATION/],
    ["artifact", [
      bindingInput({ assertion: "a" }),
      bindingInput({
        assertion: "c", runId: "51733606480", jobId: "159928079685",
        artifactId: ARTIFACT, artifactDigest: "e".repeat(64),
      }),
    ], /GITHUB_OIDC_PRIMESTORE_ARTIFACT_EQUIVOCATION/],
  ];
  for (const [name, inputs, pattern] of cases) {
    const f = await setup(t);
    await appendReceipts(f.path, inputs);
    await rejectWithoutMutation(f, pattern);
  }
});

test("offline audit rejects duplicate journal identities and external non-regular targets", async t => {
  const f = await setup(t);
  await appendValid(f.path);
  const record = (await readFile(f.path, "utf8")).trimEnd();
  await writeFile(f.path, record + "\n" + record + "\n", "utf8");
  await rejectWithoutMutation(f, /STORE_JOURNAL_INTEGRITY_FAILURE/);
  await assert.rejects(runGitHubOidcOfflineLedgerAudit({
    storePath: f.state,
    repositoryRoot: f.checkout,
  }), /STORE_FILE_TYPE_REJECTED/);
});

test("concurrent read-only auditors agree and malformed stale writer lock is untouched", async t => {
  const f = await setup(t);
  await appendValid(f.path);
  const lockPath = f.path + ".writer-lock";
  await writeFile(lockPath, "not-json-and-not-recovered", "utf8");
  const journalBefore = await readFile(f.path);
  const lockBefore = await readFile(lockPath);
  const [left, right] = await Promise.all([audit(f), audit(f)]);
  assert.deepEqual(left, right);
  assert.equal(left.status, "VERIFIED");
  assert.deepEqual(await readFile(f.path), journalBefore);
  assert.deepEqual(await readFile(lockPath), lockBefore);
});

test("missing parent directory is denied without creating it", async t => {
  const f = await setup(t);
  const missing = join(f.root, "missing", "ledger.ndjson");
  await assert.rejects(runGitHubOidcOfflineLedgerAudit({
    storePath: missing,
    repositoryRoot: f.checkout,
  }), /STORE_PARENT_DIRECTORY_NOT_FOUND/);
  await assert.rejects(lstat(join(f.root, "missing")), { code: "ENOENT" });
});


test("npm run kratt:oidc:audit verifies an existing journal with tokens and proxy variables present", async t => {
  const f = await setup(t);
  await appendValid(f.path);
  const before = await readFile(f.path);
  const child = spawnSync("npm", ["--silent", "run", "kratt:oidc:audit"], {
    cwd: REPOSITORY_ROOT,
    env: {
      ...process.env,
      KRATT_OIDC_PRIMESTORE_PATH: f.path,
      GITHUB_TOKEN: "fixture-not-a-secret",
      GH_TOKEN: "fixture-not-a-secret",
      HTTPS_PROXY: "http://127.0.0.1:9",
    },
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(child.error, undefined, child.error?.message);
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout.trim());
  assert.equal(result.schema, "3xtrinity.github-oidc-offline-ledger-audit/v1");
  assert.equal(result.status, "VERIFIED");
  assert.equal(result.networkAccess, false);
  assert.equal(result.externalWrites, false);
  assert.equal(result.registryWrites, false);
  assert.equal(result.journalWrites, false);
  assert.equal(result.runtimeAuthority, "NONE");
  assert.equal(result.productionAdmission, "DENY");
  assert.equal(child.stdout.includes("fixture-not-a-secret"), false);
  assert.deepEqual(await readFile(f.path), before);
});
