"""Local diagnostic and conformance runner. Never controls GOLIATH."""
import argparse, hashlib, json, sys, os, platform, subprocess, shutil, tempfile
from pathlib import Path
from jsonschema import Draft202012Validator as Validator

ROOT=Path(__file__).resolve().parents[1]
LOCK='b60eb95f3fe7b632f20372956af3f786fe0e7de9ee107bfc055a806cff5f0e3e'

def must(x):
    if not x:raise ValueError("CHECK_FAILED")

def sha(data):return hashlib.sha256(data).hexdigest()

def bounded(path,limit=65536):
    must(path.is_file() and not path.is_symlink() and path.resolve()==path)
    with path.open("rb") as f:data=f.read(limit+1)
    must(0<len(data)<=limit)
    return data

def decode(data):
    def unique(entries):
        row=dict(entries)
        must(len(row)==len(entries))
        return row
    def invalid(_):raise ValueError('NUMBER')
    return json.loads(data.decode('utf-8'),object_pairs_hook=unique,parse_constant=invalid,parse_float=invalid)

def validate(root):
    raw=bounded(root/'RUNTIME_CONFIG/inputs.lock.json')
    must(sha(raw)==LOCK)
    lock=decode(raw)
    files={}
    for name,h in lock.items():
        b=bounded(root/name)
        must(sha(b)==h)
        if name.endswith('.json'):files[name]=decode(b)
    config=files['RUNTIME_CONFIG/runtime.local.json']
    Validator(files['RUNTIME_CONTRACTS/config.schema.json']).validate(config)
    reg=files['10-COMPONENT-MANIFEST-REGISTRY.json']
    build=files['BUILD_EVIDENCE/build-A.json']
    nodes=[]
    base=root/'NATIVE_RUNTIME/components'
    must(sorted(x.name for x in base.iterdir())==sorted(build))
    for component,b in build.items():
        m=files['COMPONENT_MANIFESTS/'+component+'.json']
        Validator(files['RUNTIME_CONTRACTS/manifest.schema.json']).validate(m)
        must(m==reg['declared'][component] and m['component_id']==component and m['contract_sha256']==lock['09-RUNTIME-ABI.json'])
        must(m['build_recipe_sha256']==lock['SDK/build.py'])
        must(all(m[k]==v for k,v in b.items() if k!='files'))
        expected=files['NATIVE_RUNTIME/source.json']['components'][component]
        must(all(m[k]==v for k,v in expected.items()))
        folder=base/component
        actual={}
        for p in folder.rglob('*'):
            must(not p.is_symlink())
            if not p.is_dir():actual[str(p.relative_to(folder))]=sha(bounded(p,1048576))
        must(actual==b['files'])
        packed=json.dumps(actual,sort_keys=True,separators=(',',':')).encode()
        must(sha(b'osrf-component-files/1\0'+packed)==m['artifact_sha256'])
        nodes.append(dict(id=component,version=m['component_version'],dependencies=m['dependencies']))
    must(not reg['granted_capabilities'] and sys.platform=='linux' and platform.machine()=='x86_64')
    return nodes

def plan(root,nodes):
    env={'PATH':os.environ['PATH'],'LANG':'C.UTF-8'}
    must(subprocess.check_output(['node','-v'],env=env,timeout=3).strip()==b'v22.24.0')
    base=root/'NATIVE_RUNTIME/components/kratt-prime'
    src="""import {resolveComponents,scheduleReview} from './packages/kratt-orchestrator/src/omega/osrf-plan.mjs';
    import {readFileSync} from 'node:fs';
    const graph=JSON.parse(readFileSync(0,'utf8'));
    console.log(JSON.stringify({plan:resolveComponents(graph),decision:scheduleReview(graph,
      {now:0,deadline:2000,attempt:0,task:'observe',busy:0,cancelled:false})}));"""
    result=decode(subprocess.check_output(['node','--input-type=module','-e',src],cwd=base,env=env,input=json.dumps(nodes).encode(),timeout=4,stderr=subprocess.DEVNULL))
    must(result['plan']['start_order']==['frame-9','kratt-prime'] and result['decision']['reason']=='ELIGIBLE')
    return result

def main():
    os.umask(0o077)
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('command',choices=['validate','plan','health','pair-test'])
    p.add_argument('--json',action='store_true')
    p.add_argument('--output',type=Path)
    a=p.parse_args()
    status={'scope':'engineering-pair','runtime_authority':'NONE','dispatch_allowed':False,
            'execution_allowed':False,'native_integration':'BLOCKED','reason':'G0_NATIVE'}
    try:
        nodes=validate(ROOT)
        if a.command=='health':
            status.update(liveness='NOT_RUN',readiness='BLOCKED',dependency_health='BLOCKED',trust_health='BLOCKED',durability_health='NOT_RUN',recovery_health='NOT_RUN')
        if a.command in ('plan','pair-test'):status.update(plan(ROOT,nodes))
        if a.command=='pair-test':
            must(a.output is not None and not a.output.exists())
            # Use the same reviewed fixed paths in a private copy, no PATH additions for the children.
            sys.path.insert(0,str(ROOT/'SDK'))
            from pair import exercise
            with tempfile.TemporaryDirectory() as scratch:
                copy=Path(scratch)/'snapshot'
                for name in decode(bounded(ROOT/'RUNTIME_CONFIG/inputs.lock.json'))|{'RUNTIME_CONFIG/inputs.lock.json':None}:
                    (copy/name).parent.mkdir(mode=0o700,parents=True,exist_ok=True)
                    (copy/name).write_bytes(bounded(ROOT/name))
                base=copy/'NATIVE_RUNTIME/components'
                shutil.copytree(ROOT/'NATIVE_RUNTIME/components',base,symlinks=True)
                validate(copy)
                data,session=exercise(base/'frame-9/tools/host-probe/frame9_runtime.py',
                        base/'kratt-prime/packages/kratt-core/src/osrf-client.mjs')
                session['inputs_sha256']=LOCK
                a.output.mkdir(mode=0o700)
                for k,v in data.items():(a.output/k).write_bytes(v)
                (a.output/'source.json').write_bytes(bounded(copy/'NATIVE_RUNTIME/source.json'))
                (a.output/'session.json').write_text(json.dumps(session,indent=2))
                status.update(pair='STOPPED',digest=session['binding']['event_sha256'],transport=session['transport'])
        status['result']='BLOCKED' if a.command=='health' else 'PASS'
        code=3 if a.command=='health' else 0
    except Exception:
        status.update(result='DENY',reason='INPUT_TOOLCHAIN_OR_SESSION_FAILURE')
        code=2
    print(json.dumps(status,indent=None if a.json else 2,sort_keys=True))
    return code
if __name__=='__main__':sys.exit(main())
