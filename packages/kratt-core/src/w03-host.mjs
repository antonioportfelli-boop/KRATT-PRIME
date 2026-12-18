import { canonical,digest,exact,isId,isDigest,isSha,validWindow } from './sovereign-cia-trust.mjs';
import { frame9ObservationEvent } from './frame9-host-bridge.mjs';
import { verifyObservationWire } from './w03-observation-proof.mjs';
import { verifyBinding } from './w03-contracts.mjs';
import { SOURCE_SCOPE } from './w03-source-authority.mjs';

const requireOk=value=>{if(!value)throw Error('W03_HOST_DENIED');};
function profile(v,d=0){
 requireOk(d<=24);
 if(v===null||typeof v==='boolean'||Number.isSafeInteger(v))return;
 if(typeof v==='string'){requireOk(v.isWellFormed()&&v===v.normalize('NFC'));return;}
 requireOk(typeof v==='object');
 for(const [key,value] of Object.entries(v)){profile(key,d+1);profile(value,d+1);}
}
export function parseHostBytes(bytes){
 requireOk(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=65536);
 const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
 const data=JSON.parse(raw);
 profile(data);
 // The Python producer uses sorted keys, compact JSON and ASCII-only metadata.
 // Compare bytes to reject duplicate names and ambiguous numeric forms.
 const wrapped=canonical('host-json',data).toString();
 requireOk(wrapped==='{"body":'+raw+',"domain":"sovereign-cia/v1","kind":"host-json"}');
 return data;
}

export function verifyHost(packet,host){
 requireOk(exact(packet,['data','proof'])&&exact(packet.data,['snapshot','signals']));
 profile(packet);
 const {data,proof}=packet,b=proof.body,s=data.snapshot,f=data.signals;
 requireOk(exact(b,['schemaVersion','tenantId','sourceIdentity','sourceCommit','correlationId','causationId',
  'authorityScope','artifactDigest','keyId','payloadDigest','issuedAt','expiresAt'])&&
  b.schemaVersion==='w03-host/v1'&&isId(host.tenant)&&b.tenantId===host.tenant&&b.authorityScope===SOURCE_SCOPE&&
  b.sourceIdentity===host.sourceIdentity&&isSha(b.sourceCommit)&&b.sourceCommit===host.pins['frame-9']&&
  isId(b.correlationId)&&b.correlationId===host.correlationId&&/^[a-f0-9]{64}$/.test(b.causationId)&&
  b.causationId===host.challenge&&isDigest(b.artifactDigest)&&b.artifactDigest===host.frameDigest&&
  validWindow(b,host.now)&&b.expiresAt-b.issuedAt<=30000&&b.payloadDigest===digest('w03-host-payload',data)&&
  host.trust.verify('w03-host-observation',proof,{component:'frame-9',tenant:host.tenant,sourceSha:b.sourceCommit,now:host.now})===true);
 const {artifactDigest,keyId,...binding}=b;
 requireOk(verifyBinding('HostObservation',binding,data,{tenantId:host.tenant,sourceIdentity:host.sourceIdentity,
  sourceCommit:host.pins['frame-9'],authorityScope:SOURCE_SCOPE,correlationId:host.correlationId,causationId:host.challenge},host.now));
 requireOk(s.os.distribution===null&&s.kernel.release===null&&s.hardware.cpu_model===null&&s.hardware.product_model===null&&
  exact(s.runtime,[])&&Date.parse(s.collected_at)<=b.issuedAt&&b.issuedAt-Date.parse(s.collected_at)<=5000);
 const mem=s.hardware.memory;
 const expected=mem.available_mib===null||!mem.total_mib?'UNKNOWN':
    mem.available_mib*10<mem.total_mib?'LOW_HEADROOM':'HEADROOM';
 requireOk(exact(f,['cpu','gpu','computeBackend','python','maxThermalMilliC','memoryPressure','confidence','authority'])&&
  f.cpu===(s.hardware.logical_cpus?'DETECTED':'UNKNOWN')&&['UNKNOWN','RENDER_NODE_PRESENT'].includes(f.gpu)&&
  f.computeBackend==='UNKNOWN'&&f.python==='RUNNING'&&f.confidence==='OS_REPORTED'&&f.authority==='NONE'&&
  f.memoryPressure===expected&&(f.maxThermalMilliC===null||(Number.isInteger(f.maxThermalMilliC)&&
    f.maxThermalMilliC>=-40000&&f.maxThermalMilliC<=150000)));
 return frame9ObservationEvent(s,host.metadata,{now:host.now,maxAgeMs:30000});
}

export function verifyNativeObservation(input,host){
 requireOk(exact(input,['op','hostPacket','wire'])&&input.op==='observe-native');
 const event=verifyHost(input.hostPacket,host);
 const proof=verifyObservationWire(input.wire,host);
 requireOk(proof.verified&&proof.nonce===host.challenge&&event.correlation_id===host.correlationId&&
  event.event_id===proof.eventId&&proof.observationDigest===digest('w03-observation',event)&&
  proof.expiresAt<=input.hostPacket.proof.body.expiresAt);
 return {event,proof};
}
