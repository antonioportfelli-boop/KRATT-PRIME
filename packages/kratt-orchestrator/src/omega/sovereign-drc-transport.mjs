import { createServer, request } from 'node:https';
import { timingSafeEqual } from 'node:crypto';
import { canonical, exact } from '../../../kratt-core/src/sovereign-cia-trust.mjs';

const LIMIT=65536;
const fingerprint=v=>typeof v==='string'&&/^[A-F0-9:]{95}$/.test(v);
const same=(a,b)=>fingerprint(a)&&fingerprint(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const encode=v=>canonical('drc-wire',v).toString();
function decode(s){
 const p=JSON.parse(s);
 if(!exact(p,['body','domain','kind'])||p.kind!=='drc-wire'||p.domain!=='sovereign-cia/v1'||encode(p.body)!==s)throw Error('DRC_WIRE');
 return p.body;
}
async function read(stream){
 const parts=[];let n=0;
 for await(const c of stream){n+=c.length;if(n>LIMIT)throw Error('DRC_LIMIT');parts.push(c);}
 return decode(Buffer.concat(parts).toString('utf8'));
}
function tls(c){return {key:c.key,cert:c.cert,ca:c.ca,minVersion:'TLSv1.3',rejectUnauthorized:true};}
export function createDrcServer({identity,peers,handle}){
 if(!identity?.key||!identity?.cert||!identity?.ca||!Array.isArray(peers)||!peers.length||
  peers.some(p=>!fingerprint(p.fingerprint)||typeof p.role!=='string')||
  new Set(peers.map(p=>p.fingerprint)).size!==peers.length)throw Error('DRC_TLS_CONFIG');
 const counts={accepted:0,denied:0,blocked:0};
 let active=0;
 const server=createServer({...tls(identity),requestCert:true},async(req,res)=>{
  const send=(status,v)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'}).end(encode(v));};
  const peer=peers.find(p=>same(req.socket.getPeerCertificate()?.fingerprint256,p.fingerprint));
  if(!req.socket.authorized||!peer||req.method!=='POST'||req.url!=='/v1'||active>=8){counts.denied++;send(403,{status:'DENIED'});return;}
  active++;
  try{
   const body=await read(req);
   if(exact(body,['op'])&&body.op==='telemetry'){send(200,{status:'OK',counts:{...counts}});return;}
   const result=await handle(body,peer.role);
   if(result?.status==='DENIED')counts.denied++;else if(result?.status==='BLOCKED')counts.blocked++;else counts.accepted++;
   send(200,result);
  }catch{counts.blocked++;send(503,{status:'BLOCKED',reason:'DRC_DEPENDENCY_OR_WIRE'});}
  finally{active--;}
 });
 server.requestTimeout=15000;server.headersTimeout=5000;server.setTimeout(15000,s=>s.destroy());
 server.maxConnections=32;
 return server;
}
export async function drcCall(identity,endpoint,body){
 if(!exact(endpoint,['port','fingerprint'])||!Number.isInteger(endpoint.port)||endpoint.port<1||endpoint.port>65535||!fingerprint(endpoint.fingerprint))throw Error('DRC_ENDPOINT');
 const payload=encode(body);
 return new Promise((resolve,reject)=>{
  const req=request({...tls(identity),hostname:'127.0.0.1',port:endpoint.port,path:'/v1',method:'POST',
   agent:false,headers:{'content-type':'application/json','content-length':Buffer.byteLength(payload)},
   checkServerIdentity:(_host,cert)=>same(cert.fingerprint256,endpoint.fingerprint)?undefined:Error('DRC_SERVER_PIN')},async res=>{
   try{const result=await read(res);if(res.statusCode!==200)throw Error('DRC_HTTP_DENIED');resolve(result);}catch(e){reject(e);}
  });
  req.on('error',reject);req.setTimeout(15000,()=>req.destroy(Error('DRC_TIMEOUT')));req.end(payload);
 });
}
