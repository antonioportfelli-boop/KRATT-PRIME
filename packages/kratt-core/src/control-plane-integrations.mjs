/**
 * Cross-platform source-of-truth catalogue for KRATT control-plane integrations.
 *
 * Descriptive metadata only: no credentials, network calls, persistence,
 * or external side effects. Catalogue operations describe provider-level
 * functions, not adapter grants. Runtime permissions are defined by the
 * concrete adapter capability registry. Historical evidence is not live
 * connection proof; stale records remain CONNECTED_UNVERIFIED.
 */

import { INTEGRATION_STATES, validateIntegrationRecord } from "./integration-registry.mjs";

const providerRecords = [
  {
    integration_id: "lovable",
    name: "Lovable — My Side Project",
    system_role: "customer-control-desk",
    owner_system: "lovable",
    state: "CONNECTED_UNVERIFIED",
    read_operations: ["project.metadata.read", "project.files.read"],
    write_operations: ["draft.create", "draft.update"],
    source_of_truth: "Lovable project API",
    evidence: {
      source: "connector-audit",
      observed_at: "2026-11-29T15:28:46Z",
      reference: "project:559f12c2-8eb6-45a6-861b-e8d7ff6a0bf8",
      note: "Published project observed. Draft send-message route targets main chat; do not infer draft-scoped editing capability.",
    },
    limitations: ["code-change-not-performed", "draft-message-routing-not-supported-by-current-tool"],
  },
  {
    integration_id: "github",
    name: "GitHub — KRATT PRIME",
    system_role: "source-control-and-ci-evidence",
    owner_system: "github",
    state: "CONNECTED_UNVERIFIED",
    read_operations: ["repository.read", "branch.read", "pull-request.read", "commit.read"],
    write_operations: ["branch.create", "file.write", "pull-request.create", "pull-request.merge"],
    source_of_truth: "GitHub repository",
    evidence: {
      source: "github-api",
      observed_at: "2026-11-29T17:30:00Z",
      reference: "repo:antonioportfelli-boop/KRATT-PRIME",
      note: "Repository read and a feature branch create were verified. No file write, merge or deploy was performed in this work packet.",
    },
    limitations: ["full-ci-not-green", "main-write-not-authorized-by-this-record"],
  },
  {
    integration_id: "netlify",
    name: "Netlify — kratt-fabric",
    system_role: "hosting-and-deployment",
    owner_system: "netlify",
    state: "CONNECTED_UNVERIFIED",
    read_operations: ["site.metadata.read", "deploy.metadata.read"],
    write_operations: ["deploy.preview.create", "deploy.production.create"],
    source_of_truth: "Netlify site API",
    evidence: {
      source: "netlify-api-snapshot",
      observed_at: "2026-11-29T05:51:25Z",
      reference: "site:1082c1a5-9e71-43ca-a70d-cf4c1c30c942;deploy:6b0bbd5d59c844d81da81c8d",
      note: "Production deploy state READY; deployed by upload. Git-connected build pipeline has not been verified.",
    },
    limitations: ["git_connected_pipeline_unverified", "snapshot_is_stale_after_observed_at"],
  },
  {
    integration_id: "base44",
    name: "Base44 — 3XTRINITY KRATT Integration Hub",
    system_role: "agent-and-workflow-workbench",
    owner_system: "base44",
    state: "ERROR",
    read_operations: ["app.metadata.read", "branch.metadata.read"],
    write_operations: ["feature-branch.edit"],
    source_of_truth: "Base44 app control plane",
    evidence: {
      source: "base44-app-status",
      observed_at: "2026-11-29T17:30:00Z",
      reference: "app:6ae4bb3a715e6e3a622dc661;branch:feature/kratt-integration-gateway-v1",
      note: "Builder status ERROR. Direct source tools require an eligible Builder plan.",
    },
    limitations: ["builder-error", "direct-source-access-plan-gated"],
  },
  {
    integration_id: "asana",
    name: "Asana — KRATT PRIME programme",
    system_role: "programme-management",
    owner_system: "asana",
    state: "CONNECTED_UNVERIFIED",
    read_operations: ["project.read", "task.read"],
    write_operations: ["task.create", "task.update"],
    source_of_truth: "Asana programme project",
    evidence: {
      source: "asana-api",
      observed_at: "2026-11-29T17:34:56Z",
      reference: "project:1220081688791735",
      note: "Nine integration execution tasks created and two existing audit tasks refreshed.",
    },
    limitations: ["programme-data-not-runtime-state"],
  },
  {
    integration_id: "linear",
    name: "Linear — KRATT PRIME Hybrid Main",
    system_role: "engineering-issue-tracking",
    owner_system: "linear",
    state: "CONNECTED_UNVERIFIED",
    read_operations: ["project.read", "issue.read"],
    write_operations: ["issue.comment", "issue.create", "issue.update"],
    source_of_truth: "Linear engineering project",
    evidence: {
      source: "linear-api",
      observed_at: "2026-11-29T17:34:56Z",
      reference: "issue:STE-109;project:P-STE-4",
      note: "Cross-platform audit comment added to existing connector-inventory issue; issue status unchanged.",
    },
    limitations: ["technical-issue-status-not-build-proof"],
  },
  {
    integration_id: "higgsfield",
    name: "Higgsfield — media generation",
    system_role: "creative-media-provider",
    owner_system: "higgsfield",
    state: "CONNECTED_UNVERIFIED",
    read_operations: ["workspace.read", "project.read"],
    write_operations: ["image.generate", "video.generate"],
    source_of_truth: "Higgsfield workspace",
    evidence: {
      source: "higgsfield-account-metadata",
      observed_at: "2026-11-29T17:20:00Z",
      reference: "workspace:private-free",
      note: "Free workspace, 10 credits, no existing generation project discovered.",
    },
    limitations: ["credit-budget-restricted", "no-generation-performed"],
  },
  {
    integration_id: "parallel",
    name: "Parallel — research and source verification",
    system_role: "research-only",
    owner_system: "parallel",
    state: "DISCOVERED",
    read_operations: ["web.search"],
    write_operations: [],
    source_of_truth: "Parallel search results",
    evidence: {
      source: "tool-catalog",
      observed_at: "2026-11-29T17:20:00Z",
      reference: "tool:mcp__Parallel__web_search",
      note: "Search capability discovered; no external write capability.",
    },
    limitations: ["search-only", "not-an-execution-agent"],
  },
];

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function toPolicyRecord(record) {
  return {
    integration_id: record.integration_id,
    name: record.name,
    state: record.state,
    read_operations: [...record.read_operations],
    write_operations: [...record.write_operations],
  };
}

const records = providerRecords.map((record) => {
  const policyValidation = validateIntegrationRecord(toPolicyRecord(record));
  if (!policyValidation.ok) {
    throw new TypeError("CONTROL_PLANE_CATALOG_INVALID:" + record.integration_id + ":" + policyValidation.errors.join(","));
  }
  if (!INTEGRATION_STATES.includes(record.state)) {
    throw new TypeError("CONTROL_PLANE_STATE_INVALID:" + record.integration_id);
  }
  return deepFreeze({
    ...record,
    read_operations: [...record.read_operations],
    write_operations: [...record.write_operations],
    evidence: { ...record.evidence },
    limitations: [...record.limitations],
  });
});

const byId = new Map(records.map((record) => [record.integration_id, record]));

/** Return an immutable, sanitized catalogue without provider credentials. */
export function listControlPlaneIntegrations() {
  return records;
}

/** Find one provider by stable, lowercase integration identifier. */
export function getControlPlaneIntegration(integrationId) {
  if (typeof integrationId !== "string") return null;
  return byId.get(integrationId.toLowerCase()) ?? null;
}

/**
 * Build a read-only readiness summary.
 * Evidence older than maxAgeMs is marked stale; no implicit network refresh occurs.
 */
export function getControlPlaneReadiness({
  now,
  maxAgeMs = 24 * 60 * 60 * 1000,
} = {}) {
  if (!Number.isFinite(now) || now < 0 ||
      !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1) {
    return Object.freeze({ ok: false, code: "TRUSTED_TIME_AND_MAX_AGE_REQUIRED" });
  }
  const summary = {
    total: records.length,
    byState: Object.fromEntries(INTEGRATION_STATES.map((state) => [state, 0])),
    staleEvidence: [],
    writeEnabled: [],
    readyReadOnly: [],
  };
  for (const record of records) {
    summary.byState[record.state] += 1;
    const observed = Date.parse(record.evidence.observed_at);
    if (!Number.isFinite(observed) || observed > now || now - observed > maxAgeMs) {
      summary.staleEvidence.push(record.integration_id);
    }
    if (record.state === "WRITE_ENABLED") summary.writeEnabled.push(record.integration_id);
    if (record.state === "VERIFIED_READ_ONLY") summary.readyReadOnly.push(record.integration_id);
  }
  return deepFreeze({ ok: true, summary });
}
