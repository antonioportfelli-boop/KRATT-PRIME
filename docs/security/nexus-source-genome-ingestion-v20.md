# NEXUS — Source Genome Catalog Ingestion

This module coordinates bounded, provider-native source acquisition across an explicit repository catalogue. It composes the existing GitHub/GitLab read-only adapters, the complete-tree/blob verifier, and the PostgreSQL append-only source ledger.

## Trust boundary

- Provider factories receive a provider-native repository identity and return only read methods.
- Authentication remains inside the caller-owned transport injected into the factory.
- Tokens are not accepted as catalogue fields, emitted in results, logged or stored.
- Ref pagination, commit identity, recursive tree completeness, file mode, path safety, size limits and Git blob hashes are enforced by the source acquirer/provider adapters.
- One failed repository cannot create a partial snapshot for that repository; other repositories continue independently.
- Overall catalogue state remains `PARTIAL` or `BLOCKED` until every requested repository has a complete verified snapshot.
- Persistence is opt-in. When enabled, each verified repository snapshot is written through the existing append-only PostgreSQL ledger.
- The runner does not execute recovered code, start runtime components, dispatch tasks, settle resources or grant production admission.

## Runtime composition

The application supplies the already-authenticated provider transport factories and its existing PostgreSQL pool:

```js
import { ingestSourceGenomeCatalog } from './source-genome-api-v20.mjs';
import { createGitHubSourceProvider } from './source-genome-github-provider-v20.mjs';
import { createGitLabSourceProvider } from './source-genome-gitlab-provider-v20.mjs';

const result = await ingestSourceGenomeCatalog({
  repositories: verifiedRepositoryCatalogue,
  providerFactories: {
    github: repository => createGitHubSourceProvider({ repository, request: authenticatedGitHubRequest }),
    gitlab: repository => createGitLabSourceProvider({ repository, request: authenticatedGitLabRequest }),
  },
  pool: existingPostgresPool,
  persistSnapshots: true,
  concurrency: 2,
});

if (result.state !== 'PERSISTED_COMPLETE') {
  // Keep the catalogue blocked from promotion and reconcile the reported identity-level failures.
}
```

This is an integration API, not a credential bootstrap. The transport must already authenticate and must be read-only.

## Acceptance

```sh
node --test packages/kratt-orchestrator/test/source-genome-ingestion-runner-v20.test.mjs
npm test
npm run typecheck
npm run build
```
