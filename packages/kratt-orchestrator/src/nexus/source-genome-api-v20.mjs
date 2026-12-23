// NEXUS exposes one existing registry and adds source-genome verification.
// This adapter does not create another supervisor or runtime authority.
export { buildRegistry } from './nexus-registry.mjs';
export {
  SOURCE_GENOME_SCHEMA,
  buildSourceGenomeSnapshot,
  compareSourceGenomes,
  fingerprintSourceFile,
  recordSourceGenomeSnapshot,
} from './source-genome-ledger-v20.mjs';

export { acquireSourceGenome, classifySourcePath } from './source-genome-acquirer-v20.mjs';
export { createGitHubSourceProvider, acquireGitHubSourceGenome } from './source-genome-github-provider-v20.mjs';
export { createGitLabSourceProvider, acquireGitLabSourceGenome } from './source-genome-gitlab-provider-v20.mjs';

export {
  ingestSourceGenomeCatalog,
  SOURCE_INGESTION_SCHEMA,
} from './source-genome-ingestion-runner-v20.mjs';

export {
  FRAME_SOURCE_GENOME_SCHEMA,
  verifyFrameSourceGenomeObservation,
} from './source-genome-frame-observation-v20.mjs';
