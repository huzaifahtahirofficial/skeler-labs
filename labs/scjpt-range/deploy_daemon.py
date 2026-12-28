#!/usr/bin/env python3
# Runs /opt/deploy/deploy.sh inside the NIX01 chroot as the nix01root service
# account whenever the devops account changes it.
import hashlib
import subprocess
import sys
import time

DEPLOY = "/srv/nix01/fs/opt/deploy/deploy.sh"
uid = int(sys.argv[1])
gid = int(sys.argv[2])


def digest():
    try:
        with open(DEPLOY, "rb") as fh:
            return hashlib.sha256(fh.read()).hexdigest()
    except OSError:
        return ""


last = ""
while True:
    time.sleep(1.2)
    h1 = digest()
    if not h1 or h1 == last:
        continue
    time.sleep(0.3)
    h2 = digest()
    if h1 != h2:
        continue
    try:
        subprocess.run(
            ["setpriv", f"--reuid={uid}", f"--regid={gid}", "--init-groups", "/bin/sh", DEPLOY],
            cwd="/",
            env={
                "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
                "HOME": "/srv/nix01/root",
            },
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=6,
        )
    except Exception:
        pass
    last = h2
