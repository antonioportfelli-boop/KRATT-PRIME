# W-G0-05 — KRATT PRIME canonical development-source authority

**Status:** OWNER_DECLARED · cryptographic attestation NOT PROVIDED  
**Recorded:** 2026-12-19  
**Scope:** KRATT PRIME development source only

ARHIDEKT's explicit instruction selects the personal repository
`antonioportfelli-boop/KRATT-PRIME` (GitHub repository ID `1440426380`) and
its `main` branch as the canonical development source for this KRATT PRIME
workstream.

The declaration is deliberately narrower than a cryptographic trust assertion.
It records the owner's source-selection decision; it does not prove the
identity of the speaker through a cryptographic ceremony, verify provider
permissions, or approve any specific candidate for execution.

## Pinned baseline

- Main commit: `2572189fe9e2884f91f8c7d857948383f9af05a1`
- Git tree: `a3cdd555213b1914c651570ec7bb15b48b19c487`
- PR #186 merged to this main at the recorded provider observation.

These pins are an observation baseline. A later main commit must be recorded
as a new baseline after provider verification; previous attestations must not
be transferred to a changed commit or tree.

## Separate organization repository

`3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME` (repository ID
`1440326022`) remains a distinct repository with its own history. It is not
automatically mirrored, rewritten, merged, or synchronized by this decision.
The 2026-12-19 historical comparison reported 187 shared paths, 122 identical
blobs, 65 divergent blobs at shared paths, 518 personal-only paths and 155
organization-only paths. That is a tree/blob comparison, not behavioral
equivalence.

## Authority boundaries

This source-selection record does not authorize writes to `main`, force-push,
automatic merge, candidate admission, dispatch, runtime activation, production,
deployment, Vercel, or live-finance operations. Feature work remains isolated
on review branches. V16 remains DENY until all mandatory V15.3 trust gates have
independent evidence and genuine candidate-bound human approval.

## Verification

Run:

```sh
node --test packages/kratt-orchestrator/test/canonical-source-authority.test.mjs
```

The validator checks the recorded source identity and ensures authority does
not expand. It does not fetch GitHub, verify provider state, or authenticate
the human declaration; those remain separate host/provider checks.
