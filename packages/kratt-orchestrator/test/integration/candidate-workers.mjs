// Two fixed, test-only child programs. No arguments select executable code.
// The only importable test subject is the literal allowlisted synthetic file.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const recipe=String.raw`
from zipfile import ZipFile, ZipInfo, ZIP_STORED
import io, sys, json
from pathlib import Path
source=Path("source.mjs").read_bytes()
assert source == b"export const value = 42;\n"
assert json.loads(Path("package-lock.json").read_bytes()) == {"lockfileVersion":3}
output=io.BytesIO()
info=ZipInfo("source.mjs")
info.create_system=0
info.external_attr=0
with ZipFile(output,"w",ZIP_STORED) as z: z.writestr(info,source)
raw=bytearray(output.getvalue())
# zipfile supplies a Unix mode when external_attr is zero. The archive
# contract intentionally strips that platform-dependent field.
pos=raw.index(b"PK\x01\x02")
raw[pos+38:pos+42]=bytes(4)
sys.stdout.buffer.write(raw)
sys.stderr.write("built 1 stored module, no dependencies\n")
`;
const harness=String.raw`
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const inputs=[];
for await(const chunk of process.stdin) inputs.push(chunk);
const zip=Buffer.concat(inputs);
const known=Buffer.from("export const value = 42;\n");
const cases=[];
function passed(id) { cases.push({id,outcome:'PASS'});console.error(id,'PASS'); }
assert.equal(zip.readUInt32LE(0),0x04034b50);
assert.equal(zip.readUInt16LE(8),0);
assert.equal(zip.subarray(30,40).toString(),'source.mjs');
assert.equal(zip.readUInt32LE(22),known.length);
assert.ok(zip.subarray(40,40+known.length).equals(known));
passed('source-lock');
const module=await import('data:text/javascript;base64,'+known.toString('base64'));
assert.equal(module.value,42);
passed('export-value');
assert.deepEqual(Object.keys(module),['value']);
assert.equal(process.permission.has('child'),false);
passed('no-dispatch');
const artifactDigest='sha256:'+createHash('sha256').update(zip).digest('hex');
process.stdout.write(JSON.stringify({artifactDigest,cases}));
`;

export function syntheticWorkers(cwd,expected,observation) {
  const options={cwd,env:{PATH:process.env.PATH},timeout:10000,maxBuffer:65536};
  const build=spawnSync('python3',['-I','-B','-c',recipe],options);
  assert.equal(build.status,0,build.stderr?.toString());
  assert.deepEqual(build.stdout,expected);
  const args=['--permission','--input-type=module','-e',harness];
  const test=spawnSync(process.execPath,args,{...options,input:build.stdout});
  assert.equal(test.status,0,test.stderr?.toString());
  assert.notEqual(build.pid,test.pid);
  const revision=createHash('sha256').update(harness).digest('hex');
  console.log('G004_FIXED_FIXTURE_WORKERS',JSON.stringify({builder:build.pid,runner:test.pid,harness:revision}));
  return {...observation,buildLog:build.stderr,testLog:test.stderr,recipe:Buffer.from(recipe),
    testArtifact:build.stdout,result:test.stdout,suite:Buffer.from(harness),harness:Buffer.from(harness),
    testCommand:Buffer.from(JSON.stringify(args)),buildExit:build.status,testExit:test.status};
}
