# Forge Control Desk — Wave 5 implementation contract

**Status:** implementation plan / review artifact  
**Target:** KRATT PRIME Control Desk  
**Branch:** `feature/forge-control-desk-wave5-2026-11-28`  
**Fork base at creation:** `782373cd7760a12141c75655dd890313c30f3021`  
**Canonical organization baseline observed:** `cae8d89240dd0e4d1d668cc68990ec6e4a0bc9cf`  
**Release posture:** draft-only; no merge, no production deployment, no external writes.

## 1. Source-of-truth and branch boundary

The canonical repository is `3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME`. The writable personal fork is `antonioportfelli-boop/KRATT-PRIME`. This branch was created from the fork's own `main`, not from the organization repository's current `main`. Before proposing this work upstream, compare both histories and reconcile only reviewed paths. Never force-push or overwrite the organization default branch.

The canonical repository already contains `programs/web/kratt-control-desk`, the KRATT `evaluatePolicy` implementation, and existing Wave/CHIRO governance documentation. Extend those boundaries; do not create a second policy engine or a duplicate Control Desk.

## 2. Required product behavior

The Control Desk is an operator interface, not an authorization authority.

- Every action requires an authenticated server-side session. No session means `DENY`.
- The server derives principal, action, target, request ID, expiry and evidence digest from trusted state. Client claims such as `authorized: true` are ignored.
- All policy decisions pass through the existing KRATT `evaluatePolicy` path (or a narrowly reviewed trusted-runtime adapter that calls it).
- Inspection is read-only and must not mutate repository state.
- Proposals are immutable review requests. They cannot execute writes.
- Approval is request-bound, time-limited, single-use and verified by a trusted verifier. The same provider/agent that proposed a change cannot approve it.
- Approval may authorize only the exact path/action/digest in the approval payload. A changed diff requires a new approval.
- Production deploy, merge, push to `main`, secret changes, role changes, webhook changes and external-provider writes remain hard DENY in this wave.
- UI status must distinguish `ALLOW`, `DENY`, `REVIEW_REQUIRED`, `PENDING`, `ERROR`, `STALE` and `UNBOUND`. Missing backend data is never shown as success.

## 3. Forge capability contract

Expose a single explicit command surface:

- `forge inspect <target>` — read-only inventory, source metadata and policy evaluation.
- `forge propose <target> --patch <file>` — validate a patch and create a review artifact only.
- `forge approve <request-id> --approval <signed-artifact>` — verify trusted, request-bound approval; never accept a client boolean.
- `forge apply <request-id>` — apply only an approved, unexpired, single-use patch in an isolated workspace; no network, no deploy, no push.
- `forge verify <request-id>` — run bounded local validation and produce an evidence record.

Do not claim an executable Forge command exists until the CLI implementation and tests are present. If the current repository only has `serve`, `verify` and `index`, keep these commands explicitly marked `PLANNED` in the UI.

## 4. Manifest recovery guard

The earlier report described a malformed `package.json` containing two JSON documents concatenated together. The canonical organization repository's `main` manifest was observed as one valid JSON document. Do not rewrite the canonical manifest based on the separate Netlify upload report.

When importing the external artifact:
1. preserve the original bytes and record source, timestamp and SHA-256;
2. parse the complete file as exactly one JSON document;
3. reject trailing non-whitespace content;
4. compare package scripts/dependencies with the target branch;
5. create a minimal patch in a disposable workspace;
6. run `npm install --package-lock-only` only in that disposable workspace if required;
7. never transplant credentials, generated environment files, or Netlify production state.

## 5. UI information architecture

Keep the existing KRATT Control Desk and add sections only where backed by real data:

- **Overview:** repository, branch, commit, working-tree provenance and last verification.
- **Forge:** inspect / propose / approve / apply / verify state machine, with unavailable commands shown as planned.
- **Policy:** trusted context, action, target scope, expiry, evidence references and reason codes.
- **Review queue:** immutable proposal diff, proposer, independent approver, expiry and decision history.
- **Verification:** test command, exit status, timestamp, commit and artifact digest.
- **Deployment boundary:** explicit `DENY` for merge, production and external writes.

Do not add fake endpoints. Until protected server routes exist, display the feature as `UNBOUND` and provide no write-capable button.

## 6. Backend/API requirements

Any future protected endpoint must:
- validate session server-side;
- enforce CSRF/origin controls for cookie sessions;
- apply per-action and per-target authorization;
- use idempotency keys and request correlation IDs;
- persist immutable audit events before reporting success;
- redact tokens, private keys, cookies, and personal data;
- enforce body-size, timeout and rate limits;
- use allowlisted filesystem roots and reject traversal/symlinks;
- isolate patch application and tests from network access;
- return typed error codes; fail closed on verifier, audit-store or policy errors.

## 7. Required tests

Add deterministic tests for:
- unauthenticated inspect/propose/apply => DENY;
- client-supplied authorization boolean => ignored;
- production/merge/main push/external write => DENY;
- expired, reused, mismatched-request and mismatched-digest approvals => DENY;
- proposer cannot approve own proposal;
- changed patch invalidates prior approval;
- traversal, symlink escape, oversized patch and malformed manifest => rejected;
- inspect does not mutate;
- proposal does not execute;
- approved apply affects only the exact isolated workspace path;
- missing backend route is UNBOUND, never ALLOW.

Use the repository's existing Node test runner unless a dependency change is separately justified.

## 8. Verification and evidence

Run the tests, typecheck and production build available in the target repository. Record exact commands, exit codes, commit SHA, changed paths and artifact digests. Do not claim CI passed until a real workflow run is observed.

## 9. Completion criteria

This wave is ready for upstream review only when:
- the implementation modifies the existing Control Desk, not a duplicate;
- every write path is protected by the existing KRATT policy boundary;
- all negative security tests pass;
- the UI makes planned/unbound/denied states explicit;
- evidence is reproducible;
- the branch is compared against the canonical organization baseline;
- an upstream Draft PR is opened from this fork with accurate divergence notes.

**Never merge, deploy, publish, push to either `main`, or modify Netlify production as part of this wave.**
