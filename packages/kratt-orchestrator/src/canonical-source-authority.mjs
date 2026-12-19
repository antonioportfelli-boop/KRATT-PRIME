import { readFile } from 'node:fs/promises';

const PERSONAL = Object.freeze({
  repositoryId: 1440426380,
  fullName: 'antonioportfelli-boop/KRATT-PRIME',
  branch: 'main',
});
const SHA = /^[a-f0-9]{40}$/;
const exact = (value, keys) => value !== null && typeof value === 'object' &&
  !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype &&
  Reflect.ownKeys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const fail = code => { throw new Error(code); };

/**
 * Validate an owner-declared source-selection record.
 *
 * This verifies the record's shape and pinned repository identity only. It
 * cannot authenticate the human who made the declaration, verify GitHub
 * ownership, or confer merge, execution, release, or production authority.
 */
export function validateCanonicalSourceAuthority(record) {
  if (!exact(record, [
    'schema_version', 'program_id', 'scope', 'decision', 'baseline',
    'separate_repositories', 'historical_tree_comparison', 'authority_limits',
  ]) || record.schema_version !== '3xtrinity.canonical-source-authority.v1' ||
      record.scope !== 'KRATT_PRIME_DEVELOPMENT_SOURCE') fail('SOURCE_AUTHORITY_SCHEMA');

  const d = record.decision;
  if (!exact(d, [
    'status', 'canonical_repository', 'selected_by', 'selection_basis',
    'decision_text', 'decided_at', 'cryptographic_attestation',
    'requires_future_reconfirmation_on_identity_or_scope_change',
  ]) || d.status !== 'OWNER_DECLARED' || d.selected_by !== 'ARHIDEKT' ||
      d.selection_basis !== 'EXPLICIT_OWNER_INSTRUCTION_IN_CHAT' ||
      d.cryptographic_attestation !== 'NOT_PROVIDED' ||
      d.requires_future_reconfirmation_on_identity_or_scope_change !== true) {
    fail('SOURCE_AUTHORITY_DECLARATION');
  }

  const c = d.canonical_repository;
  if (!exact(c, ['provider', 'repository_id', 'full_name', 'default_branch', 'role']) ||
      c.provider !== 'GitHub' || c.repository_id !== PERSONAL.repositoryId ||
      c.full_name !== PERSONAL.fullName || c.default_branch !== PERSONAL.branch ||
      c.role !== 'CANONICAL_DEVELOPMENT_SOURCE') fail('SOURCE_AUTHORITY_IDENTITY');

  if (!exact(record.baseline, ['main_commit', 'main_tree', 'observed_after_merge_of_pr']) ||
      !SHA.test(record.baseline.main_commit) || !SHA.test(record.baseline.main_tree) ||
      record.baseline.observed_after_merge_of_pr !== 186) fail('SOURCE_AUTHORITY_BASELINE');

  if (!Array.isArray(record.separate_repositories) || record.separate_repositories.length !== 1) {
    fail('SOURCE_AUTHORITY_SEPARATE_REPOSITORIES');
  }
  const [other] = record.separate_repositories;
  if (!exact(other, [
    'provider', 'repository_id', 'full_name', 'default_branch', 'observed_main',
    'classification', 'mutation_policy', 'note',
  ]) || other.repository_id !== 1440326022 ||
      other.full_name !== '3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME' ||
      other.classification !== 'SEPARATE_DIVERGENT_REPOSITORY' ||
      other.mutation_policy !== 'NO_AUTOMATIC_SYNC_OR_WRITE') {
    fail('SOURCE_AUTHORITY_SEPARATE_REPOSITORY_IDENTITY');
  }

  const limits = record.authority_limits;
  if (!exact(limits, [
    'main_mutation_allowed', 'force_push_allowed', 'auto_merge_allowed',
    'production_admission', 'runtime_admission', 'dispatch_allowed',
    'deployment_allowed', 'live_finance_allowed', 'vercel', 'v16_admission',
    'human_authority',
  ]) || limits.main_mutation_allowed !== false || limits.force_push_allowed !== false ||
      limits.auto_merge_allowed !== false || limits.production_admission !== 'DENY' ||
      limits.runtime_admission !== 'DENY' || limits.dispatch_allowed !== false ||
      limits.deployment_allowed !== false || limits.live_finance_allowed !== false ||
      limits.vercel !== 'EXCLUDED' || limits.v16_admission !== 'DENY' ||
      limits.human_authority !== 'SUPREME') fail('SOURCE_AUTHORITY_LIMIT_ESCALATION');

  return Object.freeze({
    status: 'OWNER_DECLARED',
    scope: record.scope,
    repositoryId: c.repository_id,
    repository: c.full_name,
    branch: c.default_branch,
    baselineCommit: record.baseline.main_commit,
    baselineTree: record.baseline.main_tree,
    cryptographicAttestation: 'NOT_PROVIDED',
    separateRepositoryCount: 1,
    mainMutationAllowed: false,
    productionAdmission: 'DENY',
    runtimeAdmission: 'DENY',
    dispatchAllowed: false,
  });
}

export async function readCanonicalSourceAuthority(url = new URL(
  '../../../../engineering/g0-05/canonical-source-authority.json',
  import.meta.url,
)) {
  const record = JSON.parse(await readFile(url, 'utf8'));
  return validateCanonicalSourceAuthority(record);
}
