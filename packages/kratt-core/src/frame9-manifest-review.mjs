/** Offline FRAME.9 v1 capability review. Never an authenticated native host packet. */
import { frame9LinuxReviewEvent } from './frame9-host-bridge.mjs';
import { exact } from './sovereign-cia-trust.mjs';
import { parseHostBytes } from './w03-host.mjs';

const schema = 'frame9.host-capability-manifest/v1';
const fields = [
  'schema_version', 'host_id', 'platform', 'architecture', 'runtime_versions',
  'available_capabilities', 'resource_limits', 'security_capabilities', 'probe_version',
  'observed_at', 'verification_state', 'authority', 'execution_started',
];
const safetyFlags = [
  'root_required', 'privileged_probe_used', 'subprocess_used', 'network_used',
  'listener_started', 'filesystem_mutation', 'secret_material_collected',
];
const reserved = new Set(['serial', 'mac', 'ip', 'hostname', 'imei', 'android-id']);
const deny = code => { throw new Error('FRAME9_MANIFEST_' + code); };

function decode(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > 65536) deny('WIRE');
  // Python print adds one LF. Never trim other bytes or parse then re-serialize here.
  try {
    return parseHostBytes(bytes.at(-1) === 10 ? bytes.subarray(0, -1) : bytes);
  } catch {
    // Syntax errors can include the original input. Never pass those to a caller.
    deny('WIRE');
  }
}

function checkEnvelope(m, expectedHostId) {
  if (!exact(m, fields) || m.schema_version !== schema || m.probe_version !== '0.2.0' ||
      m.platform !== 'linux') deny('SCHEMA');
  if (typeof expectedHostId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(expectedHostId) ||
      reserved.has(expectedHostId.split(':', 1)[0].toLowerCase()) ||
      m.host_id !== expectedHostId) deny('HOST');
  const safety = m.security_capabilities;
  if (m.verification_state !== 'UNVERIFIED' || m.authority !== 'NONE' || m.execution_started !== false ||
      !exact(safety, [...safetyFlags, 'host_identifier_source']) ||
      safety.host_identifier_source !== 'SUPERVISOR_ASSIGNED' ||
      safetyFlags.some(key => safety[key] !== false)) deny('SAFETY');
  const runtime = m.runtime_versions;
  if (!exact(runtime, ['python', 'node', 'node_state']) || runtime.node !== null ||
      runtime.node_state !== 'NOT_PROBED_NO_SUBPROCESS' || typeof runtime.python !== 'string' ||
      !/^\d{1,3}\.\d{1,3}\.\d{1,3}(?:(?:a|b|rc)\d{1,3})?$/.test(runtime.python)) deny('RUNTIME');
  if (typeof m.observed_at !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(m.observed_at)) deny('TIME');
  const observedAt = Date.parse(m.observed_at);
  if (!Number.isSafeInteger(observedAt) || new Date(observedAt).toISOString() !== m.observed_at) deny('TIME');
  return observedAt;
}

function readLimits(limits, capabilities) {
  if (!exact(limits, ['logical_cpus', 'memory', 'disk', 'process_file_descriptors']) ||
      !exact(limits.memory, ['total_mib', 'available_mib']) ||
      !exact(limits.disk, ['available_bytes', 'state']) || limits.disk.available_bytes !== null ||
      limits.disk.state !== 'NOT_PROBED') deny('LIMITS');
  const fd = limits.process_file_descriptors;
  if (!exact(fd, ['soft', 'hard', 'state']) || fd.soft !== null || fd.hard !== null ||
      fd.state !== 'NOT_PROBED') deny('LIMITS');
  if (!Array.isArray(capabilities) || capabilities.length > 4) deny('CAPABILITIES');
  const procfsAccessible = capabilities.includes('host.memory.aggregate.read');
  const sysfsAccessible = capabilities.includes('host.sysfs.presence.read');
  const { total_mib: totalMemoryMiB, available_mib: availableMemoryMiB } = limits.memory;
  if (!procfsAccessible && (totalMemoryMiB !== null || availableMemoryMiB !== null)) deny('CAPABILITIES');
  const expected = ['host.platform.read'];
  if (limits.logical_cpus !== null) expected.push('host.cpu.logical-count.read');
  if (procfsAccessible) expected.push('host.memory.aggregate.read');
  if (sysfsAccessible) expected.push('host.sysfs.presence.read');
  expected.sort();
  if (capabilities.length !== expected.length ||
      expected.some((cap, i) => capabilities[i] !== cap)) deny('CAPABILITIES');
  return { logicalCpus: limits.logical_cpus, totalMemoryMiB, availableMemoryMiB,
    procfsAccessible, sysfsAccessible };
}

/**
 * The supervisor supplies expectedHostId, event metadata and clock independently.
 * Only the minimized event can cross the review boundary. Never derive nodeId
 * or agentId from the manifest, and never fall back to a legacy parser on error.
 */
export function reviewFrame9Manifest(bytes, metadata, { expectedHostId, now, maxAgeMs } = {}) {
  const m = decode(bytes);
  const observedAt = checkEnvelope(m, expectedHostId);
  const event = frame9LinuxReviewEvent({
    observedAt,
    architecture: m.architecture === 'amd64' ? 'x86_64' : m.architecture,
    ...readLimits(m.resource_limits, m.available_capabilities),
  }, metadata, { now, maxAgeMs });
  return Object.freeze({ event, verification: 'UNVERIFIED', admission: 'DENY',
    authority: 'NONE', dispatchAllowed: false, executionStarted: false });
}
