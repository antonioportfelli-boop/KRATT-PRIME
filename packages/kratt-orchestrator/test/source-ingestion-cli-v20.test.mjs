import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAuthenticatedReadOnlyRequest,
  parseRepositoryAllowlist,
} from '../../../scripts/nexus-source-genome-ingest-v20.mjs';

const repositories = [
  { provider: 'github', repositoryId: '1440426380', fullName: 'antonioportfelli-boop/KRATT-PRIME' },
  { provider: 'gitlab', repositoryId: '86121543', fullName: 'goliath-os1/goliath-os' },
];

test('repository allowlist requires exact provider-scoped numeric identities', () => {
  const selected = parseRepositoryAllowlist('gitlab:86121543,github:1440426380', repositories, 2);
  assert.deepEqual(selected.map(item => item.provider + ':' + item.repositoryId),
    ['github:1440426380', 'gitlab:86121543']);
});

test('repository allowlist rejects unlisted, duplicate and excessive identities', () => {
  assert.throws(() => parseRepositoryAllowlist('github:999', repositories), /NEXUS_REPOSITORY_NOT_IN_CATALOG/);
  assert.throws(() => parseRepositoryAllowlist('github:1440426380,github:1440426380', repositories),
    /NEXUS_REPOSITORY_ALLOWLIST_INVALID/);
  assert.throws(() => parseRepositoryAllowlist('github:1440426380,gitlab:86121543', repositories, 1),
    /NEXUS_REPOSITORY_ALLOWLIST_INVALID/);
});

test('authenticated transport is GET-only and binds credentials to the provider origin', async () => {
  let captured;
  const request = createAuthenticatedReadOnlyRequest({
    provider: 'github',
    token: 'test-token-material-long-enough',
    fetchImpl: async (url, init) => { captured = { url, init }; return { status: 200 }; },
  });
  const result = await request('https://api.github.com/repos/owner/repo', {
    method: 'GET', headers: { accept: 'application/vnd.github+json' },
  });
  assert.equal(result.status, 200);
  assert.equal(captured.init.method, 'GET');
  assert.equal(captured.init.redirect, 'error');
  assert.equal(captured.init.headers.get('authorization'), 'Bearer test-token-material-long-enough');
  assert.equal(captured.url, 'https://api.github.com/repos/owner/repo');
});

test('authenticated transport denies writes, cross-origin requests and untrusted provider paths', async () => {
  const request = createAuthenticatedReadOnlyRequest({
    provider: 'gitlab', token: 'test-token-material-long-enough',
    fetchImpl: async () => { throw new Error('must not fetch rejected target'); },
  });
  await assert.rejects(() => request('https://gitlab.com/api/v4/projects/1', { method: 'POST' }),
    /NEXUS_PROVIDER_METHOD_DENIED/);
  await assert.rejects(() => request('https://evil.example/api/v4/projects/1', { method: 'GET' }),
    /NEXUS_PROVIDER_ORIGIN_DENIED/);
  await assert.rejects(() => request('https://gitlab.com/private/projects/1', { method: 'GET' }),
    /NEXUS_GITLAB_API_PATH_DENIED/);
});

test('provider token is required and never exposed by the transport factory', () => {
  assert.throws(() => createAuthenticatedReadOnlyRequest({ provider: 'github', token: '' }),
    /NEXUS_PROVIDER_TOKEN_REQUIRED/);
});
