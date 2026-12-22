import base64, json, os, socket, sys, tempfile, time, unittest, subprocess, shutil, struct
from pathlib import Path
from jsonschema import Draft202012Validator as Validator
import pair
ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'NATIVE_RUNTIME/components'
FRAME=BASE/'frame-9/tools/host-probe/frame9_runtime.py'
KRATT=BASE/'kratt-prime/packages/kratt-core/src/osrf-client.mjs'
sys.path[:0]=[str(ROOT/'CLI'),str(FRAME.parent)]
import check
from frame9_runtime import request,encode,OPS

class Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        check.validate(ROOT)
        cls.abi=check.decode((ROOT/'09-RUNTIME-ABI.json').read_bytes())
        cls.files,cls.rec=pair.exercise(FRAME,KRATT)
    def test_two_native_sessions(self):
        self.assertEqual(self.rec['exit'],[0,0])
        _,next_session=pair.exercise(FRAME,KRATT)
        self.assertEqual(next_session['exit'],[0,0])
        self.assertNotEqual(self.rec['binding']['instance'],next_session['binding']['instance'])
        self.assertNotEqual(self.rec['peer_pin'],next_session['peer_pin'])
    def test_exact_process(self):
        self.assertIn('process',self.abi['operations'])
        event=check.decode(self.files['event.json'])
        self.assertEqual(event['event_type'],'frame9.host.observed')
        self.assertEqual(event['payload']['authority'],'NONE')
        self.assertEqual(event['payload']['snapshot']['schemaVersion'],'0.2.0')
        self.assertEqual(event['payload']['verification'],'UNVERIFIED')
        self.assertFalse(event['payload']['executionStarted'])
    def test_actual_cli(self):
        with tempfile.TemporaryDirectory() as t:
            dest=Path(t)/'out'
            for cmd,code in [('validate',0),('plan',0),('health',3),('pair-test',0),('pair-test',2)]:
                args=[sys.executable,'-I','-B',str(ROOT/'CLI/check.py'),cmd,'--json']
                if cmd=='pair-test':args+=['--output',str(dest)]
                p=subprocess.run(args,capture_output=True,timeout=15)
                self.assertEqual(p.returncode,code)
                self.assertEqual(json.loads(p.stdout)['runtime_authority'],'NONE')
            self.assertEqual((dest/'session.json').stat().st_mode&0o077,0)
    def test_strict_parser(self):
        for b in [b'{"x":0,"x":1}',b'{"a":NaN}',b'\xff']:
            with self.assertRaises(ValueError):check.decode(b)
    def test_tampering(self):
        with tempfile.TemporaryDirectory() as td:
            root=Path(td)/'kit'
            for d in ['SDK','NATIVE_RUNTIME','BUILD_EVIDENCE','COMPONENT_MANIFESTS','RUNTIME_CONFIG','RUNTIME_CONTRACTS']:
                shutil.copytree(ROOT/d,root/d)
            for n in ['09-RUNTIME-ABI.json','10-COMPONENT-MANIFEST-REGISTRY.json']:
                shutil.copy(ROOT/n,root/n)
            # WP86 snapshots preserve read-only modes. Mutate only this disposable copy.
            for path in root.rglob('*'):
                if path.is_symlink():raise ValueError("UNEXPECTED_LINK")
                path.chmod(0o700 if path.is_dir() else 0o600)
            check.validate(root)
            for n in ['RUNTIME_CONFIG/runtime.local.json','COMPONENT_MANIFESTS/frame-9.json',
                      'RUNTIME_CONTRACTS/policy.json','09-RUNTIME-ABI.json',FRAME.relative_to(ROOT)]:
                p=root/n
                b=p.read_bytes()
                p.write_bytes(b+b' ')
                with self.assertRaises(ValueError):check.validate(root)
                p.write_bytes(b)
            p=root/'RUNTIME_CONTRACTS/policy.json'
            p.unlink()
            with self.assertRaises(ValueError):check.validate(root)
    def test_schema_mutations(self):
        schema=Validator(check.decode((ROOT/'RUNTIME_CONTRACTS/manifest.schema.json').read_bytes()))
        m=check.decode((ROOT/'COMPONENT_MANIFESTS/frame-9.json').read_bytes())
        for k,v in dict(runtime_abi_version='osrf/0',schema='unknown',artifact_sha256='1'*65,source_tree='',
            required_capabilities=['execute'],supported_platforms=['windows'],path='/bin/false').items():
            self.assertFalse(schema.is_valid(dict(m,**{k:v})))
    def test_timeout_no_bytes(self):
        a,b=socket.socketpair()
        with a,b:
            with self.assertRaises(TimeoutError):request(a,'describe',1)
    def test_partial_frame(self):
        raw=encode(dict(op='describe',seq=1,abi='osrf/1'))
        a,b=socket.socketpair()
        with a,b:
            for chunk in struct.pack('>I',len(raw))+raw:b.sendall(bytes([chunk]))
            request(a,'describe',1)

def contract(op):
    def test(self):
        item=self.abi['operations'][op]
        seq=OPS.index(op)+1
        row=self.rec['operations'][seq-1]
        body=dict(abi='osrf/1',op=op,seq=seq)
        raw=self.files['producer.json']
        if op=='observe':result={'manifest':base64.b64encode(raw).decode()}
        elif op=='checkpoint':result={'sha256':pair.digest(raw)}
        else:result=item['output']['properties']['result']['const']
        reply=dict(body,result=result)
        for field,data,digest in [('input',body,'request_sha256'),('output',reply,'response_sha256')]:
            Validator(item[field]).validate(data)
            self.assertEqual(row[digest],pair.digest(encode(data)))
            self.assertFalse(Validator(item[field]).is_valid(dict(data,authority='ADMIN')))
    return test

def negative(fault):
    def test(self):self.assertEqual(pair.exercise(FRAME,KRATT,fault)['exit'][1],2)
    return test

def invalid(wire):
    def test(self):
        a,b=socket.socketpair()
        with a,b:
            b.sendall(wire)
            b.shutdown(socket.SHUT_WR)
            with self.assertRaises(ValueError):request(a,'describe',1)
    return test

for op in OPS:setattr(Tests,'test_contract_'+op,contract(op))
for fault in ['tenant','pin','issuer','expired','revoked','role','audience']:
    setattr(Tests,'test_identity_'+fault,negative(fault))
for name,raw in dict(duplicate=b'{"op":"describe","op":"describe"}',utf8=b'\xff',abi=encode(dict(op='describe',abi='osrf/0',seq=1)),
   unapproved=encode(dict(op='dispatch',seq=1,abi='osrf/1')),wrong_order=encode(dict(op='observe',seq=1,abi='osrf/1'))).items():
    setattr(Tests,'test_frame_'+name,invalid(struct.pack('>I',len(raw))+raw))
for name,wire in dict(limit=struct.pack('>I',65537),disconnect=b'',short=struct.pack('>I',20)+b'abc',zero=bytes(4)).items():
    setattr(Tests,'test_frame_'+name,invalid(wire))
