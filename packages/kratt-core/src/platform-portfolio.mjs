/** Audited 3XTRINITY repository and integration-readiness snapshot.
 * Descriptive only: never authenticates, resolves credentials, deploys or writes externally.
 */
export const PORTFOLIO_SCHEMA = "3xtrinity.platform-portfolio.v1";
export const MATURITY = Object.freeze({ CORE: "CORE", ACTIVE: "ACTIVE_APPLICATION", PROTOTYPE: "PROTOTYPE", EXPERIMENTAL: "EXPERIMENTAL" });
export const READINESS = Object.freeze({ DOCUMENTED: "DOCUMENTED_ONLY", CONTRACT: "CONTRACT_IN_PROGRESS", DEMO: "DEMO_ONLY", READ_ONLY: "VERIFIED_READ_ONLY", WRITE: "WRITE_ENABLED", DISABLED: "DISABLED" });
export const OPERATION = Object.freeze({ READ: "READ", WRITE: "EXTERNAL_WRITE", DESTRUCTIVE: "DESTRUCTIVE_WRITE" });
const idPattern = /^[a-z][a-z0-9-]{1,63}$/;
const repoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const secretKey = /(^|[_-])(api.?key|access.?token|refresh.?token|password|private.?key|client.?secret|authorization)$/i;
const freeze = value => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
};
const hasSecretKey = value => Array.isArray(value) ? value.some(hasSecretKey) :
  !!value && typeof value === "object" && Object.entries(value).some(([key, child]) => secretKey.test(key) || hasSecretKey(child));

export const PLATFORM_PORTFOLIO = freeze({
  schemaVersion: PORTFOLIO_SCHEMA,
  observedAt: "2026-12-03",
  reviewScope: "Connected GitHub visibility; not a complete private-organization audit",
  systems: [
    {
      id: "kratt-prime",
      name: "KRATT PRIME — personal fork / integration development candidate",
      repository: "antonioportfelli-boop/KRATT-PRIME",
      defaultBranch: "main",
      sourceHeadSha: "8d49c5c3bc79bb3c77539c15430aa0ec565c5006",
      sourceRelationship: "PERSONAL_FORK_OF_ORGANIZATION_REPOSITORY",
      canonicalDecision: "OWNER_DECISION_REQUIRED",
      canonicalRole: "INTEGRATION_AND_GOVERNANCE_DEVELOPMENT_CANDIDATE",
      developmentBranches: [
        "feature/wave7-post-merge-stabilization-2026-12-03",
        "feature/wave8-live-staging-connectors-v1",
        "feature/wave8-staging-runtime-composition-v1"
      ],
      maturity: MATURITY.CORE,
      evidence: [
        "packages/kratt-core/src",
        "packages/kratt-runtime/src",
        "packages/kratt-orchestrator/src",
        "packages/kratt-core/test",
        "products/kratt-prime-console"
      ],
      caveats: [
        "Personal main is a fork and is not declared the sole canonical KRATT PRIME repository.",
        "The repository root Vite application is AURA; KRATT PRIME Console is a separate loopback-only application under products/kratt-prime-console.",
        "The package portfolio records a source snapshot and does not prove a live provider connection."
      ]
    },
    {
      id: "kratt-prime-org",
      name: "KRATT PRIME — organization repository",
      repository: "3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME",
      defaultBranch: "main",
      sourceHeadSha: "e0f1510e4aec2c2437404b7c88030a189fb5a340",
      sourceRelationship: "ORGANIZATION_REPOSITORY_AND_PARENT_OF_PERSONAL_FORK",
      canonicalDecision: "OWNER_DECISION_REQUIRED",
      canonicalRole: "BROAD_RUNTIME_AND_PLATFORM_IMPLEMENTATION_CANDIDATE",
      developmentBranches: [],
      maturity: MATURITY.CORE,
      evidence: [
        "packages/kratt-core/src",
        "packages/kratt-runtime/src",
        "packages/goliath-kernel",
        "programs/web",
        "programs/telegram"
      ],
      caveats: [
        "The organization main history diverges from the personal fork; do not merge or copy the trees wholesale.",
        "Contains distinct runtime, phase-upgrade, CHIRO-X and ARTHAUSE implementation paths that are absent from the personal main tree snapshot."
      ]
    },
    {
      id: "kratt-fabric",
      name: "KRATT FABRIC — My Side Project customer application",
      repository: "ARHIDEKT/my-side-project",
      defaultBranch: "main",
      sourceHeadSha: "48c1e41c1a84bdf5e4d575afc63e75fa7182eab8",
      sourceRelationship: "GITLAB_CUSTOMER_APPLICATION",
      canonicalDecision: "CANONICAL_FOR_CURRENT_CUSTOMER_APPLICATION",
      canonicalRole: "CUSTOMER_FACING_CONTROL_PLANE",
      developmentBranches: ["feature/p0-ci-truth-gates-2026-12-02"],
      maturity: MATURITY.ACTIVE,
      evidence: [
        "src/lib/kratt",
        "src/lib/kratt-status.functions.ts",
        "src/routes/pandora.tsx",
        "drizzle/migrations/0010_pandora_ledger.sql",
        "src/lib/platform/edgeflow-engine.ts"
      ],
      caveats: [
        "main is protected. MR !49 is still Draft; its exact HEAD pipeline passed with a non-blocking formatting-debt warning.",
        "Supabase RLS and cross-tenant isolation have not been independently verified.",
        "Lovable source alignment is last-known, not freshly revalidated in this snapshot."
      ]
    },
    {
      id: "goliath-os",
      name: "GOLIATH OS",
      repository: "goliath-os1/goliath-os",
      defaultBranch: "main",
      sourceHeadSha: "636062af523c4c27ba0c747b77b822c2163c1844",
      sourceRelationship: "INDEPENDENT_PRIVATE_GITLAB_REPOSITORY",
      canonicalDecision: "CANONICAL_REPOSITORY_OBSERVED",
      canonicalRole: "HOST_AND_OPERATIONAL_INTELLIGENCE_PRODUCT",
      developmentBranches: ["feat/kratt-prime-core-frame9-bridge"],
      maturity: MATURITY.ACTIVE,
      evidence: [
        ".3xtrinity/repo-control.json",
        ".3xtrinity/network-registry.json",
        "src/privacy",
        "schemas",
        "scripts/repo-control-plane.mjs",
        "test"
      ],
      caveats: [
        "The bridge branch has a passing historical pipeline but is not a verified live KRATT host connection.",
        "packages/goliath-kernel inside KRATT PRIME is a separate experimental component and is not this GOLIATH OS repository."
      ]
    },
    {
      id: "steel",
      name: "STEEL",
      repository: "3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-",
      defaultBranch: "main",
      sourceHeadSha: "12fe999789fe7c415baa6a09139a95d8e3f4acc7",
      sourceRelationship: "ORGANIZATION_PRODUCT_REPOSITORY",
      canonicalDecision: "CANONICAL_REPOSITORY_OBSERVED",
      canonicalRole: "MUSIC_PRODUCTION_AND_AUDIO_PLATFORM",
      developmentBranches: ["feat/track-trio-motor"],
      maturity: MATURITY.ACTIVE,
      evidence: [
        "src/lib/aura",
        "cerberus/core",
        "cerberus/policy",
        "cerberus/receipts",
        "factory",
        "src/components"
      ],
      caveats: [
        "PR #90 was merged into main at the current source head.",
        "AURA and CERBERUS directories are product components within STEEL; their presence does not prove live cross-product synchronization."
      ]
    },
    {
      id: "frame-9",
      name: "FRAME.9",
      repository: "antonioportfelli-boop/FRAME.9",
      defaultBranch: "main",
      sourceHeadSha: "4fca91b73abdebf0c882266cd4877df4563b471c",
      sourceRelationship: "PERSONAL_PRODUCT_REPOSITORY",
      canonicalDecision: "CANONICAL_REPOSITORY_OBSERVED",
      canonicalRole: "RUNTIME_AND_APPLICATION_INFRASTRUCTURE",
      developmentBranches: [
        "Forge.-9",
        "repair/frame9-lint-repro-2026-12-02"
      ],
      maturity: MATURITY.ACTIVE,
      evidence: [
        "src/components",
        "src/lib/signal",
        "src/routes/api",
        "scripts",
        ".github/workflows/ci.yml"
      ],
      caveats: [
        "PR #71 remains Draft; the two observed workflows passed on its exact inspected HEAD.",
        "Dependabot PRs #67–#70 target Forge.-9 and require individual compatibility review."
      ]
    },
    {
      id: "aura",
      name: "AURA — official visualizer repository",
      repository: "3XTRINITY-CORPORATION-AND-SOFTWARE/AURA-3XTRINITY-CORPORATION-SOFTWARE-OFFICIAL-visualizer-programm",
      defaultBranch: "main",
      sourceHeadSha: "22caaeac17bf157cc6354d570f574bff2731e644",
      sourceRelationship: "INDEPENDENT_ORGANIZATION_PRODUCT_REPOSITORY",
      canonicalDecision: "CANONICAL_REPOSITORY_OBSERVED",
      canonicalRole: "VISUALIZER_AND_VISUAL_PRESENCE_PRODUCT",
      developmentBranches: [],
      maturity: MATURITY.PROTOTYPE,
      evidence: ["src/App.tsx", "src", "programs"],
      caveats: [
        "This is separate from AURA web code embedded in the personal KRATT PRIME repository.",
        "The relationship between the embedded AURA copy and this repository has not been proven by ancestry or file-level reconciliation."
      ]
    }
  ],
  components: [
    {
      id: "aura-root-web-shell",
      ownerSystem: "kratt-prime",
      repository: "antonioportfelli-boop/KRATT-PRIME",
      path: "src/App.tsx",
      maturity: MATURITY.PROTOTYPE,
      caveat: "The root index.html and Vite build target this AURA visual shell; this is not the KRATT PRIME Console."
    },
    {
      id: "aura-nested-copy",
      ownerSystem: "kratt-prime",
      repository: "antonioportfelli-boop/KRATT-PRIME",
      path: "trinitywayve-aura",
      maturity: MATURITY.PROTOTYPE,
      caveat: "A nested AURA project copy has its own package manifest and lockfile; its source relationship to the root shell and official AURA repository needs reconciliation."
    },
    {
      id: "kratt-prime-console",
      ownerSystem: "kratt-prime",
      repository: "antonioportfelli-boop/KRATT-PRIME",
      path: "products/kratt-prime-console",
      maturity: MATURITY.ACTIVE,
      caveat: "Local-first Signal-to-Evidence console served by the loopback local-server entry point; sample records are DEMO."
    },
    {
      id: "goliath-kernel",
      ownerSystem: "kratt-prime",
      repository: "antonioportfelli-boop/KRATT-PRIME",
      path: "packages/goliath-kernel",
      maturity: MATURITY.EXPERIMENTAL,
      caveat: "Experimental Rust/XDP/eBPF component. It is not the independent GOLIATH OS application repository and is not a production kernel agent."
    },
    {
      id: "motlemine-engine",
      ownerSystem: "kratt-prime",
      repository: "antonioportfelli-boop/KRATT-PRIME",
      path: "packages/kratt-core/src/motlemine-engine.mjs",
      maturity: MATURITY.CORE,
      caveat: "Source exists in the personal KRATT tree; parity with the organization implementation is not established."
    },
    {
      id: "sipa-11",
      ownerSystem: "kratt-prime",
      repository: "antonioportfelli-boop/KRATT-PRIME",
      path: "packages/kratt-core/src/semantic-integrity.mjs",
      maturity: MATURITY.CORE,
      caveat: "Semantic integrity code exists; independent product release and cross-repository parity are not established."
    },
    {
      id: "smf-01",
      ownerSystem: "kratt-prime",
      repository: "antonioportfelli-boop/KRATT-PRIME",
      path: "packages/kratt-core/src/semantic-morphosis.mjs",
      maturity: MATURITY.CORE,
      caveat: "Semantic transformation code exists; independent product release and cross-repository parity are not established."
    },
    {
      id: "chiro-x",
      ownerSystem: "kratt-prime-org",
      repository: "3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME",
      path: "packages/kratt-core/src/chiro-x.mjs",
      maturity: MATURITY.CORE,
      caveat: "Current inspected implementation is in the organization KRATT tree; no claim is made that the personal fork contains the same code."
    },
    {
      id: "arthause",
      ownerSystem: "kratt-prime-org",
      repository: "3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME",
      path: "packages/kratt-core/src/arthause-pipeline.mjs",
      maturity: MATURITY.EXPERIMENTAL,
      caveat: "Pipeline source is present in the organization tree; hardware execution remains disabled and requires separately governed host capabilities."
    },
    {
      id: "cerberus-trust-core",
      ownerSystem: "steel",
      repository: "3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-",
      path: "cerberus/core/decide.ts",
      maturity: MATURITY.ACTIVE,
      caveat: "CERBERUS trust and decision code is part of STEEL's repository boundary; KRATT PRIME remains the central authorization authority."
    },
    {
      id: "pandora-ledger-ui",
      ownerSystem: "kratt-fabric",
      repository: "ARHIDEKT/my-side-project",
      path: "src/routes/pandora.tsx",
      maturity: MATURITY.ACTIVE,
      caveat: "PANDORA ledger migration 0010 exists in the same customer application repository; sandbox status and production financial writes remain separate."
    },
    {
      id: "frame9-customer-surface",
      ownerSystem: "kratt-fabric",
      repository: "ARHIDEKT/my-side-project",
      path: "src/routes/_authenticated/frame9.tsx",
      maturity: MATURITY.ACTIVE,
      caveat: "This is a customer-application surface and not the FRAME.9 runtime repository."
    },
    {
      id: "edgeflow-engine",
      ownerSystem: "kratt-fabric",
      repository: "ARHIDEKT/my-side-project",
      path: "src/lib/platform/edgeflow-engine.ts",
      maturity: MATURITY.EXPERIMENTAL,
      caveat: "EdgeFlow source exists in the customer application; physical device diagnostics and a live TRINITY EDGE connection are not verified."
    }
  ],
  integrations: [
    {
      id: "kratt-steel-fabric",
      source: "kratt-prime",
      target: "steel",
      contract: "3XT Fabric v1",
      evidenceBranch: "feature/3xt-fabric-v1-event-contract",
      readiness: READINESS.CONTRACT,
      externalWrites: "DENY",
      approvalRequired: true,
      caveat: "Source and contract work exist, but no live cross-repository runtime was verified."
    },
    {
      id: "kratt-frame9",
      source: "kratt-prime",
      target: "frame-9",
      contract: "KRATT topology / adapter contract",
      evidenceBranch: "feature/kratt-antikythera-topology-v0",
      readiness: READINESS.DOCUMENTED,
      externalWrites: "DENY",
      approvalRequired: true,
      caveat: "Related branches exist; no verified live adapter or end-to-end connection was confirmed."
    },
    {
      id: "steel-aura-visualizer",
      source: "steel",
      target: "aura",
      contract: "Visualizer synchronization",
      evidenceBranch: null,
      readiness: READINESS.DEMO,
      externalWrites: "DENY",
      approvalRequired: true,
      caveat: "Separate AURA implementations exist; live audio/event synchronization has not been verified."
    },
    {
      id: "kratt-fabric-control-plane",
      source: "kratt-prime",
      target: "kratt-fabric",
      contract: "KRATT server status and integration evidence API",
      evidenceBranch: "feature/p0-ci-truth-gates-2026-12-02",
      readiness: READINESS.CONTRACT,
      externalWrites: "DENY",
      approvalRequired: true,
      caveat: "The customer application has typed KRATT-related modules; live runtime status is not yet verified against the KRATT host composition."
    },
    {
      id: "kratt-goliath-host",
      source: "kratt-prime",
      target: "goliath-os",
      contract: "Authorized read-only host diagnostics",
      evidenceBranch: "feat/kratt-prime-core-frame9-bridge",
      readiness: READINESS.DOCUMENTED,
      externalWrites: "DENY",
      approvalRequired: true,
      caveat: "The GitLab bridge branch exists and its historical pipeline passed; no live privileged host connection is verified."
    }
  ],

});

export function validatePlatformPortfolio(input = PLATFORM_PORTFOLIO) {
  const errors = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, errors: ["PORTFOLIO_NOT_OBJECT"] };
  if (hasSecretKey(input)) errors.push("PORTFOLIO_SECRET_FIELD_FORBIDDEN");
  if (input.schemaVersion !== PORTFOLIO_SCHEMA) errors.push("PORTFOLIO_SCHEMA_UNSUPPORTED");
  if (typeof input.observedAt !== "string" || !Number.isFinite(Date.parse(input.observedAt))) errors.push("PORTFOLIO_OBSERVED_AT_INVALID");
  if (!Array.isArray(input.systems) || !input.systems.length || !Array.isArray(input.components) || !Array.isArray(input.integrations)) return { ok: false, errors: [...errors, "PORTFOLIO_COLLECTIONS_REQUIRED"] };
  const systems = new Map(); const repos = new Set();
  for (const system of input.systems) {
    if (!system || !idPattern.test(system.id || "")) { errors.push("SYSTEM_ID_INVALID"); continue; }
    if (systems.has(system.id)) errors.push("SYSTEM_ID_DUPLICATE:" + system.id);
    systems.set(system.id, system);
    if (!repoPattern.test(system.repository || "")) errors.push("SYSTEM_REPOSITORY_INVALID:" + system.id);
    else if (repos.has(system.repository)) errors.push("SYSTEM_REPOSITORY_DUPLICATE:" + system.repository);
    else repos.add(system.repository);
    if (!system.defaultBranch || typeof system.defaultBranch !== "string") errors.push("SYSTEM_DEFAULT_BRANCH_INVALID:" + system.id);
    if (!Object.values(MATURITY).includes(system.maturity)) errors.push("SYSTEM_MATURITY_INVALID:" + system.id);
    if (!Array.isArray(system.evidence) || !system.evidence.length) errors.push("SYSTEM_EVIDENCE_REQUIRED:" + system.id);
  }
  const componentIds = new Set();
  for (const component of input.components) {
    if (!component || !idPattern.test(component.id || "")) { errors.push("COMPONENT_ID_INVALID"); continue; }
    if (componentIds.has(component.id)) errors.push("COMPONENT_ID_DUPLICATE:" + component.id);
    componentIds.add(component.id);
    const owner = systems.get(component.ownerSystem);
    if (!owner) errors.push("COMPONENT_OWNER_UNKNOWN:" + component.id);
    if (!owner || owner.repository !== component.repository) errors.push("COMPONENT_REPOSITORY_OWNER_MISMATCH:" + component.id);
    if (typeof component.path !== "string" || component.path.startsWith("/") || component.path.split("/").includes("..")) errors.push("COMPONENT_PATH_INVALID:" + component.id);
    if (!Object.values(MATURITY).includes(component.maturity)) errors.push("COMPONENT_MATURITY_INVALID:" + component.id);
  }
  const edgeIds = new Set();
  for (const edge of input.integrations) {
    if (!edge || !idPattern.test(edge.id || "")) { errors.push("INTEGRATION_ID_INVALID"); continue; }
    if (edgeIds.has(edge.id)) errors.push("INTEGRATION_ID_DUPLICATE:" + edge.id);
    edgeIds.add(edge.id);
    if (!systems.has(edge.source) || !systems.has(edge.target)) errors.push("INTEGRATION_ENDPOINT_UNKNOWN:" + edge.id);
    if (edge.source === edge.target) errors.push("INTEGRATION_SELF_EDGE:" + edge.id);
    if (!Object.values(READINESS).includes(edge.readiness)) errors.push("INTEGRATION_READINESS_INVALID:" + edge.id);
    if (!["DENY", "APPROVAL_GATED"].includes(edge.externalWrites)) errors.push("INTEGRATION_WRITE_POLICY_INVALID:" + edge.id);
    if (edge.externalWrites === "APPROVAL_GATED" && edge.approvalRequired !== true) errors.push("INTEGRATION_APPROVAL_REQUIRED:" + edge.id);
    if (edge.readiness !== READINESS.WRITE && edge.externalWrites !== "DENY") errors.push("INTEGRATION_UNVERIFIED_WRITE_POLICY:" + edge.id);
  }
  return { ok: errors.length === 0, errors };
}

/** A readiness guard only; real writes still require WP-01 trusted verification and authorized dispatch. */
export function evaluatePlatformIntegration({ integrationId, operationClass, approvalVerified = false } = {}) {
  if (typeof integrationId !== "string" || !Object.values(OPERATION).includes(operationClass)) return Object.freeze({ allowed: false, code: "INVALID_INTEGRATION_REQUEST" });
  const edge = PLATFORM_PORTFOLIO.integrations.find(item => item.id === integrationId);
  if (!edge) return Object.freeze({ allowed: false, code: "INTEGRATION_NOT_FOUND" });
  if (edge.readiness === READINESS.DISABLED) return Object.freeze({ allowed: false, code: "INTEGRATION_DISABLED" });
  if (operationClass === OPERATION.READ) {
    if (![READINESS.READ_ONLY, READINESS.WRITE].includes(edge.readiness)) return Object.freeze({ allowed: false, code: "INTEGRATION_NOT_VERIFIED" });
    return Object.freeze({ allowed: true, code: "READ_ALLOWED", sideEffect: "NONE" });
  }
  if (edge.readiness !== READINESS.WRITE || edge.externalWrites !== "APPROVAL_GATED") return Object.freeze({ allowed: false, code: "EXTERNAL_WRITE_NOT_ENABLED" });
  if (approvalVerified !== true) return Object.freeze({ allowed: false, code: "APPROVAL_NOT_VERIFIED" });
  if (operationClass === OPERATION.DESTRUCTIVE && edge.destructiveApprovalRequired !== true) return Object.freeze({ allowed: false, code: "DESTRUCTIVE_APPROVAL_REQUIRED" });
  return Object.freeze({ allowed: true, code: "WRITE_ALLOWED", sideEffect: operationClass });
}