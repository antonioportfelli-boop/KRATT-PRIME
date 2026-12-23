import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { acquireGitLabSourceGenome, createGitLabSourceProvider } from '../src/nexus/source-genome-gitlab-provider-v20.mjs';

const apiBase = 'https://gitlab.test/api/v4';
const repository = {
  provider: 'gitlab',
  repositoryId: 86121543,
  ownerId: 4242,
  fullName: 'goliath-os1/goliath-os',
  canonicalUrl: 'https://gitlab.com/goliath-os1/goliath-os',
  visibility: 'private',
  defaultBranch: 'main',
};
const commitSha = 'a'.repeat(40);
const parentSha = 'b'.repeat(40);
const source = Buffer.from('export const recovered = true;\n');
const sourceBlobSha = createHash('sha1')
  .update(Buffer.from('blob ' + source.length + '\0'))
  .update(source).digest('hex');
const response = (value, headers = {}) => ({
  status: 200,
  headers: { get: name => headers[name.toLowerCase()] ?? null },
  json: async () => value,
});
const binaryResponse = bytes => ({
  status: 200,
  arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
});

function gitTreeSha(children) {
  const sorted = [...children].sort((a,b) => {
    const x = Buffer.from(a.name + (a.type === 'tree' ? '/' : ''));
    const y = Buffer.from(b.name + (b.type === 'tree' ? '/' : ''));
    return Buffer.compare(x,y);
  });
  const body = Buffer.concat(sorted.flatMap(entry => [
    Buffer.from(entry.mode + ' ' + entry.name + '\0'),
    Buffer.from(entry.sha,'hex'),
  ]));
  return createHash('sha1').update(Buffer.from('tree ' + body.length + '\0')).update(body).digest('hex');
}
const nestedTreeSha = gitTreeSha([{name:'recovered.mjs',type:'blob',mode:'100644',sha:sourceBlobSha}]);
const readme = Buffer.from('# GOLIATH\n');
const readmeSha = createHash('sha1')
  .update(Buffer.from('blob ' + readme.length + '\0')).update(readme).digest('hex');
const rootTreeSha = gitTreeSha([
  {name:'src',type:'tree',mode:'40000',sha:nestedTreeSha},
  {name:'README.md',type:'blob',mode:'100644',sha:readmeSha},
]);

function projectPayload(overrides = {}) {
  return {
    id: repository.repositoryId,
    path_with_namespace: repository.fullName,
    default_branch: repository.defaultBranch,
    visibility: repository.visibility,
    namespace: { id: repository.ownerId },
    ...overrides,
  };
}

function fakeRequest(routes) {
  const calls = [];
  const request = async (target, init) => {
    const url = new URL(target);
    calls.push({ url, init });
    const result = routes(url, init);
    if (result === undefined) return { status: 404, json: async () => ({ message:'not found' }) };
    return result;
  };
  request.calls = calls;
  return request;
}

test('GitLab adapter verifies numeric project identity, paginates refs/tree, and hashes actual Git trees', async () => {
  const request = fakeRequest((url) => {
    if (url.pathname === '/api/v4/projects/86121543') return response(projectPayload());
    if (url.pathname.endsWith('/repository/branches')) {
      const page = Number(url.searchParams.get('page'));
      if (page === 1) return response([
        { name:'main', commit:{ id:commitSha } },
        { name:'work/v20.8', commit:{ id:commitSha } },
      ], { 'x-next-page':'2' });
      if (page === 2) return response([
        { name:'work/v20.8-next', commit:{ id:parentSha } },
      ], { 'x-next-page':'' });
    }
    if (url.pathname.endsWith('/repository/tags')) return response([
      { name:'v20.8.0', commit:{ id:commitSha } },
    ]);
    if (url.pathname.endsWith('/repository/commits/' + commitSha)) return response({
      id:commitSha, parent_ids:[parentSha],
    });
    if (url.pathname.endsWith('/repository/tree')) {
      const page = Number(url.searchParams.get('page'));
      if (url.searchParams.get('ref') !== commitSha || url.searchParams.get('recursive') !== 'true')
        return undefined;
      if (page === 1) return response([
        { path:'README.md', type:'blob', mode:'100644', id:readmeSha },
        { path:'src', type:'tree', mode:'040000', id:nestedTreeSha },
      ], { 'x-next-page':'2' });
      if (page === 2) return response([
        { path:'src/recovered.mjs', type:'blob', mode:'100644', id:sourceBlobSha },
      ], { 'x-next-page':'' });
    }
    if (url.pathname.endsWith('/repository/blobs/' + sourceBlobSha + '/raw')) return binaryResponse(source);
    if (url.pathname.endsWith('/repository/blobs/' + readmeSha + '/raw')) return binaryResponse(readme);
    return undefined;
  });
  const result = await acquireGitLabSourceGenome({
    repository, request, apiBase, pageSize:2, maxTreePages:4,
  });
  assert.equal(result.acquisition.complete,true);
  assert.equal(result.snapshot.revision.commitSha,commitSha);
  assert.equal(result.snapshot.revision.treeSha,rootTreeSha);
  assert.deepEqual(result.snapshot.revision.parentShas,[parentSha]);
  assert.equal(result.snapshot.revision.refs.length,4);
  assert.equal(result.snapshot.metrics.sourceFiles,1);
  assert.equal(result.snapshot.metrics.documentationFiles,1);
  assert.equal(result.snapshot.files.find(file=>file.path==='src/recovered.mjs').gitBlobSha,sourceBlobSha);
  assert.ok(request.calls.every(call=>call.init.method==='GET'));
  assert.ok(request.calls.every(call=>call.init.headers['x-gitlab-api-version']==='v4'));
});

test('GitLab adapter denies mismatched provider-native project identity and visibility', async () => {
  const wrongId = fakeRequest(url => url.pathname === '/api/v4/projects/86121543'
    ? response(projectPayload({ id:999 })) : undefined);
  const a = createGitLabSourceProvider({ repository, request:wrongId, apiBase });
  await assert.rejects(() => a.listRefs(), /GITLAB_REPOSITORY_IDENTITY_MISMATCH/);

  const wrongVisibility = fakeRequest(url => url.pathname === '/api/v4/projects/86121543'
    ? response(projectPayload({ visibility:'public' })) : undefined);
  const b = createGitLabSourceProvider({ repository, request:wrongVisibility, apiBase });
  await assert.rejects(() => b.listRefs(), /GITLAB_REPOSITORY_VISIBILITY_MISMATCH/);
});

test('GitLab adapter rejects inconsistent nested tree identity and incomplete pagination', async () => {
  const wrongTree = fakeRequest(url => {
    if (url.pathname === '/api/v4/projects/86121543') return response(projectPayload());
    if (url.pathname.endsWith('/repository/commits/' + commitSha)) return response({ id:commitSha, parent_ids:[] });
    if (url.pathname.endsWith('/repository/tree')) return response([
      { path:'src',type:'tree',mode:'040000',id:'f'.repeat(40) },
      { path:'src/recovered.mjs',type:'blob',mode:'100644',id:sourceBlobSha },
    ]);
  });
  const c = createGitLabSourceProvider({ repository, request:wrongTree, apiBase });
  await assert.rejects(() => c.getCommit(commitSha), /GITLAB_TREE_DIRECTORY_HASH_MISMATCH/);

  const endless = fakeRequest(url => {
    if (url.pathname === '/api/v4/projects/86121543') return response(projectPayload());
    if (url.pathname.endsWith('/repository/branches')) return response([
      { name:'b-' + url.searchParams.get('page') + '-1',commit:{id:commitSha} },
      { name:'b-' + url.searchParams.get('page') + '-2',commit:{id:commitSha} },
    ]);
    if (url.pathname.endsWith('/repository/tags')) return response([]);
  });
  const d = createGitLabSourceProvider({ repository, request:endless, apiBase,pageSize:2,maxRefPages:2 });
  await assert.rejects(() => d.listRefs(), /GITLAB_BRANCHES_PAGINATION_LIMIT_REACHED/);
});
