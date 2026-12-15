# Observatory stack recovery candidate

Baseline: antonioportfelli-boop/KRATT-PRIME cc72f6bb15b344742be95cc38c0b90ea561294d7. Original branches are preserved.

- PR #36 dff72d3b1ceee80375e9bf734496e62078179ccd (original lineage ef3422809bbc54381a9ca3a15904727074ca0b16): operation lifecycle and append-only projection logic.
- PR #38 8c2134704d369f6add7f67e337ac62a95e443bea (lineage de5e3f084464f8051f34544b5314bb22bc2a235a): observed Telegram ingestion, guarded previous-state validation, bounded event cursors and stronger projection checks.
- PR #41 04684e3e0f3ff37ada194bcb3c4f651d8a1e719c (lineage bdda0df167d529ddbb583afbbfde39482ab91f5d): protected HTTP mount. Its core and API do not subsume the hardening in #38; its event endpoint loses cursor pagination.

The Wave8 staging host opts in only when an Observatory store is injected. Enabled hosts must inject a server-owned read policy and principal resolver to serve GETs. Disabled hosts retain their current readiness, webhook, and routing. The default CLI does not enable Observatory, apply migrations or configure a live Telegram webhook.

The PostgreSQL store requires the separately reviewed historical 0004 schema (blob 0475ea54d37ade9dc1b97d744153d5ab4762550e). This candidate does not install or apply it. Existing schema ownership, runtime grants, and actual PostgreSQL integration remain separate preconditions. The existing mainline STEEL adapter now snapshots bounded plain JSON before protocol validation. Its IDs and required independent receipt verifier are unchanged. The adapter is not connected to a live STEEL verifier; upstream compatibility and cross-repository CI remain unverified.

Run the repository's Node 22 unit suite and isolated PostgreSQL schema/append/verify checks before reviewing a remote candidate. No test result from an original donor branch applies to this patch. Do not reuse CI results from a prior revision; verify the current candidate and merge-base against the exact checkout in each job.
