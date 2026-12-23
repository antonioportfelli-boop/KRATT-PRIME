import { acquireSourceGenome } from './source-genome-acquirer-v20.mjs';

const SHA1 = /^[a-f0-9]{40}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const fail = code => { throw new TypeError(code); };
const ordinal = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function bounded(value, name, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) fail(name + '_INVALID');
  return value;
}

function repositoryPath(repository) {
  if (!repository || repository.provider !== 'github' ||
      !/^[1-9][0-9]*$/.test(String(repository.repositoryId)) ||
      !/^[1-9][0-9]*$/.test(String(repository.ownerId)) ||
      typeof repository.fullName !== 'string' ||
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository.fullName) ||
      typeof repository.defaultBranch !== 'string' || repository.defaultBranch.length < 1 ||
      repository.defaultBranch.length > 255) fail('GITHUB_REPOSITORY_IDENTITY_INVALID');
  const url = new URL(repository.canonicalUrl);
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com' ||
      url.username || url.password || url.search || url.hash ||
      url.pathname.replace(/\/$/, '') !== '/' + repository.fullName)
    fail('GITHUB_REPOSITORY_URL_INVALID');
  return repository.fullName.split('/').map(encodeURIComponent).join('/');
}

function safeSegment(value) {
  return typeof value === 'string' && value.length > 0 && value !== '.' && value !== '..' &&
    !value.includes('/') && !value.includes('\\') && !value.includes('\0');
}

async function readJson(request, url, operation) {
  let response;
  try {
    response = await request(url, {
      method: 'GET',
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
      },
    });
  } catch {
    fail('GITHUB_' + operation + '_NETWORK_ERROR');
  }
  if (!response || !Number.isInteger(response.status)) fail('GITHUB_' + operation + '_RESPONSE_INVALID');
  if (response.status < 200 || response.status >= 300) fail('GITHUB_' + operation + '_HTTP_' + response.status);
  let value;
  try { value = await response.json(); }
  catch { fail('GITHUB_' + operation + '_JSON_INVALID'); }
  if (!value || typeof value !== 'object') fail('GITHUB_' + operation + '_PAYLOAD_INVALID');
  return value;
}

/**
 * Create a read-only GitHub source provider using an injected authenticated transport.
 * Authentication stays in the caller's transport and is never accepted, stored or logged here.
 */
export function createGitHubSourceProvider({
  repository,
  request,
  apiBase = 'https://api.github.com',
  pageSize = 100,
  maxRefPages = 100,
  maxTreeEntries = 100000,
  maxTreeDirectories = 10000,
} = {}) {
  if (typeof request !== 'function') fail('GITHUB_AUTHENTICATED_TRANSPORT_REQUIRED');
  const encodedRepo = repositoryPath(repository);
  bounded(pageSize, 'GITHUB_PAGE_SIZE', 1, 100);
  bounded(maxRefPages, 'GITHUB_MAX_REF_PAGES', 1, 1000);
  bounded(maxTreeEntries, 'GITHUB_MAX_TREE_ENTRIES', 1, 250000);
  bounded(maxTreeDirectories, 'GITHUB_MAX_TREE_DIRECTORIES', 1, 25000);
  const api = new URL(apiBase);
  if (api.protocol !== 'https:' || api.username || api.password || api.search || api.hash)
    fail('GITHUB_API_BASE_INVALID');
  const base = api.origin;
  const repoEndpoint = '/repos/' + encodedRepo;
  let identityPromise;

  const url = path => new URL(path, base).toString();
  const verifyRepositoryIdentity = async () => {
    if (!identityPromise) {
      identityPromise = readJson(request, url(repoEndpoint), 'REPOSITORY').then(data => {
        if (String(data.id) !== String(repository.repositoryId) ||
            String(data.owner?.id) !== String(repository.ownerId) ||
            typeof data.full_name !== 'string' ||
            data.full_name.toLowerCase() !== repository.fullName.toLowerCase() ||
            data.default_branch !== repository.defaultBranch)
          fail('GITHUB_REPOSITORY_IDENTITY_MISMATCH');
        const visibility = data.visibility ?? (data.private ? 'private' : 'public');
        if (visibility !== repository.visibility) fail('GITHUB_REPOSITORY_VISIBILITY_MISMATCH');
        return Object.freeze({ id: String(data.id), ownerId: String(data.owner.id), fullName: data.full_name,
          defaultBranch: data.default_branch, visibility });
      });
    }
    return identityPromise;
  };

  const pages = async endpoint => {
    const all = [];
    for (let page = 1; page <= maxRefPages; page++) {
      const target = new URL(endpoint, base);
      target.searchParams.set('per_page', String(pageSize));
      target.searchParams.set('page', String(page));
      const rows = await readJson(request, target.toString(), 'REFS');
      if (!Array.isArray(rows)) fail('GITHUB_REF_PAGE_INVALID');
      all.push(...rows);
      if (all.length > 10000) fail('GITHUB_REF_LIST_LIMIT_EXCEEDED');
      if (rows.length < pageSize) return all;
    }
    fail('GITHUB_REF_PAGINATION_LIMIT_REACHED');
  };

  const listRefs = async () => {
    await verifyRepositoryIdentity();
    const [branches, tags] = await Promise.all([
      pages(repoEndpoint + '/branches'),
      pages(repoEndpoint + '/tags'),
    ]);
    const refs = [];
    for (const branch of branches) {
      if (!branch || typeof branch.name !== 'string' ||
          (!SHA1.test(branch.commit?.sha ?? '') && !SHA256.test(branch.commit?.sha ?? '')))
        fail('GITHUB_BRANCH_REF_INVALID');
      refs.push({ name: 'refs/heads/' + branch.name, commitSha: branch.commit.sha });
    }
    for (const tag of tags) {
      if (!tag || typeof tag.name !== 'string' ||
          (!SHA1.test(tag.commit?.sha ?? '') && !SHA256.test(tag.commit?.sha ?? '')))
        fail('GITHUB_TAG_REF_INVALID');
      refs.push({ name: 'refs/tags/' + tag.name, commitSha: tag.commit.sha });
    }
    refs.sort((a, b) => ordinal(a.name, b.name));
    if (new Set(refs.map(ref => ref.name)).size !== refs.length) fail('GITHUB_REF_DUPLICATE');
    return Object.freeze({ complete: true, refs: Object.freeze(refs) });
  };

  const getCommit = async sha => {
    if (!SHA1.test(sha ?? '') && !SHA256.test(sha ?? '')) fail('GITHUB_COMMIT_SHA_INVALID');
    const data = await readJson(request, url(repoEndpoint + '/git/commits/' + sha), 'COMMIT');
    if (data.sha !== sha ||
        (!SHA1.test(data.tree?.sha ?? '') && !SHA256.test(data.tree?.sha ?? '')) ||
        !Array.isArray(data.parents)) fail('GITHUB_COMMIT_IDENTITY_MISMATCH');
    const parentShas = data.parents.map(parent => parent?.sha);
    if (parentShas.some(parent => !SHA1.test(parent ?? '') && !SHA256.test(parent ?? '')))
      fail('GITHUB_COMMIT_PARENT_INVALID');
    return Object.freeze({ sha: data.sha, treeSha: data.tree.sha, parentShas: Object.freeze(parentShas) });
  };

  const normalizeTreeEntry = (entry, prefix = '') => {
    if (!entry || typeof entry.path !== 'string' || !entry.path || entry.path.startsWith('/') ||
        entry.path.split('/').some(part => !safeSegment(part)))
      fail('GITHUB_TREE_PATH_INVALID');
    const path = prefix ? prefix + '/' + entry.path : entry.path;
    if (entry.type === 'tree') {
      if (entry.mode !== '040000' || (!SHA1.test(entry.sha ?? '') && !SHA256.test(entry.sha ?? '')))
        fail('GITHUB_TREE_DIRECTORY_INVALID');
      return { path, mode: entry.mode, type: 'tree', sha: entry.sha };
    }
    if (entry.type !== 'blob' || !['100644','100755','120000','160000'].includes(entry.mode) ||
        (!SHA1.test(entry.sha ?? '') && !SHA256.test(entry.sha ?? '')) ||
        (entry.size !== undefined && (!Number.isSafeInteger(entry.size) || entry.size < 0)))
      fail('GITHUB_TREE_BLOB_INVALID');
    return { path, mode: entry.mode, type: 'blob', sha: entry.sha, ...(entry.size === undefined ? {} : { size: entry.size }) };
  };

  const getTree = async sha => {
    if (!SHA1.test(sha ?? '') && !SHA256.test(sha ?? '')) fail('GITHUB_TREE_SHA_INVALID');
    const recursive = await readJson(request, url(repoEndpoint + '/git/trees/' + sha + '?recursive=1'), 'TREE');
    if (recursive.sha !== sha || !Array.isArray(recursive.tree)) fail('GITHUB_TREE_IDENTITY_MISMATCH');
    if (recursive.truncated !== true) {
      const entries = recursive.tree.map(entry => normalizeTreeEntry(entry));
      if (entries.length > maxTreeEntries) fail('GITHUB_TREE_ENTRY_LIMIT_EXCEEDED');
      entries.sort((a, b) => ordinal(a.path, b.path));
      return Object.freeze({ sha, complete: true, truncated: false, entries: Object.freeze(entries) });
    }

    // GitHub truncates large recursive trees. Rewalk each subtree separately so no source path is omitted.
    const queue = [{ sha, prefix: '' }];
    const entries = [];
    let directories = 0;
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const current = queue[cursor];
      const node = await readJson(request, url(repoEndpoint + '/git/trees/' + current.sha), 'TREE_NODE');
      if (node.sha !== current.sha || node.truncated === true || !Array.isArray(node.tree))
        fail('GITHUB_TREE_NODE_INCOMPLETE');
      for (const item of node.tree) {
        if (!item || !safeSegment(item.path)) fail('GITHUB_TREE_PATH_INVALID');
        const full = current.prefix ? current.prefix + '/' + item.path : item.path;
        const mapped = normalizeTreeEntry({ ...item, path: full });
        entries.push(mapped);
        if (mapped.type === 'tree') {
          directories++;
          if (directories > maxTreeDirectories) fail('GITHUB_TREE_DIRECTORY_LIMIT_EXCEEDED');
          queue.push({ sha: mapped.sha, prefix: full });
        }
        if (entries.length > maxTreeEntries) fail('GITHUB_TREE_ENTRY_LIMIT_EXCEEDED');
      }
    }
    entries.sort((a, b) => ordinal(a.path, b.path));
    return Object.freeze({ sha, complete: true, truncated: false, entries: Object.freeze(entries) });
  };

  const getBlob = async sha => {
    if (!SHA1.test(sha ?? '') && !SHA256.test(sha ?? '')) fail('GITHUB_BLOB_SHA_INVALID');
    const data = await readJson(request, url(repoEndpoint + '/git/blobs/' + sha), 'BLOB');
    if (data.sha !== sha || data.encoding !== 'base64' ||
        !Number.isSafeInteger(data.size) || data.size < 0 || typeof data.content !== 'string')
      fail('GITHUB_BLOB_METADATA_INVALID');
    const encoded = data.content.replace(/\s/g, '');
    if (!BASE64.test(encoded)) fail('GITHUB_BLOB_BASE64_INVALID');
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.byteLength !== data.size) fail('GITHUB_BLOB_SIZE_MISMATCH');
    return new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  };

  return Object.freeze({ listRefs, getCommit, getTree, getBlob, verifyRepositoryIdentity });
}

export async function acquireGitHubSourceGenome(options = {}) {
  const { repository, request, apiBase, pageSize, maxRefPages, maxTreeEntries, maxTreeDirectories, ...limits } = options;
  const provider = createGitHubSourceProvider({ repository, request, apiBase, pageSize, maxRefPages,
    maxTreeEntries, maxTreeDirectories });
  return acquireSourceGenome({ repository, ...provider, ...limits });
}
