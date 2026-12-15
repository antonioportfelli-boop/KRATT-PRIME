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
    async text(){return JSON.stringify(data);}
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
