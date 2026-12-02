# 3XTRINITY repository source map — 2026-12-02

## Purpose

This document records observed source identities. It does not nominate a repository as canonical merely because its commit is newer. Repository histories remain independently preserved until a reviewed reconciliation plan exists.

## Customer-facing application

| Surface | Identity | Observed source | Status |
|---|---|---|---|
| GitLab application | `ARHIDEKT/my-side-project`, project `85678631` | `main` = `48c1e41c1a84bdf5e4d575afc63e75fa7182eab8` | Protected default branch |
| Lovable project | `My Side Project`, project `559f12c2-8eb6-45a6-861b-e8d7ff6a0bf8` | Published/last known commit equals GitLab `main` SHA above | Source relationship confirmed |
| Database | Supabase stack attached to Lovable project | Database feature enabled | Schema, RLS and tenant isolation not verified in this audit |
| Netlify | `kratt-fabric`, site `1082c1a5-9e71-43ca-a70d-cf4c1c30c942` | Latest observed deploy `6b0bbd5d59c844d81da81c8d`; `commit_ref=null`, `branch=null`, upload origin | `UPLOAD_DEPLOY`; Git commit binding unproven |

The Lovable project is the customer-facing control plane. It is not the KRATT PRIME authorization engine. The live published project was not modified during this work.

## KRATT PRIME source repositories

| Repository | Default branch SHA observed | Relationship |
|---|---|---|
| `antonioportfelli-boop/KRATT-PRIME` | `2bb65273b3fd8603fc13fb7e3795a02548c53a46` | Personal KRATT PRIME history |
| `3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME` | `e0f1510e4aec2c2437404b7c88030a189fb5a340` | Organization KRATT PRIME history |

The two KRATT PRIME main branches are divergent. The observed graph comparison reported personal head 113 commits ahead and 377 behind the organization head, with common base `ef3422809bbc54381a9ca3a15904727074ca0b16`. The tree comparison found 194 shared paths, 69 of which have different object hashes. No cross-history merge, bulk copy or blind cherry-pick is authorized by this source map.

The current integration implementation is being developed in the personal repository, stacked on its reviewed Draft PR #73, because that branch contains the inspected package/CI repair baseline and passed its recorded workflows. This is a branch dependency, not a declaration that personal main replaces the organization repository.

## Other workbench and tracking identities

| System | Observed identity/state | Intended role |
|---|---|---|
| Base44 | `3XTRINITY KRATT Integration Hub`, app `6ae4bb3a715e6e3a622dc661`; latest status `error` | Separate integration/workflow workbench |
| Asana | Existing project `KRATT PRIME — Governed AI Control Plane`, GID `1220081688791735` | Program-level delivery tracking |
| Linear | Existing project `KRATT PRIME — Hybrid Main`, ID `P-STE-4`, Planned | Engineering issue tracking |
| Slack | No message sent during this audit | Communication only |

## Source-of-truth rules

1. GitLab/Lovable source alignment remains authoritative for the customer application until a Git-provider migration is independently verified.
2. Personal and organization KRATT PRIME repositories remain separate histories.
3. Netlify remains an upload-triggered production output until a Git-based branch and commit binding is proven.
4. Catalogue entries, connector availability and project publication are not proof of server-side provider authentication.
5. All future cross-repository reconciliation requires path-level diff review, ancestry evidence, dependency ordering and a reversible change set.
