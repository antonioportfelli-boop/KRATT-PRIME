import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { resolve, join, relative, sep } from 'node:path';
import { devNull } from 'node:os';
import { exact, isSha, digest } from '../../../kratt-core/src/sovereign-cia-trust.mjs';

const fail=()=>Object.freeze({status:'BLOCKED',admission:'DENY',runtimeVerified:false});
const requireValue=v=>{if(!v)throw Error('CRF_CHECKOUT');};
const safePath=p=>typeof p==='string'&&p.length<=256&&/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(p)&&!p.split('/').some(s=>['.','..','.git'].includes(s.toLowerCase()));
const repoPattern=/^(github\.com|gitlab\.com)\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/;

/** A read-only local snapshot check, NOT remote authentication or running-code
 * attestation. Trusted host supplies the checkout and previously approved pin;
 * use only isolated immutable checkouts, not attacker-writable directories.
 * No source execution, network fetch, Git hooks or automatic approval.
 */
export function inspectCrfCheckout(checkout,pin){
 try{
  requireValue(exact(pin,['repository','sha','modulePath'])&&typeof pin.repository==='string'&&
    pin.repository.length<=256&&repoPattern.test(pin.repository)&&!pin.repository.split('/').some(x=>x==='.'||x==='..')&&
    isSha(pin.sha)&&(pin.modulePath==='.'||safePath(pin.modulePath)));
  const root=realpathSync(checkout);
  const gitDir=join(root,'.git');
  requireValue(root===resolve(checkout)&&lstatSync(gitDir).isDirectory());
  // Reject git metadata that can redirect object lookup or import external
  // configuration; all object bytes must be self-contained in this checkout.
  for(const metadata of ['commondir','objects/info/alternates','objects/info/http-alternates','shallow'])
    requireValue(!existsSync(join(gitDir,metadata)));
  const localConfig=readFileSync(join(gitDir,'config'),'utf8');
  requireValue(!/^\s*\[\s*include(?:If)?\b/im.test(localConfig));
  requireValue(!/^\s*(?:fsmonitor|hookspath|sshcommand|pager|attributesfile|excludesfile)\s*=/im.test(localConfig));
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('GIT_')));
  Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:devNull,GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1'});
  const git=(...args)=>execFileSync('git',['-C',root,...args],{env,encoding:'utf8',timeout:5000,maxBuffer:2*1024*1024,stdio:['ignore','pipe','pipe']});
  requireValue(realpathSync(git('rev-parse','--show-toplevel').trim())===root&&git('rev-parse','HEAD').trim()===pin.sha);
  const origin=git('config','--local','--get-all','remote.origin.url').trim();
  requireValue([ 'https://'+pin.repository,'https://'+pin.repository+'.git' ].includes(origin));
  const tree=git('ls-tree','-r','-z','--full-tree',pin.sha).split('\0').filter(Boolean);
  requireValue(tree.length>0&&tree.length<=10000);
  const expected=new Map();
  for(const line of tree){
   const tab=line.indexOf('\t'), meta=line.slice(0,tab).split(' '), path=line.slice(tab+1);
   requireValue(tab>0&&meta.length===3&&['100644','100755'].includes(meta[0])&&meta[1]==='blob'&&isSha(meta[2])&&safePath(path)&&!expected.has(path));
   expected.set(path,{mode:meta[0],sha:meta[2]});
  }
  let bytes=0,entries=0;
  const seen=new Set();
  function walk(dir){
   for(const name of readdirSync(dir)){
    const full=join(dir,name), path=relative(root,full).split(sep).join('/');
    if(path==='.git')continue;
    requireValue(++entries<=20000&&safePath(path));
    const s=lstatSync(full);
    if(s.isDirectory()){requireValue([...expected.keys()].some(k=>k.startsWith(path+'/')));walk(full);continue;}
    const e=expected.get(path);
    requireValue(s.isFile()&&s.nlink===1&&e&&!seen.has(path)&&s.size<=16*1024*1024&&(bytes+=s.size)<=64*1024*1024);
    const content=readFileSync(full);
    requireValue(content.length===s.size&&createHash('sha1').update('blob '+content.length+'\0').update(content).digest('hex')===e.sha);
    requireValue(process.platform==='win32'?e.mode==='100644':Boolean(s.mode&0o111)===(e.mode==='100755'));
    seen.add(path);
   }
  }
  walk(root);
  requireValue(seen.size===expected.size&&(pin.modulePath==='.'||[...seen].some(p=>p.startsWith(pin.modulePath+'/'))));
  requireValue(git('rev-parse','HEAD').trim()===pin.sha);
  return Object.freeze({status:'LOCAL_CHECKOUT_MATCH',sourceSha:pin.sha,repository:pin.repository,
   modulePath:pin.modulePath,fileCount:seen.size,snapshotDigest:digest('crf-checkout',{...pin,tree:git('rev-parse',pin.sha+'^{tree}').trim()}),
   remoteAuthenticated:false,runtimeVerified:false,admission:'DENY'});
 }catch{return fail();}
}
