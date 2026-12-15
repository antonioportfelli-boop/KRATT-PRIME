# FRAME.9 #75 lock resolution, diagnostic evidence only

Source: `a14cbc82529e94b510216c38a5aeaf39be8803c6`, tree `d93849d657199133a3d947c71802b35c4f9d9351`, original lock blob `0d6f6088a956dbbee47f4c6739b613a7efff78aa`.

Patch: `FRAME9-PR75.package-lock.patch` (npm output, not edited). SHA-256 `b54e89900910712c0ac40afe44bbce42f9d1fb7f658daf1bdd92bb0b4960f212`. Patched Git blob `e112af117e6c67acd59324e132c885f387b3708f`.

[Runner log](https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/49432024743/job/152159315708) records Node 22.23.5/npm 10.9.9, successful `npm ci --ignore-scripts --no-audit --no-fund` (417 packages), and exact patch/base64 output. npm added the Nitro `lru-cache@11.6.0` optional peer and dropped six `libc` metadata fields from Rolldown native optional dependencies. No cross-platform proof. Don't transplant to a different input blob or claim merge readiness from this Linux install. No FRAME.9 branch, Vercel deployment, or database changes.

Before applying, verify the SHA-256 and exact input blob. Use `git apply --check` then `git apply` in a clean, isolated checkout pinned to this commit. Compare the resulting Git blob to the pinned output, and rerun required gates.

## Downstream gates

[Before RDAP patch](https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/49432425151/job/152160686046), the lock was accepted, typecheck passed, and the build passed without migration. Syntax and one selected test failed on a duplicate unclosed `stub()` declaration in `scripts/rdap-fetch.test.mjs`; strict lint failed (16 errors/18 warnings) and built auth still failed in the closed-loopback fixture, not against a real DB.

The separate `FRAME9-PR75.rdap-test.patch` deletes exactly the incomplete duplicate declaration at lines 8–9, retaining all assertions and the complete network-free stub. The derived blob `14703237d1b72865a582d7dd0d618506e7031c17` is byte-identical to the existing repair-branch file, with input blob `fa68831dc3f8d213c5da7be1461ac54fb5a3d10a`. The diagnostic workflow validates source and output blob pins before running these gates. The lock and RDAP test patches are independent evidence; they are not FRAME.9 commits and do not resolve other blockers.
