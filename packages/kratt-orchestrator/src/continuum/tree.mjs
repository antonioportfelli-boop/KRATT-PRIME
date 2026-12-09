import { REPOSITORIES,SHA,MAX_FILES,pathOk,requireThat } from './contracts.mjs';

export async function loadPinnedTree(read,{repository,revision}={}){
  requireThat(Object.values(REPOSITORIES).includes(repository)&&SHA.test(revision??''),'TREE_PIN_INVALID');
  const prefix='/repos/'+repository;
  const commit=await read(prefix+'/git/commits/'+revision);
  requireThat(commit?.sha===revision&&SHA.test(commit.tree?.sha??''),'TREE_COMMIT_MISMATCH');
  const result=await read(prefix+'/git/trees/'+commit.tree.sha+'?recursive=1');
  requireThat(result?.sha===commit.tree.sha&&result.truncated===false&&Array.isArray(result.tree)&&
    result.tree.length<=MAX_FILES*2,'TREE_INCOMPLETE');
  const seen=new Set(), files=[];
  for(const entry of result.tree){
    requireThat(pathOk(entry.path)&&!seen.has(entry.path)&&SHA.test(entry.sha??''),'TREE_ENTRY_INVALID');
    seen.add(entry.path);
    if(entry.type==='tree'){requireThat(entry.mode==='040000','TREE_MODE');continue;}
    requireThat(entry.type==='blob'&&['100644','100755','120000'].includes(entry.mode),'TREE_UNSUPPORTED_ENTRY');
    files.push({path:entry.path,blob_sha:entry.sha,mode:entry.mode});
  }
  requireThat(files.length>0&&files.length<=MAX_FILES,'TREE_FILE_LIMIT');
  files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  return {repository,revision,tree_sha:result.sha,tree_entries:result.tree.length,files};
}
