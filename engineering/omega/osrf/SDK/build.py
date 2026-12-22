"""Reproducible file closure for the fixed read-only pair, from clean Git objects."""
import hashlib, json, re, subprocess, sys
from pathlib import Path

ROOTS={"frame-9":["tools/host-probe/frame9_runtime.py","tools/host-probe/frame9_secure_probe.py","LICENSE"],
       "kratt-prime":["packages/kratt-core/src/osrf-client.mjs","packages/kratt-orchestrator/src/omega/osrf-plan.mjs","LICENSE"]}
def digest(b):return hashlib.sha256(b).hexdigest()

def build(repo,component,output):
    def git(*args):return subprocess.check_output(['git','-C',repo,*args])
    if git('status','--porcelain=v1','--untracked-files=all'):raise ValueError('DIRTY_TREE')
    files={}
    def add(name):
        if name in files:return
        if '..' in Path(name).parts or Path(name).is_absolute():raise ValueError("PATH")
        data=git('show','HEAD:'+name)
        if data!=(repo/name).read_bytes() or (repo/name).is_symlink():raise ValueError("WORKTREE")
        files[name]=data
        if name.endswith('.mjs'):
            for imp in re.findall(r"""(?:from\s*|import\s*\(?\s*)['"]([^'"]+)['"]""",data.decode()):
                if imp.startswith("node:"):continue
                if not imp.startswith("."):raise ValueError("EXTERNAL_MODULE "+imp)
                target=((repo/name).parent/imp).resolve().relative_to(repo.resolve())
                add(target.as_posix())
    for name in ROOTS[component]:add(name)
    result={}
    for name in sorted(files):
        dest=output/component/name
        dest.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
        with dest.open('xb') as f:f.write(files[name])
        result[name]=digest(files[name])
    record=json.dumps(result,sort_keys=True,separators=(',',':')).encode()
    return dict(files=result,artifact_sha256=digest(b'osrf-component-files/1\0'+record),
        source_commit=git('rev-parse','HEAD').decode().strip(),source_tree=git('rev-parse','HEAD^{tree}').decode().strip(),
        build_recipe_sha256=digest(Path(__file__).read_bytes()))
if __name__=='__main__':
    frame,kratt,out=map(Path,sys.argv[1:])
    print(json.dumps({k:build(p,k,out) for k,p in zip(ROOTS,[frame,kratt])},indent=2))
