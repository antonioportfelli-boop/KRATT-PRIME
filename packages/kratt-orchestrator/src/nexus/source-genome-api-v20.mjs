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
