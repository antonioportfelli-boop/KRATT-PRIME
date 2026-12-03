# JACKBOT provider inventory — live connector-account snapshot

**Observed:** 2026-12-03 (UTC)
**Scope:** Connected GitHub account repository listing, canonical 3XTRINITY source selection, and connected GitLab account's owned-project listing.
**Important:** This is account-connector inventory evidence. It does not prove that the JACKBOT runtime service principal has equivalent permissions, or that providers have been authenticated by the JACKBOT host.

## GitHub

The connected GitHub account returned 26 repositories. The three currently registered canonical targets are:
- `github:antonioportfelli-boop/KRATT-PRIME` — core engine.
- `github:antonioportfelli-boop/FRAME.9` — runtime integration.
- `github:3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-` — canonical organization STEEL repository.

The similarly named personal STEEL repository, `antonioportfelli-boop/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-`, is a separate private, zero-size repository and is **not** a canonical target. The organisation repository is public, non-empty, uses `main`, and currently has a Vite/TanStack Start application with a Nitro Vite plugin and a `server/middleware` directory. No JACKBOT receiver route or JACKBOT-specific database inbox is installed there.

All 26 account-visible repositories:

| Repository | Default branch | Visibility | Registry disposition |
|---|---|---|---|
| `antonioportfelli-boop/forbidden` | main | public | discovered; not yet classified as ecosystem source |
| `antonioportfelli-boop/django-rest-framework` | main | public | discovered; upstream/fork source, not registered |
| `antonioportfelli-boop/apiflask` | main | public | discovered; not registered |
| `antonioportfelli-boop/jubilant-space-meme` | main | public | discovered; empty, not registered |
| `antonioportfelli-boop/jev-and-ai-sdk` | main | private | discovered; not yet classified |
| `antonioportfelli-boop/paperclip` | master | public | discovered; not yet classified |
| `antonioportfelli-boop/nvm` | master | public | discovered; upstream/fork source, not registered |
| `antonioportfelli-boop/FRAME.9` | main | public | canonical runtime target |
| `antonioportfelli-boop/opentelemetry-js` | main | public | discovered; upstream/fork source, not registered |
| `antonioportfelli-boop/Frame-3.9-Main-Hub` | main | public | candidate related source; not yet registered |
| `antonioportfelli-boop/forbidden-ai-setup` | main | public | discovered; empty, not registered |
| `antonioportfelli-boop/vscode-gitlens` | main | public | discovered; upstream/fork source, not registered |
| `antonioportfelli-boop/WSL2-Linux-Kernel` | linux-msft-wsl-6.18.y | public | discovered; upstream/fork source, not registered |
| `antonioportfelli-boop/ads-privacy` | master | public | discovered; upstream/fork source, not registered |
| `antonioportfelli-boop/rea` | main | public | discovered; not yet classified |
| `antonioportfelli-boop/MovieBox-Tui` | main | public | discovered; not yet classified |
| `antonioportfelli-boop/ISP-Bypass-Android` | main | public | discovered; not yet classified |
| `antonioportfelli-boop/TeleNova` | main | public | discovered; not yet classified |
| `antonioportfelli-boop/uddoktapay` | main | public | discovered; not yet classified |
| `antonioportfelli-boop/Smart-Edge` | main | public | candidate related edge project; not yet registered |
| `antonioportfelli-boop/quran-database` | main | public | discovered; not yet classified |
| `antonioportfelli-boop/welib` | main | public | discovered; not yet classified |
| `antonioportfelli-boop/KRATT-PRIME` | main | public | canonical core-engine target |
| `antonioportfelli-boop/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-` | main | private | empty personal duplicate; explicitly excluded |
| `antonioportfelli-boop/main` | main | public | discovered; not yet classified |
| `antonioportfelli-boop/community` | main | public | discovered; not yet classified |

Only three GitHub targets are registered at this checkpoint. The remaining account-visible repositories are deliberately not auto-enrolled until their ecosystem relationship and source-of-truth role are confirmed.

## GitLab

The connected GitLab account returned exactly 11 owned projects in the `owned=true` listing. Both numeric ID and full namespace/project path are retained in the registry identity form `gitlab:<project-id>/<namespace>/<project>`.

| Project ID | Full path | Default branch | Branches | Default-branch HEAD | Open MRs | Recent pipeline observation |
|---:|---|---|---:|---|---:|---|
| 86875467 | `goliath-os-demo2/steel-3xtrinity-corporation-official-music-software` | main | 32 | `159ea1f9eecd18fdc8ae6e3679c545e17a851160` | 1 | success; main pipeline also observed successful |
| 86546326 | `goliath-os1/steel-3xtrinity-corporation-official-music-software` | main | 28 | `f931faaa78b5412c8afdfca70ba8af200fe183d9` | 4 | success on main |
| 86121543 | `goliath-os1/goliath-os` | main | 3 | `636062af523c4c27ba0c747b77b822c2163c1844` | 0 | success on feature branch; main pipeline also observed successful |
| 85678631 | `ARHIDEKT/my-side-project` | main | 35 | `d5fb9ff1ab9edf3f388e3fca5d71826aaca2adb9` | 6 | latest 10 returned pipeline runs failed on `feature/wave8-p1-formatting-ratchet-2026-12-03`; no matching recent main pipeline was in that sample |
| 82516839 | `goliath-os-demo2/goliath` | main | 1 | `10f53a906c99100b668a963217cda0b3654b821b1db7e6001f82299c95ceaa99` | 0 | success on main |
| 82516725 | `ARHIDEKT/goliath` | main | 1 | `69a9fbb1fe02e8599609dfcb15db17650ea9d9fd6cd6d8316977aa9e2dc2a11d` | 0 | success on main |
| 82516401 | `3xtrinity/goliath-os-2` | master | 1 | `7f3d0820a37af5613ec3e7f124ec190ddf075add` | 0 | failed on master |
| 82142682 | `ARHIDEKT/auto-deploy-image` | master | 41 | `260d9a95049060c5d845d6813998a70576f41ba7` | 0 | no pipeline returned |
| 81627837 | `goliath-os-demo2/goliath-os` | master | 5 | `456940c25b72e234942e8d02a128107902f6e0f7` | 2 | latest master pipeline manual; older MR pipelines include success and failure |
| 81619867 | `ARHIDEKT/goliath-os` | master | 2 | `e7d281574a5b5e649bc58c2009a8b784b4cbcf59` | 0 | no pipeline returned |
| 80718519 | `3xtrinity/goliath-os` | master | 2 | `e7d281574a5b5e649bc58c2009a8b784b4cbcf59` | 0 | no recent master pipeline; older feature-branch runs include failed and successful results |

The account connector was able to retrieve project metadata, branches, commits, merge requests and pipeline summaries for all eleven project IDs. This is external connector-account evidence only; JACKBOT's own service-principal authorization and identity verifier remain unconfigured/unverified. Do not treat connector access as proof of runtime polling readiness.

## Runtime registry checkpoint

The PR #89 feature branch adds all eleven GitLab projects and one source-specific read binding per project. The adapter resolves the numeric project ID for GitLab API endpoints while preserving namespace/path for canonical identity and source URLs. All provider writes remain empty.

The current branch remains a controlled Draft PR. This inventory does not activate the sources: they remain `DISCOVERED` / `WAITING_FOR_CONNECTION_VERIFICATION` until the JACKBOT host independently verifies provider identity, scopes and evidence.


## Issues, releases and pipeline job-level spot checks

The connected GitLab account returned no releases for all 11 owned projects in the first page of each release listing. Open-issue totals returned by the project API:

| Project ID | Open issues |
|---:|---:|
| 86875467 | 26 |
| 86546326 | 1 |
| 86121543 | 0 |
| 85678631 | 1 |
| 82516839 | 0 |
| 82516725 | 0 |
| 82516401 | 0 |
| 82142682 | 0 |
| 81627837 | 3 |
| 81619867 | 0 |
| 80718519 | 0 |
| **Total** | **31** |

Pipeline job inspection on representative failed/manual runs:

- Project 85678631, pipeline 3147977413: `quality_baseline` failed (blocking); `format_debt_report` failed but is `allow_failure`; `build_smoke` skipped; `frame9_postgres16_rls`, `contracts_unit`, `kratt_unit`, `repo_governance` passed.
- Project 82516401, pipeline 2695385976: `test` failed; `install` and `docker-build` passed; `deploy-staging` skipped.
- Project 81627837, pipeline 2895034040: `test`, `repository_control_plane`, `docker-build`, and `install` passed; `deploy-staging` is manual, explaining the overall manual pipeline state.
- Project 80718519, pipeline 2415610963: the `test` job failed on the feature branch. This is historical feature-branch evidence and not a current `master` pipeline.

These are connector-account snapshots of current visible data; issue/release and pipeline-job reads have not yet been performed by JACKBOT's own provider runtime.
