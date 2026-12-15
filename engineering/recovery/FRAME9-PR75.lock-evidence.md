# FRAME.9 #75 lock resolution, diagnostic evidence only

Source: `a14cbc82529e94b510216c38a5aeaf39be8803c6`, tree `d93849d657199133a3d947c71802b35c4f9d9351`, original lock blob `0d6f6088a956dbbee47f4c6739b613a7efff78aa`.

Patch: `FRAME9-PR75.package-lock.patch` (npm output, not edited). SHA-256 `b54e89900910712c0ac40afe44bbce42f9d1fb7f658daf1bdd92bb0b4960f212`. Patched Git blob `e112af117e6c67acd59324e132c885f387b3708f`.

[Runner log](https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/49432024743/job/152159315708) records Node 22.23.5/npm 10.9.9, successful `npm ci --ignore-scripts --no-audit --no-fund` (417 packages), and exact patch/base64 output. npm added the Nitro `lru-cache@11.6.0` optional peer and dropped six `libc` metadata fields from Rolldown native optional dependencies. No cross-platform proof. Don't transplant to a different input blob or claim merge readiness from this Linux install. No FRAME.9 branch, Vercel deployment, or database changes.

Before applying, verify the SHA-256 and exact input blob. Use `git apply --check` then `git apply` in a clean, isolated checkout pinned to this commit. Compare the resulting Git blob to the pinned output, and rerun required gates.
