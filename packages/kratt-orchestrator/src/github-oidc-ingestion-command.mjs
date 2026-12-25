import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PrimeStore } from "../../kratt-core/src/prime-store.mjs";
import { createGitHubOidcPrimeStoreLedger } from "./github-oidc-primestore-ledger.mjs";
import { createGitHubOidcRestIntake } from "./github-oidc-rest-intake.mjs";

const DEFAULT_REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const NUMERIC = /^[1-9][0-9]{0,19}$/;
const TOKEN = /^[A-Za-z0-9._-]{20,8192}$/;

function fail(code) {
  throw new Error("GITHUB_OIDC_INGESTION_" + code);
}
function inside(root, target) {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
}
function required(env, name, pattern) {
  const value = env[name];
  if (typeof value !== "string" || !pattern.test(value)) fail(name + "_INVALID");
  return value;
}
async function resolveSafeStorePath(pathValue, repositoryRoot) {
  if (typeof pathValue !== "string" || pathValue.length < 1 || !isAbsolute(pathValue)) {
    fail("STORE_PATH_MUST_BE_ABSOLUTE");
  }
  const target = resolve(pathValue);
  const root = await realpath(repositoryRoot);
  if (inside(root, target)) fail("STORE_PATH_MUST_BE_OUTSIDE_REPOSITORY");
  let realDirectory;
  try {
    realDirectory = await realpath(dirname(target));
  } catch (error) {
    if (error?.code === "ENOENT") fail("STORE_PARENT_DIRECTORY_REQUIRED");
    throw error;
  }
  if (inside(root, realDirectory)) fail("STORE_PATH_MUST_BE_OUTSIDE_REPOSITORY");
  const resolvedTarget = join(realDirectory, target.split(/[\\/]/).at(-1));
  try {
    const fileInfo = await lstat(resolvedTarget);
    if (fileInfo.isSymbolicLink() || !fileInfo.isFile()) fail("STORE_FILE_TYPE_REJECTED");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  return resolvedTarget;
}

/**
 * Operator-owned, one-shot GitHub Actions OIDC intake.
 *
 * Required environment:
 *   GITHUB_TOKEN or GH_TOKEN      short-lived token with repository Actions: read
 *   KRATT_OIDC_RUN_ID             exact workflow run ID
 *   KRATT_OIDC_RUN_ATTEMPT        exact workflow run attempt
 *   KRATT_OIDC_JOB_ID             exact OIDC proof job/check-run ID
 *   KRATT_OIDC_PRIMESTORE_PATH    absolute journal path OUTSIDE the git checkout
 *
 * No token is accepted as a command-line argument. Credential environment
 * entries are removed from the supplied environment immediately after capture.
 */
export async function runGitHubOidcIngestion({
  env = process.env,
  repositoryRoot = DEFAULT_REPOSITORY_ROOT,
  fetchImpl = globalThis.fetch,
  nowSignal,
  now = () => new Date().toISOString(),
} = {}) {
  if (!env || typeof env !== "object" || typeof fetchImpl !== "function" ||
      typeof now !== "function") throw new TypeError("GITHUB_OIDC_INGESTION_CONFIGURATION_INVALID");

  let token = env.GITHUB_TOKEN ?? env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  delete env.GH_TOKEN;
  if (typeof token !== "string" || !TOKEN.test(token)) {
    token = undefined;
    fail("READ_TOKEN_REQUIRED");
  }

  try {
    const runId = required(env, "KRATT_OIDC_RUN_ID", NUMERIC);
    const runAttempt = required(env, "KRATT_OIDC_RUN_ATTEMPT", NUMERIC);
    const jobId = required(env, "KRATT_OIDC_JOB_ID", NUMERIC);
    const storePath = await resolveSafeStorePath(
      env.KRATT_OIDC_PRIMESTORE_PATH,
      repositoryRoot,
    );

    const store = new PrimeStore({ path: storePath });
    const ledger = createGitHubOidcPrimeStoreLedger({ store, now });
    await ledger.open();

    const intake = createGitHubOidcRestIntake({
      getAccessToken: async () => token,
      ledger,
      fetchImpl,
      ...(nowSignal ? { nowSignal } : {}),
    });
    const result = await intake.recordFromRun({ runId, runAttempt, jobId });
    if (!result || !["RECORDED", "DUPLICATE"].includes(result.status) ||
        !/^[a-f0-9]{64}$/.test(result.receiptId ?? "") ||
        !/^[a-f0-9]{64}$/.test(result.bindingDigest ?? "")) {
      fail("RECEIPT_NOT_CONFIRMED");
    }

    const checked = await ledger.verify();
    return Object.freeze({
      schema: "3xtrinity.github-oidc-operator-ingestion/v1",
      status: result.status,
      duplicate: result.duplicate === true,
      repository: intake.repository,
      repositoryId: intake.repositoryId,
      runId,
      runAttempt,
      jobId,
      artifactId: result.artifactId,
      artifactDigest: result.artifactDigest,
      evidenceSha256: result.evidenceSha256,
      receiptId: result.receiptId,
      bindingDigest: result.bindingDigest,
      journalEntries: checked.journalEntries,
      ledgerReceipts: checked.ledgerReceipts,
      journalHeadHash: checked.journalHeadHash,
      runtimeAuthority: "NONE",
      productionAdmission: "DENY",
    });
  } finally {
    token = undefined;
  }
}
