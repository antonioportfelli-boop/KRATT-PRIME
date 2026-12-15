// Test-only subprocess: independent TLS listener and receipt signer.
import { createPrivateKey } from 'node:crypto';
import { createTrustStore } from '../../src/sovereign-cia-trust.mjs';
import { PrimeStore } from '../../src/prime-store.mjs';
import { createConvergenceServer } from '../../src/sovereign-lrc.mjs';
let server;
process.once('message',async config=>{
 try{
  server=createConvergenceServer({...config,tlsConfig:config.tlsConfig,
   trust:createTrustStore(config.snapshot,{minimumRevision:1}),
   store:new PrimeStore({path:config.journal}),receiptKey:createPrivateKey(config.receiptKey)});
  const port=await server.listen();
  process.send({port,pid:process.pid});
 }catch{process.send({error:'LRC_CHILD_START_FAILED'});process.exitCode=1;process.disconnect();}
});
process.on('disconnect',async()=>{try{await server?.close();}finally{process.exit();}});
