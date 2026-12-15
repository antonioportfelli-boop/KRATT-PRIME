"""Canonical ASCII discovery encoder. Signing/verification belongs to the trusted CIA host."""
import json
import re
import sys
ROLES = set("goliath-os cerberus toepaera kratt-prime omega jackbot prometheus genesis rastik pandora frame-9 steel aura ether-net9 koljat observatory nexus-omnilink".split())
def full(s, p):
    return re.fullmatch(p, s, flags=re.ASCII) is not None
def ordered(s, p, n):
    a = s.split(",")
    return len(a) <= n and all(full(v,p) for v in a) and all(x < y for x,y in zip(a,a[1:]))
def time(s):
    if not full(s,r"0|[1-9][0-9]{0,12}"):
        raise ValueError("UIP_TIME")
    return int(s)
def encode(args):
    if len(args) != 11 or not all(isinstance(s,str) for s in args):
        raise ValueError("UIP_ARGUMENTS")
    caps,ch,dst,ds,ex,iss,k,src,ss,t,vs=args
    expires,issued=time(ex),time(iss)
    ident=r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}"
    if not (ordered(caps,r"[a-z][a-z0-9.-]{0,63}",16) and ordered(vs,r"[1-9]",9) and full(ch,r"[a-f0-9]{64}") and full(ds,r"[a-f0-9]{40}") and full(ss,r"[a-f0-9]{40}") and src in ROLES and dst in ROLES and src != dst and full(k,ident) and full(t,ident) and 0 < expires-issued <= 300000):
        raise ValueError("UIP_INVALID")
    body=dict(capabilities=caps,challenge=ch,destination=dst,destinationSha=ds,expiresAt=expires,issuedAt=issued,keyId=k,source=src,sourceSha=ss,tenant=t,version="sovereign-uip/v1",versions=vs)
    return json.dumps(dict(body=body,domain="sovereign-cia/v1",kind="uip-hello"),sort_keys=True,separators=(",",":"),ensure_ascii=True)
if __name__ == "__main__":
    try:
        sys.stdout.write(encode(sys.argv[1:]))
    except ValueError as exc:
        print(str(exc),file=sys.stderr)
        sys.exit(2)
