import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// This is a CI-produced statement, not an attestation or runtime authority.
export function readPassingTapSummary(tap) {
  const lines = tap.trimEnd().split(/\r?\n/);
  const summary = Object.fromEntries(
    [...lines.slice(-8).join('\n').matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (0|[1-9]\d*)$/gm)]
      .map(([, label, count]) => [label, Number(count)]),
  );
  if (Object.keys(summary).length !== 6 ||
      !Object.values(summary).every(Number.isSafeInteger) ||
      summary.tests < 1 || summary.tests !== summary.pass ||
      summary.fail || summary.cancelled || summary.skipped || summary.todo) {
    throw new Error('Expected a complete, passing TAP summary without skipped tests');
  }
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [tapPath, archivePath, manifestPath] = process.argv.slice(2);
  if (!tapPath || !archivePath || !manifestPath) throw new Error('Expected TAP, archive and manifest paths');
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const sha = git('rev-parse', 'HEAD');
  const env = (key, pattern) => {
    const value = process.env[key] ?? '';
    if (!pattern.test(value)) throw new Error(`Missing or invalid ${key}`);
    return value;
  };
  if (sha !== env('EXPECTED_HEAD', /^[a-f0-9]{40}$/)) throw new Error('Checkout does not match the expected head');
  const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
  const manifest = {
    schema: 'kratt-ci-build-evidence/v1',
    classification: 'WORKFLOW_OBSERVATION',
    authority: 'NONE',
    repository: env('GITHUB_REPOSITORY', /^[\w.-]+\/[\w.-]+$/),
    repositoryId: env('GITHUB_REPOSITORY_ID', /^[1-9]\d*$/),
    commit: sha,
    tree: git('rev-parse', 'HEAD^{tree}'),
    lockfileSha256: hash('package-lock.json'),
    workflowRef: env('GITHUB_WORKFLOW_REF', /^[^\r\n]{1,512}$/),
    workflowSha: env('GITHUB_WORKFLOW_SHA', /^[a-f0-9]{40}$/),
    runId: env('GITHUB_RUN_ID', /^[1-9]\d*$/),
    runAttempt: env('GITHUB_RUN_ATTEMPT', /^[1-9]\d*$/),
    jobKey: env('GITHUB_JOB', /^[\w-]{1,128}$/),
    node: process.version,
    buildCommand: 'npm run build',
    regression: { command: 'npm test', ...readPassingTapSummary(readFileSync(tapPath, 'utf8')) },
    artifact: { file: 'kratt-dist.tar.gz', sha256: hash(archivePath) },
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
}
