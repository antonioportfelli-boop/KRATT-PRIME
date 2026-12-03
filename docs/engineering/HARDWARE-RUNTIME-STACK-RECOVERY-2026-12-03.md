# KRATT hardware-aware runtime stack recovery — 2026-12-03

## Why historical PR #12 could not merge

The historical PR #12 head was `1b136023a238522c2cad40945ed6f2c2d96c7659` on `feature/hardware-aware-runtime-v0.2.0-2026-11-07`. The live PR targeted `main`, and GitHub reported `mergeable_state=dirty`. At inspection the branch was 48 commits ahead and 349 behind current main. The common merge base was `ed31e746d1820228cd8339b86e8957a6820dbc21`.

The old PR contained 58 changed files. Several files were already present on current main with later, different content, including the root package manifest, hardware/Linux modules, the GOLIATH kernel implementation, PrimeStore, and workflow definitions. Replaying the whole historical tree would overwrite current mainline work.

The historical progression is preserved:
- PR #7 (Master Development Roadmap v3) is merged.
- PR #17 (source reconciliation) is merged.
- PR #11 (hardware-aware capability contract v0.2.0) was merged into the roadmap branch.
- PRs #13 and #18–#23 were merged into the old hardware feature branch.
- PR #12 remains open and is not force-pushed or merged by this recovery.

The roadmap branch and the old hardware branch have also diverged from current main. Simply changing PR #12's base would not reconcile the histories.

## Recovery strategy

A new branch was created directly from current main at `65de35bab758e52c2afb3884204b964e30320162`.

This recovery:
- Retains the current AURA/Vite root package manifest and lockfile.
- Retains current main versions of hardware capability validation, Linux Operations, PrimeStore, GOLIATH kernel code, and existing workflows.
- Reintroduces only the ten missing KRATT Runtime v3 source modules and their focused contract tests.
- Adds the hardware route-result envelope correction.
- Marks installed-but-unknown netctl activity as requiring network-manager ownership review.
- Counts only valid SHA-256 artifact digests in evidence metrics.
- Preserves PrimeStore's existing writer-lock and verified-read behaviour, while safely separating a verified newline-less journal tail before appending.
- Adds GOLIATH overflow checks for kinetic-pressure updates, config changes, and vortex impact.
- Updates workflow target branches so main-targeted changes continue to receive the relevant Runtime v3, hardware, Linux and GOLIATH tests.

## Safety and acceptance boundary

No direct main write, merge, release, deployment, secret change, branch force-push, or repository permission change was performed. The historical PR #12 and branch remain preserved pending successful validation of this replacement.

Passing CI proves the contract suite and workflow checks only. It does not prove physical hardware discovery, live Linux diagnostics on a production host, eBPF kernel verification, privileged network operations, or production runtime activation.
