#!/usr/bin/env node
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGitHubSourceProvider } from '../packages/kratt-orchestrator/src/nexus/source-genome-github-provider-v20.mjs';
import { createGitLabSourceProvider } from '../packages/kratt-orchestrator/src/nexus/source-genome-gitlab-provider-v20.mjs';
import { ingestSourceGenomeCatalog } from '../packages/kratt-orchestrator/src/nexus/source-genome-ingestion-runner-v20.mjs';

const fail = code => { throw new TypeError(code); };
const PROVIDERS = new Set(['github', 'gitlab']);
const MAX_CATALOG_BYTES = 10 * 1024 * 1024;

export function parseRepositoryAllowlist(raw, repositoryIdentities, maximum = 20) {
  if (typeof raw !== 'string' || raw.trim().length === 0) fail('NEXUS_REPOSITORY_ALLOWLIST_REQUIRED');
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 20) fail('NEXUS_REPOSITORY_LIMIT_INVALID');
  const requested = raw.split(',').map(value => value.trim());
  if (requested.length === 0 || requested.length > maximum || requested.some(value => !value))
    fail('NEXUS_REPOSITORY_ALLOWLIST_INVALID');
  const keys = new Set();
  for (const item of requested) {
    if (!/^(github|gitlab):[1-9][0-9]*$/.test(item) || keys.has(item))
      fail('NEXUS_REPOSITORY_ALLOWLIST_INVALID');
    keys.add(item);
  }
  if (!Array.isArray(repositoryIdentities)) fail('NEXUS_SOURCE_CATALOG_INVALID');
  const catalogue = new Map();
  for (const repository of repositoryIdentities) {
    if (!repository || !PROVIDERS.has(repository.provider) ||
        !/^[1-9][0-9]*$/.test(String(repository.repositoryId))) continue;
    const key = repository.provider + ':' + String(repository.repositoryId);
    if (catalogue.has(key)) fail('NEXUS_CATALOG_IDENTITY_DUPLICATE');
    catalogue.set(key, repository);
  }
  return Object.freeze([...keys].sort().map(key => {
    const repository = catalogue.get(key);
    if (!repository) fail('NEXUS_REPOSITORY_NOT_IN_CATALOG');
    return repository;
  }));
}

/**
 * Authenticated read-only transport. Tokens are closed over, never returned as data, and never
 * attached to a non-provider origin. Redirects are rejected to prevent credential forwarding.
 */
export function createAuthenticatedReadOnlyRequest({ provider, token, fetchImpl = globalThis.fetch } = {}) {
  if (!PROVIDERS.has(provider)) fail('NEXUS_PROVIDER_INVALID');
  if (typeof token !== 'string' || token.trim().length < 12) fail('NEXUS_PROVIDER_TOKEN_REQUIRED');
  if (typeof fetchImpl !== 'function') fail('NEXUS_FETCH_TRANSPORT_REQUIRED');
  const allowedOrigin = provider === 'github' ? 'https://api.github.com' : 'https://gitlab.com';
  const credential = token.trim();
  return async (input, init = {}) => {
    let target;
    try { target = new URL(input); } catch { fail('NEXUS_PROVIDER_URL_INVALID'); }
    const method = String(init.method ?? 'GET').toUpperCase();
    if (method !== 'GET') fail('NEXUS_PROVIDER_METHOD_DENIED');
    if (target.origin !== allowedOrigin) fail('NEXUS_PROVIDER_ORIGIN_DENIED');
    if (provider === 'gitlab' && !target.pathname.startsWith('/api/v4/'))
      fail('NEXUS_GITLAB_API_PATH_DENIED');
    if (provider === 'github' && !target.pathname.startsWith('/repos/'))
      fail('NEXUS_GITHUB_API_PATH_DENIED');

    const headers = new Headers(init.headers ?? {});
    headers.set('authorization', 'Bearer ' + credential);
    return fetchImpl(target.toString(), {
      method: 'GET', headers, redirect: 'error', signal: init.signal,
    });
  };
}

async function readCatalog(filePath) {
  if (typeof filePath !== 'string' || filePath.length === 0) fail('NEXUS_SOURCE_CATALOG_PATH_REQUIRED');
  const absolute = path.resolve(filePath);
  const info = await lstat(absolute).catch(() => null);
  if (!info || !info.isFile() || info.isSymbolicLink() || info.size < 2 || info.size > MAX_CATALOG_BYTES)
    fail('NEXUS_SOURCE_CATALOG_FILE_INVALID');
  let snapshot;
  try { snapshot = JSON.parse(await readFile(absolute, 'utf8')); }
  catch { fail('NEXUS_SOURCE_CATALOG_JSON_INVALID'); }
  if (!snapshot || snapshot.schemaVersion !== '1.0.0' ||
      snapshot.snapshotState !== 'PARTIAL_PROVIDER_INVENTORY' ||
      snapshot.authority?.runtimeAuthority !== 'NONE' ||
      snapshot.authority?.productionAdmission !== 'DENY' ||
      !Array.isArray(snapshot.repositoryIdentities))
    fail('NEXUS_SOURCE_CATALOG_TRUST_BOUNDARY_INVALID');
  return snapshot;
}

function readToken(env, key) {
  const value = env[key];
  if (typeof value !== 'string' || value.trim().length < 12) fail('NEXUS_PROVIDER_TOKEN_REQUIRED');
  return value.trim();
}

async function createPool(env, PoolClass) {
  if (env.NEXUS_SCHEMA_READY !== 'YES') fail('NEXUS_SCHEMA_PREFLIGHT_REQUIRED');
  if (typeof env.NEXUS_DATABASE_URL !== 'string' || !env.NEXUS_DATABASE_URL)
    fail('NEXUS_DATABASE_URL_REQUIRED');
  let url;
  try { url = new URL(env.NEXUS_DATABASE_URL); } catch { fail('NEXUS_DATABASE_URL_INVALID'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.username || !url.password ||
      (url.searchParams.has('sslmode') && url.searchParams.get('sslmode') !== 'verify-full'))
    fail('NEXUS_DATABASE_URL_INVALID');
  let Driver = PoolClass;
  if (!Driver) {
    try { Driver = (await import('pg')).Pool; }
    catch { fail('NEXUS_POSTGRES_DRIVER_UNAVAILABLE'); }
  }
  if (typeof Driver !== 'function') fail('NEXUS_POSTGRES_DRIVER_UNAVAILABLE');
  const pool = new Driver({
    connectionString: env.NEXUS_DATABASE_URL,
    ssl: { rejectUnauthorized: true },
    max: 2,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
    statement_timeout: 30000,
    query_timeout: 35000,
  });
  pool.on?.('error', () => {});
  try {
    const tables = await pool.query(
      "SELECT to_regclass('source_genome_snapshots') AS snapshots, " +
      "to_regclass('source_genome_snapshot_files') AS files, " +
      "to_regclass('source_genome_integrity_events') AS events"
    );
    const row = tables.rows?.[0];
    if (!row?.snapshots || !row?.files || !row?.events) fail('NEXUS_SCHEMA_NOT_MIGRATED');
    const columns = await pool.query(
      "SELECT column_name FROM information_schema.columns " +
      "WHERE table_schema=current_schema() AND table_name='source_genome_snapshots'"
    );
    const names = new Set(columns.rows.map(column => column.column_name));
    if (!names.has('parent_shas') || !names.has('refs')) fail('NEXUS_SCHEMA_V20_8_REQUIRED');
    const privileges = await pool.query(
      "SELECT has_table_privilege('source_genome_snapshots','INSERT') AS snapshot_insert, " +
      "has_table_privilege('source_genome_snapshots','SELECT') AS snapshot_select, " +
      "has_table_privilege('source_genome_snapshot_files','INSERT') AS files_insert, " +
      "has_table_privilege('source_genome_integrity_events','INSERT') AS events_insert"
    );
    const rights = privileges.rows?.[0];
    if (!rights?.snapshot_insert || !rights?.snapshot_select ||
        !rights?.files_insert || !rights?.events_insert)
      fail('NEXUS_LEDGER_PRIVILEGE_REQUIRED');
    return pool;
  } catch (error) {
    await pool.end().catch(() => {});
    if (error instanceof TypeError && /^[A-Z][A-Z0-9_]{2,95}$/.test(error.message)) throw error;
    fail('NEXUS_DATABASE_PREFLIGHT_FAILED');
  }
}

export async function runNexusSourceIngestion({
  env = process.env,
  argv = process.argv.slice(2),
  fetchImpl = globalThis.fetch,
  PoolClass,
} = {}) {
  if (argv.length > 1 || (argv.length === 1 && !['--dry-run', '--persist'].includes(argv[0])))
    fail('NEXUS_CLI_ARGUMENT_INVALID');
  const persist = argv[0] === '--persist';
  if (persist && env.NEXUS_SOURCE_PERSIST !== 'YES')
    fail('NEXUS_PERSISTENCE_EXPLICIT_GATE_REQUIRED');

  const snapshot = await readCatalog(env.NEXUS_SOURCE_CATALOG_PATH);
  const maximum = env.NEXUS_SOURCE_MAX_REPOSITORIES === undefined
    ? 6 : Number(env.NEXUS_SOURCE_MAX_REPOSITORIES);
  const repositories = parseRepositoryAllowlist(
    env.NEXUS_SOURCE_REPOSITORY_ALLOWLIST, snapshot.repositoryIdentities, maximum,
  );
  const needsGithub = repositories.some(repository => repository.provider === 'github');
  const needsGitlab = repositories.some(repository => repository.provider === 'gitlab');
  const githubRequest = needsGithub ? createAuthenticatedReadOnlyRequest({
    provider: 'github', token: readToken(env, 'NEXUS_GITHUB_READ_TOKEN'), fetchImpl,
  }) : null;
  const gitlabRequest = needsGitlab ? createAuthenticatedReadOnlyRequest({
    provider: 'gitlab', token: readToken(env, 'NEXUS_GITLAB_READ_TOKEN'), fetchImpl,
  }) : null;

  let pool = null;
  try {
    if (persist) pool = await createPool(env, PoolClass);
    const result = await ingestSourceGenomeCatalog({
      repositories,
      providerFactories: {
        ...(githubRequest ? {
          github: repository => createGitHubSourceProvider({ repository, request: githubRequest }),
        } : {}),
        ...(gitlabRequest ? {
          gitlab: repository => createGitLabSourceProvider({ repository, request: gitlabRequest }),
        } : {}),
      },
      pool,
      persistSnapshots: persist,
      concurrency: Math.min(2, repositories.length),
      maxFiles: 25000,
      maxFileBytes: 25 * 1024 * 1024,
      maxTotalBytes: 512 * 1024 * 1024,
    });
    return Object.freeze({
      ...result,
      mode: persist ? 'PERSIST' : 'DRY_RUN',
      catalogSnapshotId: snapshot.snapshotId,
      selectedRepositoryCount: repositories.length,
    });
  } finally {
    if (pool) await pool.end().catch(() => {});
  }
}

const isMain = process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runNexusSourceIngestion().then(result => {
    console.log(JSON.stringify(result, null, 2));
    if (!['ACQUIRED_COMPLETE', 'PERSISTED_COMPLETE'].includes(result.state)) process.exitCode = 1;
  }).catch(error => {
    const code = error instanceof TypeError && /^[A-Z][A-Z0-9_]{2,95}$/.test(error.message)
      ? error.message : 'NEXUS_SOURCE_INGESTION_FAILED';
    console.error(JSON.stringify({ state: 'BLOCKED', errorCode: code }));
    process.exitCode = 1;
  });
}
