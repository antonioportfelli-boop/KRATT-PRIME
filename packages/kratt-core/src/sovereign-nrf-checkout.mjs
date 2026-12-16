import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

// Local pre-build gate only. Provider identity and signed release authority
// must be established separately by the existing CRF source acquisition gate.
const SHA = /^[a-f0-9]{40}$/;
const REMOTE = /^https:\/\/(github\.com|gitlab\.com)\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.git$/;
const MAX_FILES = 10000;
const MAX_BYTES = 128 * 1024 * 1024;
const deny = reason => Object.freeze({status:'BLOCKED',reason,checkoutVerified:false,admission:'DENY',runtimeVerified:false});
const env = Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('GIT_')));
Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'});
const git = (root,args) => execFileSync('git',['--no-replace-objects','-C',root,...args],{env,timeout:10000,maxBuffer:4*1024*1024,stdio:['ignore','pipe','pipe']});
const decode = bytes => new TextDecoder('utf-8',{fatal:true}).decode(bytes);
const blob = bytes => createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');

export function verifyNativeCheckout({directory,expectedCommit,expectedOrigin}={}) {
  try {
    if(typeof directory!=='string'||!SHA.test(expectedCommit??'')||typeof expectedOrigin!=='string'||!REMOTE.test(expectedOrigin))return deny('NRF_INPUT');
    const root=realpathSync(directory);
    if(realpathSync(decode(git(root,['rev-parse','--show-toplevel'])).trim())!==root)return deny('NRF_ROOT');
    if(decode(git(root,['config','--local','--get-all','remote.origin.url'])).trim()!==expectedOrigin)return deny('NRF_ORIGIN');
    if(decode(git(root,['rev-parse','--verify','HEAD^{commit}'])).trim()!==expectedCommit)return deny('NRF_COMMIT');
    const tree=decode(git(root,['ls-tree','-r','-z','--full-tree',expectedCommit])).split('\0').filter(Boolean);
    if(!tree.length||tree.length>MAX_FILES)return deny('NRF_TREE_LIMIT');
    const tracked=new Map();
    for(const entry of tree){
      const m=/^(100644|100755) blob ([a-f0-9]{40})\t([^\0]+)$/.exec(entry);
      if(!m)return deny('NRF_UNSUPPORTED_TREE_ENTRY');
      const path=m[3];
      if(path.includes('\\')||path.split('/').some(p=>!p||p==='.'||p==='..'||p.toLowerCase()==='.git')||tracked.has(path))return deny('NRF_PATH');
      tracked.set(path,{mode:m[1],sha:m[2]});
    }
    let bytes=0, count=0, entries=0;
    const pending=[{dir:root,prefix:''}];
    while(pending.length){
      const {dir,prefix}=pending.pop();
      for(const name of readdirSync(dir)){
        if(!prefix&&name==='.git')continue;
        if(++entries>MAX_FILES*2)return deny('NRF_TREE_LIMIT');
        const path=prefix+name, full=join(dir,name), stat=lstatSync(full);
        if(stat.isSymbolicLink())return deny('NRF_SYMLINK');
        if(stat.isDirectory()){pending.push({dir:full,prefix:path+'/'});continue;}
        const expected=tracked.get(path);
        if(!stat.isFile()||!expected)return deny('NRF_EXTRA_FILE');
        if(stat.size>MAX_BYTES-bytes)return deny('NRF_BYTE_LIMIT');
        const data=readFileSync(full);
        bytes+=data.length;
        if(bytes>MAX_BYTES||blob(data)!==expected.sha||((stat.mode&0o100)!==0)!==(expected.mode==='100755'))return deny('NRF_BLOB_MISMATCH');
        count++;
      }
    }
    if(count!==tracked.size)return deny('NRF_MISSING_FILE');
    if(decode(git(root,['rev-parse','--verify','HEAD^{commit}'])).trim()!==expectedCommit)return deny('NRF_COMMIT_CHANGED');
    return Object.freeze({status:'NRF_CHECKOUT_VERIFIED',checkoutVerified:true,commitSHA:expectedCommit,trackedFileCount:count,trackedBytes:bytes,providerAuthenticated:false,buildVerified:false,runtimeVerified:false,admission:'DENY'});
  }catch{return deny('NRF_CHECKOUT_UNAVAILABLE');}
}
