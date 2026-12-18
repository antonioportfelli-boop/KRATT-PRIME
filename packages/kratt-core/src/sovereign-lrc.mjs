import tls from 'node:tls';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { canonical, signStatement, exact, isId, isSha, validWindow } from './sovereign-cia-trust.mjs';
import { encodeHello, receiveHello, MAX_WIRE, UIP_VERSION } from './sovereign-uip.mjs';

const ALPN='sovereign-uip/1';
const LABEL='EXPORTER-3XTRINITY-UIP-v1';
const MAX_REPLY=8192;
const DEADLINE=5000;
const fingerprint=raw=>createHash('sha256').update(raw).digest('hex');
export const certificatePin=pem=>fingerprint(new X509Certificate(pem).raw);
const pinOk=p=>typeof p==='string'&&/^[a-f0-9]{64}$/.test(p)&&p.length===64;
function assertPeer(socket,pin){
 if(!socket.authorized||socket.getProtocol()!=='TLSv1.3'||socket.alpnProtocol!==ALPN||
    !pinOk(pin)||fingerprint(socket.getPeerCertificate().raw)!==pin)throw Error('LRC_PEER_DENIED');
}
function challenge(socket){return socket.exportKeyingMaterial(32,LABEL,Buffer.alloc(0)).toString('hex');}
function protect(socket){
 // Permanent listener prevents unhandled errors on refused handshakes and late closes.
 socket.on('error',()=>{});
 socket.setTimeout(DEADLINE,()=>socket.destroy());
 const timer=setTimeout(()=>socket.destroy(),DEADLINE);
 timer.unref();
 socket.once('close',()=>clearTimeout(timer));
}
function readFrame(socket,max){
 return new Promise((resolve,reject)=>{
  let chunks=[],size=0;
  const finish=(error,value)=>{
   socket.off('data',data);socket.off('error',fail);socket.off('close',closed);socket.off('end',closed);
   error?reject(error):resolve(value);
  };
  const fail=()=>finish(Error('LRC_SOCKET_FAILED'));
  const closed=()=>finish(Error('LRC_TRUNCATED'));
  const data=chunk=>{
   size+=chunk.length;
   if(size>max+1){finish(Error('LRC_FRAME_LIMIT'));return;}
   chunks.push(chunk);
   const end=chunk.indexOf(10);
   if(end<0)return;
   if(end!==chunk.length-1){finish(Error('LRC_EXTRA_FRAME'));return;}
   const b=Buffer.concat(chunks).subarray(0,size-1);
   if(b.includes(10)||b.includes(13)||!b.equals(Buffer.from(b.toString('utf8'),'utf8'))){finish(Error('LRC_FRAME_INVALID'));return;}
   finish(null,b.toString('utf8'));
  };
  socket.on('data',data);socket.once('error',fail);socket.once('close',closed);socket.once('end',closed);
 });
}
const writeFrame=(socket,text)=>socket.write(text+'\n');
function profile(p){
 if(!exact(p,['source','destination','sourceSha','destinationSha','tenant'])||
 ![p.source,p.destination,p.tenant].every(isId)||![p.sourceSha,p.destinationSha].every(isSha)||p.source===p.destination)throw Error('LRC_PROFILE_INVALID');
 return Object.freeze({...p});
}
function credentials(c){
 if(!c||!c.ca||!c.cert||!c.key||!pinOk(c.peerPin))throw Error('LRC_CREDENTIALS_REQUIRED');
 return {ca:c.ca,cert:c.cert,key:c.key,minVersion:'TLSv1.3',maxVersion:'TLSv1.3',
 rejectUnauthorized:true,ALPNProtocols:[ALPN]};
}
const denial=()=>JSON.stringify({admission:'DENY',verified:false});
/** Loopback-only sandbox transport. A host pins the peer certificate AND CIA
 * release identity; TLS exporter binds the signed hello to this exact channel.
 * No dispatch, provider calls, network-facing listener or execution capability.
 */
export function createConvergenceServer({tlsConfig,expected,trust,allowedCapabilities,store,receiptKey,receiptKeyId,now=Date.now}={}){
 const p=profile(expected),opts=credentials(tlsConfig),peerPin=tlsConfig.peerPin;
 if(!trust?.verify||!store?.put||!Array.isArray(allowedCapabilities)||!isId(receiptKeyId)||receiptKey?.asymmetricKeyType!=='ed25519'||receiptKey.type!=='private')throw Error('LRC_HOST_DEPENDENCIES');
 const caps=Object.freeze([...allowedCapabilities]);
 const server=tls.createServer({...opts,requestCert:true,handshakeTimeout:DEADLINE},socket=>{
  protect(socket);
  (async()=>{
   try{
    assertPeer(socket,peerPin);
    const ch=challenge(socket);
    const wire=await readFrame(socket,MAX_WIRE);
    const proof=await receiveHello(wire,{expected:{...p,challenge:ch},trust,allowedCapabilities:caps,now:now(),minimumVersion:1},store);
    if(!proof.verified||proof.reservation!=='PROOF_RECORDED'){socket.end(denial()+'\n');return;}
    const issuedAt=now(),expiresAt=Math.min(proof.expiresAt,issuedAt+DEADLINE);
    if(expiresAt<=issuedAt)throw Error('LRC_EXPIRED');
    const body={version:'sovereign-lrc/v1',keyId:receiptKeyId,issuedAt,expiresAt,tenant:p.tenant,
     source:p.source,destination:p.destination,sourceSha:p.sourceSha,destinationSha:p.destinationSha,
     challenge:ch,helloDigest:proof.digest,admission:'DENY',reservation:'PROOF_RECORDED'};
    const receipt=signStatement('lrc-receipt',body,receiptKey);
    socket.end(canonical('lrc-wire',receipt).toString('utf8')+'\n');
   }catch{socket.destroy();}
  })();
 });
 server.on('tlsClientError',()=>{});
 // Protect pre-handshake connections as well.
 server.on('connection',protect);
 return Object.freeze({
  async listen(){server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port;},
  async close(){if(server.listening)await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
 });
}
export async function exchangeHello({port,tlsConfig,expected,trust,helloKey,helloKeyId,capabilities,now=Date.now}={}){
 let socket;
 try{
  const p=profile(expected),opts=credentials(tlsConfig);
  if(!Number.isInteger(port)||port<1||port>65535||!trust?.verify||!isId(helloKeyId))throw Error('LRC_CLIENT_CONFIG');
  socket=tls.connect({...opts,host:'127.0.0.1',port,servername:'localhost'});
  protect(socket);
  await once(socket,'secureConnect');
  assertPeer(socket,tlsConfig.peerPin);
  const ch=challenge(socket),issuedAt=now(),expiresAt=issuedAt+30000;
  const body={...p,keyId:helloKeyId,challenge:ch,capabilities,version:UIP_VERSION,versions:'1',issuedAt,expiresAt};
  const wire=encodeHello(body,helloKey);
  const pending=readFrame(socket,MAX_REPLY);
  writeFrame(socket,wire);
  const raw=await pending,outer=JSON.parse(raw);
  if(!exact(outer,['body','domain','kind'])||outer.domain!=='sovereign-cia/v1'||outer.kind!=='lrc-wire'||
    canonical('lrc-wire',outer.body).toString('utf8')!==raw||!exact(outer.body,['body','signature']))throw Error('LRC_RECEIPT_SHAPE');
  const r=outer.body.body,fields=['version','keyId','issuedAt','expiresAt','tenant','source','destination','sourceSha','destinationSha','challenge','helloDigest','admission','reservation'];
  if(!exact(r,fields)||r.version!=='sovereign-lrc/v1'||r.admission!=='DENY'||r.reservation!=='PROOF_RECORDED'||
   !Object.keys(p).every(k=>r[k]===p[k])||r.challenge!==ch||r.helloDigest!=='sha256:'+fingerprint(wire)||
   !validWindow(r,now())||r.issuedAt<issuedAt||r.expiresAt>expiresAt||
   trust.verify('lrc-receipt',outer.body,{component:p.destination,tenant:p.tenant,sourceSha:p.destinationSha,now:now()})!==true)throw Error('LRC_RECEIPT_INVALID');
  return Object.freeze({verified:true,admission:'DENY',transport:'TLSv1.3',receiptDigest:'sha256:'+fingerprint(raw),receipt:outer.body});
 }catch{return Object.freeze({verified:false,admission:'DENY',reason:'LRC_CHANNEL_OR_PROOF_DENIED'});}
 finally{socket?.destroy();}
}
