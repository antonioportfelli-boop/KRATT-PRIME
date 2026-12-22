from capture import *
import tempfile,secrets,socket
adapter=P(os.environ['ADAPTER'])
def check(mode):
 if sp.check_output(['postgres','--version'],text=True).strip()!='postgres (PostgreSQL) 17.12': raise ValueError("POSTGRES_VERSION")
 with tempfile.TemporaryDirectory(prefix='w03db-',dir='/tmp') as root:
  d=P(root)/'db'; pw=secrets.token_hex(24)
  with socket.socket() as fd:fd.bind(('127.0.0.1',0));port=fd.getsockname()[1]
  e={k:os.environ[k] for k in ['PATH','HOME','LANG'] if k in os.environ}
  e['KRATT_INFERENCE_TEST_DATABASE_URL']=f'postgresql://omega:{pw}@127.0.0.1:{port}/kratt_inference_test'
  def db(*args,**kw):sp.run(args,env=e,cwd=adapter,stdout=sp.DEVNULL,timeout=60,check=True,**kw)
  db('initdb','-D',d,'-U','omega','--pwfile=/dev/stdin','-A','scram-sha-256','--locale=C','-E','UTF8',input=(pw+'\n').encode())
  def control(cmd,*args):db('pg_ctl','-D',d,'-l',P(root)/'log','-w',cmd,*args)
  try:control('start','-o',f'-h 127.0.0.1 -p {port} -c unix_socket_directories= -c shared_buffers=24MB -c max_connections=40 -c fsync=on -c synchronous_commit=on -c log_min_error_statement=panic')
  except Exception:raise
  try:
   db('node','--input-type=module','-e',"""import {Client} from 'pg';const c=new Client({connectionString:process.env.KRATT_INFERENCE_TEST_DATABASE_URL.replace('/kratt_inference_test','/postgres')});await c.connect();await c.query('CREATE DATABASE kratt_inference_test');await c.end()""")
   if mode=='base':
    run('omega-postgres',['node','--test','--test-reporter=tap','--test-concurrency=1',*[f'packages/kratt-orchestrator/test/integration/{k}-postgres.test.mjs' for k in ('omega','omega-lease','omega-roles','omega-delivery')]],adapter,env=e)
   else:
    e['OSRF_SAMPLE']=str(P(os.environ['SAMPLE']))
    for stage in ['write','recover']:
     if stage=='recover':
      t=time.monotonic();control('restart','-m','immediate')
      (o/'RECOVERY_EVIDENCE/restart.json').write_text(json.dumps(dict(mode="pg_ctl restart -m immediate -w",duration_seconds=time.monotonic()-t,exit_code=0,hardware_power_loss=False)))
     e['OSRF_STAGE']=stage
     run('pg-'+stage,['node','--test','--test-reporter=tap','packages/kratt-core/test/integration/osrf-journal.test.mjs'],adapter,env=e)
  finally:control('stop','-m','fast')
if __name__=='__main__':check(sys.argv[1])
