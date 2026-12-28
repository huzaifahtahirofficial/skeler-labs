#!/usr/bin/env python3
# Seeds the per-session proofs, credentials and WinRM state for scjpt-range.
# The lab flag is read from stdin so it never shows up in the process list.
import hashlib
import json
import os
import secrets
import subprocess
import sys

FLAG = sys.stdin.read().strip()
if not FLAG:
    sys.exit("seed.py: missing LAB_FLAG on stdin")


def derive(tag):
    digest = hashlib.sha256((tag + ":" + FLAG).encode()).hexdigest()[:16]
    return "SKLER{%s_%s}" % (tag, digest)


WEB01_USER = derive("web01-user")
WEB01_ROOT = derive("web01-root")
NIX01_ROOT = derive("nix01-root")
WIN01_USER = derive("win01-user")
WIN01_SYSTEM = derive("win01-system")

ADMIN_NT_HASH = hashlib.sha256(
    ("scjpt-win02-admin:" + FLAG).encode()
).hexdigest()[:32]

DEVOPS_PASSWORD = "D3vops-" + secrets.token_hex(5)
SVC_PASSWORD = "Svcd3ploy-" + secrets.token_hex(5)
SVC_NT_HASH = hashlib.sha256(SVC_PASSWORD.encode()).hexdigest()[:32]
SVC_PASSWORD_HASH = hashlib.sha256(SVC_PASSWORD.encode()).hexdigest()
ADMIN_PASSWORD_HASH = hashlib.sha256(
    ("scjpt-win01-admin:" + FLAG).encode()
).hexdigest()

SAM_DUMP = (
    "SAM dump - local accounts (NT hashes)\n"
    "Administrator:500:aad3b435b51404eeaad3b435b51404ee:%s:::\n"
    "svc_deploy:1001:aad3b435b51404eeaad3b435b51404ee:%s:::\n"
) % (ADMIN_NT_HASH, SVC_NT_HASH)


def write_file(path, content, uid, gid, mode):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(content)
    os.chown(path, uid, gid)
    os.chmod(path, mode)


def win_norm(path):
    drive, _, rest = path.partition(":")
    parts = [seg for seg in rest.replace("/", "\\").split("\\") if seg]
    return drive.upper() + ":\\" + "\\".join(parts)


def make_win_state(host, ip, hostname, os_name, users, files, dirs, tasks, services):
    norm_files = {}
    for path, meta in files.items():
        norm_files[win_norm(path)] = meta
    return {
        "host": ip,
        "hostname": hostname,
        "os": os_name,
        "users": users,
        "files": norm_files,
        "dirs": [win_norm(d) for d in dirs],
        "tasks": tasks,
        "services": services,
    }


def main():
    try:
        import pwd

        def ids(name):
            return pwd.getpwnam(name).pw_uid, pwd.getpwnam(name).pw_gid

        www_uid, www_gid = ids("wwwdata")
        webroot_uid, webroot_gid = ids("webroot")
        nix01root_uid, nix01root_gid = ids("nix01root")
        devops_uid, devops_gid = ids("devops")
        win01_uid, win01_gid = ids("win01root")
        win02_uid, win02_gid = ids("win02root")
    except (ImportError, KeyError) as exc:
        sys.exit("seed.py: missing lab account: %s" % exc)

    # WEB01 proofs.
    write_file("/home/wwwdata/user.txt", WEB01_USER + "\n", www_uid, www_gid, 0o400)
    write_file("/srv/web01/root/root.txt", WEB01_ROOT + "\n", webroot_uid, webroot_gid, 0o600)
    write_file(
        "/srv/web01/root/.env",
        "APP_ENV=production\n"
        "APP_NAME=asterion-portal\n"
        "DEV_SSH_USER=devops\n"
        "DEV_SSH_PASSWORD=%s\n"
        "NIX01_HOST=10.66.10.12\n"
        "NIX02_HOST=10.66.10.13\n"
        "NIX01_DEPLOY_PATH=/opt/deploy/deploy.sh\n" % DEVOPS_PASSWORD,
        webroot_uid,
        webroot_gid,
        0o600,
    )

    # NIX01 proofs plus hand-off notes for WIN01.
    write_file("/srv/nix01/root/root.txt", NIX01_ROOT + "\n", nix01root_uid, nix01root_gid, 0o600)
    write_file(
        "/srv/nix01/root/deploy-notes.txt",
        "Asterion Corp - Windows rollout notes\n"
        "=====================================\n"
        "WIN01 (10.66.10.14) WinRM 5985 is managed with the local service account\n"
        "  username: svc_deploy\n"
        "  password: rotated per deployment, current copy is in the devops mailbox\n"
        "            archive on NIX02 (10.66.10.13), /home/devops/mail/\n"
        "WIN02 (10.66.10.15) WinRM 5985 is the management server. It is built from\n"
        "the same gold image as WIN01 and does not accept interactive password\n"
        "logons; both hosts share the local Administrator NT hash, so reuse the\n"
        "hash recovered from WIN01 to pass-the-hash into WIN02.\n",
        nix01root_uid,
        nix01root_gid,
        0o600,
    )

    # NIX02 devops mailbox archive.
    mail_dir = "/srv/nix02/fs/home/devops/mail"
    os.makedirs(mail_dir, exist_ok=True)
    os.chown("/srv/nix02/fs/home/devops", devops_uid, devops_gid)
    os.chown(mail_dir, devops_uid, devops_gid)
    os.chmod("/srv/nix02/fs/home/devops", 0o700)
    os.chmod(mail_dir, 0o700)
    write_file(
        mail_dir + "/2026-12-18-win01-service-account.eml",
        "From: it-operations@corp.internal\n"
        "To: devops@corp.internal\n"
        "Date: Fri, 18 Dec 2026 09:14:22 +0000\n"
        "Subject: WIN01 svc_deploy credential rotation\n"
        "\n"
        "Hi devops,\n"
        "\n"
        "The WIN01 (10.66.10.14) deployment service account password has been\n"
        "rotated ahead of the maintenance window. WinRM listens on TCP 5985.\n"
        "\n"
        "  username: svc_deploy\n"
        "  password: %s\n"
        "\n"
        "Reminder: do NOT rotate the local Administrator password on WIN01 on its\n"
        "own. WIN01 and WIN02 are deployed from the same gold image and share the\n"
        "local Administrator NT hash. Rotate the gold image instead.\n"
        "\n"
        "-- IT Operations, Asterion Corp\n" % SVC_PASSWORD,
        devops_uid,
        devops_gid,
        0o600,
    )

    # devops password (same account on NIX01 and NIX02).
    subprocess.run(
        ["chpasswd", "-c", "SHA512"],
        input=("devops:%s\n" % DEVOPS_PASSWORD).encode(),
        check=True,
    )

    # WIN01 state.
    win01_files = {
        "C:/Users/svc_deploy/Desktop/user.txt": {
            "content": WIN01_USER + "\n",
            "min": 1,
            "wmin": 2,
        },
        "C:/Users/svc_deploy/Desktop/notes.txt": {
            "content": (
                "Laptop refresh notes - WIN01\r\n"
                "----------------------------\r\n"
                "CorpMaintenance (SYSTEM, every 5 minutes) runs\r\n"
                "C:\\ProgramData\\Corp\\maintenance.ps1 through powershell.exe.\r\n"
                "The file is still writable by the service accounts - ask IT to\r\n"
                "lock it down after the rollout.\r\n"
                "\r\n"
                "Admin proof files are on Administrator's desktop and under\r\n"
                "C:\\Windows\\System32\\config (SAM).\r\n"
            ),
            "min": 0,
            "wmin": 2,
        },
        "C:/ProgramData/Corp/maintenance.ps1": {
            "content": (
                "# Corp endpoint maintenance script\r\n"
                "# owner: CORP\\itadmin\r\n"
                "# runs as: NT AUTHORITY\\SYSTEM (scheduled task CorpMaintenance)\r\n"
                "# no-op placeholder - replace with endpoint maintenance tasks\r\n"
            ),
            "min": 0,
            "wmin": 1,
        },
        "C:/Users/Administrator/Desktop/system.txt": {
            "content": WIN01_SYSTEM + "\n",
            "min": 2,
            "wmin": 2,
        },
        "C:/Windows/System32/config/SAM": {
            "content": SAM_DUMP,
            "min": 2,
            "wmin": 2,
        },
    }
    win01_state = make_win_state(
        "win01",
        "10.66.10.14",
        "WIN01",
        "Microsoft Windows 10 Pro",
        {
            "svc_deploy": {
                "display": "corp\\svc_deploy",
                "role": 1,
                "passwordHash": SVC_PASSWORD_HASH,
                "ntHash": SVC_NT_HASH,
                "home": "C:\\Users\\svc_deploy",
            },
            "administrator": {
                "display": "corp\\administrator",
                "role": 2,
                "passwordHash": ADMIN_PASSWORD_HASH,
                "ntHash": ADMIN_NT_HASH,
                "home": "C:\\Users\\Administrator",
            },
        },
        win01_files,
        [
            "C:\\",
            "C:\\Users",
            "C:\\Users\\svc_deploy",
            "C:\\Users\\svc_deploy\\Desktop",
            "C:\\Users\\Administrator",
            "C:\\Users\\Administrator\\Desktop",
            "C:\\ProgramData",
            "C:\\ProgramData\\Corp",
            "C:\\Windows",
            "C:\\Windows\\System32",
            "C:\\Windows\\System32\\config",
        ],
        [
            {
                "name": "CorpMaintenance",
                "path": "\\CorpMaintenance",
                "runAs": "NT AUTHORITY\\SYSTEM",
                "action": "powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\\ProgramData\\Corp\\maintenance.ps1",
                "schedule": "Every 5 minutes",
                "author": "CORP\\itadmin",
                "state": "Ready",
                "script": "C:\\ProgramData\\Corp\\maintenance.ps1",
            },
            {
                "name": "OneDrive Standalone Update Task",
                "path": "\\OneDrive Standalone Update Task",
                "runAs": "CORP\\svc_deploy",
                "action": "%localappdata%\\Microsoft\\OneDrive\\OneDriveStandaloneUpdater.exe",
                "schedule": "Daily",
                "author": "CORP\\svc_deploy",
                "state": "Ready",
            },
        ],
        [
            {"name": "Spooler", "display": "Print Spooler", "state": "Running", "start": "Automatic", "bin": "C:\\Windows\\System32\\spoolsv.exe"},
            {"name": "W32Time", "display": "Windows Time", "state": "Running", "start": "Manual", "bin": "C:\\Windows\\System32\\svchost.exe -k LocalServiceNetworkRestricted"},
            {"name": "WinRM", "display": "Windows Remote Management (WS-Management)", "state": "Running", "start": "Automatic", "bin": "C:\\Windows\\System32\\svchost.exe -k NetworkService"},
            {"name": "CorpAgent", "display": "Asterion Endpoint Agent", "state": "Running", "start": "Automatic", "bin": "C:\\Program Files\\Asterion Agent\\agent.exe --service"},
        ],
    )
    write_file("/srv/win01/state.json", json.dumps(win01_state, indent=1), win01_uid, win01_gid, 0o600)

    # WIN02 state.
    win02_files = {
        "C:/Users/Administrator/Desktop/root.txt": {
            "content": FLAG + "\n",
            "min": 2,
            "wmin": 2,
        },
        "C:/Users/Administrator/Desktop/admin-notes.txt": {
            "content": (
                "WIN02 management server\r\n"
                "-----------------------\r\n"
                "Password logons are disabled on this host; WinRM accepts the\r\n"
                "local Administrator NT hash only (pass-the-hash).\r\n"
                "The local Administrator hash is shared with the gold image and\r\n"
                "with WIN01 - rotate the image, not a single host.\r\n"
                "Final engagement proof: C:\\Users\\Administrator\\Desktop\\root.txt\r\n"
            ),
            "min": 2,
            "wmin": 2,
        },
        "C:/ProgramData/Corp/maintenance.ps1": {
            "content": (
                "# Corp management server maintenance script\r\n"
                "# owner: CORP\\itadmin\r\n"
                "# runs as: NT AUTHORITY\\SYSTEM (scheduled task CorpMaintenance)\r\n"
                "# no-op placeholder - replace with endpoint maintenance tasks\r\n"
            ),
            "min": 0,
            "wmin": 1,
        },
    }
    win02_state = make_win_state(
        "win02",
        "10.66.10.15",
        "WIN02",
        "Microsoft Windows Server 2019 Standard",
        {
            "administrator": {
                "display": "corp\\administrator",
                "role": 2,
                "passwordHash": "",
                "ntHash": ADMIN_NT_HASH,
                "home": "C:\\Users\\Administrator",
            },
        },
        win02_files,
        [
            "C:\\",
            "C:\\Users",
            "C:\\Users\\Administrator",
            "C:\\Users\\Administrator\\Desktop",
            "C:\\ProgramData",
            "C:\\ProgramData\\Corp",
            "C:\\Windows",
            "C:\\Windows\\System32",
            "C:\\Windows\\System32\\config",
        ],
        [
            {
                "name": "CorpBackup",
                "path": "\\CorpBackup",
                "runAs": "NT AUTHORITY\\SYSTEM",
                "action": "C:\\Program Files\\Asterion Backup\\backup.exe /quiet",
                "schedule": "Daily 02:00",
                "author": "CORP\\itadmin",
                "state": "Ready",
            },
        ],
        [
            {"name": "Spooler", "display": "Print Spooler", "state": "Running", "start": "Automatic", "bin": "C:\\Windows\\System32\\spoolsv.exe"},
            {"name": "W32Time", "display": "Windows Time", "state": "Running", "start": "Manual", "bin": "C:\\Windows\\System32\\svchost.exe -k LocalServiceNetworkRestricted"},
            {"name": "WinRM", "display": "Windows Remote Management (WS-Management)", "state": "Running", "start": "Automatic", "bin": "C:\\Windows\\System32\\svchost.exe -k NetworkService"},
        ],
    )
    write_file("/srv/win02/state.json", json.dumps(win02_state, indent=1), win02_uid, win02_gid, 0o600)

    sys.stdout.write("seed: proofs and WinRM state ready\n")


if __name__ == "__main__":
    main()
