// Run only in a trusted workspace with authenticated checkouts already present.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { validateHelloBody } from '../packages/kratt-core/src/sovereign-uip.mjs';
const [frame,goliath]=process.argv.slice(2);
if(!frame||!goliath||process.argv.length!==4)throw Error('Usage: node scripts/uip-cross-repo.mjs FRAME_CHECKOUT GOLIATH_CHECKOUT');
const pins={
 frame:{sha:'18eab40a83c72b8977ce896ce8d72a29226aeb50',path:'tools/nx-bridge/schema/src/formats.mjs',blob:'2832f7a963d39dbdbfbeecb5ad6dd8d97f7b7ba2'},
 goliath:{sha:'e7d281574a5b5e649bc58c2009a8b784b4cbcf59',path:'package.json',blob:'826e3eb0882078de8c5dfc35febcfba93a0af215',digest:'de5962d8a063a966665c868f105ea04fff1b9c6e620b359b7dfe9aeeb284e8de'}
};
const git=(dir,args)=>execFileSync('git',['-C',dir,...args],{encoding:'utf8',timeout:10000,maxBuffer:1024*1024});
function readPin(dir,p){
 assert.equal(git(dir,['rev-parse','HEAD']).trim(),p.sha);
 assert.equal(git(dir,['rev-parse',p.sha+':'+p.path]).trim(),p.blob);
 const data=git(dir,['show',p.sha+':'+p.path]);
 const bytes=Buffer.from(data,'utf8');
 assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),p.blob);
 if(p.digest)assert.equal(createHash('sha256').update(bytes).digest('hex'),p.digest);
 return data;
}
const source=readPin(frame,pins.frame), packageJson=JSON.parse(readPin(goliath,pins.goliath));
assert.equal(packageJson.name,'goliath-os');
assert.equal(packageJson.main,'server.js');
// Only import the exact previously reviewed pinned format source, not checkout working-tree code.
const {checkFormat}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const v=JSON.parse(readFileSync(new URL('../contracts/sovereign-uip/vector.json',import.meta.url),'utf8')).body;
const candidate={...v,source:'frame-9',sourceSha:pins.frame.sha,destination:'goliath-os',destinationSha:pins.goliath.sha};
assert.equal(validateHelloBody(candidate),true);
assert.equal(checkFormat('git-sha',candidate.sourceSha).valid,true);
assert.equal(checkFormat('git-sha',candidate.destinationSha).valid,true);
assert.equal(checkFormat('sha256-hex',candidate.challenge).valid,true);
assert.equal(checkFormat('git-sha','main').valid,false);
console.log('UIP_CROSS_REPO_SOURCE_CONTRACT_PASS FRAME.9 + GOLIATH candidate');
console.log('RUNTIME_BLOCKED: no independently provisioned identities, UIP endpoint or canonical GOLIATH approval');
