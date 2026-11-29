# Build and verify

Project Node requirement: Node.js 22 (package engines require >=22 and <23).

## Reproducible commands

- npm ci — clean, lockfile-driven install.
- npm test — full KRATT Core and orchestrator Node test suite.
- npm run typecheck — TypeScript application typecheck.
- npm run build — typecheck plus Vite production bundle.
- npm run bench:kratt — throughput benchmark; use bounded iterations for a smoke run.
- npm run bench:runtime — end-to-end benchmark; use bounded rounds/evidence/concurrency matrix.

The verified repair-branch CI run reported 367/367 tests passing, typecheck and build success under Node.js 22. The 4x4 end-to-end benchmark smoke matrix completed successfully.

## Wave 8 staging commands

The Wave 8 server and its connection/migration/webhook scripts exist. They require a protected staging environment, PostgreSQL TLS configuration, Telegram bot credentials, OpenAI credentials and explicit consent to process Telegram text through OpenAI. Webhook setup, external writes and migrations have separate opt-in flags. Do not run these commands against production or without a reviewed staging change window.

The Wave 9 and Wave 10 npm scripts added in the repair branch are aggregate aliases for tests, typecheck and build. They are not proof of phase-specific observability or hardening behavior. Dedicated Phase 11 and Wave 10 hardening entrypoints were not found. No lint script or standalone runtime CLI was verified.

## Evidence requirements

Record commit SHA, branch, command, runtime version, actual exit code, test totals, CI run URL and timestamp. Treat live PostgreSQL integration as not run unless a real test service was available.
