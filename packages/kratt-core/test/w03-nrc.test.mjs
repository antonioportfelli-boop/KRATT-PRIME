import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {canonical,digest,signStatement,createTrustStore} from '../src/sovereign-cia-trust.mjs';
import {verifyAuthority,SOURCE_SCOPE,SOURCE_VERSION,SOURCE_KIND,compareRepository} from '../src/w03-source-authority.mjs';
import {contracts,verifyBinding} from '../src/w03-contracts.mjs';
import {parseHostBytes} from '../src/w03-host.mjs';
import {createEvidenceProjection,verifyProjection} from '../src/w03-evidence.mjs';

const now=12345678,tenant='test',sha='a'.repeat(40),tree='b'.repeat(40),artifactDigest=digest('artifact',1);
const generated=()=>generateKeyPairSync('ed25519');
const admin=generated(),evidence=generated();
const store=createTrustStore({revision:2,keys:[['ARHIDEKT',admin],['toepaera',evidence]].map(([component,key])=>({
 component,keyId:component,tenant,sourceSha:sha,notBefore:now-1,notAfter:now+60001,revoked:false,
 publicKeyPem:key.publicKey.export({type:'spki',format:'pem'})
}))},{minimumRevision:2});
const base={provider:'github',providerInstance:'github.com',immutableRepositoryId:'1234',repositoryPath:'user/project',
 approvedRef:'refs/heads/work',commitSha:sha,treeSha:tree};
const pin={...base,componentId:'kratt-prime',isFork:true,lockDigest:artifactDigest,artifactDigest,
 configDigest:artifactDigest,toolchain:'node22',leafFingerprint:'00:'.repeat(31)+'00',
 workloadId:'spiffe://sandbox.3xtrinity.test/tenant/test/role/kratt-prime'};
const record={...base,tenantId:tenant,authorityScope:SOURCE_SCOPE,approvalEvidenceId:'ticket',
 observedAt:now,expiresAt:now+2000,status:'APPROVED',schemaVersion:SOURCE_VERSION};
const signed=(r,key=admin)=>signStatement(SOURCE_KIND,{record:r,issuedAt:now,expiresAt:now+2000,
 keyId:'ARHIDEKT',runtimeDigest:digest('w03-runtime',pin)},key.privateKey);
const host={tenant,now,trust:store,rootSourceSha:sha,pin,revoked:[],approvalEvidenceId:'ticket'};

test('explicit sandbox fork approval, unchanged commit on another provider ID is distinct',()=>{
 const s=signed(record);
 assert.equal(verifyAuthority(s,pin,host).status,'SOURCE_PINNED');
 assert.equal(verifyAuthority(s,pin,host).admission,'DENY');
 assert.equal(compareRepository(pin,{...pin,repositoryPath:'new/name'}),'RENAME_REQUIRES_APPROVAL');
 assert.equal(compareRepository(pin,{...pin,immutableRepositoryId:'1235'}),'CONFLICTED');
 for(const change of [{isFork:false},{immutableRepositoryId:'1235'},{repositoryPath:'new/name'},{treeSha:sha},
  {artifactDigest:digest('other',1)},{workloadId:pin.workloadId.replace('test/role','other/role')},
  {lockDigest:'unknown'},{providerInstance:'other.com'},{toolchain:'unknown'}])
  assert.equal(verifyAuthority(s,{...pin,...change},host).status,'BLOCKED');
});
test('even a valid signature cannot bypass source scope, host revocation, schema or expiry',()=>{
 for(const patch of [{authorityScope:'production'},{tenantId:'other'},{immutableRepositoryId:'9999'},
  {status:'OBSERVED'},{status:'REVOKED'},{status:'CONFLICTED'},{schemaVersion:'v99'},{approvedRef:'refs/heads/other'}])
  assert.equal(verifyAuthority(signed({...record,...patch}),pin,host).status,'BLOCKED');
 for(const patch of [{now:now-1},{now:now+2000},{revoked:['ticket']},{rootSourceSha:tree},{approvalEvidenceId:'other'}])
  assert.equal(verifyAuthority(signed(record),pin,{...host,...patch}).status,'BLOCKED');
 assert.equal(verifyAuthority(signed(record,generated()),pin,host).status,'BLOCKED');
});
test('W03 canonical wire rejects duplicates, ill-formed UTF-8, numeric overflow, NFC drift and size abuse',()=>{
 const clean={z:[9007199254740991,true,null,-1],'õ':'TÖEPÄRA'};
 assert.deepEqual(parseHostBytes(Buffer.from(JSON.stringify(clean))),clean);
 assert.equal(canonical('test',clean).toString(),'{"body":{"z":[9007199254740991,true,null,-1],"õ":"TÖEPÄRA"},"domain":"sovereign-cia/v1","kind":"test"}');
 for(const input of ['{"a":1,"a":2}','{"n":9007199254740992}','{"n":0.1}','{"n":-0}',
   '{"x":"o\u0308"}','{"x":"\\ud800"}',' '.repeat(65537),'{"x":1, "b":2}',Buffer.from([0xff])])
  assert.throws(()=>parseHostBytes(Buffer.from(input)));
});
test('all 16 bindings reject unknown versions, changed input, missing fields, wrong tenant and expiry',()=>{
 assert.equal(Object.keys(contracts).length,16);
 for(const [name,schemaVersion] of Object.entries(contracts)){
  const metadata={tenantId:tenant,sourceIdentity:'github.com:1234',sourceCommit:sha,correlationId:'c',
   causationId:'r',authorityScope:SOURCE_SCOPE};
  const b={...metadata,schemaVersion,issuedAt:now,expiresAt:now+1,
   payloadDigest:digest(name==='HostObservation'?'w03-host-payload':'w03-'+name,{})};
  assert.ok(verifyBinding(name,b,{},metadata,now));
  assert.ok(!verifyBinding(name,b,{},metadata,now+1));
  assert.ok(!verifyBinding(name,b,{x:1},metadata,now));
  assert.ok(!verifyBinding(name,{...b,schemaVersion:'?'},{},metadata,now));
  assert.ok(!verifyBinding(name,b,{},{...metadata,tenantId:'t'},now));
  const {causationId,...incomplete}=b;
  assert.ok(!verifyBinding(name,incomplete,{},metadata,now));
 }
});
test('signed evidence projection rejects changed history, truncated tail, revoked and stale records',async()=>{
 const r={recordId:'item',source:'frame-9',sourceIdentity:'github.com:1234',sourceCommit:sha,artifactDigest,
  observedAt:now,verificationScope:'w03.sandbox',verificationMethod:'unit',verificationResult:'CONFIRMED_BY_TEST',
  verifierIdentity:'toepaera',tenantId:tenant};
 const h={...r,trust:store,now,revoked:[],keyId:'toepaera',verifierSha:sha};
 const ledger=createEvidenceProjection();
 const a=await ledger.append(r,h,evidence.privateKey);
 const b=await ledger.append({...r,recordId:'second'},h,evidence.privateKey);
 assert.equal(a.recordDigest,b.previousRecordDigest);
 const entries=ledger.entries();
 assert.ok(await verifyProjection(entries,b.recordDigest,h));
 for(const patch of [{revoked:['item']},{now:now+60000},{sourceCommit:tree},{tenantId:'other'}])
  assert.ok(!await verifyProjection(entries,b.recordDigest,{...h,...patch}));
 assert.ok(!await verifyProjection(entries.slice(0,1),b.recordDigest,h));
 entries[0].event.metadata.statement.body.record.sourceCommit=tree;
 assert.ok(!await verifyProjection(entries,b.recordDigest,h));
 await assert.rejects(ledger.append({...r,verificationResult:'CONFIRMED_IN_SANDBOX'},h,evidence.privateKey));
 const ci={...r,verificationResult:'CONFIRMED_BY_CI',verificationMethod:'provider-oidc'};
 await assert.rejects(ledger.append(ci,{...h,...ci,ciHost:{ciPin:{commitSHA:tree}}},evidence.privateKey));
});
