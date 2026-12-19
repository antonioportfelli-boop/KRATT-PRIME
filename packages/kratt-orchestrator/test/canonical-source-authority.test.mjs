import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateCanonicalSourceAuthority } from '../src/canonical-source-authority.mjs';

const source = new URL('../../../../engineering/g0-05/canonical-source-authority.json', import.meta.url);
const read = async () => JSON.parse(await readFile(source, 'utf8'));

test('owner-declared personal KRATT main is selected only for development-source scope', async () => {
  const result = validateCanonicalSourceAuthority(await read());
  assert.equal(result.status, 'OWNER_DECLARED');
  assert.equal(result.repositoryId, 1440426380);
  assert.equal(result.repository, 'antonioportfelli-boop/KRATT-PRIME');
  assert.equal(result.branch, 'main');
  assert.equal(result.cryptographicAttestation, 'NOT_PROVIDED');
  assert.equal(result.mainMutationAllowed, false);
  assert.equal(result.productionAdmission, 'DENY');
  assert.equal(result.runtimeAdmission, 'DENY');
  assert.equal(result.dispatchAllowed, false);
});

test('organization repository remains separate and is not silently synchronized', async () => {
  const record = await read();
  assert.equal(record.separate_repositories[0].repository_id, 1440326022);
  assert.equal(record.separate_repositories[0].classification, 'SEPARATE_DIVERGENT_REPOSITORY');
  assert.equal(record.separate_repositories[0].mutation_policy, 'NO_AUTOMATIC_SYNC_OR_WRITE');
});

test('recorded source selection is not silently upgraded into a cryptographic signature', async () => {
  const record = await read();
  assert.equal(record.decision.selection_basis, 'EXPLICIT_OWNER_INSTRUCTION_IN_CHAT');
  assert.equal(record.decision.cryptographic_attestation, 'NOT_PROVIDED');
  assert.throws(() => validateCanonicalSourceAuthority({
    ...record,
    decision: { ...record.decision, cryptographic_attestation: 'VERIFIED' },
  }), /SOURCE_AUTHORITY_DECLARATION/);
});

test('source authority cannot grant main, production, dispatch, or V16 admission', async () => {
  const record = await read();
  const mutated = structuredClone(record);
  mutated.authority_limits.production_admission = 'ALLOW';
  assert.throws(() => validateCanonicalSourceAuthority(mutated), /SOURCE_AUTHORITY_LIMIT_ESCALATION/);
  const promotedMain = structuredClone(record);
  promotedMain.authority_limits.main_mutation_allowed = true;
  assert.throws(() => validateCanonicalSourceAuthority(promotedMain), /SOURCE_AUTHORITY_LIMIT_ESCALATION/);
});

test('unknown authority fields fail closed', async () => {
  const record = await read();
  record.decision.selfApproved = true;
  assert.throws(() => validateCanonicalSourceAuthority(record), /SOURCE_AUTHORITY_DECLARATION/);
});
