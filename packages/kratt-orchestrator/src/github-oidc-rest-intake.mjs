import { createGitHubActionsRestReadAdapter } from "./github-actions-rest-read-adapter.mjs";
import { createGitHubOidcHostEvidenceReader } from "./github-oidc-host-evidence-reader.mjs";

/**
 * One-call composition for V26.1 -> V26.2 -> V26.3 -> V26.4 evidence intake.
 * The host supplies a short-lived Actions: read token through getAccessToken;
 * all REST calls are pinned to the KRATT PRIME repository.
 */
export function createGitHubOidcRestIntake({
  getAccessToken,
  ledger,
  fetchImpl = globalThis.fetch,
  nowSignal,
  limits,
} = {}) {
  if (!ledger || typeof ledger.record !== "function") {
    throw new TypeError("GITHUB_OIDC_REST_INTAKE_LEDGER_REQUIRED");
  }
  const transport = createGitHubActionsRestReadAdapter({
    getAccessToken,
    fetchImpl,
    ...(nowSignal ? { nowSignal } : {}),
  });
  const reader = createGitHubOidcHostEvidenceReader({
    readWorkflowRun: transport.readWorkflowRun,
    readWorkflowRunJobs: transport.readWorkflowRunJobs,
    readWorkflowRunArtifacts: transport.readWorkflowRunArtifacts,
    downloadWorkflowArtifact: transport.downloadWorkflowArtifact,
    ledger,
    ...(limits ? { limits } : {}),
  });
  return Object.freeze({
    recordFromRun: reader.recordFromRun,
    repository: transport.repository,
    repositoryId: transport.repositoryId,
    apiVersion: transport.apiVersion,
    permissionRequired: transport.permissionRequired,
    mode: "READ_ONLY_GITHUB_ACTIONS_EVIDENCE_INTAKE",
    externalWrites: false,
    registryWrites: false,
    runtimeAuthority: "NONE",
    productionAdmission: "DENY",
  });
}
