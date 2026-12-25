#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runGitHubOidcIngestion } from "../packages/kratt-orchestrator/src/github-oidc-ingestion-command.mjs";

function safeCode(error) {
  const message = typeof error?.message === "string" ? error.message : "";
  return /^[A-Z0-9_:-]{3,160}$/.test(message) ? message : "UNEXPECTED_FAILURE";
}

try {
  if (process.argv.length !== 2) {
    throw new Error("GITHUB_OIDC_INGESTION_NO_COMMAND_LINE_ARGUMENTS");
  }
  const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const result = await runGitHubOidcIngestion({ repositoryRoot });
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
} catch (error) {
  process.stderr.write(JSON.stringify({
    status: "DENY",
    code: safeCode(error),
    runtimeAuthority: "NONE",
    productionAdmission: "DENY",
  }) + "\n");
  process.exitCode = 1;
}
