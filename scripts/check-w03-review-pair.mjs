// No provider connection. Only bounded regular files from a local reviewer.
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { checkReviewPair, MAX_REVIEW_BYTES } from '../packages/kratt-core/src/w03-review-evidence.mjs';

function read(file) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || !stat.size || stat.size > MAX_REVIEW_BYTES) throw Error('W03_REVIEW_FILE');
    const bytes = Buffer.alloc(stat.size);
    if (readSync(fd, bytes) !== stat.size || fstatSync(fd).size !== stat.size) throw Error('W03_REVIEW_FILE');
    return bytes;
  } finally { closeSync(fd); }
}

try {
  const [expectedSha256, expected, provider, source, cli, ...exclusions] = process.argv.slice(2);
  if (!cli || exclusions.some(id => !/^[1-9]\d*$/.test(id))) throw Error('W03_REVIEW_USAGE');
  const result = checkReviewPair({
    expected: read(expected), provider: read(provider), source: read(source), cli: read(cli),
  }, { expectedSha256, now: Date.now(), excludedJobIds: exclusions.map(Number) });
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(/^W03_REVIEW_[A-Z_]+$/.test(error.message) ? error.message : 'W03_REVIEW_BLOCKED');
  process.exitCode = 1;
}
