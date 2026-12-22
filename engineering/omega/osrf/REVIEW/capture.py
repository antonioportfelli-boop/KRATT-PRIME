import os,json,re,sys,subprocess as sp,time,hashlib,platform,shlex
from pathlib import Path as P
o=P(os.environ['O']); w=P(os.environ['W'])
def run(name,cmd,cwd='.',subject=None,env=None,limit=180):
 cwd=P(cwd).resolve()
 def version(*a):return sp.check_output(a,cwd=cwd,text=True).strip()
 if not subject:
  subject=dict(zip(['commit','tree'],version("git","rev-parse","HEAD","HEAD^{tree}").split()))
 start=time.monotonic()
 p=sp.run(cmd,cwd=cwd,env=env,capture_output=True,timeout=limit)
 elapsed=time.monotonic()-start
 x=(p.stdout+p.stderr).decode('utf-8',errors='replace').replace(str(w),'$WORK')
 x=re.sub(r'postgres(?:ql)?://\S+', '[database reference removed]',x)
 if 'PRIVATE KEY-----' in x or re.search('PASSWORD .{5}',x):raise ValueError('sensitive output refused')
 def count(regex):
  m=re.search(regex,x,re.M);return int(m[1]) if m else 0
 n=count('^Ran (\\d+) test') or count('^# tests (\\d+)')
 fail=count('^# fail (\\d+)')+count('failures=(\\d+)')+count('errors=(\\d+)')
 skip=count('^# skipped (\\d+)')+count('skipped=(\\d+)')
 txt=o/'TEST_EVIDENCE'/(name+'.log');txt.write_text(x)
 report=dict(command=shlex.join(cmd),directory=str(cwd).replace(str(w),'$WORK'),exit_code=p.returncode,source=subject,environment={'system':platform.system(),'cpu':platform.machine(),'python':platform.python_version(),'node':version('node','-v'),'postgres':version('postgres','--version')},passed=n-fail-skip,failed=fail,skipped=skip,duration_s=round(elapsed,6),evidence=str(txt.relative_to(o)),sha256=hashlib.sha256(txt.read_bytes()).hexdigest())
 txt.with_suffix('.json').write_text(json.dumps(report,indent=2))
 print(name,p.returncode,n,fail,skip,round(elapsed,2),flush=True)
 if p.returncode or not n:print(x[:600],x[-450:]);sys.exit(1)
