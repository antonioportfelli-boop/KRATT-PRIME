import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { acquireCrfRepositorySourceV2 } from '../src/sovereign-crf-source-acquisition.mjs';

const body=Buffer.from('export const federation = true;\n','utf8');
const blobSha=createHash('sha1').update('blob '+body.length+'\0','utf8').update(body).digest('hex');
const content=body.toString('base64');
const expiresAt=Date.now()+60_000;

function githubIdentity() {
  return {status:'SOURCE_IDENTITY_V2_SIGNED_ONLY',admission:'DENY',
    sourceAuthenticated:false,sourceAcquisitionVerified:false,
    identity:{tenant:'tenant-a',componentId:'frame-9',provider:'github',
      repositoryId:'1408364881',repositoryPath:'github.com/antonioportfelli-boop/FRAME.9',
      commitSHA:'b'.repeat(40),modulePath:'.'}};
}
function gitlabIdentity() {
  return {status:'SOURCE_IDENTITY_V2_SIGNED_ONLY',admission:'DENY',
    sourceAuthenticated:false,sourceAcquisitionVerified:false,
    identity:{tenant:'tenant-a',componentId:'goliath-os',provider:'gitlab',
      repositoryId:'80718519',repositoryPath:'gitlab.com/3xtrinity/goliath-os',
      commitSHA:'c'.repeat(40),modulePath:'.'}};
}
function response(data,{status=200,type='application/json',redirected=false,nextPage=''}={}) {
  return {
    status,redirected,
    headers:{get(name){const h=name.toLowerCase();return h==='content-type'?type:h==='x-next-page'?nextPage:null;}},
    body:new Response(JSON.stringify(data)).body
  };
}
function credential(provider) {
  return async request=>provider==='github'
    ? {provider,repositoryId:request.repositoryId,token:'read-token',expiresAt,permissions:{contents:'read'}}
    : {provider,repositoryId:request.repositoryId,token:'read-token',expiresAt,scopes:['read_api','read_repository']};
}

test('FTC-03 GitHub adapter authenticates repository ID, commit, tree and Git blob bytes',async()=>{
  const identity=githubIdentity(),calls=[];
  const fetchImpl=async(url,options)=>{
    calls.push({url,options});
    if(url.endsWith('/repositories/1408364881'))
      return response({id:1408364881,full_name:'antonioportfelli-boop/FRAME.9',archived:false});
    if(url.includes('/commits/'))
      return response({sha:identity.identity.commitSHA,commit:{tree:{sha:'d'.repeat(40)}}});
    if(url.includes('/git/trees/'))
      return response({sha:'d'.repeat(40),truncated:false,tree:[{path:'src/index.mjs',type:'blob',mode:'100644',sha:blobSha}]});
    if(url.includes('/git/blobs/'))
      return response({sha:blobSha,encoding:'base64',size:body.length,content});
    throw Error('unexpected fixed provider path');
  };
  const result=await acquireCrfRepositorySourceV2({
    verifiedIdentity:identity,credentialProvider:credential('github'),fetchImpl
  });
  assert.equal(result.status,'PROVIDER_SOURCE_ACQUIRED',JSON.stringify(result));
  assert.equal(result.repositoryId,'1408364881');
  assert.equal(result.commitSHA,identity.identity.commitSHA);
  assert.equal(result.fileCount,1);
  assert.equal(result.files[0].contentBase64,content);
  assert.equal(result.providerAuthenticated,true);
  assert.equal(result.buildProvenanceVerified,false);
  assert.ok(calls.every(call=>new URL(call.url).origin==='https://api.github.com'));
  assert.ok(calls.every(call=>call.options.redirect==='error'));
});

test('FTC-03 GitLab adapter pins private project ID, commit, recursive tree and file blob',async()=>{
  const identity=gitlabIdentity(),calls=[];
  const fetchImpl=async(url,options)=>{
    calls.push({url,options});
    if(url.endsWith('/projects/80718519'))
      return response({id:80718519,path_with_namespace:'3xtrinity/goliath-os',archived:false});
    if(url.endsWith('/commits/'+identity.identity.commitSHA))
      return response({id:identity.identity.commitSHA});
    if(url.includes('/repository/tree?'))
      return response([{path:'server.js',type:'blob',mode:'100644',id:blobSha}],{nextPage:''});
    if(url.includes('/repository/files/'))
      return response({file_path:'server.js',commit_id:identity.identity.commitSHA,
        blob_id:blobSha,encoding:'base64',content});
    throw Error('unexpected fixed provider path');
  };
  const result=await acquireCrfRepositorySourceV2({
    verifiedIdentity:identity,credentialProvider:credential('gitlab'),fetchImpl
  });
  assert.equal(result.status,'PROVIDER_SOURCE_ACQUIRED',JSON.stringify(result));
  assert.equal(result.repositoryId,'80718519');
  assert.equal(result.files[0].contentBase64,content);
  assert.ok(calls.every(call=>new URL(call.url).origin==='https://gitlab.com'));
  assert.ok(calls.every(call=>call.options.redirect==='error'));
});

test('FTC-03 rejects cross-project IDs, wrong commits and credential scope expansion',async()=>{
  const identity=gitlabIdentity();
  const wrongProject=await acquireCrfRepositorySourceV2({
    verifiedIdentity:identity,credentialProvider:credential('gitlab'),
    fetchImpl:async()=>response({id:81619867,path_with_namespace:'ARHIDEKT/goliath-os'})
  });
  assert.equal(wrongProject.status,'BLOCKED');
  const broadScope=await acquireCrfRepositorySourceV2({
    verifiedIdentity:identity,
    credentialProvider:async request=>({provider:'gitlab',repositoryId:request.repositoryId,
      token:'read-token',expiresAt,scopes:['api','read_repository']}),
    fetchImpl:async()=>{throw Error('must not be called');}
  });
  assert.equal(broadScope.status,'BLOCKED');
  const wrongCommit=await acquireCrfRepositorySourceV2({
    verifiedIdentity:identity,credentialProvider:credential('gitlab'),
    fetchImpl:async url=>{
      if(url.endsWith('/projects/80718519')) return response({id:80718519,path_with_namespace:'3xtrinity/goliath-os'});
      return response({id:'f'.repeat(40)});
    }
  });
  assert.equal(wrongCommit.status,'BLOCKED');
});

test('FTC-03 rejects symlinks, submodules, truncated trees and redirects before reading content',async()=>{
  const identity=githubIdentity();
  const run=tree=>acquireCrfRepositorySourceV2({
    verifiedIdentity:identity,credentialProvider:credential('github'),
    fetchImpl:async url=>{
      if(url.endsWith('/repositories/1408364881')) return response({id:1408364881,full_name:'antonioportfelli-boop/FRAME.9'});
      if(url.includes('/commits/')) return response({sha:identity.identity.commitSHA,commit:{tree:{sha:'d'.repeat(40)}}});
      return response({sha:'d'.repeat(40),truncated:false,tree});
    }
  });
  assert.equal((await run([{path:'safe-link',type:'blob',mode:'120000',sha:blobSha}])).status,'BLOCKED');
  assert.equal((await run([{path:'vendor',type:'commit',mode:'160000',sha:blobSha}])).status,'BLOCKED');
  const redirected=await acquireCrfRepositorySourceV2({
    verifiedIdentity:identity,credentialProvider:credential('github'),
    fetchImpl:async()=>response({}, {status:302,redirected:true})
  });
  assert.equal(redirected.status,'BLOCKED');
  const truncated=await acquireCrfRepositorySourceV2({
    verifiedIdentity:identity,credentialProvider:credential('github'),
    fetchImpl:async url=>{
      if(url.endsWith('/repositories/1408364881')) return response({id:1408364881,full_name:'antonioportfelli-boop/FRAME.9'});
      if(url.includes('/commits/')) return response({sha:identity.identity.commitSHA,commit:{tree:{sha:'d'.repeat(40)}}});
      return response({sha:'d'.repeat(40),truncated:true,tree:[]});
    }
  });
  assert.equal(truncated.status,'BLOCKED');
});

test('FTC-03 enforces file-count and byte bounds and never returns the credential',async()=>{
  const identity=githubIdentity();
  const result=await acquireCrfRepositorySourceV2({
    verifiedIdentity:identity,credentialProvider:credential('github'),maxBytes:4,
    fetchImpl:async url=>{
      if(url.endsWith('/repositories/1408364881')) return response({id:1408364881,full_name:'antonioportfelli-boop/FRAME.9'});
      if(url.includes('/commits/')) return response({sha:identity.identity.commitSHA,commit:{tree:{sha:'d'.repeat(40)}}});
      if(url.includes('/git/trees/')) return response({sha:'d'.repeat(40),truncated:false,
        tree:[{path:'src/index.mjs',type:'blob',mode:'100644',sha:blobSha}]});
      return response({sha:blobSha,encoding:'base64',size:body.length,content});
    }
  });
  assert.equal(result.status,'BLOCKED');
  assert.equal(JSON.stringify(result).includes('read-token'),false);
  console.log('FTC_SOURCE_ACQUISITION_CONFIRMED');
});

const acquireFirstResponse=fetchImpl=>acquireCrfRepositorySourceV2({
  verifiedIdentity:githubIdentity(),credentialProvider:credential('github'),fetchImpl
});

test('provider response is cancelled at the actual streaming byte limit',async()=>{
  let pulls=0,cancelled=false,calls=0;
  const stream=new ReadableStream({pull(controller){
    pulls++;controller.enqueue(new Uint8Array(512*1024));
    if(pulls===5) controller.close();
  },cancel(){cancelled=true;}},{highWaterMark:0});
  const result=await acquireFirstResponse(async()=>{
    calls++;
    return new Response(stream,{headers:{'content-type':'application/json','content-length':'1'}});
  });
  assert.equal(result.reason,'CRF_SOURCE_RESPONSE_LIMIT');
  assert.equal(result.admission,'DENY');
  assert.equal(result.sourceAcquisitionVerified,false);
  assert.equal(pulls,3);
  assert.equal(cancelled,true);
  assert.equal(calls,1);
});

test('text-only transport is denied without invoking unbounded text fallback',async()=>{
  let textCalls=0;
  const result=await acquireFirstResponse(async()=>({status:200,
    headers:new Headers({'content-type':'application/json'}),
    async text(){textCalls++;return '{}';}
  }));
  assert.equal(result.reason,'CRF_SOURCE_RESPONSE_STREAM_REQUIRED');
  assert.equal(textCalls,0);
});

test('invalid UTF-8 fails closed rather than silently replacing bytes',async()=>{
  const result=await acquireFirstResponse(async()=>new Response(
    new Uint8Array([123,34,120,34,58,34,255,34,125]),
    {headers:{'content-type':'application/json'}}));
  assert.equal(result.reason,'CRF_SOURCE_RESPONSE_INVALID');
});

test('split UTF-8 code point and exact one MiB response remain valid',async()=>{
  const identity=githubIdentity();
  const prefix=Buffer.from(JSON.stringify({id:1408364881,full_name:'antonioportfelli-boop/FRAME.9',description:'ö'}));
  const split=prefix.indexOf(Buffer.from('ö'))+1;
  const padded=Buffer.concat([prefix,Buffer.alloc(1024*1024-prefix.length,32)]);
  const first=new Response(new ReadableStream({start(controller){
    controller.enqueue(padded.subarray(0,split));controller.enqueue(padded.subarray(split));controller.close();
  }}),{headers:{'content-type':'application/json'}});
  const result=await acquireFirstResponse(async url=>{
    if(url.includes('/repositories/')) return first;
    if(url.includes('/commits/'))return response({sha:identity.identity.commitSHA,commit:{tree:{sha:'d'.repeat(40)}}});
    if(url.includes('/git/trees/'))return response({sha:'d'.repeat(40),truncated:false,tree:[{path:'x',type:'blob',mode:'100644',sha:blobSha}]});
    return response({sha:blobSha,encoding:'base64',size:body.length,content});
  });
  assert.equal(result.status,'PROVIDER_SOURCE_ACQUIRED');
  assert.equal(result.admission,'DENY');
});

async function pagedGitlab(nextPage) {
  const identity=gitlabIdentity(),pages=[];let fileReads=0;
  const result=await acquireCrfRepositorySourceV2({verifiedIdentity:identity,
    credentialProvider:credential('gitlab'),fetchImpl:async url=>{
      if(url.endsWith('/projects/80718519'))return response({id:80718519,path_with_namespace:'3xtrinity/goliath-os'});
      if(url.includes('/commits/'))return response({id:identity.identity.commitSHA});
      if(url.includes('/repository/tree?')){
        const page=new URL(url).searchParams.get('page');pages.push(page);
        return response([{path:`file${page}.js`,type:'blob',mode:'100644',id:blobSha}],{nextPage:page==='1'?nextPage:''});
      }
      fileReads++;
      const path=decodeURIComponent(new URL(url).pathname.split('/').at(-1));
      return response({file_path:path,commit_id:identity.identity.commitSHA,blob_id:blobSha,encoding:'base64',content});
    }});
  return {result,pages,fileReads};
}

test('GitLab pagination refuses skipped, repeated or malformed next-page pointers',async()=>{
  for(const next of ['3','1','02','https://example.org']) {
    const {result,pages,fileReads}=await pagedGitlab(next);
    assert.equal(result.reason,'CRF_SOURCE_GITLAB_PAGINATION_LIMIT');
    assert.deepEqual(pages,['1']);assert.equal(fileReads,0);
  }
});

test('GitLab pagination accepts contiguous pages and returns both pinned blobs',async()=>{
  const {result,pages,fileReads}=await pagedGitlab('2');
  assert.equal(result.status,'PROVIDER_SOURCE_ACQUIRED');
  assert.deepEqual(pages,['1','2']);assert.equal(fileReads,2);
  assert.equal(result.fileCount,2);assert.equal(result.admission,'DENY');
});
