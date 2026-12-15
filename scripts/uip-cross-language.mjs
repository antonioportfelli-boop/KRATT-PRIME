import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { helloBytes } from '../packages/kratt-core/src/sovereign-uip.mjs';
const root=resolve('contracts/sovereign-uip');
const vector=JSON.parse(readFileSync(join(root,'vector.json'),'utf8'));
const fields=['capabilities','challenge','destination','destinationSha','expiresAt','issuedAt','keyId','source','sourceSha','tenant','versions'];
const args=fields.map(k=>String(vector.body[k]));
const dir=mkdtempSync(join(tmpdir(),'uip-langs-'));
function run(cmd,a,success=true){
 const p=spawnSync(cmd,a,{encoding:'utf8',timeout:120000,maxBuffer:1024*1024});
 if(p.error)throw p.error;
 if(success){assert.equal(p.status,0,cmd+': '+p.stderr);return p.stdout;}
 assert.equal(p.status,2,cmd+': invalid vector not rejected: '+p.stderr);
 assert.equal(p.stdout,'');
}
try{
 run(process.execPath,['node_modules/typescript/bin/tsc',join(root,'typescript/hello.ts'),'--target','es2022','--module','commonjs','--strict','--skipLibCheck','--outDir',dir]);
 run('rustc',['--edition=2021','-D','warnings',join(root,'rust/hello.rs'),'-o',join(dir,'uip-rust')]);
 run('g++',['-std=c++17','-Wall','-Wextra','-Werror',join(root,'cpp/hello.cpp'),'-o',join(dir,'uip-cpp')]);
 const ts=createRequire(import.meta.url)(join(dir,'hello.js'));
 const codecs=[
  ['typescript',a=>ts.encode(a),a=>assert.throws(()=>ts.encode(a))],
  ['python',a=>run('python3',[join(root,'python/hello.py'),...a]),a=>run('python3',[join(root,'python/hello.py'),...a],false)],
  ['rust',a=>run(join(dir,'uip-rust'),a),a=>run(join(dir,'uip-rust'),a,false)],
  ['cpp',a=>run(join(dir,'uip-cpp'),a),a=>run(join(dir,'uip-cpp'),a,false)]
 ];
 const expected=helloBytes(vector.body);
 assert.equal(expected.toString(),vector.canonical);
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const signature=sign(null,expected,privateKey);
 const cases=[[0,'health.read,diagnostics.read'],[0,'health.read,health.read'],[0,'health.read\n'],[1,'x'],[2,'unknown'],[2,'frame-9'],[3,'A'.repeat(40)],[4,args[5]],[5,'0'+args[5]],[6,'bad"key'],[9,'töö'],[10,'2,1']];
 for(const [name,encode,reject] of codecs){
  const bytes=Buffer.from(encode(args),'utf8');
  assert.deepEqual(bytes,expected,name);
  assert.equal(verify(null,bytes,publicKey,signature),true,name);
  for(const [i,v] of cases){const bad=[...args];bad[i]=v;reject(bad);}
  reject(args.slice(1));
  console.log('UIP_CODEC_PASS '+name+' canonical bytes + Ed25519 verification + 13 negative vectors');
 }
 console.log('UIP_CROSS_LANGUAGE_PASS 4/4');
}finally{rmSync(dir,{recursive:true,force:true});}
