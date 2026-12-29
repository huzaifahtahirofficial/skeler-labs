#!/usr/bin/env python3
"""Seed per-session proofs, portal config, cache credentials and logs for the
SCEH Medium Web Machine. Reads the two flags from stdin, one per line."""
import hashlib
import json
import os
import pwd
import secrets
import subprocess
import sys

CONFIG_PATH = "/opt/asterion/config.json"
LOG_DIR = "/opt/asterion/logs"
REDIS_KEY = "asterion:portal:users:dev_user"
ROOT_FLAG_PATH = "/root/root.txt"
USER_FLAG_PATH = "/home/dev_user/user.txt"


def read_flags():
    lines = [line.strip() for line in sys.stdin.read().splitlines()]
    flags = [line for line in lines if line]
    if len(flags) < 2:
        raise SystemExit("seed: expected two flags on stdin")
    for flag in flags[:2]:
        if not (flag.startswith("SKLER{") and flag.endswith("}")):
            raise SystemExit("seed: bad flag format")
    return flags[0], flags[1]


def write_file(path, content, mode, uid=None, gid=None):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        fh.write(content)
    os.chmod(tmp, mode)
    if uid is not None:
        os.chown(tmp, uid, gid)
    os.replace(tmp, path)


def main():
    root_flag, user_flag = read_flags()
    os.chmod("/root", 0o700)
    write_file(ROOT_FLAG_PATH, root_flag + "\n", 0o600)

    dev_user = pwd.getpwnam("dev_user")
    write_file(USER_FLAG_PATH, user_flag + "\n", 0o600, dev_user.pw_uid, dev_user.pw_gid)

    www_data = pwd.getpwnam("www-data")

    config = {
        "service": "asterion-portal",
        "environment": "staging",
        "admin_api_key": secrets.token_hex(16),
        "admin_panel": "/admin",
        "notes": "Break-glass admin key for the staging notification portal. Rotate quarterly.",
    }
    write_file(CONFIG_PATH, json.dumps(config, indent=2) + "\n", 0o640, 0, www_data.pw_gid)

    os.makedirs(LOG_DIR, exist_ok=True)
    os.chmod(LOG_DIR, 0o750)
    os.chown(LOG_DIR, 0, www_data.pw_gid)
    app_log = "%s INFO  asterion-site started on 127.0.0.1:8000\n%s INFO  asterion-portal started on 0.0.0.0:8080\n%s INFO  config loaded from %s\n" % (
        "2026-12-20 09:12:41",
        "2026-12-20 09:12:43",
        "2026-12-20 09:12:44",
        CONFIG_PATH,
    )
    access_log = (
        "10.8.0.12 - - [20/Dec/2026:09:14:02 +0000] \"GET /admin HTTP/1.1\" 401 182\n"
        "10.8.0.12 - - [20/Dec/2026:09:14:19 +0000] \"POST /admin/login HTTP/1.1\" 401 182\n"
        "10.8.0.30 - - [20/Dec/2026:09:20:51 +0000] \"GET /api/documents HTTP/1.1\" 200 412\n"
    )
    write_file(os.path.join(LOG_DIR, "app.log"), app_log, 0o640, 0, www_data.pw_gid)
    write_file(os.path.join(LOG_DIR, "access.log"), access_log, 0o640, 0, www_data.pw_gid)

    uploads = "/home/dev_user/uploads"
    os.makedirs(uploads, exist_ok=True)
    os.chown("/home/dev_user", dev_user.pw_uid, dev_user.pw_gid)
    os.chown(uploads, dev_user.pw_uid, dev_user.pw_gid)
    readme = os.path.join(uploads, "README.txt")
    if not os.path.exists(readme):
        write_file(
            readme,
            "Drop exported reports here before running /opt/maintenance/backup.sh.\n"
            "Files in this directory are archived nightly into /var/backups.\n",
            0o644,
            dev_user.pw_uid,
            dev_user.pw_gid,
        )

    record = {
        "username": "dev_user",
        "password_sha256": hashlib.sha256(b"sunshine").hexdigest(),
        "role": "developer",
        "portal": "asterion-staging",
        "ssh_enabled": True,
        "updated_at": "2026-12-01T09:12:00Z",
    }
    settings = {
        "maintenance": False,
        "theme": "asterion",
        "version": "2.4.1",
    }
    redis_cli = ["redis-cli", "-h", "127.0.0.1", "-p", "6379"]
    subprocess.run(redis_cli + ["SET", REDIS_KEY, json.dumps(record)], check=True, stdout=subprocess.DEVNULL)
    subprocess.run(redis_cli + ["SET", "asterion:portal:settings", json.dumps(settings)], check=True, stdout=subprocess.DEVNULL)


if __name__ == "__main__":
    main()
