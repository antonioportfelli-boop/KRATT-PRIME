import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PrimeStore } from "../../kratt-core/src/prime-store.mjs";
import { createGitHubOidcPrimeStoreLedger } from "./github-oidc-primestore-ledger.mjs";

const DEFAULT_REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const isInside = (root, target) => {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
};
function fail(code) { throw new Error("GITHUB_OIDC_OFFLINE_AUDIT_" + code); }

async function resolveJournalPath(storePath, repositoryRoot) {
  if (typeof storePath !== "string" || !isAbsolute(storePath)) fail("STORE_PATH_MUST_BE_ABSOLUTE");
  const target = resolve(storePath);
  const root = await realpath(repositoryRoot);
  if (isInside(root, target)) fail("STORE_PATH_MUST_BE_OUTSIDE_REPOSITORY");

  const requestedDirectory = resolve(dirname(target));
  let realDirectory;
  try { realDirectory = await realpath(requestedDirectory); }
  catch (error) {
    if (error?.code === "ENOENT") fail("STORE_PARENT_DIRECTORY_NOT_FOUND");
    throw error;
  }
  if (requestedDirectory !== realDirectory) fail("STORE_PARENT_SYMLINK_REJECTED");
  if (isInside(root, realDirectory)) fail("STORE_PATH_MUST_BE_OUTSIDE_REPOSITORY");

  const realTarget = join(realDirectory, target.split(/[\\/]/).at(-1));
  let info;
  try { info = await lstat(realTarget); }
  catch (error) {
    if (error?.code === "ENOENT") fail("STORE_FILE_NOT_FOUND");
    throw error;
  }
  if (info.isSymbolicLink() || !info.isFile()) fail("STORE_FILE_TYPE_REJECTED");
  return realTarget;
}

/**
 * Read-only verification. The journal is opened with a read-only file
 * descriptor and reads remain bound to that descriptor. The ledger append
 * operation is explicitly disabled for this audit path.
 */
export async function runGitHubOidcOfflineLedgerAudit({
  storePath,
  repositoryRoot = DEFAULT_REPOSITORY_ROOT,
} = {}) {
  const journalPath = await resolveJournalPath(storePath, repositoryRoot);
  const store = new PrimeStore({ path: journalPath, readOnly: true });
  try {
    const ledger = createGitHubOidcPrimeStoreLedger({ store, readOnly: true });
    await ledger.open();
    const checked = await ledger.verify();
    const latest = checked.latestReceipt;
    const binding = latest?.binding ?? null;
    return Object.freeze({
      schema: "3xtrinity.github-oidc-offline-ledger-audit/v1",
      status: checked.ledgerReceipts > 0 ? "VERIFIED" : "EMPTY",
      repository: "antonioportfelli-boop/KRATT-PRIME",
      repositoryId: "1440426380",
      journalEntries: checked.journalEntries,
      ledgerReceipts: checked.ledgerReceipts,
      journalHeadHash: checked.journalHeadHash,
      latestReceipt: latest ? Object.freeze({
        receiptId: latest.receiptId,
        bindingDigest: latest.bindingDigest,
        runId: binding.runId,
        runAttempt: binding.runAttempt,
        jobId: binding.jobId,
        artifactId: binding.artifactId,
        artifactDigest: binding.artifactDigest,
        candidateHeadSha: binding.candidateHeadSha,
        recordedAt: latest.recordedAt,
      }) : null,
      networkAccess: false,
      externalWrites: false,
      registryWrites: false,
      journalWrites: false,
      runtimeAuthority: "NONE",
      productionAdmission: "DENY",
    });
  } finally {
    await store.close();
  }
}
