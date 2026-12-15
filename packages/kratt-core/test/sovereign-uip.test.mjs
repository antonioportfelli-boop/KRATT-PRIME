import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonical, signStatement, createTrustStore } from '../src/sovereign-cia-trust.mjs';
import { helloBytes, encodeHello, issueChallenge, negotiate, validateHelloBody, verifyHello, receiveHello, HELLO_FIELDS, MAX_WIRE } from '../src/sovereign-uip.mjs';
import { PrimeStore } from '../src/prime-store.mjs';

const vector=JSON.parse(readFileSync(new URL('../../../contracts/sovereign-uip/vector.json',import.meta.url),'utf8'));
const schema=JSON.parse(readFileSync(new URL('../../../contracts/sovereign-uip/hello.schema.json',import.meta.url),'utf8'));
const key=generateKeyPairSync('ed25519');
function fixture(source='frame-9',destination='kratt-prime'){
 const b={...vector.body,source,destination,challenge:issueChallenge()};
 const now=b.issuedAt+1;
 const expected=Object.fromEntries(['source','destination','sourceSha','destinationSha','tenant','challenge'].map(k=>[k,b[k]]));
 const entry={keyId:b.keyId,component:b.source,tenant:b.tenant,sourceSha:b.sourceSha,publicKeyPem:key.publicKey.export({format:'pem',type:'spki'}),notBefore:b.issuedAt,notAfter:b.expiresAt,revoked:false};
 const host={expected,now,minimumVersion:1,allowedCapabilities:['diagnostics.read','health.read'],trust:createTrustStore({revision:1,keys:[entry]},{minimumRevision:1})};
 return {b,host,wire:()=>encodeHello(b,key.privateKey)};
}
const check=f=>verifyHello(f.wire(),f.host);
const denied=f=>{const r=check(f);assert.equal(r.verified,false);assert.equal(r.admission,'DENY');};
test('UIP canonical golden vector matches CIA bytes and schema fields',()=>{assert.equal(helloBytes(vector.body).toString(),vector.canonical);assert.deepEqual(schema.required,HELLO_FIELDS);assert.equal(validateHelloBody(vector.body),true);});
test('UIP fresh challenge uses 32 random bytes',()=>{const a=issueChallenge(),b=issueChallenge();assert.match(a,/^[a-f0-9]{64}$/);assert.notEqual(a,b);});
test('UIP signed FRAME.9 to KRATT discovery proof never admits execution',()=>{const r=check(fixture());assert.equal(r.verified,true);assert.equal(r.version,1);assert.equal(r.admission,'DENY');});
test('UIP signed FRAME.9 to GOLIATH discovery profile',()=>{const r=check(fixture('frame-9','goliath-os'));assert.equal(r.verified,true);assert.equal(r.destination,'goliath-os');});
test('UIP JACKBOT to ETHER.NET9 discovery profile',()=>{const r=check(fixture('jackbot','ether-net9'));assert.equal(r.verified,true);assert.equal(r.admission,'DENY');});
test('UIP unlisted directed edge denied',()=>denied(fixture('steel','omega')));
test('UIP version negotiation never selects unsupported versions',()=>{assert.equal(negotiate('1,2'),1);assert.equal(negotiate('2'),null);assert.equal(negotiate('1,2',2),null);assert.equal(negotiate('2,1'),null);assert.equal(negotiate('1,1'),null);});
test('UIP host minimum prevents downgrade',()=>{const f=fixture();f.host.minimumVersion=2;denied(f);});
test('UIP signed capability outside host allowlist denied',()=>{const f=fixture();f.host.allowedCapabilities=['health.read'];denied(f);});
test('UIP malformed capability lists cannot be signed',()=>{const f=fixture();for(const c of ['z,a','a,a','*','a\n','a,']){f.b.capabilities=c;assert.throws(f.wire);}});
test('UIP wrong tenant',()=>{const f=fixture();f.host.expected.tenant='other';denied(f);});
test('UIP wrong challenge',()=>{const f=fixture();f.host.expected.challenge=issueChallenge();denied(f);});
test('UIP wrong source pin',()=>{const f=fixture();f.host.expected.sourceSha='d'.repeat(40);denied(f);});
test('UIP wrong destination pin',()=>{const f=fixture();f.host.expected.destinationSha='d'.repeat(40);denied(f);});
test('UIP expired and future hello',()=>{const f=fixture();f.host.now=f.b.expiresAt;denied(f);f.host.now=f.b.issuedAt-1;denied(f);});
test('UIP wrong Ed25519 key rejected',()=>{const f=fixture(),other=generateKeyPairSync('ed25519');assert.equal(verifyHello(encodeHello(f.b,other.privateKey),f.host).verified,false);});
test('UIP domain substitution rejected',()=>{const f=fixture();const s=signStatement('task',f.b,key.privateKey);assert.equal(verifyHello(canonical('uip-wire',s).toString(),f.host).verified,false);});
test('UIP signature tamper and canonical wire enforcement',()=>{const f=fixture(),s=f.wire();const p=JSON.parse(s);p.body.body.capabilities='health.read';assert.equal(verifyHello(canonical('uip-wire',p.body).toString(),f.host).verified,false);for(const bad of [' '+s,s.replace('"kind":"uip-wire"','"kind":"uip-wire","kind":"uip-wire"'),s.replace('"version":"sovereign-uip/v1"','"version":"sovereign-uip/v1","version":"sovereign-uip/v1"')])assert.equal(verifyHello(bad,f.host).verified,false);});
test('UIP wire bounds and invalid input',()=>{const f=fixture();for(const bad of [null,'{','{}',' '.repeat(MAX_WIRE+1)])assert.equal(verifyHello(bad,f.host).verified,false);});
test('UIP actual PrimeStore reopen rejects repeated challenge',async()=>{const dir=await mkdtemp(join(tmpdir(),'uip-replay-'));try{const f=fixture(),path=join(dir,'journal'),s=f.wire();assert.equal((await receiveHello(s,f.host,new PrimeStore({path}))).reservation,'PROOF_RECORDED');assert.equal((await receiveHello(s,f.host,new PrimeStore({path}))).reason,'UIP_REPLAY_OR_UNCERTAIN');}finally{await rm(dir,{recursive:true,force:true});}});
test('UIP uncertain journal acknowledgement denied',async()=>{const f=fixture();assert.equal((await receiveHello(f.wire(),f.host,{put:async()=>({ok:true})})).verified,false);});
test('UIP actual loopback HTTP challenge proof and replay refusal',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'uip-http-')),f=fixture(),store=new PrimeStore({path:join(dir,'journal')});
 const server=createServer(async(req,res)=>{
  try{
   if(req.method!=='POST'||req.url!=='/hello'){res.writeHead(404).end();return;}
   const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>MAX_WIRE){res.writeHead(413).end();return;}chunks.push(chunk);}
   const p=await receiveHello(Buffer.concat(chunks).toString('utf8'),f.host,store);
   res.writeHead(p.verified?200:403,{'content-type':'application/json'}).end(JSON.stringify(p));
  }catch{res.writeHead(503).end();}
 });
 try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/hello',wire=f.wire();
  const post=()=>fetch(url,{method:'POST',body:wire});
  const ok=await post();assert.equal(ok.status,200);assert.equal((await ok.json()).admission,'DENY');
  const replay=await post();assert.equal(replay.status,403);assert.equal((await replay.json()).verified,false);
 }finally{server.closeAllConnections();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});}
});
