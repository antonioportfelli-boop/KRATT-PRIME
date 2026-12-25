#!/usr/bin/env node
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bundlePath = path.join(root, "packages/kratt-orchestrator/fixtures/goliath-wp05-pg17/source-snapshot.json");
const outputRoot = path.join(root, "artifacts/goliath-wp05/source");
const expectedPaths = [
  "db/migrations/0001_control_plane_authority_v1.sql",
  "db/migrations/0002_control_plane_trust_gateway_v1.sql",
  "db/migrations/0003_authenticated_runtime_principals_and_revocation_v25_6.sql",
  "db/migrations/0004_federated_repository_evidence_v26.sql",
  "tests/control-plane-authority-pg17.sql",
  "tests/control-plane-trust-pg17.sql",
  "tests/control-plane-concurrency.sh",
  "tests/control-plane-trust-concurrency.sh",
  "tests/wp05-v256-authenticated-caller-pg17.sql",
  "tests/wp05-v256-revocation-races.sh",
  "tests/wp05-v26-federated-repository-evidence-pg17.sql",
];

async function main() {
  const bundle = JSON.parse(await readFile(bundlePath, "utf8"));
  if (bundle.schemaVersion !== "3xtrinity.goliath-wp05-pg17-source-snapshot/v1" ||
      bundle.source?.provider !== "gitlab" ||
      bundle.source?.projectId !== "86121543" ||
      bundle.source?.projectPath !== "goliath-os1/goliath-os" ||
      bundle.source?.branch !== "work/v25.6/wp05-authenticated-caller-revocation-20261225" ||
      bundle.source?.commitSha !== "5e662d69ed70e54ac169b7c6e3fc3d905b5142b9" ||
      bundle.source?.authority !== "GITLAB_SOURCE_OF_TRUTH" ||
      bundle.writePolicy?.repositorySourceMutations !== false ||
      bundle.writePolicy?.productionDatabase !== false ||
      bundle.writePolicy?.runtimeAuthority !== "NONE" ||
      bundle.writePolicy?.productionAdmission !== "DENY" ||
      !Array.isArray(bundle.files) || bundle.files.length !== expectedPaths.length) {
    throw new Error("GOLIATH_SOURCE_BUNDLE_PIN_INVALID");
  }

  const actualPaths = bundle.files.map(item => item?.path);
  if (JSON.stringify([...actualPaths].sort()) !== JSON.stringify([...expectedPaths].sort()) ||
      new Set(actualPaths).size !== expectedPaths.length) {
    throw new Error("GOLIATH_SOURCE_BUNDLE_FILE_SET_INVALID");
  }

  await mkdir(outputRoot, { recursive: true });
  const aggregate = createHash("sha256");
  for (const entry of bundle.files) {
    if (typeof entry.content !== "string" || entry.content.length === 0 ||
        !Number.isSafeInteger(entry.gitlabSize) || entry.gitlabSize < 1 ||
        entry.gitlabFileCommit !== bundle.source.commitSha ||
        !/^[a-f0-9]{40}$/.test(entry.gitlabBlobId ?? "") ||
        !/^[a-f0-9]{64}$/.test(entry.gitlabContentSha256 ?? "") ||
        entry.path.includes("..") || path.isAbsolute(entry.path)) {
      throw new Error("GOLIATH_SOURCE_BUNDLE_ENTRY_INVALID");
    }
    const absolute = path.resolve(outputRoot, entry.path);
    if (!absolute.startsWith(outputRoot + path.sep)) {
      throw new Error("GOLIATH_SOURCE_BUNDLE_PATH_ESCAPE");
    }
    const bytes = Buffer.from(entry.content, "utf8");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const gitBlobSha = createHash("sha1")
      .update("blob " + bytes.length + "\0")
      .update(bytes)
      .digest("hex");
    if (bytes.length !== entry.gitlabSize || sha256 !== entry.gitlabContentSha256 ||
        gitBlobSha !== entry.gitlabBlobId) {
      throw new Error("GITLAB_SOURCE_BLOB_DIGEST_MISMATCH:" + entry.path);
    }
    aggregate.update(entry.path).update("\0").update(bytes).update("\0");
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, bytes, { mode: 0o600 });
  }

  const attestation = {
    schema: "3xtrinity.goliath-wp05-source-snapshot-attestation/v1",
    sourceProjectId: bundle.source.projectId,
    sourceProjectPath: bundle.source.projectPath,
    sourceBranch: bundle.source.branch,
    sourceCommitSha: bundle.source.commitSha,
    filesExtracted: bundle.files.length,
    snapshotSha256: aggregate.digest("hex"),
    gitlabIsSourceOfTruth: true,
    databaseScope: "DISPOSABLE_CI_ONLY",
    runtimeAuthority: "NONE",
    productionAdmission: "DENY",
  };
  await writeFile(
    path.join(root, "artifacts/goliath-wp05/source-snapshot-attestation.json"),
    JSON.stringify(attestation, null, 2) + "\n",
    { mode: 0o600 },
  );
  process.stdout.write("GOLIATH_WP05_SNAPSHOT_EXTRACTED " + JSON.stringify(attestation) + "\n");
}

main().catch(error => {
  process.stderr.write("GOLIATH_WP05_SNAPSHOT_DENY " +
    (error?.message ?? "UNKNOWN") + "\n");
  process.exitCode = 1;
});
