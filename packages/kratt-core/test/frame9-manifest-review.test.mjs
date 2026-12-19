import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalizeEvidencePayload } from '../src/evidence-integrity.mjs';
import { validateFabricEvent } from '../src/fabric-event.mjs';
import { frame9ObservationEvent } from '../src/frame9-host-bridge.mjs';
import { reviewFrame9Manifest } from '../src/frame9-manifest-review.mjs';
import { proposeComputeRoute } from '../src/hardware-capabilities.mjs';

const metadata = { eventId: 'obs-1', nodeId: 'review-node', agentId: 'review-agent',
  correlationId: 'request-1', sequence: 1 };
const timestamp = '2026-12-19T12:00:00.000Z';
const now = Date.parse(timestamp);
const expectedHostId = 'supervisor-slot-07';
const wire = m => Buffer.from(canonicalizeEvidencePayload(m) + '\n');
const review = (m, overrides) => reviewFrame9Manifest(wire(m), metadata, { expectedHostId, now, ...overrides });

// Synthetic contract vector. The opt-in checkout test also exercises the Python producer.
function fixture() {
  return {
    schema_version: 'frame9.host-capability-manifest/v1', probe_version: '0.2.0',
    host_id: expectedHostId, platform: 'linux', architecture: 'x86_64', observed_at: timestamp,
    runtime_versions: { python: '3.11.9', node: null, node_state: 'NOT_PROBED_NO_SUBPROCESS' },
    available_capabilities: ['host.cpu.logical-count.read', 'host.memory.aggregate.read',
      'host.platform.read', 'host.sysfs.presence.read'],
    resource_limits: {
      logical_cpus: 8, memory: { total_mib: 8000, available_mib: 4000 },
      disk: { available_bytes: null, state: 'NOT_PROBED' },
      process_file_descriptors: { soft: null, hard: null, state: 'NOT_PROBED' },
    },
    security_capabilities: {
      root_required: false, privileged_probe_used: false, subprocess_used: false,
      network_used: false, listener_started: false, filesystem_mutation: false,
      secret_material_collected: false, host_identifier_source: 'SUPERVISOR_ASSIGNED',
    },
    verification_state: 'UNVERIFIED', authority: 'NONE', execution_started: false,
  };
}

function rejectChanges(cases) {
  for (const [path, value] of cases) {
    const m = fixture();
    const parts = path.split('.');
    const key = parts.pop();
    const parent = parts.reduce((obj, field) => obj[field], m);
    if (value === undefined) delete parent[key];
    else parent[key] = value;
    assert.throws(() => review(m), /FRAME9_/, path);
  }
}

test('manifest projects only minimized Linux facts, with no executable route or authority', () => {
  const { event, ...decision } = review(fixture());
  assert.deepEqual(decision, { verification: 'UNVERIFIED', authority: 'NONE', dispatchAllowed: false,
    executionStarted: false, admission: 'DENY' });
  assert.ok(validateFabricEvent(event).ok);
  assert.deepEqual(event.source, { component: 'frame9-host-probe', node_id: 'review-node', agent_id: 'review-agent' });
  assert.equal(event.event_type, 'frame9.host.observed');
  assert.equal(event.correlation_id, metadata.correlationId);
  assert.equal(event.occurred_at, timestamp);
  assert.deepEqual(event.payload, {
    snapshot: { schemaVersion: '0.2.0', platform: 'linux', architecture: 'x86_64', observedAt: now,
      devices: [{ id: 'local-cpu', kind: 'CPU', state: 'DETECTED', backends: [] }] },
    logicalCpus: 8, totalMemoryMiB: 8000, availableMemoryMiB: 4000,
    procfsAccessible: true, sysfsAccessible: true,
    verification: 'UNVERIFIED', authority: 'NONE', executionStarted: false,
  });
  assert.ok(Object.isFrozen(event.payload.snapshot.devices[0]));
  assert.doesNotMatch(JSON.stringify(event), /supervisor-slot|host_id|python|3\.11\.9|runtime_versions/);
  const route = proposeComputeRoute({ snapshot: event.payload.snapshot, stage: 'DECODE',
    allowedBackends: ['CPU'], requireLocal: true });
  assert.equal(route.proposal.state, 'BLOCKED');
});

test('missing observations stay missing and amd64 maps to the W03 architecture', () => {
  const m = fixture();
  m.architecture = 'amd64';
  m.resource_limits.logical_cpus = null;
  m.resource_limits.memory = { total_mib: null, available_mib: null };
  m.available_capabilities = ['host.platform.read'];
  const { payload } = review(m).event;
  assert.equal(payload.snapshot.architecture, 'x86_64');
  assert.deepEqual(payload.snapshot.devices, []);
  assert.equal(payload.logicalCpus, null);
  assert.equal(payload.totalMemoryMiB, null);
  assert.equal(payload.availableMemoryMiB, null);
  assert.equal(payload.procfsAccessible, false);
  assert.equal(payload.sysfsAccessible, false);
  m.available_capabilities.unshift('host.memory.aggregate.read');
  assert.equal(review(m).event.payload.procfsAccessible, true);
});

test('host expectation and source metadata must come from the supervisor', () => {
  assert.throws(() => reviewFrame9Manifest(wire(fixture()), metadata), /HOST/);
  assert.throws(() => review(fixture(), { expectedHostId: 'other' }), /HOST/);
  for (const host_id of ['HOSTNAME:x', 'serial:123', 'mac:AA', 'ip:x', 'imei:1', 'android-id:x', 'a'.repeat(65)]) {
    assert.throws(() => review({ ...fixture(), host_id }, { expectedHostId: host_id }), /HOST/);
  }
  for (const change of [{ sequence: 0 }, { nodeId: '' }, { authority: 'ALLOW' }, { agentId: 'bad id' }]) {
    assert.throws(() => reviewFrame9Manifest(wire(fixture()), { ...metadata, ...change },
      { expectedHostId, now }), /METADATA/);
  }
});

test('reject alternate schema, authority, private extensions and contradictory probe flags', () => {
  rejectChanges([
    ['schema_version', 1], ['probe_version', '0.1.0'], ['platform', 'android'], ['architecture', 'device-x'],
    ['verification_state', 'VERIFIED'], ['authority', 'ALLOW'], ['execution_started', 0],
    ['security_capabilities.host_identifier_source', 'DEVICE'], ['security_capabilities.serial_number', 'x'],
    ['runtime_versions.host', 'x'], ['runtime_versions.node', '22'], ['runtime_versions.python', 'label'],
    ['runtime_versions.node_state', 'PROBED'], ['runtime_versions', null], ['dispatchAllowed', true],
    ['resource_limits.disk.state', 'READ'], ['resource_limits.disk.available_bytes', 0],
    ['resource_limits.process_file_descriptors.hard', 1], ['resource_limits.memory.model', 'x'],
    ['resource_limits.logical_cpus', undefined], ['resource_limits.memory', null],
    ['resource_limits.process_file_descriptors', null], ['resource_limits.extra', 1],
  ]);
  for (const [key, value] of Object.entries(fixture().security_capabilities)) {
    if (value === false) rejectChanges([[key, true], [key, 0], [key, undefined]]
      .map(([field, v]) => ['security_capabilities.' + field, v]));
  }
  assert.throws(() => frame9ObservationEvent(fixture(), metadata, { now }), /SCHEMA/);
});

test('reject repeated, missing, unsorted, unknown or inconsistent capabilities', () => {
  const caps = fixture().available_capabilities;
  for (const bad of [null, [], [...caps].reverse(), caps.slice(1), caps.slice(0, 1).concat(caps.slice(2)),
    [...caps, caps[0]], [...caps.slice(0, 3), 'unknown'], [caps[0], caps[1], caps[2], caps[2]]]) {
    assert.throws(() => review({ ...fixture(), available_capabilities: bad }), /CAPABILITIES/);
  }
  rejectChanges([['resource_limits.logical_cpus', null]]);
});

test('reject unsafe measurements, including values too large for downstream byte conversion', () => {
  rejectChanges([
    ...[0, -1, 65537, '8', true, 1.5].map(v => ['resource_limits.logical_cpus', v]),
    ['resource_limits.memory.total_mib', Math.floor(Number.MAX_SAFE_INTEGER / 1048576) + 1],
    ['resource_limits.memory.total_mib', 100], ['resource_limits.memory.available_mib', -1],
    ['resource_limits.memory.available_mib', false],
  ]);
});

test('check real calendar dates, observation age, future timestamps and clock policy', () => {
  assert.equal(review(fixture(), { now: now + 60000 }).event.payload.snapshot.observedAt, now);
  for (const change of [{ now: now + 60001 }, { now: now - 1 }, { now: 0 }, { maxAgeMs: 300001 },
    { maxAgeMs: 0 }, { now: now + 2, maxAgeMs: 1 }]) assert.throws(() => review(fixture(), change));
  for (const t of ['2026-02-29T12:00:00.000Z', '2026-12-19T12:00:00Z', '2026-12-19T12:00:00.000+00:00']) {
    assert.throws(() => review({ ...fixture(), observed_at: t }, { now: Date.parse(t) }), /TIME/);
  }
});

test('canonical wire accepts one optional LF and rejects ambiguous or oversized bytes without echo', () => {
  const bytes = wire(fixture());
  const raw = bytes.subarray(0, -1);
  const run = input => reviewFrame9Manifest(input, metadata, { expectedHostId, now });
  assert.deepEqual(run(bytes), run(raw));
  const duplicate = raw.toString().replace('"logical_cpus":8', '"logical_cpus":7,"logical_cpus":8');
  for (const input of [raw.toString(), Buffer.from(duplicate), Buffer.from('{"sensitive":"do-not-echo"'),
    Buffer.from(' ' + raw), Buffer.from(raw + '\n\n'), Buffer.from([255]), Buffer.alloc(65537),
    Buffer.concat([Buffer.from([239,187,191]), raw]), Buffer.from(raw + '\r\n')]) {
    assert.throws(() => run(input), { message: 'FRAME9_MANIFEST_WIRE' });
  }
});
