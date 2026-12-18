import { readFile, stat, open, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { digest, createTrustStore, isDigest } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { createDrcServer, drcCall } from './sovereign-drc-transport.mjs';
import { createDrcRole } from './sovereign-drc-roles.mjs';

// Trusted local provisioner owns directory and files. Per-role floor, not a
// distributed consensus system. Lock survives abnormal exit: operator review
// required before clearing. No rollback or equal-revision equivocation.
export async function pinDrcRevision(path,snapshot,minimumRevision,revokedGrantDigests=[]){
 createTrustStore(snapshot,{minimumRevision});
 if(!Array.isArray(revokedGrantDigests)||revokedGrantDigests.length>512||!revokedGrantDigests.every(isDigest)||
  new Set(revokedGrantDigests).size!==revokedGrantDigests.length)throw Error('DRC_REVOKED_GRANTS_CONFIG');
 const next={revision:snapshot.revision,digest:digest('drc-trust',revokedGrantDigests.length?
  {snapshot,revokedGrantDigests:[...revokedGrantDigests].sort()}:snapshot)};
 const lock=await open(path+'.lock','wx',0o600);
 const tmp=path+'.next';
 try{
  let old;
  try{old=JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
  if(old&&(!Number.isSafeInteger(old.revision)||old.revision>next.revision||
   (old.revision===next.revision&&old.digest!==next.digest)))throw Error('DRC_TRUST_ROLLBACK');
  const fd=await open(tmp,'wx',0o600);
  try{await fd.writeFile(JSON.stringify(next));await fd.sync();}finally{await fd.close();}
  await rename(tmp,path);
  const d=await open(dirname(path),'r');try{await d.sync();}finally{await d.close();}
 }finally{await lock.close();await unlink(path+'.lock');}
}
export async function launchDrc(config,adapters){
 await pinDrcRevision(config.floorPath,config.snapshot,config.minimumRevision,config.revokedGrantDigests);
 const role=createDrcRole(config,adapters);
 const server=createDrcServer({identity:config.tls,peers:config.peers,handle:role.handle});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 return {port:server.address().port,close:async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await role.close();}};
}
async function main(){
 const path=process.argv[2];
 const s=await stat(path);
 if(!s.isFile()||(s.mode&0o077)!==0||s.size>262144)throw Error('DRC_PRIVATE_CONFIG_REQUIRED');
 const c=JSON.parse(await readFile(path,'utf8'));
 if(c.mode==='frame-client'){
  const result=await drcCall(c.tls,c.endpoint,c.input);
  if(process.send)process.send({result},()=>process.disconnect());
  else process.stdout.write(JSON.stringify(result));
  return;
 }
 const service=await launchDrc(c);
 const shutdown=async()=>{await service.close();process.exit(0);};
 process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);
 if(process.send){process.once('disconnect',shutdown);process.send({port:service.port,pid:process.pid});}
 else process.stdout.write(JSON.stringify({port:service.port,pid:process.pid})+'\n');
}
if(process.argv[1]&&new URL('file:'+process.argv[1]).href===import.meta.url){
 main().catch(()=>{process.stderr.write('DRC_START_OR_CALL_BLOCKED\n');process.exitCode=1;if(process.connected)process.disconnect();});
}
