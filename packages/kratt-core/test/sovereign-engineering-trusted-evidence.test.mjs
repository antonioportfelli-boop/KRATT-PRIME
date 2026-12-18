import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {CIA_VERSION,createTrustStore,digest,signStatement} from '../src/sovereign-cia-trust.mjs';
import {REQUIRED} from '../src/sovereign-release-preflight.mjs';
import {CRF_SOURCE_IDENTITY_V2} from '../src/sovereign-crf-source-identity.mjs';
import {CAPTURE_KIND,reconcileTrustedEngineeringEvidence as reconcile} from '../src/sovereign-engineering-trusted-evidence.mjs';

const now=Date.parse('2026-12-18T00:00:00Z'),tenant='engineering-test';
const sha='a'.repeat(40),rootSha='b'.repeat(40),evidenceSha='c'.repeat(40),tree='d'.repeat(40);
const bytes=Buffer.from('actual fixture bytes\n');
const blob=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
const base='https://api.github.com';
function fixture({revoked=false}={}){
 const root=generateKeyPairSync('ed25519'),evidence=generateKeyPairSync('ed25519');
 const key=(keyId,component,sourceSha,k,revoked=false)=>({keyId,component,tenant,sourceSha,publicKeyPem:k.publicKey.export({type:'spki',format:'pem'}),notBefore:now-10000,notAfter:now+100000,revoked});
 const trust=createTrustStore({revision:7,keys:[key('root','ARHIDEKT',rootSha,root),key('evidence','toepaera',evidenceSha,evidence,revoked)]},{minimumRevision:7});
 const pin={repository:'github.com/example/kratt',sha,modulePath:'.'};
 const releaseManifest={version:'sovereign-crf/v1',tenant,releaseId:'engineering-test',revision:3,components:REQUIRED.map(id=>({id,candidates:id==='kratt-prime'?[pin]:[],selected:id==='kratt-prime'?pin:null})),defaultPolicy:'DENY',autoMerge:false,liveFinancialOperations:false};
 const manifestDigest=digest('crf-release',releaseManifest);
 const window={issuedAt:now-1000,expiresAt:now+20000,tenant};
 const approval=signStatement('crf-release-approval',{version:CIA_VERSION,keyId:'root',...window,manifestDigest,revision:3,decision:'APPROVE_SOURCE_SELECTION'},root.privateKey);
 const identity=signStatement('crf-repository-identity-v2',{version:CRF_SOURCE_IDENTITY_V2,keyId:'root',...window,componentId:'kratt-prime',provider:'github',repositoryId:'123',repositoryPath:pin.repository,commitSHA:sha,modulePath:'.',manifestDigest},root.privateKey);
 const source={provider:'github',repositoryId:'123',repositoryPath:'example/kratt',ref:'refs/heads/main',sourceCommit:sha};
 const records={expected:[source],observed:[{...source}],candidate:{provider:'github',repositoryId:'123',sourceCommit:sha},required:['unit'],phases:['phase-1'],edges:{},jobs:[{provider:'github',repositoryId:'123',checkedOutCommit:sha,gate:'unit',status:'success',passedCount:1,failedCount:0,skippedCount:0,testCount:1}]};
 let calls=0;
 const replies=new Map([[base+'/repositories/123',{id:123,full_name:'example/kratt',archived:false,disabled:false}],[base+'/repos/example/kratt/commits/'+sha,{sha,commit:{tree:{sha:tree}}}],[base+'/repos/example/kratt/git/trees/'+tree+'?recursive=1',{sha:tree,truncated:false,tree:[{path:'README.md',type:'blob',mode:'100644',sha:blob}]}],[base+'/repos/example/kratt/git/blobs/'+blob,{sha:blob,encoding:'base64',content:bytes.toString('base64'),size:bytes.length}]]);
 const host={tenant,requestId:'capture-1',now,trust,rootSourceSha:rootSha,evidenceSourceSha:evidenceSha,minimumRevision:3,
 policyDigest:digest('engineering-evidence-policy-v1',{expected:records.expected,required:records.required,phases:records.phases,edges:records.edges,candidate:records.candidate}),
 credentialProvider:async req=>({provider:req.provider,repositoryId:req.repositoryId,token:'fixture-read-token',expiresAt:Date.now()+60000,permissions:{contents:'read'}}),
 fetchImpl:async(url,options)=>{calls++;assert.equal(options.redirect,'error');assert.ok(replies.has(url));return new Response(JSON.stringify(replies.get(url)),{headers:{'content-type':'application/json'}});}
 };
 const makeCapture=()=>signStatement(CAPTURE_KIND,{version:CAPTURE_KIND,keyId:'evidence',...window,requestId:'capture-1',manifestDigest,recordsDigest:digest('engineering-evidence-records-v1',records)},evidence.privateKey);
 return {input:{releaseManifest,approval,identities:[identity],capture:makeCapture(),records,host},calls:()=>calls,replies,makeCapture};
}
test('signed capture composes actual CRF acquisition and exact commit records (controlled provider)',async()=>{
 const f=fixture(),r=await reconcile(f.input);assert.equal(r.status,'SIGNED_CAPTURE_AND_SOURCE_ACQUISITION');assert.equal(r.sources[0].commitSHA,sha);assert.equal(f.calls(),4);assert.equal(r.ciExecutionVerified,false);assert.equal(r.refHeadVerified,false);assert.equal(r.admission,'DENY');
});
test('record tampering fails before network',async()=>{const f=fixture();f.input.records.jobs[0].passedCount=2;assert.equal((await reconcile(f.input)).status,'BLOCKED');assert.equal(f.calls(),0);});
test('signed but changed host policy fails before network',async()=>{const f=fixture();f.input.records.required=['different'];f.input.capture=f.makeCapture();assert.equal((await reconcile(f.input)).status,'BLOCKED');assert.equal(f.calls(),0);});
test('wrong request challenge and expired capture fail before network',async()=>{for(const change of [h=>h.requestId='other',h=>h.now=now+30000]){const f=fixture();change(f.input.host);assert.equal((await reconcile(f.input)).status,'BLOCKED');assert.equal(f.calls(),0);}});
test('revoked evidence key fails before network',async()=>{const f=fixture({revoked:true});assert.equal((await reconcile(f.input)).status,'BLOCKED');assert.equal(f.calls(),0);});
test('identity signature mutation fails before network',async()=>{const f=fixture();f.input.identities[0].body.repositoryId='124';assert.equal((await reconcile(f.input)).status,'BLOCKED');assert.equal(f.calls(),0);});
test('provider repository identity mismatch blocks',async()=>{const f=fixture();f.replies.get(base+'/repositories/123').id=124;assert.equal((await reconcile(f.input)).status,'BLOCKED');assert.equal(f.calls(),1);});
test('provider blob tamper blocks',async()=>{const f=fixture();f.replies.get(base+'/repos/example/kratt/git/blobs/'+blob).content=Buffer.from('wrong bytes').toString('base64');assert.equal((await reconcile(f.input)).status,'BLOCKED');assert.equal(f.calls(),4);});
test('provider error blocks',async()=>{const f=fixture();f.input.host.fetchImpl=async()=>new Response('{}',{status:503,headers:{'content-type':'application/json'}});assert.equal((await reconcile(f.input)).status,'BLOCKED');});
