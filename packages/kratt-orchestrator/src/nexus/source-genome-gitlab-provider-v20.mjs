import { createHash } from 'node:crypto';
import { acquireSourceGenome } from './source-genome-acquirer-v20.mjs';

const SHA1 = /^[a-f0-9]{40}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const fail = code => { throw new TypeError(code); };
const ordinal = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const SAFE_MODES = new Set(['100644', '100755', '120000', '160000']);
const BASE64_UNUSED = null;

function bounded(value, name, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) fail(name + '_INVALID');
  return value;
}

function safePath(path) {
  return typeof path === 'string' && path.length > 0 && path.length <= 1024 &&
    !path.startsWith('/') && !path.endsWith('/') && !path.includes('\\') &&
    !path.includes('\0') && !path.includes(':') &&
    !path.split('/').some(part => !part || part === '.' || part === '..');
}

function validateRepository(repository) {
  if (!repository || repository.provider !== 'gitlab' ||
      !/^[1-9][0-9]*$/.test(String(repository.repositoryId)) ||
      !/^[1-9][0-9]*$/.test(String(repository.ownerId)) ||
      typeof repository.fullName !== 'string' ||
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository.fullName) ||
      typeof repository.defaultBranch !== 'string' ||
      repository.defaultBranch.length < 1 || repository.defaultBranch.length > 255)
    fail('GITLAB_REPOSITORY_IDENTITY_INVALID');
  let canonical;
  try { canonical = new URL(repository.canonicalUrl); }
  catch { fail('GITLAB_REPOSITORY_URL_INVALID'); }
  if (canonical.protocol !== 'https:' || canonical.hostname.toLowerCase() !== 'gitlab.com' ||
      canonical.username || canonical.password || canonical.search || canonical.hash ||
      canonical.pathname.replace(/\/$/, '') !== '/' + repository.fullName)
    fail('GITLAB_REPOSITORY_URL_INVALID');
  return String(repository.repositoryId);
}

async function readJson(request, target, operation) {
  let response;
  try {
    response = await request(target, {
      method: 'GET',
      headers: { accept: 'application/json', 'x-gitlab-api-version': 'v4' },
    });
  } catch {
    fail('GITLAB_' + operation + '_NETWORK_ERROR');
  }
  if (!response || !Number.isInteger(response.status)) fail('GITLAB_' + operation + '_RESPONSE_INVALID');
  if (response.status < 200 || response.status >= 300) fail('GITLAB_' + operation + '_HTTP_' + response.status);
  let payload;
  try { payload = await response.json(); }
  catch { fail('GITLAB_' + operation + '_JSON_INVALID'); }
  if (!payload || typeof payload !== 'object') fail('GITLAB_' + operation + '_PAYLOAD_INVALID');
  return payload;
}

function responseHeader(response, name) {
  try {
    if (response.headers && typeof response.headers.get === 'function')
      return response.headers.get(name);
    if (response.headers && typeof response.headers === 'object')
      return response.headers[name.toLowerCase()] ?? response.headers[name] ?? null;
  } catch { /* treat unavailable pagination headers as absent */ }
  return null;
}

function gitObjectSha(type, bytes, format) {
  const header = Buffer.from(type + ' ' + bytes.length + '\0', 'utf8');
  return createHash(format).update(header).update(bytes).digest('hex');
}

function gitTreePayload(children, format) {
  const sorted = [...children].sort((a, b) => {
    const aName = Buffer.from(a.name + (a.type === 'tree' ? '/' : ''), 'utf8');
    const bName = Buffer.from(b.name + (b.type === 'tree' ? '/' : ''), 'utf8');
    return Buffer.compare(aName, bName);
  });
  const parts = [];
  for (const entry of sorted) {
    if (!/^[0-7]{5,6}$/.test(entry.mode) || !safePath(entry.name) || entry.name.includes('/'))
      fail('GITLAB_TREE_ENTRY_INVALID');
    if (!SHA1.test(entry.sha) && !SHA256.test(entry.sha)) fail('GITLAB_TREE_OBJECT_SHA_INVALID');
    parts.push(Buffer.from(entry.mode + ' ' + entry.name + '\0', 'utf8'));
    parts.push(Buffer.from(entry.sha, 'hex'));
  }
  return Buffer.concat(parts);
}

function reconstructGitTree(entries, format) {
  const byPath = new Map();
  const directories = new Map([['', { expectedSha: null }]]);
  const children = new Map([['', []]]);

  for (const entry of entries) {
    if (!safePath(entry.path) || byPath.has(entry.path)) fail('GITLAB_TREE_PATH_INVALID');
    byPath.set(entry.path, entry);
    if (entry.type === 'tree') {
      directories.set(entry.path, { expectedSha: entry.sha });
      children.set(entry.path, []);
    }
  }

  for (const entry of entries) {
    const slash = entry.path.lastIndexOf('/');
    const parent = slash < 0 ? '' : entry.path.slice(0, slash);
    const name = slash < 0 ? entry.path : entry.path.slice(slash + 1);
    const parentNode = directories.get(parent);
    if (!parentNode || !children.has(parent)) fail('GITLAB_TREE_PARENT_MISSING');
    if (entry.type === 'tree') {
      children.get(parent).push({ name, type: 'tree', mode: '40000', sha: entry.sha, path: entry.path });
    } else {
      children.get(parent).push({ name, type: 'blob', mode: entry.mode, sha: entry.sha, path: entry.path });
    }
  }

  const directoryPaths = [...directories.keys()].filter(Boolean)
    .sort((a, b) => b.split('/').length - a.split('/').length || ordinal(b, a));
  const computed = new Map();
  for (const path of directoryPaths) {
    const normalized = children.get(path).map(child => ({
      name: child.name,
      type: child.type,
      mode: child.mode,
      sha: child.type === 'tree' ? computed.get(child.path) : child.sha,
    }));
    if (normalized.some(child => !child.sha)) fail('GITLAB_TREE_CHILD_UNRESOLVED');
    const payload = gitTreePayload(normalized, format);
    const sha = gitObjectSha('tree', payload, format);
    if (sha !== directories.get(path).expectedSha) fail('GITLAB_TREE_DIRECTORY_HASH_MISMATCH');
    computed.set(path, sha);
  }

  const rootChildren = children.get('').map(child => ({
    name: child.name, type: child.type, mode: child.mode,
    sha: child.type === 'tree' ? computed.get(child.path) : child.sha,
  }));
  const rootPayload = gitTreePayload(rootChildren, format);
  return gitObjectSha('tree', rootPayload, format);
}

/**
 * A read-only GitLab.com adapter for the shared source-genome acquirer.
 * It authenticates only through the caller-supplied transport; no credentials are accepted or
 * persisted by this module. GitLab's commit API does not expose a tree SHA, so the exact Git tree
 * object is reconstructed from all provider-returned blob/tree IDs and checked at every
 * directory boundary. The ref itself remains pinned to the requested commit SHA.
 */
export function createGitLabSourceProvider({
  repository,
  request,
  apiBase = 'https://gitlab.com/api/v4',
  pageSize = 100,
  maxRefPages = 100,
  maxTreePages = 1000,
  maxTreeEntries = 100000,
} = {}) {
  if (typeof request !== 'function') fail('GITLAB_AUTHENTICATED_TRANSPORT_REQUIRED');
  const projectId = validateRepository(repository);
  bounded(pageSize, 'GITLAB_PAGE_SIZE', 1, 100);
  bounded(maxRefPages, 'GITLAB_MAX_REF_PAGES', 1, 1000);
  bounded(maxTreePages, 'GITLAB_MAX_TREE_PAGES', 1, 5000);
  bounded(maxTreeEntries, 'GITLAB_MAX_TREE_ENTRIES', 1, 250000);
  let api;
  try { api = new URL(apiBase); } catch { fail('GITLAB_API_BASE_INVALID'); }
  if (api.protocol !== 'https:' || api.hostname.toLowerCase() !== 'gitlab.com' ||
      api.username || api.password || api.search || api.hash ||
      !api.pathname.replace(/\/$/, '').endsWith('/api/v4'))
    fail('GITLAB_API_BASE_INVALID');
  const base = api.origin + api.pathname.replace(/\/$/, '');
  const projectEndpoint = '/projects/' + encodeURIComponent(projectId);
  let identityPromise;
  const treeCache = new Map();

  const target = path => new URL(base + path, base).toString();

  const verifyRepositoryIdentity = async () => {
    if (!identityPromise) {
      identityPromise = readJson(request, target(projectEndpoint), 'PROJECT').then(project => {
        if (String(project.id) !== projectId ||
            String(project.namespace?.id) !== String(repository.ownerId) ||
            typeof project.path_with_namespace !== 'string' ||
            project.path_with_namespace.toLowerCase() !== repository.fullName.toLowerCase() ||
            project.default_branch !== repository.defaultBranch)
          fail('GITLAB_REPOSITORY_IDENTITY_MISMATCH');
        if (project.visibility !== repository.visibility)
          fail('GITLAB_REPOSITORY_VISIBILITY_MISMATCH');
        return Object.freeze({
          id: String(project.id), namespaceId: String(project.namespace.id),
          fullName: project.path_with_namespace, defaultBranch: project.default_branch,
          visibility: project.visibility,
        });
      });
    }
    return identityPromise;
  };

  const pages = async (endpoint, operation, limitPages, query = {}) => {
    const items = [];
    for (let page = 1; page <= limitPages; page++) {
      const url = new URL(target(endpoint));
      url.searchParams.set('per_page', String(pageSize));
      url.searchParams.set('page', String(page));
      for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
      let response;
      try {
        response = await request(url.toString(), {
          method: 'GET',
          headers: { accept: 'application/json', 'x-gitlab-api-version': 'v4' },
        });
      } catch {
        fail('GITLAB_' + operation + '_NETWORK_ERROR');
      }
      if (!response || !Number.isInteger(response.status)) fail('GITLAB_' + operation + '_RESPONSE_INVALID');
      if (response.status < 200 || response.status >= 300) fail('GITLAB_' + operation + '_HTTP_' + response.status);
      let rows;
      try { rows = await response.json(); } catch { fail('GITLAB_' + operation + '_JSON_INVALID'); }
      if (!Array.isArray(rows)) fail('GITLAB_' + operation + '_PAGE_INVALID');
      items.push(...rows);
      if (items.length > maxTreeEntries) fail('GITLAB_' + operation + '_ITEM_LIMIT_EXCEEDED');
      const next = responseHeader(response, 'x-next-page');
      if (next !== null) {
        if (next === '') return items;
        if (!/^[1-9][0-9]*$/.test(String(next))) fail('GITLAB_' + operation + '_NEXT_PAGE_INVALID');
        if (Number(next) !== page + 1) fail('GITLAB_' + operation + '_PAGINATION_GAP');
      } else if (rows.length < pageSize) {
        return items;
      }
    }
    fail('GITLAB_' + operation + '_PAGINATION_LIMIT_REACHED');
  };

  const listRefs = async () => {
    await verifyRepositoryIdentity();
    const [branches, tags] = await Promise.all([
      pages(projectEndpoint + '/repository/branches', 'BRANCHES', maxRefPages),
      pages(projectEndpoint + '/repository/tags', 'TAGS', maxRefPages),
    ]);
    const refs = [];
    for (const branch of branches) {
      if (!branch || typeof branch.name !== 'string' ||
          (!SHA1.test(branch.commit?.id ?? '') && !SHA256.test(branch.commit?.id ?? '')))
        fail('GITLAB_BRANCH_REF_INVALID');
      refs.push({ name: 'refs/heads/' + branch.name, commitSha: branch.commit.id });
    }
    for (const tag of tags) {
      if (!tag || typeof tag.name !== 'string' ||
          (!SHA1.test(tag.commit?.id ?? '') && !SHA256.test(tag.commit?.id ?? '')))
        fail('GITLAB_TAG_REF_INVALID');
      refs.push({ name: 'refs/tags/' + tag.name, commitSha: tag.commit.id });
    }
    refs.sort((a, b) => ordinal(a.name, b.name));
    if (refs.length > 10000) fail('GITLAB_REF_LIST_LIMIT_EXCEEDED');
    if (new Set(refs.map(ref => ref.name)).size !== refs.length) fail('GITLAB_REF_DUPLICATE');
    return Object.freeze({ complete: true, refs: Object.freeze(refs) });
  };

  const getTreeForCommit = async commitSha => {
    const raw = await pages(projectEndpoint + '/repository/tree', 'TREE', maxTreePages, {
      ref: commitSha, recursive: 'true',
    });
    const entries = raw.map(item => {
      if (!item || typeof item.path !== 'string' ||
          (!SHA1.test(item.id ?? '') && !SHA256.test(item.id ?? '')))
        fail('GITLAB_TREE_ENTRY_INVALID');
      if (item.type === 'tree') {
        if (item.mode !== '040000') fail('GITLAB_TREE_DIRECTORY_MODE_INVALID');
        return { path: item.path, type: 'tree', mode: '040000', sha: item.id };
      }
      if (item.type !== 'blob' || !SAFE_MODES.has(item.mode))
        fail(item.mode === '120000' ? 'GITLAB_TREE_SYMLINK_REJECTED' : 'GITLAB_TREE_BLOB_INVALID');
      return { path: item.path, type: 'blob', mode: item.mode, sha: item.id };
    });
    if (entries.length > maxTreeEntries) fail('GITLAB_TREE_ENTRY_LIMIT_EXCEEDED');
    entries.sort((a, b) => ordinal(a.path, b.path));
    const format = commitSha.length === 64 ? 'sha256' : 'sha1';
    const treeSha = reconstructGitTree(entries, format);
    const tree = Object.freeze({ sha: treeSha, complete: true, truncated: false, entries: Object.freeze(entries) });
    treeCache.set(treeSha, tree);
    return tree;
  };

  const getCommit = async sha => {
    if (!SHA1.test(sha ?? '') && !SHA256.test(sha ?? '')) fail('GITLAB_COMMIT_SHA_INVALID');
    await verifyRepositoryIdentity();
    const commit = await readJson(request, target(projectEndpoint + '/repository/commits/' + sha), 'COMMIT');
    if (commit.id !== sha || !Array.isArray(commit.parent_ids))
      fail('GITLAB_COMMIT_IDENTITY_MISMATCH');
    const parentShas = commit.parent_ids;
    if (parentShas.some(parent => !SHA1.test(parent) && !SHA256.test(parent)) ||
        new Set(parentShas).size !== parentShas.length)
      fail('GITLAB_COMMIT_PARENT_INVALID');
    const tree = await getTreeForCommit(sha);
    return Object.freeze({
      sha: commit.id,
      treeSha: tree.sha,
      parentShas: Object.freeze([...parentShas]),
    });
  };

  const getTree = async sha => {
    const tree = treeCache.get(sha);
    if (!tree) fail('GITLAB_TREE_NOT_BOUND_TO_VERIFIED_COMMIT');
    return tree;
  };

  const getBlob = async sha => {
    if (!SHA1.test(sha ?? '') && !SHA256.test(sha ?? '')) fail('GITLAB_BLOB_SHA_INVALID');
    let response;
    try {
      response = await request(target(projectEndpoint + '/repository/blobs/' + sha + '/raw'), {
        method: 'GET',
        headers: { accept: 'application/octet-stream', 'x-gitlab-api-version': 'v4' },
      });
    } catch {
      fail('GITLAB_BLOB_NETWORK_ERROR');
    }
    if (!response || !Number.isInteger(response.status)) fail('GITLAB_BLOB_RESPONSE_INVALID');
    if (response.status < 200 || response.status >= 300) fail('GITLAB_BLOB_HTTP_' + response.status);
    let bytes;
    try {
      if (typeof response.arrayBuffer === 'function') bytes = new Uint8Array(await response.arrayBuffer());
      else if (typeof response.bytes === 'function') bytes = new Uint8Array(await response.bytes());
      else fail('GITLAB_BLOB_BODY_UNSUPPORTED');
    } catch (error) {
      if (error instanceof TypeError && /^GITLAB_/.test(error.message)) throw error;
      fail('GITLAB_BLOB_READ_FAILED');
    }
    return bytes;
  };

  return Object.freeze({ listRefs, getCommit, getTree, getBlob, verifyRepositoryIdentity });
}

export async function acquireGitLabSourceGenome(options = {}) {
  const {
    repository, request, apiBase, pageSize, maxRefPages, maxTreePages, maxTreeEntries, ...limits
  } = options;
  const provider = createGitLabSourceProvider({
    repository, request, apiBase, pageSize, maxRefPages, maxTreePages, maxTreeEntries,
  });
  return acquireSourceGenome({ repository, ...provider, ...limits });
}
