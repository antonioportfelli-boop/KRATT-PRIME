# Deployment readiness

Status: BLOCKED for GitHub-to-Netlify release binding. No deploy was started by this self-repair run.

## Netlify project observed

- Project: kratt-fabric
- URL: https://kratt-fabric.netlify.app
- Latest observed production deploy: 6b0bbd5d59c844d81da81c8d
- State: ready; published 2026-11-29T05:52:02.645Z
- Trigger: upload via API
- Git commit ref: null
- Branch: null
- Reported framework: tanstack-start
- Function runtime: Node.js 22; one server function and one edge function present.
- Project access controls: no password and no SSO team-login requirement was configured at inspection time.

The latest upload deploy does not identify a GitHub repository, commit SHA or branch. The deployed framework is TanStack Start, while the inspected KRATT-PRIME root project is a Vite/TypeScript SPA with npm run build and Vercel configuration. No Netlify configuration file was present in the inspected branch. Therefore a safe repository-to-site build binding cannot be inferred.

## Required before preview or production binding

1. Confirm the exact GitHub repository and branch that should supply the Netlify app.
2. Confirm whether the target is the TanStack Start kratt-fabric application or the Vite root project.
3. Verify build command, publish directory, functions/edge functions, rewrites and required environment-variable names in Netlify settings.
4. Keep provider/API secrets server-side and scope them to deploy previews or staging first.
5. Produce and inspect a non-production preview; do not change production aliases, DNS or environment variables in this phase.

Current status is NOT READY for a GitHub-connected deployment. The existing production site remained unchanged by this run.
