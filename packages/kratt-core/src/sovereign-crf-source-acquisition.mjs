import { createHash } from 'node:crypto';

const SHA=/^[a-f0-9]{40}$/;
const ID=/^[1-9][0-9]{0,19}$/;
const safePath=value=>typeof value==='string' && value.length<=512 &&
  !value.startsWith('/') && !value.includes('\\') &&
  value.split('/').every(part=>part && part!=='.' && part!=='..');
const safeModulePath=value=>value==='.' || safePath(value);
const denied=reason=>Object.freeze({
  status:'BLOCKED',reason,providerAuthenticated:false,sourceAcquisitionVerified:false,
  buildProvenanceVerified:false,runtimeVerified:false,admission:'DENY'
});
const sha1Blob=bytes=>createHash('sha1')
  .update('blob '+bytes.length+'\0','utf8').update(bytes).digest('hex');
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');

function validateIdentity(value) {
  const identity=value?.identity;
  if(value?.status!=='SOURCE_IDENTITY_V2_SIGNED_ONLY' ||
     value?.admission!=='DENY' || value?.sourceAuthenticated!==false ||
     value?.sourceAcquisitionVerified!==false || !identity ||
     !['github','gitlab'].includes(identity.provider) ||
     !ID.test(identity.repositoryId ?? '') ||
     !SHA.test(identity.commitSHA ?? '') ||
     !safeModulePath(identity.modulePath) ||
     typeof identity.tenant!=='string' || !identity.tenant ||
     typeof identity.componentId!=='string' || !identity.componentId) return null;
  const pieces=identity.repositoryPath?.split('/') ?? [];
  if(identity.provider==='github' &&
     (pieces.length!==3 || pieces[0]!=='github.com')) return null;
  if(identity.provider==='gitlab' &&
     (pieces.length<3 || pieces[0]!=='gitlab.com')) return null;
  return identity;
}

function parseBase64(value) {
  if(typeof value!=='string' || value.length>24*1024*1024 ||
     !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))
    throw Error('CRF_SOURCE_BLOB_ENCODING');
  const bytes=Buffer.from(value,'base64');
  if(bytes.toString('base64')!==value) throw Error('CRF_SOURCE_BLOB_ENCODING');
  return bytes;
}

function insideModule(path,modulePath) {
  if(!safePath(path)) return false;
  return modulePath==='.' || path.startsWith(modulePath+'/') || path===modulePath;
}

function relativeModulePath(path,modulePath) {
  return modulePath==='.'?path:(path===modulePath?'':path.slice(modulePath.length+1));
}

function checkTreeEntries(entries,modulePath,maxFiles) {
  if(!Array.isArray(entries) || entries.length>4096) throw Error('CRF_SOURCE_TREE_LIMIT');
  const files=[];
  const seen=new Set();
  for(const entry of entries) {
    if(!entry || typeof entry.path!=='string' || !safePath(entry.path)) throw Error('CRF_SOURCE_TREE_PATH');
    if(!insideModule(entry.path,modulePath)) continue;
    if(entry.type==='tree') continue;
    if(entry.type!=='blob' || !['100644','100755'].includes(entry.mode) ||
       typeof entry.sha!=='string' || !SHA.test(entry.sha)) throw Error('CRF_SOURCE_TREE_ENTRY');
    const relative=relativeModulePath(entry.path,modulePath);
    if(!safePath(relative) || seen.has(relative)) throw Error('CRF_SOURCE_TREE_DUPLICATE');
    seen.add(relative);
    files.push({path:relative,mode:entry.mode,blobSha:entry.sha});
    if(files.length>maxFiles) throw Error('CRF_SOURCE_FILE_LIMIT');
  }
  if(files.length===0) throw Error('CRF_SOURCE_MODULE_EMPTY');
  files.sort((a,b)=>a.path.localeCompare(b.path));
  return files;
}

async function credentialFor(provider,identity,credentialProvider) {
  if(typeof credentialProvider!=='function') throw Error('CRF_SOURCE_CREDENTIAL_PROVIDER_REQUIRED');
  const grant=await credentialProvider(Object.freeze({
    provider,repositoryId:identity.repositoryId,repositoryPath:identity.repositoryPath,
    permission:'read'
  }));
  if(!grant || grant.provider!==provider || String(grant.repositoryId)!==identity.repositoryId ||
     typeof grant.token!=='string' || grant.token.length<8 || grant.token.length>4096 ||
     /[\r\n]/.test(grant.token) || !Number.isSafeInteger(grant.expiresAt) ||
     grant.expiresAt<=Date.now()) throw Error('CRF_SOURCE_CREDENTIAL_SCOPE');
  if(provider==='github' && grant.permissions?.contents!=='read')
    throw Error('CRF_SOURCE_GITHUB_CONTENTS_READ_REQUIRED');
  if(provider==='gitlab') {
    const scopes=grant.scopes;
    if(!Array.isArray(scopes) || scopes.length!==2 ||
       !scopes.includes('read_api') || !scopes.includes('read_repository'))
      throw Error('CRF_SOURCE_GITLAB_READ_SCOPES_REQUIRED');
  }
  return grant.token;
}

// One host-configured monotonic budget covers credentials, HTTP headers,
// response streaming and all pages/blobs. The signal aborts native fetch;
// the race also bounds waiting on an injected asynchronous transport.
function acquisitionDeadline(timeoutMs) {
  const controller=new AbortController();
  const expires=performance.now()+timeoutMs;
  const timer=setTimeout(()=>controller.abort(),timeoutMs);
  const timeout=()=>Error('CRF_SOURCE_DEADLINE_EXCEEDED');
  function check() {
    if(performance.now()>=expires && !controller.signal.aborted) controller.abort();
    if(controller.signal.aborted) throw timeout();
  }
  return {
    signal:controller.signal,check,close:()=>clearTimeout(timer),
    async limit(operation) {
      check();
      const limit=performance.now()+10000;
      const cap=setTimeout(()=>controller.abort(),10000);
      try {
        const result=await operation();
        if(performance.now()>=limit) controller.abort();
        check();
        return result;
      } finally {clearTimeout(cap);}
    },
    async wait(operation) {
      check();
      let onAbort;
      const aborted=new Promise((_,reject)=>{
        onAbort=()=>reject(timeout());
        controller.signal.addEventListener('abort',onAbort,{once:true});
      });
      try {
        const result=await Promise.race([
          Promise.resolve().then(()=>{check();return operation();}),aborted
        ]);
        check();
        return result;
      } finally {
        controller.signal.removeEventListener('abort',onAbort);
      }
    }
  };
}

function providerRequest(fetchImpl,deadline) {
  // Own any response even if it arrives after the deadline race settled.
  // A late injected transport may ignore AbortSignal; discard its body.
  return async(url,options)=>{
    let response,discarded=false;
    const discard=()=>{
      if(discarded||!response) return;
      discarded=true;
      try {
        if(response.body && !response.body.locked)
          void Promise.resolve(response.body.cancel()).catch(()=>{});
      } catch { /* best-effort transport cleanup, never override denial */ }
    };
    try {
      return await deadline.wait(async()=>{
        response=await fetchImpl(url,{...options,signal:deadline.signal});
        if(deadline.signal.aborted) discard();
        return response;
      });
    } catch(error) {
      discard();
      throw error;
    }
  };
}

// Keep the TW4 public byte-reader contract; a caller can share its acquisition
// deadline, while standalone provenance reads receive their own ten-second cap.
export async function boundedProviderBytes(response,maxBytes,sharedDeadline) {
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>64*1024*1024)
    throw Error('CRF_SOURCE_RESPONSE_LIMIT');
  const deadline=sharedDeadline??acquisitionDeadline(10000);
  try {
    return await readProviderBytes(response,maxBytes,deadline);
  } finally {
    if(!sharedDeadline) deadline.close();
  }
}

async function readProviderBytes(response,maxBytes,deadline) {
  // Never buffer an unbounded provider body via Response.text(). The limit
  // applies to decoded HTTP body bytes, including chunked/compressed responses.
  if(typeof response.body?.getReader!=='function')
    throw Error('CRF_SOURCE_RESPONSE_STREAM_REQUIRED');
  const reader=response.body.getReader();
  const bytes=Buffer.alloc(maxBytes);
  let total=0,complete=false;
  try {
    while(true) {
      const {done,value}=await deadline.wait(()=>reader.read());
      if(done) {complete=true;break;}
      if(!(value instanceof Uint8Array)) throw Error('CRF_SOURCE_RESPONSE_INVALID');
      if(value.byteLength>maxBytes-total) throw Error('CRF_SOURCE_RESPONSE_LIMIT');
      bytes.set(value,total);
      total+=value.byteLength;
    }
    return bytes.subarray(0,total);
  } finally {
    // Abort unread content on failure; do not await a potentially stalled cancel.
    if(!complete) void reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
}

async function boundedJson(response,deadline,maxBytes=1024*1024) {
  const bytes=await boundedProviderBytes(response,maxBytes,deadline);
  try {
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  } catch {throw Error('CRF_SOURCE_RESPONSE_INVALID');}
}

// Retain TW4's public JSON helper and per-request 10s bound, including the body.
// An acquisition also retains its total monotonic budget.
export async function getProviderJson(fetchImpl,url,token,provider,sharedDeadline) {
  const deadline=sharedDeadline??acquisitionDeadline(10000);
  try {
    return await deadline.limit(()=>getJson(providerRequest(fetchImpl,deadline),url,token,provider,deadline));
  } finally {
    if(!sharedDeadline) deadline.close();
  }
}

async function getJson(request,url,token,provider,deadline) {
  const expected=provider==='github'?'https://api.github.com':'https://gitlab.com';
  const parsed=new URL(url);
  if(parsed.origin!==expected || parsed.username || parsed.password || parsed.hash)
    throw Error('CRF_SOURCE_ENDPOINT_DENIED');
  const response=await request(url,{
    method:'GET',redirect:'error',
    headers:{
      Authorization:'Bearer '+token,
      Accept:provider==='github'?'application/vnd.github+json':'application/json',
      'X-GitHub-Api-Version':'2022-11-28'
    }
  });
  if(!response || response.redirected===true || response.status<200 || response.status>=300 ||
     !response.headers?.get) throw Error('CRF_SOURCE_PROVIDER_HTTP');
  const type=response.headers.get('content-type') ?? '';
  if(!type.toLowerCase().includes('json')) throw Error('CRF_SOURCE_PROVIDER_CONTENT_TYPE');
  return boundedJson(response,deadline);
}

function artifactResult(identity,files,totalBytes) {
  const manifest=files.map(file=>({
    path:file.path,mode:file.mode,blobSha:file.blobSha,size:file.size,sha256:file.sha256
  }));
  const artifactDigest='sha256:'+createHash('sha256')
    .update(JSON.stringify({schema:'crf-source-artifact/v1',identity,files:manifest}),'utf8')
    .digest('hex');
  return Object.freeze({
    status:'PROVIDER_SOURCE_ACQUIRED',
    provider:identity.provider,repositoryId:identity.repositoryId,
    repositoryPath:identity.repositoryPath,tenant:identity.tenant,
    componentId:identity.componentId,commitSHA:identity.commitSHA,
    modulePath:identity.modulePath,fileCount:files.length,totalBytes,
    artifactDigest,files:Object.freeze(files.map(file=>Object.freeze({
      path:file.path,mode:file.mode,blobSha:file.blobSha,size:file.size,
      sha256:file.sha256,contentBase64:file.bytes.toString('base64')
    }))),
    providerAuthenticated:true,sourceAcquisitionVerified:true,
    buildProvenanceVerified:false,runtimeVerified:false,admission:'DENY'
  });
}

/**
 * Authenticated, provider-specific, commit-pinned source acquisition.
 * Credentials are host-issued, repository-bound read-only grants. URLs are
 * fixed to the provider API origin and redirects are rejected to prevent
 * SSRF or bearer-token forwarding. Source bytes are never executed here.
 */
export async function acquireCrfRepositorySourceV2({
  verifiedIdentity,credentialProvider,fetchImpl=globalThis.fetch,
  githubSourcePin, maxFiles=512,maxBytes=16*1024*1024,timeoutMs=30000
}={}) {
  let deadline;
  try {
    const identity=validateIdentity(verifiedIdentity);
    if(!identity || typeof fetchImpl!=='function' ||
       !Number.isSafeInteger(maxFiles)||maxFiles<1||maxFiles>2048 ||
       !Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>64*1024*1024 ||
       !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>120000)
      return denied('CRF_SOURCE_ACQUISITION_CONFIG');

    deadline=acquisitionDeadline(timeoutMs);
    const request=providerRequest(fetchImpl,deadline);
    const token=await deadline.wait(()=>credentialFor(identity.provider,identity,credentialProvider));
    const pathParts=identity.repositoryPath.split('/').slice(1);
    const owner=identity.provider==='github'?pathParts[0]:null;
    const name=identity.provider==='github'?pathParts[1]:null;

    if(githubSourcePin!==undefined && (identity.provider!=='github' ||
       typeof githubSourcePin.isFork!=='boolean'||!SHA.test(githubSourcePin.treeHash??'')))
      return denied('CRF_SOURCE_GITHUB_PIN_INVALID');
    let entries=[];
    if(identity.provider==='github') {
      const repository=await getProviderJson(fetchImpl,
        'https://api.github.com/repositories/'+identity.repositoryId,token,'github',deadline);
      if(String(repository.id)!==identity.repositoryId ||
         repository.full_name!==owner+'/'+name ||
         repository.archived===true || repository.disabled===true)
        throw Error('CRF_SOURCE_GITHUB_REPOSITORY_IDENTITY');
      if(githubSourcePin && (repository.fork!==githubSourcePin.isFork || repository.archived!==false || repository.disabled!==false))
        throw Error('CRF_SOURCE_GITHUB_FORK_MISMATCH');
      const commitData=await getProviderJson(fetchImpl,
        'https://api.github.com/repos/'+owner+'/'+name+'/commits/'+identity.commitSHA,token,'github',deadline);
      if(commitData.sha!==identity.commitSHA || !SHA.test(commitData.commit?.tree?.sha ?? ''))
        throw Error('CRF_SOURCE_GITHUB_COMMIT_MISMATCH');
      const treeSha=commitData.commit.tree.sha;
      if(githubSourcePin && treeSha!==githubSourcePin.treeHash)
        throw Error('CRF_SOURCE_GITHUB_TREE_MISMATCH');
      const tree=await getProviderJson(fetchImpl,
        'https://api.github.com/repos/'+owner+'/'+name+'/git/trees/'+treeSha+'?recursive=1',token,'github',deadline);
      if(tree.sha!==treeSha || tree.truncated===true || (githubSourcePin && tree.truncated!==false)) throw Error('CRF_SOURCE_GITHUB_TREE_INCOMPLETE');
      entries=tree.tree;
    } else {
      const project=await getProviderJson(fetchImpl,
        'https://gitlab.com/api/v4/projects/'+identity.repositoryId,token,'gitlab',deadline);
      const expectedPath=pathParts.join('/');
      if(String(project.id)!==identity.repositoryId ||
         project.path_with_namespace!==expectedPath || project.archived===true)
        throw Error('CRF_SOURCE_GITLAB_PROJECT_IDENTITY');
      const commitData=await getProviderJson(fetchImpl,
        'https://gitlab.com/api/v4/projects/'+identity.repositoryId+'/repository/commits/'+identity.commitSHA,
        token,'gitlab',deadline);
      if(commitData.id!==identity.commitSHA) throw Error('CRF_SOURCE_GITLAB_COMMIT_MISMATCH');
      const collected=[];
      for(let page=1;page<=32;page++) {
        const treeUrl='https://gitlab.com/api/v4/projects/'+identity.repositoryId+
          '/repository/tree?ref='+identity.commitSHA+'&recursive=true&per_page=100&page='+page;
        const {pageEntries,next}=await deadline.limit(async()=>{
        const response=await request(treeUrl,{
          method:'GET',redirect:'error',
          headers:{Authorization:'Bearer '+token,Accept:'application/json'}
        });
        if(!response || response.redirected===true || response.status<200 || response.status>=300 ||
           !response.headers?.get || !(response.headers.get('content-type')??'').toLowerCase().includes('json'))
          throw Error('CRF_SOURCE_PROVIDER_HTTP');
        const pageEntries=await boundedJson(response,deadline,1024*1024);
        return {pageEntries,next:response.headers.get('x-next-page')};
        });
        if(!Array.isArray(pageEntries)) throw Error('CRF_SOURCE_GITLAB_TREE_INVALID');
        collected.push(...pageEntries);
        if(collected.length>4096) throw Error('CRF_SOURCE_TREE_LIMIT');
        if(!next) break;
        if(next!==String(page+1) || page===32)
          throw Error('CRF_SOURCE_GITLAB_PAGINATION_LIMIT');
      }
      entries=collected.map(entry=>({
        path:entry.path,type:entry.type,mode:entry.mode,sha:entry.id
      }));
    }

    const files=checkTreeEntries(entries,identity.modulePath,maxFiles);
    const output=[];
    let totalBytes=0;
    for(const file of files) {
      let bytes;
      if(identity.provider==='github') {
        const blob=await getProviderJson(fetchImpl,
          'https://api.github.com/repos/'+owner+'/'+name+'/git/blobs/'+file.blobSha,token,'github',deadline);
        if(blob.sha!==file.blobSha || blob.encoding!=='base64')
          throw Error('CRF_SOURCE_GITHUB_BLOB_IDENTITY');
        // GitHub wraps base64 in LF-delimited lines; keep strict encoding and object ID checks.
        if(typeof blob.content!=='string') throw Error('CRF_SOURCE_BLOB_ENCODING');
        bytes=parseBase64(blob.content.replaceAll('\n',''));
        if(blob.size!==bytes.length) throw Error('CRF_SOURCE_GITHUB_BLOB_SIZE');
      } else {
        const fullPath=identity.modulePath==='.'?file.path:identity.modulePath+'/'+file.path;
        const encoded=encodeURIComponent(fullPath);
        const fileData=await getProviderJson(fetchImpl,
          'https://gitlab.com/api/v4/projects/'+identity.repositoryId+
          '/repository/files/'+encoded+'?ref='+identity.commitSHA,token,'gitlab',deadline);
        if(fileData.file_path!==fullPath || fileData.commit_id!==identity.commitSHA ||
           fileData.encoding!=='base64' || fileData.blob_id!==file.blobSha)
          throw Error('CRF_SOURCE_GITLAB_BLOB_IDENTITY');
        bytes=parseBase64(fileData.content);
      }
      if(sha1Blob(bytes)!==file.blobSha) throw Error('CRF_SOURCE_BLOB_SHA_MISMATCH');
      totalBytes+=bytes.length;
      if(totalBytes>maxBytes) throw Error('CRF_SOURCE_BYTE_LIMIT');
      output.push({
        path:file.path,mode:file.mode,blobSha:file.blobSha,
        size:bytes.length,sha256:sha256(bytes),bytes
      });
    }
    const result=artifactResult(identity,output,totalBytes);
    deadline.check();
    return result;
  } catch(error) {
    if(deadline?.signal.aborted) return denied('CRF_SOURCE_DEADLINE_EXCEEDED');
    const code=typeof error?.message==='string' && /^CRF_SOURCE_[A-Z0-9_]+$/.test(error.message)
      ? error.message : 'CRF_SOURCE_ACQUISITION_FAILED';
    return denied(code);
  } finally {
    deadline?.close();
  }
}
