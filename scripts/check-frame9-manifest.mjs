// Explicit, local compatibility smoke. The only executed external code is a
// previously reviewed Python blob. No network, journal or workload credentials.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { reviewFrame9Manifest } from '../packages/kratt-core/src/frame9-manifest-review.mjs';
import { validateFabricEvent } from '../packages/kratt-core/src/fabric-event.mjs';

const pins = new Map([
  ['c35af07dc2350b3f6112cbfa26929bcfd3d8b11b', {
    tree: '91b9b211c659f892e56c6193d278d9a890bea9f6',
    sha256: '754f318b6f735b1be0da3ff083f63d4c4e2c595aa08816deeb267b65ab404ca6',
  }],
  ['69bc8d44dc236ebc5bf361a0f0d8f96866f6a543', {
    tree: '9beb2375075f1d8e6230461ec637fb4c9ae7f58b',
    sha256: 'c6101d1fd43d7bed80fce0e14b1596616310e8bfda886de3a21c65e596805ff7',
  }],
  ['6bc426b507a0787f50fb2b91640f62a7a37a2409', {
    tree: '9beb2375075f1d8e6230461ec637fb4c9ae7f58b',
    sha256: 'c6101d1fd43d7bed80fce0e14b1596616310e8bfda886de3a21c65e596805ff7',
  }],
]);

assert.equal(process.platform, 'linux');
assert.equal(process.argv.length, 3, 'Usage: node scripts/check-frame9-manifest.mjs <frame-checkout>');
const cwd = resolve(process.argv[2]);
assert.equal(realpathSync(cwd), cwd);
const env = { PATH: process.env.PATH, GIT_NO_REPLACE_OBJECTS: '1', GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
const git = (...args) => execFileSync('git', args,
  { cwd, env, timeout: 5000, maxBuffer: 65536, stdio: ['ignore', 'pipe', 'ignore'] });
assert.equal(git('rev-parse', '--show-toplevel').toString().trim(), cwd);
const commit = git('rev-parse', 'HEAD').toString().trim();
const pin = pins.get(commit);
assert.ok(pin, 'Unreviewed FRAME.9 commit');
assert.equal(git('rev-parse', 'HEAD^{tree}').toString().trim(), pin.tree);
// Read the pinned object, never a working-tree path. Run exactly the bytes hashed below.
const source = git('cat-file', 'blob', commit + ':tools/host-probe/frame9_secure_probe.py');
assert.equal(createHash('sha256').update(source).digest('hex'), pin.sha256);
const expectedHostId = 'test-only-slot';
const metadata = { eventId: 'review-1', nodeId: 'test-node', agentId: 'test-agent',
  correlationId: 'test-request', sequence: 1 };
const bytes = execFileSync('python3', ['-I', '-B', '-S', '-', '--host-id', expectedHostId],
  { env: { PATH: process.env.PATH }, input: source, timeout: 5000, maxBuffer: 65536 });
const review = reviewFrame9Manifest(bytes, metadata, { expectedHostId });
const { event } = review;
assert.ok(validateFabricEvent(event).ok);
assert.equal(event.event_type, 'frame9.host.observed');
assert.equal(event.payload.verification, 'UNVERIFIED');
assert.equal(event.payload.authority, 'NONE');
assert.equal(event.payload.executionStarted, false);
assert.equal(review.admission, 'DENY');
assert.equal(review.dispatchAllowed, false);
assert.ok(!JSON.stringify(event).includes(expectedHostId));
assert.throws(() => reviewFrame9Manifest(bytes, metadata, { expectedHostId: 'wrong-slot' }), /MANIFEST_HOST/);
console.log(JSON.stringify({ frameCommit: commit, frameTree: pin.tree, probeSha256: pin.sha256,
  event: event.event_type, verification: review.verification, admission: review.admission,
  dispatchAllowed: review.dispatchAllowed, executionStarted: event.payload.executionStarted }));
