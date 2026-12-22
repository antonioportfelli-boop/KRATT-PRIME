// Fixed one-session Linux engineering client. No GOLIATH endpoint or dispatch.
import {Socket} from 'node:net';
import {connect} from 'node:tls';
import {once} from 'node:events';
import {readFileSync, statSync, readdirSync} from 'node:fs';
import {parseHostBytes} from './w03-host.mjs';
import {hash,canonical,need,principal,processObservation} from './osrf-review.mjs';

const abi='osrf/1';
const [fd,dir,pin,instance]=process.argv.slice(2);
const path=name=>dir+'/'+name;
const expected={
  describe:{component:'frame-9',version:'0.2.0'}, negotiate:{selected:abi},
  initialize:{initialized:true}, health:{liveness:true,verification:'UNVERIFIED'},
  observe:null, checkpoint:null, drain:{pending:0}, shutdown:{stopping:true}
};

async function take(s,n){
  need(n>=1 && n<=65536,'LIMIT');
  const out=Buffer.alloc(n);
  let pos=0;
  while(pos<n){
    need(!s.destroyed&&!s.readableEnded,'TRUNCATED');
    const chunk=s.read(Math.min(n-pos,Math.max(1,s.readableLength)));
    if(!chunk){
      need(!s.destroyed&&!s.readableEnded,"TRUNCATED");
      await new Promise((resolve,reject)=>{
        const cleanup=()=>{s.off('readable',ready);s.off('close',closed);s.off('end',closed)};
        const ready=()=>{cleanup();resolve()};
        const closed=()=>{cleanup();reject(Error('TRUNCATED'))};
        s.once('readable',ready);s.once('close',closed);s.once('end',closed);
      });
    } else pos+=chunk.copy(out,pos);
  }
  return out;
}

async function run(){
  const st=statSync(dir);
  need(st.uid===process.getuid() && st.isDirectory() && !(st.mode&0o077) &&
    /^[0-9a-f]{32}$/.test(instance) && /^[0-9a-f]{64}$/.test(pin) &&
    !readdirSync(path('revoked')).includes(pin),'CONFIG');
  const socket=new Socket({fd:Number(fd),readable:true,writable:true});
  const s=connect({socket,ca:readFileSync(path('ca.pem')),cert:readFileSync(path('kratt.pem')),
    key:readFileSync(path('kratt.key')),rejectUnauthorized:true,minVersion:'TLSv1.3',maxVersion:'TLSv1.3',
    checkServerIdentity:(_,cert)=>cert.subjectaltname==='URI:'+principal &&
        hash(cert.raw)===pin?undefined:Error('PEER')});
  s.on('error',()=>s.destroy());
  let timer;
  const timeout=ms=>{clearTimeout(timer);timer=setTimeout(()=>s.destroy(Error('TIMEOUT')),ms)};
  try{
    timeout(3000);
    await once(s,'secureConnect');
    const peer=s.getPeerCertificate();
    need(s.authorized && s.getProtocol()==='TLSv1.3' && hash(peer.raw)===pin &&
      peer.subjectaltname==='URI:'+principal,'PEER');
    const operations=[];
    let seq=0,raw,review;
    for(const [op,control] of Object.entries(expected)){
      timeout(2000);
      const body=canonical({abi,op,seq:++seq});
      const length=Buffer.alloc(4);
      length.writeUInt32BE(body.length);
      if(!s.write(Buffer.concat([length,body]))) await once(s,'drain');
      const n=(await take(s,4)).readUInt32BE();
      const bytes=await take(s,n);
      const envelope=parseHostBytes(bytes);
      const {result}=envelope;
      need(bytes.equals(canonical({abi,op,result,seq})),'CONTRACT');
      if(op==='observe'){
        need(typeof result.manifest==='string','WIRE');
        raw=Buffer.from(result.manifest,'base64');
        need(canonical(result).equals(canonical({manifest:raw.toString('base64')})),'WIRE');
        need(!readdirSync(path('revoked')).includes(pin),'REVOKED');
        review=processObservation(raw,{peer:principal,tenant:'local',instance,hostId:'slot-'+instance,now:Date.now()});
      }else{
        const value=op==='checkpoint'?{sha256:hash(raw)}:control;
        need(canonical(result).equals(canonical(value)),'CONTRACT');
      }
      operations.push({seq,op,request_sha256:hash(body),response_sha256:hash(bytes)});
    }
    process.stdout.write(JSON.stringify({abi,operations,transport:s.getProtocol(),peer_pin:pin,
      binding:review.binding,raw:raw.toString('base64'),event:review.wire.toString('base64')}));
  }finally{clearTimeout(timer);s.destroy()}
}
run().catch(()=>{process.stderr.write('{"code":"KRATT_SESSION_DENIED"}\n');process.exitCode=2});
