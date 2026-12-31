#!/bin/sh
# Install on the operator host. Only a comparison and replacement of the actor list is supported.
set -eu
exec /usr/bin/ssh -T -o BatchMode=yes -o ConnectTimeout=6 petwins-production 'python3 -c '"'"'
import fcntl, json, os, re, sys, tempfile
path="/opt/petwins/data/release-metadata/module-delivery/assistant/access.json"
change=json.load(sys.stdin)
old,actors=change["old"],change["actors"]
with open(path+".lock","a") as lock:
    fcntl.flock(lock,fcntl.LOCK_EX)
    with open(path) as src:
        live=json.load(src)
    owner=live["actors"][0]
    if actors[0]!=owner or len({a["actor"] for a in actors})!=len(actors):
        sys.exit(2)
    for a in actors:
        if (set(a)!=set(owner) or a["realm"]!=owner["realm"] or a["platform"]!=owner["platform"]
            or not re.fullmatch("[0-9a-f]{64}",a["actor"]) or not a["actions"]
            or not set(a["actions"])<=set(live["actions"])):
            sys.exit(3)
    new=dict(old,actors=actors)
    if live!=new:
        if live!=old:
            sys.exit(4)
        with tempfile.NamedTemporaryFile(dir=os.path.dirname(path),mode="w",delete=False) as f:
            json.dump(new,f)
            f.flush()
            os.fsync(f.fileno())
        os.replace(f.name,path)
    print("applied")
'"'"''
