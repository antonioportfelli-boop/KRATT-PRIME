"""Isolated two-process conformance test. No runtime services and no remote calls."""
import base64, datetime, hashlib, json, os, socket, subprocess, tempfile, time
from pathlib import Path
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization as ser
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID, ExtendedKeyUsageOID as Usage

def digest(b):
    return hashlib.sha256(b).hexdigest()

def issue(root, fault=None):
    now = datetime.datetime.now(datetime.timezone.utc)
    def leaf(name, role=None, issuer=None):
        key=ec.generate_private_key(ec.SECP256R1())
        cn=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
        end=now+datetime.timedelta(minutes=5)
        if fault=="expired" and name=="frame":end=now-datetime.timedelta(seconds=10)
        cert=(x509.CertificateBuilder().subject_name(cn).issuer_name(issuer[1].subject if issuer else cn)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now-datetime.timedelta(minutes=1)).not_valid_after(end)
            .add_extension(x509.BasicConstraints(ca=not role,path_length=None),critical=True))
        if role:
            tenant="foreign" if fault=="tenant" and name=="kratt" else "local"
            uri=f"spiffe://sandbox.3xtrinity.test/tenant/{tenant}/role/{role}"
            cert=cert.add_extension(x509.SubjectAlternativeName([x509.UniformResourceIdentifier(uri)]),False)
            server=(name=="frame") != (fault=="audience" and name=="frame")
            cert=cert.add_extension(x509.ExtendedKeyUsage([Usage.SERVER_AUTH if server else Usage.CLIENT_AUTH]),True)
            (root/(name+".key")).write_bytes(key.private_bytes(ser.Encoding.PEM,ser.PrivateFormat.PKCS8,ser.NoEncryption()))
        cert=cert.sign(issuer[0] if issuer else key,hashes.SHA256())
        (root/(name+".pem")).write_bytes(cert.public_bytes(ser.Encoding.PEM))
        return key,cert
    ca=leaf('ca')
    issuer=leaf('foreign') if fault=="issuer" else ca
    f=leaf("frame","frame-9" if fault!="role" else "kratt-prime",issuer)[1]
    k=leaf("kratt","kratt-prime",ca)[1]
    fp,kp=(x.fingerprint(hashes.SHA256()).hex() for x in (f,k))
    (root/"revoked").mkdir()
    if fault=="revoked":(root/"revoked"/kp).touch()
    return ("0"*64 if fault=="pin" else fp),kp

def exercise(frame,kratt,fault=None):
    instance=os.urandom(16).hex()
    with tempfile.TemporaryDirectory(prefix="osrf-") as tmp:
        root=Path(tmp)
        fp,kp=issue(root,fault)
        t=time.monotonic()
        env={"PATH":os.environ["PATH"], "LANG":"C.UTF-8"}
        a,b=socket.socketpair()
        children=[]
        def start(cmd,fd):
            p=subprocess.Popen(cmd,pass_fds=[fd.fileno()],env=env,stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,stderr=subprocess.PIPE)
            children.append(p)
            fd.close()
            return p
        try:
            f=start(["python3","-E","-s","-S","-B",str(frame),str(a.fileno()),tmp,kp,"slot-"+instance],a)
            k=start(["node",str(kratt),str(b.fileno()),tmp,fp,instance],b)
            raw,ke=k.communicate(timeout=10)
            out,fe=f.communicate(timeout=4)
            stats={"pids":[f.pid,k.pid],"exit":[f.returncode,k.returncode],"seconds":time.monotonic()-t}
            if fault:
                if k.returncode!=2 or raw:raise ValueError('DENIAL_EXPECTED')
                return stats
            if stats["exit"]!=[0,0] or out or fe or ke:raise ValueError("PAIR_FAILED "+str(stats))
            data=json.loads(raw)
            files={n:base64.b64decode(data.pop(k),validate=True) for n,k in [('producer.json','raw'),('event.json','event')]}
            binding=data['binding']
            if (digest(files['producer.json'])!=binding['manifest_sha256'] or
                    digest(files['event.json'])!=binding['event_sha256'] or binding['instance']!=instance or
                    data['transport']!='TLSv1.3' or data['peer_pin']!=fp):
                raise ValueError('EVIDENCE_MISMATCH')
            return files,dict(data,**stats)
        finally:
            a.close()
            b.close()
            for p in children:
                if p.poll() is None:p.kill()
                p.wait(timeout=3)
                p.stdout.close()
                p.stderr.close()
