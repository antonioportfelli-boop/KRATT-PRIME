/** W03: FRAME.9 host probe v1 -> KRATT hardware contract and fabric event.
 * Local observation only. No enrollment, remote transport or execution authority.
 */
import http from 'node:http';
import https from 'node:https';
import { validateHardwareSnapshot, HARDWARE_CONTRACT_VERSION } from './hardware-capabilities.mjs';
import { validateFabricEvent, FABRIC_EVENT_SCHEMA } from './fabric-event.mjs';

const MAX_BYTES = 65536;
const MIB = 1024 * 1024;
const MAX_MEMORY_MIB = Math.floor(Number.MAX_SAFE_INTEGER / MIB);
const fail = code => { throw new Error(code); };
const record = value => value !== null && typeof value === 'object' &&
  Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, keys) => record(value) && Reflect.ownKeys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key) && Object.hasOwn(Object.getOwnPropertyDescriptor(value,key),'value'));
const nullableInt = (value, max) => value === null ||
  (Number.isSafeInteger(value) && value >= 0 && value <= max);
const ARCH = new Set(['x86_64','aarch64','arm64','armv7l','i386','i686','riscv64','ppc64le','s390x']);
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const safeId = x => typeof x === 'string' && ID.test(x);

/** Accept JSON-decoded input only. Output is a minimized, non-authoritative projection. */
export function normalizeFrame9Snapshot(input, clock) {
  if (!exact(input,['schema_version','collected_at','agent','support','os','kernel','hardware','runtime','kernel_interfaces','privacy']) ||
      input.schema_version !== 1) fail('FRAME9_SCHEMA');
  if (!exact(input.agent,['name','version','mode','root_required']) ||
      input.agent.name !== 'frame9-host-probe' || input.agent.version !== '0.1.0' ||
      input.agent.mode !== 'read-only' || input.agent.root_required !== false) fail('FRAME9_AGENT');
  if (!exact(input.privacy,['hostname_included','serial_numbers_included','mac_addresses_included','ip_addresses_included']) ||
      Object.values(input.privacy).some(v => v !== false)) fail('FRAME9_PRIVACY');
  if (input.support !== 'available' || !exact(input.os,['family','distribution']) ||
      input.os.family !== 'Linux' || !exact(input.kernel,['name','release','architecture']) ||
      input.kernel.name !== 'Linux') fail('FRAME9_UNSUPPORTED');
  if (typeof input.collected_at !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(input.collected_at)) fail('FRAME9_TIME');
  if (!exact(input.hardware,['product_model','cpu_model','logical_cpus','memory']) ||
      !exact(input.hardware.memory,['total_mib','available_mib'])) fail('FRAME9_HARDWARE');
  if (!exact(input.kernel_interfaces,['procfs_accessible','sysfs_accessible'])) fail('FRAME9_INTERFACES');
  return linuxObservation({
    observedAt: Date.parse(input.collected_at),
    architecture: ARCH.has(input.kernel.architecture) ? input.kernel.architecture : 'unknown',
    logicalCpus: input.hardware.logical_cpus,
    totalMemoryMiB: input.hardware.memory.total_mib,
    availableMemoryMiB: input.hardware.memory.available_mib,
    procfsAccessible: input.kernel_interfaces.procfs_accessible,
    sysfsAccessible: input.kernel_interfaces.sysfs_accessible,
  }, clock);
}

// Both probe formats share the W03 bounds and the same minimized projection.
function linuxObservation(facts, { now = Date.now(), maxAgeMs = 60000 } = {}) {
  if (!Number.isSafeInteger(now) || now <= 0 || !Number.isSafeInteger(maxAgeMs) ||
      maxAgeMs < 1 || maxAgeMs > 300000) fail('FRAME9_CLOCK_CONFIG');
  if (!exact(facts, ['observedAt','architecture','logicalCpus','totalMemoryMiB',
    'availableMemoryMiB','procfsAccessible','sysfsAccessible'])) fail('FRAME9_FACTS');
  const {observedAt, architecture, logicalCpus:cpus, totalMemoryMiB:total,
    availableMemoryMiB:available, procfsAccessible, sysfsAccessible} = facts;
  if (!Number.isSafeInteger(observedAt) || observedAt <= 0 || observedAt > now ||
      now - observedAt > maxAgeMs) fail('FRAME9_STALE');
  if (architecture !== 'unknown' && !ARCH.has(architecture)) fail('FRAME9_ARCHITECTURE');
  if (!nullableInt(cpus,65536) || cpus===0 || !nullableInt(total,MAX_MEMORY_MIB) ||
      !nullableInt(available,MAX_MEMORY_MIB) || (total!==null && available!==null && available>total)) fail('FRAME9_METRICS');
  if (typeof procfsAccessible !== 'boolean' || typeof sysfsAccessible !== 'boolean') fail('FRAME9_INTERFACES');
  const snapshot = validateHardwareSnapshot({
    schemaVersion:HARDWARE_CONTRACT_VERSION,platform:'linux',
    architecture,
    observedAt,devices:cpus===null?[]:[{id:'local-cpu',kind:'CPU',state:'DETECTED',backends:[]}]
  });
  if (!snapshot.ok) fail('FRAME9_KRATT_CONTRACT');
  return Object.freeze({snapshot:snapshot.snapshot,logicalCpus:cpus,
    totalMemoryMiB:total,availableMemoryMiB:available,
    procfsAccessible,sysfsAccessible,
    verification:'UNVERIFIED',authority:'NONE',executionStarted:false});
}

/** Host supplies observation source and IDs; no identity is inferred from probe JSON. */
function validateEventMetadata(metadata) {
  if (!exact(metadata,['eventId','correlationId','nodeId','agentId','sequence']) ||
      !['eventId','correlationId','nodeId','agentId'].every(k=>safeId(metadata[k])) ||
      !Number.isSafeInteger(metadata.sequence) || metadata.sequence<1) fail('FRAME9_EVENT_METADATA');
  return Object.freeze({...metadata});
}

function buildObservationEvent(observation, metadata) {
  const event=validateFabricEvent({
    schema_version:FABRIC_EVENT_SCHEMA,event_id:metadata.eventId,
    event_type:'frame9.host.observed',
    source:{node_id:metadata.nodeId,agent_id:metadata.agentId,component:'frame9-host-probe'},
    occurred_at:new Date(observation.snapshot.observedAt).toISOString(),
    correlation_id:metadata.correlationId,causation_id:null,sequence:metadata.sequence,
    payload:observation
  });
  if(!event.ok) fail('FRAME9_EVENT_INVALID');
  return event.value;
}

/** For decoded Linux facts only. This never verifies a host or authorizes execution. */
export function frame9LinuxReviewEvent(facts, metadata, clock) {
  const ids = validateEventMetadata(metadata);
  return buildObservationEvent(linuxObservation(facts, clock), ids);
}

/** Normalize an offline snapshot and construct its review-only event. */
export function frame9ObservationEvent(input, metadata, clock) {
  const ids=validateEventMetadata(metadata);
  return buildObservationEvent(normalizeFrame9Snapshot(input,clock),ids);
}

/** Read the real local probe and emit the same versioned event in one operation. */
export async function readFrame9HostEvent(options, metadata) {
  const ids=validateEventMetadata(metadata);
  const observation=await readFrame9HostSnapshot(options);
  return buildObservationEvent(observation,ids);
}

/** Explicit trusted-host opt-in. Fixed loopback path; no proxy, redirect or arbitrary URL. */
export async function readFrame9HostSnapshot({ token, port=8769, timeoutMs=3000,
  authorize=()=>false, now=Date.now, maxAgeMs=60000, secure=undefined }={}) {
  if (!Number.isSafeInteger(port)||port<1||port>65535||
      !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>10000||
      typeof token!=='string'||token.length<32||token.length>512||!/^[A-Za-z0-9._~-]+$/.test(token))
    fail('FRAME9_CONFIG');
  if (authorize(Object.freeze({operation:'frame9.snapshot.read',host:'127.0.0.1',port}))!==true)
    fail('FRAME9_DENIED');
  // Only legacy local callers omit secure. An attempted secure call never retries over HTTP.
  const strict=secure!==undefined;
  if(strict&&(!secure?.ca||!secure.key||!secure.cert||typeof secure.verify!=='function'||
      !/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(secure.fingerprint)||
      !/^spiffe:\/\/sandbox\.3xtrinity\.test\/tenant\/[A-Za-z0-9._-]+\/role\/frame-9$/.test(secure.workloadId)))
    fail('FRAME9_TLS_REQUIRED');
  const tls=strict?{minVersion:'TLSv1.3',ca:secure.ca,cert:secure.cert,key:secure.key,rejectUnauthorized:true,
    checkServerIdentity:(_,peer)=>peer.fingerprint256===secure.fingerprint&&peer.subjectaltname==='URI:'+secure.workloadId?
      undefined:Error('FRAME9_PEER_IDENTITY')}:{};
  const body=await new Promise((resolve,reject)=>{
    const req=(strict?https:http).request({...tls,hostname:'127.0.0.1',port,path:'/v1/snapshot',method:'GET',
      agent:false,headers:{Authorization:'Bearer '+token,Accept:'application/json'}},res=>{
      if(res.statusCode!==200 || !/^application\/json(?:\s*;|$)/i.test(res.headers['content-type']??'')){
        reject(new Error('FRAME9_HTTP_REJECTED'));res.destroy();return;
      }
      let size=0;const chunks=[];
      res.on('data',chunk=>{
        size+=chunk.length;
        if(size>MAX_BYTES){reject(new Error('FRAME9_RESPONSE_LIMIT'));res.destroy();}
        else chunks.push(chunk);
      });
      res.on('end',()=>resolve(Buffer.concat(chunks)));
      res.on('error',()=>reject(new Error('FRAME9_RESPONSE_ERROR')));
      res.on('aborted',()=>reject(new Error('FRAME9_RESPONSE_ABORTED')));
    });
    const timer=setTimeout(()=>{reject(new Error('FRAME9_TIMEOUT'));req.destroy();},timeoutMs);
    req.on('close',()=>clearTimeout(timer));
    req.on('error',()=>reject(new Error('FRAME9_TRANSPORT_ERROR')));
    req.end();
  });
  let input;
  try {input=strict?secure.verify(body):JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body));} catch {fail('FRAME9_JSON_INVALID');}
  return normalizeFrame9Snapshot(input,{now:now(),maxAgeMs});
}
