// KRATT native one-shot process. Configuration and keys are supplied by the
// sandbox supervisor on stdin. The sole destination is an enrolled GOLIATH.
import { createPrivateKey,X509Certificate } from 'node:crypto';
import { readFrame9HostEvent } from '../../../kratt-core/src/frame9-host-bridge.mjs';
import { createTrustStore,digest } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { createObservationWire,W03_VERSION } from '../../../kratt-core/src/w03-observation-proof.mjs';
import { parseHostBytes,verifyHost } from '../../../kratt-core/src/w03-host.mjs';
import { enrollNative } from './w03-enrollment.mjs';
import { drcCall } from './sovereign-drc-transport.mjs';

async function run(c){
 const trust=createTrustStore(c.snapshot,{minimumRevision:c.minimumRevision});
 const context=enrollNative(c,trust);
 const {tls,probe,endpoint}=c;
 const records=c.native.pins;
 for(const [role,id,fp] of [['kratt-prime',tls.workloadId,new X509Certificate(tls.cert).fingerprint256],
   ['frame-9',probe.workloadId,probe.fingerprint],['goliath-os',endpoint.workloadId,endpoint.fingerprint]]){
  if(records[role].workloadId!==id||records[role].leafFingerprint!==fp)throw Error('WORKLOAD_MISMATCH');
 }
 let hostPacket;
 const event=await readFrame9HostEvent({token:c.token,port:probe.port,timeoutMs:5000,
  authorize:r=>r.operation==='frame9.snapshot.read'&&r.port===probe.port,
  secure:{...tls,fingerprint:probe.fingerprint,workloadId:probe.workloadId,verify:bytes=>{
   hostPacket=parseHostBytes(bytes);
   verifyHost(hostPacket,{...context,now:Date.now()});
   return hostPacket.data.snapshot;
  }}},context.metadata);
 const wire=createObservationWire(event,{version:W03_VERSION,keyId:c.keyId,tenant:c.tenant,
  sourceSha:c.pins['kratt-prime'],destinationSha:c.pins['goliath-os'],buildDigest:context.expectedBuildDigest,
  runtimeInstanceId:context.expectedRuntimeInstanceId,nonce:context.challenge,issuedAt:Date.now(),
  expiresAt:hostPacket.proof.body.expiresAt},createPrivateKey(c.signingKey));
 const message={op:'observe-native',wire,hostPacket};
 const result=await drcCall(tls,endpoint,message);
 if(result.status==='DENIED'&&result.reason==='NONCE_SPENT_OR_STALE')throw Error('NONCE_SPENT_OR_STALE');
 const b=result.receipt?.body;
 if(result.status!=='OBSERVED'||b?.eventDigest!==digest('w03-observation',event)||b.correlationId!==event.correlation_id||
   b.challenge!==context.challenge||b.tenant!==c.tenant||b.authority!=='NONE'||
   !trust.verify('w03-intake',result.receipt,{tenant:c.tenant,component:'goliath-os',sourceSha:c.pins['goliath-os'],now:Date.now()}))
    throw Error('W03_INTAKE_UNCONFIRMED');
 // Return only an authenticated, minimized receipt to the host.
 return result;
}
try{
 let size=0;const chunks=[];
 for await(const part of process.stdin){size+=part.length;if(size>262144)throw Error();chunks.push(part);}
 const config=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
 process.stdout.write(JSON.stringify(await run(config)));
}catch(e){process.stderr.write(e.message==='NONCE_SPENT_OR_STALE'?'W03_NONCE_SPENT_OR_STALE\n':'W03_NATIVE_BRIDGE_BLOCKED\n');process.exitCode=1;}
