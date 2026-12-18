import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {acquireCrfRepositorySourceV2 as acquire,boundedProviderBytes,getProviderJson} from '../src/sovereign-crf-source-acquisition.mjs';

const sha='a'.repeat(40),tree='b'.repeat(40),bytes=Buffer.from('deadline fixture');
const blob=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
const never=()=>new Promise(()=>{});
const json=(data,extra={})=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json',...extra}});
function config(provider='github'){
  const github=provider==='github';
  return {timeoutMs:30,verifiedIdentity:{status:'SOURCE_IDENTITY_V2_SIGNED_ONLY',admission:'DENY',
    sourceAuthenticated:false,sourceAcquisitionVerified:false,identity:{
      tenant:'tenant-a',componentId:'kratt-prime',provider,repositoryId:'123',
      repositoryPath:github?'github.com/example/kratt':'gitlab.com/example/kratt',commitSHA:sha,modulePath:'.'}},
    credentialProvider:async req=>({provider,repositoryId:req.repositoryId,token:'fixture-read-token',
      expiresAt:Date.now()+60000,...(github?{permissions:{contents:'read'}}:{scopes:['read_api','read_repository']})})};
}
function denied(r){
  assert.equal(r.status,'BLOCKED');assert.equal(r.reason,'CRF_SOURCE_DEADLINE_EXCEEDED');
  assert.equal(r.sourceAcquisitionVerified,false);assert.equal(r.admission,'DENY');
}
test('deadline configuration rejects non-integer or out-of-range budgets before network',async()=>{
  let calls=0;
  for(const timeoutMs of [0,-1,1.5,120001,Infinity]){
    const r=await acquire({...config(),timeoutMs,fetchImpl:async()=>{calls++;}});
    assert.equal(r.reason,'CRF_SOURCE_ACQUISITION_CONFIG');
  }
  assert.equal(calls,0);
});
test('stalled credential provider returns denial without starting HTTP',async()=>{
  let calls=0;
  denied(await acquire({...config(),credentialProvider:never,fetchImpl:async()=>{calls++;}}));
  assert.equal(calls,0);
});
test('stalled fetch headers abort the signal even if the transport ignores it',async()=>{
  let signal,calls=0;
  denied(await acquire({...config(),fetchImpl:async(_url,options)=>{calls++;signal=options.signal;return never();}}));
  assert.equal(calls,1);assert.equal(signal.aborted,true);
});
test('stalled response body cancels the reader and releases its lock',async()=>{
  let cancelled=false,calls=0,pulls=0,signal;
  const body=new ReadableStream({pull(){pulls++;},cancel(){cancelled=true;}},{highWaterMark:0});
  // Construct the response before the clock starts (Undici cold startup).
  const response=new Response(body,{headers:{'content-type':'application/json'}});
  denied(await acquire({...config(),timeoutMs:250,fetchImpl:async(_url,options)=>{
    calls++;signal=options.signal;return response;
  }}));
  assert.equal(calls,1);assert.ok(pulls>0);assert.equal(cancelled,true);
  assert.equal(body.locked,false);assert.equal(signal.aborted,true);
});
test('late response from an abort-ignoring transport is discarded without acquiring its reader',async()=>{
  let resolveFetch,signal,cancelled=false,pulls=0;
  const body=new ReadableStream({pull(){pulls++;},cancel(){cancelled=true;}},{highWaterMark:0});
  const response=new Response(body,{headers:{'content-type':'application/json'}});
  denied(await acquire({...config(),timeoutMs:100,fetchImpl:(_url,options)=>{
    signal=options.signal;return new Promise(resolve=>{resolveFetch=resolve;});
  }}));
  assert.equal(signal.aborted,true);
  assert.equal(cancelled,false);
  resolveFetch(response);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(cancelled,true);assert.equal(body.locked,false);assert.equal(pulls,0);
});
test('GitLab uses one shared signal and deadline across pages, never reading blobs after timeout',async()=>{
  const calls=[],signals=[];
  denied(await acquire({...config('gitlab'),timeoutMs:100,fetchImpl:async(url,options)=>{
    calls.push(url);signals.push(options.signal);
    if(url.endsWith('/projects/123'))return json({id:123,path_with_namespace:'example/kratt'});
    if(url.includes('/commits/'))return json({id:sha});
    if(url.includes('page=1')&&!url.includes('page=2'))return json([{path:'x',type:'blob',mode:'100644',id:blob}],{'x-next-page':'2'});
    return never();
  }}));
  assert.equal(calls.length,4);assert.ok(calls[3].endsWith('&page=2'));
  assert.ok(signals.every(s=>s===signals[0]&&s.aborted));
});
test('successful acquisition clears its timer and preserves all existing DENY boundaries',async()=>{
  const signals=[];
  const r=await acquire({...config(),timeoutMs:500,fetchImpl:async(url,options)=>{
    signals.push(options.signal);
    if(url.includes('/repositories/'))return json({id:123,full_name:'example/kratt'});
    if(url.includes('/commits/'))return json({sha,commit:{tree:{sha:tree}}});
    if(url.includes('/git/trees/'))return json({sha:tree,truncated:false,tree:[{path:'x',type:'blob',mode:'100644',sha:blob}]});
    return json({sha:blob,size:bytes.length,encoding:'base64',content:bytes.toString('base64')});
  }});
  assert.equal(r.status,'PROVIDER_SOURCE_ACQUIRED',JSON.stringify(r));assert.equal(r.admission,'DENY');
  assert.equal(r.runtimeVerified,false);assert.equal(signals.length,4);
  assert.ok(signals.every(s=>s===signals[0]&&!s.aborted));
  await new Promise(resolve=>setTimeout(resolve,550));
  assert.equal(signals[0].aborted,false);
  console.log('CRF_ACQUISITION_DEADLINE_CONFIRMED');
});

test('TW4 exported helpers retain bounded byte and JSON contracts',async()=>{
  assert.deepEqual(await boundedProviderBytes(new Response('abc'),3),Buffer.from('abc'));
  await assert.rejects(boundedProviderBytes(new Response('abcd'),3),/CRF_SOURCE_RESPONSE_LIMIT/);
  const result=await getProviderJson(async(_url,options)=>{
    assert.equal(options.redirect,'error');assert.ok(options.signal instanceof AbortSignal);
    return json({verified:true});
  },'https://api.github.com/repositories/123','fixture-read-token','github');
  assert.deepEqual(result,{verified:true});
});
test('TW4 GitHub wrapped base64 works under the shared acquisition deadline',async()=>{
  const r=await acquire({...config(),timeoutMs:500,fetchImpl:async(url)=>{
    if(url.includes('/repositories/'))return json({id:123,full_name:'example/kratt'});
    if(url.includes('/commits/'))return json({sha,commit:{tree:{sha:tree}}});
    if(url.includes('/git/trees/'))return json({sha:tree,truncated:false,tree:[{path:'x',type:'blob',mode:'100644',sha:blob}]});
    return json({sha:blob,size:bytes.length,encoding:'base64',content:bytes.toString('base64')+'\n'});
  }});
  assert.equal(r.status,'PROVIDER_SOURCE_ACQUIRED',JSON.stringify(r));
  assert.equal(r.admission,'DENY');
});
