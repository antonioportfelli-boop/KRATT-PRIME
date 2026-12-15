import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp,readFile,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { certificatePin,exchangeHello } from '../src/sovereign-lrc.mjs';
import { createTrustStore } from '../src/sovereign-cia-trust.mjs';
import { PrimeStore } from '../src/prime-store.mjs';

async function fixture(t){
 const dir=await mkdtemp(join(tmpdir(),'lrc-mtls-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const openssl=args=>execFileSync('openssl',args,{cwd:dir,stdio:'ignore',timeout:15000});
 openssl(['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-keyout','ca.key','-out','ca.crt','-days','1','-subj','/CN=LRC test CA','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign']);
 for(const [role,usage] of [['server','serverAuth'],['client','clientAuth'],['other','clientAuth']]){
  openssl(['req','-new','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-keyout',role+'.key','-out',role+'.csr','-subj','/CN='+role]);
  await writeFile(join(dir,role+'.ext'),'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage='+usage+'\nsubjectAltName=DNS:localhost\n');
  openssl(['x509','-req','-in',role+'.csr','-CA','ca.crt','-CAkey','ca.key','-CAcreateserial','-days','1','-out',role+'.crt','-extfile',role+'.ext']);
 }
 const read=name=>readFile(join(dir,name),'utf8');
 const ca=await read('ca.crt'), serverCert=await read('server.crt'),clientCert=await read('client.crt');
 const sourceKey=generateKeyPairSync('ed25519'),destKey=generateKeyPairSync('ed25519');
 const expected={source:'frame-9',destination:'kratt-prime',sourceSha:'a'.repeat(40),destinationSha:'b'.repeat(40),tenant:'lrc-sandbox'};
 const snapshot={revision:1,keys:[[expected.source,expected.sourceSha,sourceKey],[expected.destination,expected.destinationSha,destKey]].map(([component,sourceSha,k])=>({keyId:'key:'+component,component,tenant:expected.tenant,sourceSha,publicKeyPem:k.publicKey.export({format:'pem',type:'spki'}),notBefore:Date.now()-60000,notAfter:Date.now()+3600000,revoked:false}))};
 const journal=join(dir,'journal');
 const config={expected,snapshot,journal,allowedCapabilities:['health.read'],receiptKey:destKey.privateKey.export({format:'pem',type:'pkcs8'}),receiptKeyId:'key:'+expected.destination,tlsConfig:{ca,cert:serverCert,key:await read('server.key'),peerPin:certificatePin(clientCert)}};
 const start=async()=>{
  const child=fork(fileURLToPath(new URL('./fixtures/lrc-peer.mjs',import.meta.url)),[],{stdio:['ignore','ignore','inherit','ipc']});
  const stopped=once(child,'exit');
  t.after(async()=>{if(child.connected)child.disconnect();if(child.exitCode===null&&child.signalCode===null){child.kill();await stopped;}});
  const ready=new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('LRC_CHILD_TIMEOUT')),10000);
   child.once('message',m=>{clearTimeout(timer);m.error?reject(Error(m.error)):resolve(m);});
   child.once('exit',()=>{clearTimeout(timer);reject(Error('LRC_CHILD_EXIT'));});
  });
  child.send(config);
  const m=await ready;assert.notEqual(m.pid,process.pid);
  return {port:m.port,stop:async()=>{if(child.connected)child.disconnect();await stopped;}};
 };
 const client={expected,trust:createTrustStore(snapshot,{minimumRevision:1}),helloKey:sourceKey.privateKey,helloKeyId:'key:'+expected.source,capabilities:'health.read',
 tlsConfig:{ca,cert:clientCert,key:await read('client.key'),peerPin:certificatePin(serverCert)}};
 return {start,client,journal,read};
}
test('LRC independent process mutual TLS, signed receipt, denied execution, durable journal after server restart',async t=>{
 const f=await fixture(t),s=await f.start();
 const first=await exchangeHello({...f.client,port:s.port});
 assert.equal(first.verified,true);assert.equal(first.transport,'TLSv1.3');assert.equal(first.admission,'DENY');
 assert.match(first.receiptDigest,/^sha256:[a-f0-9]{64}$/);
 await s.stop();
 assert.equal((await new PrimeStore({path:f.journal}).verify()).count,1);
 const next=await f.start(),second=await exchangeHello({...f.client,port:next.port});
 assert.equal(second.verified,true);assert.notEqual(second.receipt.body.challenge,first.receipt.body.challenge);
 await next.stop();
 assert.equal((await new PrimeStore({path:f.journal}).verify()).count,2);
});
test('LRC wrong certificate pins, alternate CA-valid client, wrong Ed25519 signer, wrong capability and tenant denied',async t=>{
 const f=await fixture(t),s=await f.start(),base={...f.client,port:s.port};
 for(const changed of [
  {tlsConfig:{...base.tlsConfig,peerPin:'0'.repeat(64)}},
  {tlsConfig:{...base.tlsConfig,cert:await f.read('other.crt'),key:await f.read('other.key')}},
  {helloKey:generateKeyPairSync('ed25519').privateKey},
  {capabilities:'admin.write'},
  {expected:{...base.expected,tenant:'wrong'}},
  {expected:{...base.expected,destinationSha:'c'.repeat(40)}},
  {tlsConfig:{...base.tlsConfig,cert:null,key:null}}
 ]){
  const result=await exchangeHello({...base,...changed});
  assert.equal(result.verified,false);assert.equal(result.admission,'DENY');
 }
 await s.stop();
 assert.equal((await new PrimeStore({path:f.journal}).verify()).count,0);
});
