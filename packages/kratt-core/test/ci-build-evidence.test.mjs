import assert from 'node:assert/strict';
import test from 'node:test';
import { readPassingTapSummary } from '../../../scripts/ci-build-evidence.mjs';

const tap = 'TAP version 13\n1..3\n# tests 3\n# suites 0\n# pass 3\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 10\n';
test('build evidence records the full regression counts', () => {
  assert.deepEqual(readPassingTapSummary(tap), { tests: 3, pass: 3, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
});
test('build evidence rejects incomplete or non-passing test summaries', () => {
  for (const bad of ['', tap.replace('# tests 3', '# tests 0'), tap.replace('# pass 3', '# pass 2'),
    tap.replace('# fail 0', '# fail 1'), tap.replace('# skipped 0', '# skipped 1'),
    tap.replace('# todo 0', '# todo 1'), tap.replace('# cancelled 0', '# cancelled 1')]) {
    assert.throws(() => readPassingTapSummary(bad));
  }
});
