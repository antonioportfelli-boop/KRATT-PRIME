import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  createGitHubActionsOidcVerifier,
  requestGitHubActionsOidcToken,
  GITHUB_ACTIONS_OIDC_AUDIENCE,
  GITHUB_OIDC_POLICY,
} from "../packages/kratt-orchestrator/src/github-actions-oidc.mjs";

function required(name) {
  const value = process.env[name];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("GITHUB_OIDC_CONTEXT_MISSING:" + name);
  }
  return value;
}

async function main() {
  if (process.env.GITHUB_ACTIONS !== "true") {
    throw new Error("GITHUB_OIDC_RUNNER_CONTEXT_REQUIRED");
  }
  const requestUrl = required("ACTIONS_ID_TOKEN_REQUEST_URL");
  const endpoint = new URL(requestUrl);
  console.log("GITHUB_OIDC_REQUEST_ENDPOINT=" + endpoint.protocol + "//" + endpoint.hostname);
  const eventPath = required("GITHUB_EVENT_PATH");
  const event = JSON.parse(await readFile(eventPath, "utf8"));
  const context = {
    eventName: required("GITHUB_EVENT_NAME"),
    repository: required("GITHUB_REPOSITORY"),
    ref: required("GITHUB_REF"),
    sha: required("GITHUB_SHA"),
    workflowRef: required("GITHUB_WORKFLOW_REF"),
    workflow: required("GITHUB_WORKFLOW"),
    runId: required("GITHUB_RUN_ID"),
    runAttempt: required("GITHUB_RUN_ATTEMPT"),
  };

  const token = await requestGitHubActionsOidcToken();
  const verifier = createGitHubActionsOidcVerifier();
  const evidence = await verifier.verify(token, event, context);
  const outputPath = "artifacts/github-oidc/evidence.json";
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, JSON.stringify({
    ...evidence,
    audiencePolicy: GITHUB_ACTIONS_OIDC_AUDIENCE,
    evidenceScope: "GITHUB_ACTIONS_OIDC_PROOF_ONLY",
    remoteRegistryWrite: false,
    secretMaterialPersisted: false,
    exactRepositoryPin: GITHUB_OIDC_POLICY.repositoryId,
  }, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });

  // Only print non-secret verification facts. The bearer request token and JWT
  // are intentionally never emitted or added to the artifact.
  console.log("GITHUB_ACTIONS_OIDC_VERIFICATION=PROVIDER_VERIFIED");
  console.log("GITHUB_REPOSITORY_ID=" + evidence.repositoryId);
  console.log("GITHUB_CANDIDATE_HEAD_SHA=" + evidence.pullRequest.headSha);
  console.log("GITHUB_OIDC_ASSERTION_ID=" + evidence.identityAssertionId);
  console.log("GITHUB_OIDC_TOKEN_SHA256=" + evidence.tokenSha256);
  console.log("GITHUB_OIDC_ARTIFACT=" + outputPath);
}

main().catch(error => {
  // Error identifiers are intentionally fixed and contain no token, URL query,
  // authorization header, response body or database connection material.
  const message = typeof error?.message === "string" &&
    /^[A-Z0-9:_-]{3,100}$/.test(error.message)
      ? error.message : "GITHUB_OIDC_VERIFICATION_FAILED";
  console.error(message);
  process.exitCode = 1;
});