#!/usr/bin/env python3
# WinRM emulator for the SCJPT range Windows hosts. It exposes the four
# endpoints the range evil-winrm client uses (/wsman/auth, /wsman/exec,
# /wsman/put, /wsman/get) over a small virtual Windows filesystem kept in
# state.json. Files carry a minimum role for reading and writing so the service
# account cannot read Administrator-only proofs.
import base64
import hashlib
import json
import os
import secrets
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

STATE_PATH = sys.argv[1] if len(sys.argv) > 1 else "/srv/win01/state.json"
LOCK = threading.RLock()
TOKENS = {}
RUNNING_TASK = False
STATE = {}

PATH_FLAGS = {"-path", "--path", "-literalpath", "-filepath"}
VALUE_FLAGS = {
    "-encoding", "-erroraction", "-totalcount", "-tail", "-delimiter",
    "-head", "-first", "-last", "-stream", "-filter", "-include",
    "-exclude", "-itemtype", "-name", "-value", "-inputobject",
}


def save_state(state):
    try:
        tmp = STATE_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(state, fh, indent=1)
        os.chmod(tmp, 0o600)
        os.replace(tmp, STATE_PATH)
    except OSError:
        pass


def win_norm(path, cwd="C:\\"):
    p = (path or "").strip().strip('"').replace("/", "\\")
    if not p:
        p = cwd
    if len(p) >= 2 and p[1] == ":":
        drive = p[0].upper()
        rest = p[2:]
    else:
        drive = cwd[0].upper() if len(cwd) >= 2 and cwd[1] == ":" else "C"
        if p.startswith("\\"):
            rest = p
        else:
            rest = cwd[2:] + "\\" + p
    parts = []
    for seg in rest.split("\\"):
        if seg == "" or seg == ".":
            continue
        if seg == "..":
            if parts:
                parts.pop()
            continue
        parts.append(seg)
    return drive + ":\\" + "\\".join(parts)


def win_parent(path):
    p = win_norm(path)
    if len(p) <= 3:
        return p
    idx = p.rfind("\\")
    parent = p[:idx]
    if len(parent) == 2:
        parent += "\\"
    return parent


def win_name(path):
    p = win_norm(path)
    if len(p) <= 3:
        return p
    return p.rsplit("\\", 1)[-1]


def find_key(files, path):
    low = path.lower()
    for key in files:
        if key.lower() == low:
            return key
    return None


def is_dir(state, path):
    low = win_norm(path).lower().rstrip("\\")
    for d in state.get("dirs", []):
        if d.lower().rstrip("\\") == low:
            return True
    prefix = low + "\\"
    for f in state.get("files", {}):
        if f.lower().startswith(prefix):
            return True
    return False


def ensure_dirs(state, path):
    p = win_norm(path)
    while True:
        if not is_dir(state, p):
            state.setdefault("dirs", []).append(p)
        parent = win_parent(p)
        if parent.lower() == p.lower():
            break
        p = parent


def write_virtual(state, path, content, role, append=False):
    path = win_norm(path)
    key = find_key(state.get("files", {}), path)
    if key is not None:
        meta = state["files"][key]
        if role < int(meta.get("wmin", 0)):
            return "Access is denied."
        if append:
            meta["content"] = meta.get("content", "") + content
        else:
            meta["content"] = content
    else:
        parent = win_parent(path)
        if not is_dir(state, parent):
            ensure_dirs(state, parent)
        state.setdefault("files", {})[path] = {
            "content": content,
            "min": 0,
            "wmin": 0,
        }
    save_state(state)
    return None


def tokenize(line):
    tokens = []
    cur = ""
    quote = None
    for ch in line:
        if quote:
            if ch == quote:
                quote = None
            else:
                cur += ch
        elif ch in ("'", '"'):
            quote = ch
        elif ch.isspace():
            if cur:
                tokens.append(cur)
                cur = ""
        else:
            cur += ch
    if cur or quote is not None:
        tokens.append(cur)
    return tokens


def split_statements(text):
    stmts = []
    cur = ""
    quote = None
    for ch in text:
        if quote:
            cur += ch
            if ch == quote:
                quote = None
        elif ch in ("'", '"'):
            quote = ch
            cur += ch
        elif ch in (";", "\n", "\r"):
            if cur.strip():
                stmts.append(cur.strip())
            cur = ""
        else:
            cur += ch
    if cur.strip():
        stmts.append(cur.strip())
    return stmts


def extract_redirect(line):
    quote = None
    i = 0
    while i < len(line):
        ch = line[i]
        if quote:
            if ch == quote:
                quote = None
        elif ch in ("'", '"'):
            quote = ch
        elif ch == ">":
            append = i + 1 < len(line) and line[i + 1] == ">"
            start = i + (2 if append else 1)
            target = line[start:].strip()
            if target.startswith("&"):
                i += 1
                continue
            if len(target) >= 2 and target[0] in ("'", '"') and target[-1] == target[0]:
                target = target[1:-1]
            else:
                pieces = target.split()
                target = pieces[0] if pieces else ""
            return line[:i].rstrip(), target, append
        i += 1
    return line, None, False


def parse_path(tokens, default):
    path = None
    i = 1
    while i < len(tokens):
        t = tokens[i]
        tl = t.lower()
        if tl in PATH_FLAGS and i + 1 < len(tokens):
            path = tokens[i + 1]
            i += 2
            continue
        if tl in VALUE_FLAGS and i + 1 < len(tokens):
            i += 2
            continue
        if t.startswith("-"):
            i += 1
            continue
        if tl in ("/a", "/s", "/b"):
            i += 1
            continue
        if path is None:
            path = t
        i += 1
    return path or default


def is_maint(path):
    return win_norm(path).lower().endswith("\\programdata\\corp\\maintenance.ps1")


def after_write(state, path):
    if is_maint(path):
        run_maintenance(state)


def run_maintenance(state):
    global RUNNING_TASK
    if RUNNING_TASK:
        return
    key = find_key(state.get("files", {}), "C:\\ProgramData\\Corp\\maintenance.ps1")
    if key is None:
        return
    content = state["files"][key].get("content", "")
    RUNNING_TASK = True
    try:
        system = {
            "user_key": "system",
            "role": 2,
            "display": "nt authority\\system",
            "home": "C:\\Windows\\System32",
            "cwd": "C:\\Windows\\System32",
        }
        for stmt in split_statements(content):
            if stmt.startswith("#"):
                continue
            run_line(state, system, stmt)
    finally:
        RUNNING_TASK = False


def blank_tuple(sess):
    return "", "", 0, sess["cwd"]


def run_whoami(state, sess, tokens):
    if sess["user_key"] == "system":
        ident = "nt authority\\system"
    else:
        ident = state["users"][sess["user_key"]].get("display", sess["user_key"])
    if len(tokens) > 1:
        mode = tokens[1].lower()
        if "priv" in mode:
            if sess["role"] >= 2:
                rows = [
                    ("SeIncreaseQuotaPrivilege", "Adjust memory quotas for a process"),
                    ("SeSecurityPrivilege", "Manage auditing and security log"),
                    ("SeTakeOwnershipPrivilege", "Take ownership of files or other objects"),
                    ("SeLoadDriverPrivilege", "Load and unload device drivers"),
                    ("SeBackupPrivilege", "Back up files and directories"),
                    ("SeRestorePrivilege", "Restore files and directories"),
                    ("SeImpersonatePrivilege", "Create a token object"),
                    ("SeDebugPrivilege", "Debug programs"),
                    ("SeSystemEnvironmentPrivilege", "Modify firmware environment values"),
                    ("SeChangeNotifyPrivilege", "Bypass traverse checking"),
                    ("SeUndockPrivilege", "Remove computer from docking station"),
                ]
            else:
                rows = [
                    ("SeShutdownPrivilege", "Shut down the system"),
                    ("SeChangeNotifyPrivilege", "Bypass traverse checking"),
                    ("SeUndockPrivilege", "Remove computer from docking station"),
                    ("SeIncreaseWorkingSetPrivilege", "Increase a process working set"),
                    ("SeTimeZonePrivilege", "Change the time zone"),
                ]
            out = [
                "",
                "PRIVILEGES INFORMATION",
                "----------------------",
                "",
                "Privilege Name                Description                          State",
                "============================= ==================================== ========",
            ]
            for name, desc in rows:
                state_txt = "Enabled" if name == "SeChangeNotifyPrivilege" else "Disabled"
                out.append("%-29s %-36s %s" % (name, desc, state_txt))
            out.append("")
            return "\n".join(out), "", 0, sess["cwd"]
        if "group" in mode:
            groups = [
                "*BUILTIN\\Administrators" if sess["role"] >= 2 else "*BUILTIN\\Users",
                "*BUILTIN\\Remote Management Users",
                "*Everyone",
                "*NT AUTHORITY\\Authenticated Users",
                "*NT AUTHORITY\\INTERACTIVE",
                "*CONSOLE LOGON",
                "*CORP\\Domain Users",
            ]
            out = [
                "",
                "GROUP INFORMATION",
                "-----------------",
                "",
                "Group Name                             Type             Attributes",
                "====================================== ================ ==============================",
            ]
            for g in groups:
                kind = "Alias" if g.startswith("*BUILTIN") else "Group"
                out.append("%-38s %-16s Mandatory group, Enabled by default, Enabled group" % (g, kind))
            out.append("")
            return "\n".join(out), "", 0, sess["cwd"]
        if "all" in mode:
            out = "USER INFORMATION\n----------------\nUser Name        SID\n%s \\S-1-5-21-1192044011-3902177102-1763021474-1001\n" % ident
            return out, "", 0, sess["cwd"]
    return ident + "\n", "", 0, sess["cwd"]


def run_dir(state, sess, tokens):
    target = parse_path(tokens, sess["cwd"])
    path = win_norm(target, sess["cwd"])
    files = state.get("files", {})
    role = sess["role"]
    key = find_key(files, path)
    if key is not None:
        meta = files[key]
        if role < int(meta.get("min", 0)):
            return "", "Access is denied.\n", 1, sess["cwd"]
        name = win_name(key)
        size = len(meta.get("content", "").encode("utf-8", errors="replace"))
        out = "\n Directory of %s\n\n12/18/2026  09:14 AM %10d %s\n" % (win_parent(key), size, name)
        return out, "", 0, sess["cwd"]
    if not is_dir(state, path):
        return "", "File Not Found\n", 1, sess["cwd"]
    low = path.lower().rstrip("\\")
    entries = []
    seen = set()
    for d in state.get("dirs", []):
        if win_parent(d).lower().rstrip("\\") == low:
            name = win_name(d)
            if name and name.lower() not in seen:
                seen.add(name.lower())
                entries.append((True, name, 0))
    for f, meta in files.items():
        if win_parent(f).lower().rstrip("\\") == low:
            if role < int(meta.get("min", 0)):
                continue
            name = win_name(f)
            if name.lower() in seen:
                continue
            seen.add(name.lower())
            entries.append((False, name, len(meta.get("content", "").encode("utf-8", errors="replace"))))
    entries.sort(key=lambda e: (not e[0], e[1].lower()))
    out = ["", " Directory of %s" % path, ""]
    for isdir, name, size in entries:
        if isdir:
            out.append("12/18/2026  09:00 AM    <DIR>          %s" % name)
        else:
            out.append("12/18/2026  09:14 AM %10d %s" % (size, name))
    out.append("")
    return "\n".join(out), "", 0, sess["cwd"]


def run_cd(state, sess, tokens):
    if len(tokens) < 2:
        return sess["cwd"] + "\n", "", 0, sess["cwd"]
    arg = tokens[1]
    if arg == "~":
        arg = sess["home"]
    if len(arg) == 2 and arg[1] == ":":
        new = arg[0].upper() + ":\\"
    else:
        new = win_norm(arg, sess["cwd"])
    return "", "", 0, new


def run_type(state, sess, tokens):
    target = parse_path(tokens, sess["cwd"])
    path = win_norm(target, sess["cwd"])
    key = find_key(state.get("files", {}), path)
    if key is None:
        if is_dir(state, path):
            return "", "Access is denied.\n", 1, sess["cwd"]
        return "", "The system cannot find the path specified.\n", 1, sess["cwd"]
    meta = state["files"][key]
    if sess["role"] < int(meta.get("min", 0)):
        return "", "Access is denied.\n", 1, sess["cwd"]
    content = meta.get("content", "")
    if content and not content.endswith("\n"):
        content += "\n"
    return content, "", 0, sess["cwd"]


def parse_set_content(tokens):
    path = None
    value = None
    append = False
    newline = True
    i = 1
    positional = []
    while i < len(tokens):
        t = tokens[i]
        tl = t.lower()
        if tl in ("-path", "-literalpath", "-filepath"):
            if i + 1 < len(tokens):
                path = tokens[i + 1]
                i += 2
                continue
            i += 1
            continue
        if tl in ("-value", "-inputobject"):
            if i + 1 < len(tokens):
                value = tokens[i + 1]
                i += 2
                continue
            i += 1
            continue
        if tl == "-append":
            append = True
            i += 1
            continue
        if tl == "-nonewline":
            newline = False
            i += 1
            continue
        if tl in ("-encoding", "-erroraction", "-stream"):
            i += 2
            continue
        if t.startswith("-"):
            i += 1
            continue
        positional.append(t)
        i += 1
    if path is None and positional:
        path = positional.pop(0)
    if value is None:
        value = positional[0] if positional else ""
    return path, value, append, newline


def run_set_content(state, sess, tokens, force_append=False):
    path, value, append, newline = parse_set_content(tokens)
    if not path:
        return "", "Set-Content : Missing a path.\n", 1, sess["cwd"]
    dest = win_norm(path, sess["cwd"])
    if newline and value != "" and not value.endswith("\n"):
        value += "\n"
    msg = write_virtual(state, dest, value, sess["role"], append=append or force_append)
    if msg:
        return "", "Set-Content : %s\n" % msg, 1, sess["cwd"]
    after_write(state, dest)
    return "", "", 0, sess["cwd"]


def run_copy(state, sess, tokens):
    path = None
    dest = None
    positional = []
    i = 1
    while i < len(tokens):
        t = tokens[i]
        tl = t.lower()
        if tl in ("-path", "-literalpath") and i + 1 < len(tokens):
            path = tokens[i + 1]
            i += 2
            continue
        if tl == "-destination" and i + 1 < len(tokens):
            dest = tokens[i + 1]
            i += 2
            continue
        if tl in ("-erroraction", "-filter", "-include", "-exclude") and i + 1 < len(tokens):
            i += 2
            continue
        if t.startswith("-"):
            i += 1
            continue
        positional.append(t)
        i += 1
    if path is None and positional:
        path = positional.pop(0)
    if dest is None and positional:
        dest = positional.pop(0)
    if not path or not dest:
        return "", "Copy-Item : Missing source or destination path.\n", 1, sess["cwd"]
    src = win_norm(path, sess["cwd"])
    key = find_key(state.get("files", {}), src)
    if key is None:
        if is_dir(state, src):
            return "", "Copy-Item : The item is a container and cannot be copied.\n", 1, sess["cwd"]
        return "", "Copy-Item : Cannot find path '%s' because it does not exist.\n" % src, 1, sess["cwd"]
    meta = state["files"][key]
    if sess["role"] < int(meta.get("min", 0)):
        return "", "Copy-Item : Access to the path '%s' is denied.\n" % src, 1, sess["cwd"]
    dst = win_norm(dest, sess["cwd"])
    if is_dir(state, dst) or dest.endswith("\\") or dest.endswith("/"):
        dst = win_norm(dst.rstrip("\\") + "\\" + win_name(key))
    msg = write_virtual(state, dst, meta.get("content", ""), sess["role"], append=False)
    if msg:
        return "", "Copy-Item : %s\n" % msg, 1, sess["cwd"]
    after_write(state, dst)
    return "", "", 0, sess["cwd"]


def run_remove(state, sess, tokens):
    target = parse_path(tokens, sess["cwd"])
    path = win_norm(target, sess["cwd"])
    key = find_key(state.get("files", {}), path)
    if key is None:
        if is_dir(state, path):
            return "", "Remove-Item : Access is denied.\n", 1, sess["cwd"]
        return "", "Remove-Item : Cannot find path '%s' because it does not exist.\n" % path, 1, sess["cwd"]
    meta = state["files"][key]
    if sess["role"] < int(meta.get("wmin", 0)):
        return "", "Remove-Item : Access to the path '%s' is denied.\n" % path, 1, sess["cwd"]
    del state["files"][key]
    save_state(state)
    return "", "", 0, sess["cwd"]


def run_mkdir(state, sess, tokens):
    target = parse_path(tokens, sess["cwd"])
    path = win_norm(target, sess["cwd"])
    if not is_dir(state, path):
        state.setdefault("dirs", []).append(path)
        save_state(state)
    return "", "", 0, sess["cwd"]


def run_net(state, sess, tokens):
    args = [t.lower() for t in tokens[1:]]
    users = state.get("users", {})
    if not args:
        return "The syntax of this command is:\n\nNET [ ACCOUNTS | COMPUTER | CONFIG | CONTINUE | FILE | GROUP | HELP |\n      HELPMSG | LOCALGROUP | SESSION | SHARE | START | STATISTICS | STOP | TIME | USE | USER | VIEW ]\n", "", 1, sess["cwd"]
    sub = args[0]
    if sub in ("user", "users"):
        if len(args) == 1:
            names = "    ".join(state["users"].keys())
            out = [
                "",
                "User accounts for \\\\%s" % state["hostname"],
                "",
                "-------------------------------------------------------------------------------",
                names,
                "The command completed successfully.",
                "",
            ]
            return "\n".join(out), "", 0, sess["cwd"]
        name = tokens[2].lower().split("\\")[-1]
        for key, u in users.items():
            if key.lower() == name:
                out = (
                    "User name                    %s\n"
                    "Full Name                    %s\n"
                    "Account active               Yes\n"
                    "Local Group Memberships      %s\n"
                    "The command completed successfully.\n"
                    % (key, key, "Administrators" if u.get("role", 1) >= 2 else "Users")
                )
                return out, "", 0, sess["cwd"]
        return "", "The user name could not be found.\n\nMore help is available by typing NET HELPMSG 2221.\n", 2, sess["cwd"]
    if sub in ("localgroup", "group", "groups"):
        if len(args) == 1:
            out = [
                "",
                "Aliases for \\\\%s" % state["hostname"],
                "",
                "-------------------------------------------------------------------------------",
                "Administrators",
                "Remote Management Users",
                "Users",
                "The command completed successfully.",
                "",
            ]
            return "\n".join(out), "", 0, sess["cwd"]
        group = args[1]
        if "admin" in group:
            names = [k for k, u in users.items() if u.get("role", 1) >= 2]
            members = "\n".join(names)
            out = (
                "Alias name     Administrators\n"
                "Comment        Administrators have complete and unrestricted access to the computer/domain\n\n"
                "Members\n\n"
                "-------------------------------------------------------------------------------\n"
                + members + "\n"
                "The command completed successfully.\n"
            )
            return out, "", 0, sess["cwd"]
        if "remote" in group or "users" in group:
            names = list(users.keys())
            out = (
                "Alias name     %s\n\nMembers\n\n"
                "-------------------------------------------------------------------------------\n" % group.title()
                + "\n".join(names)
                + "\nThe command completed successfully.\n"
            )
            return out, "", 0, sess["cwd"]
        return "", "The specified local group does not exist.\n", 2, sess["cwd"]
    return "", "The syntax of this command is incorrect.\n", 1, sess["cwd"]


def run_reg(state, sess, tokens):
    if len(tokens) < 3:
        return "", "ERROR: Invalid syntax.\nType \"REG QUERY /?\" for usage.\n", 1, sess["cwd"]
    sub = tokens[1].lower()
    key = tokens[2].lower()
    if sub == "query":
        if "sam" in key:
            if sess["role"] < 2:
                return "", "ERROR: Access is denied.\n", 1, sess["cwd"]
            return (
                "\nHKEY_LOCAL_MACHINE\\SAM\n"
                "    (hive is readable as SYSTEM; export it with reg save)\n\n"
            ), "", 0, sess["cwd"]
        if "system" in key:
            return (
                "\nHKEY_LOCAL_MACHINE\\SYSTEM\n"
                "    ComputerName    REG_SZ    %s\n\n" % state["hostname"]
            ), "", 0, sess["cwd"]
        if "software" in key:
            return "\nHKEY_LOCAL_MACHINE\\SOFTWARE\n    (default)\n\n", "", 0, sess["cwd"]
        return "", "ERROR: The system was unable to find the specified registry key or value.\n", 1, sess["cwd"]
    if sub == "save":
        if len(tokens) < 4:
            return "", "ERROR: Invalid syntax.\nUsage: REG SAVE KeyName FileName\n", 1, sess["cwd"]
        hive = tokens[2].lower()
        dest = tokens[3]
        if "sam" in hive:
            if sess["role"] < 2:
                return "", "ERROR: Access is denied.\n", 1, sess["cwd"]
            skey = find_key(state.get("files", {}), "C:\\Windows\\System32\\config\\SAM")
            content = state["files"][skey]["content"] if skey else ""
        elif "system" in hive:
            content = "Windows Registry Editor Version 5.00\n\n[HKEY_LOCAL_MACHINE\\SYSTEM]\n\"ComputerName\"=\"%s\"\n" % state["hostname"]
        else:
            return "", "ERROR: The system was unable to find the specified registry key or value.\n", 1, sess["cwd"]
        dst = win_norm(dest, sess["cwd"])
        msg = write_virtual(state, dst, content, sess["role"], append=False)
        if msg:
            return "", "ERROR: %s\n" % msg, 1, sess["cwd"]
        after_write(state, dst)
        return "The operation completed successfully.\n", "", 0, sess["cwd"]
    return "", "ERROR: Invalid syntax.\n", 1, sess["cwd"]


def find_task(state, name):
    clean = name.lower().lstrip("\\")
    if clean.endswith(".ps1"):
        pass
    for task in state.get("tasks", []):
        candidates = {task.get("name", "").lower().lstrip("\\"), task.get("path", "").lower().lstrip("\\")}
        if clean in candidates:
            return task
    return None


def run_schtasks(state, sess, tokens):
    args = [t.lower() for t in tokens[1:]]
    if not args or "/query" in args or "query" in args:
        tn = None
        if "/tn" in args:
            idx = args.index("/tn")
            if idx + 1 < len(tokens) - 1:
                tn = tokens[idx + 2]
        if tn:
            task = find_task(state, tn)
            if task is None:
                return "", "ERROR: The system cannot find the file specified.\n", 1, sess["cwd"]
            out = [
                "",
                "Folder: \\",
                "HostName:                             %s" % state["hostname"],
                "TaskName:                             %s" % task.get("path", "\\" + task["name"]),
                "Author:                               %s" % task.get("author", "CORP\\itadmin"),
                "Run As User:                          %s" % task.get("runAs", "NT AUTHORITY\\SYSTEM"),
                "Status:                               %s" % task.get("state", "Ready"),
                "Schedule Type:                        %s" % task.get("schedule", "On demand"),
                "Task To Run:                          %s" % task.get("action", ""),
                "",
            ]
            return "\n".join(out), "", 0, sess["cwd"]
        out = ["", "Folder: \\", ""]
        for task in state.get("tasks", []):
            out.append("%-45s %-18s %s" % (task.get("path", "\\" + task["name"]), task.get("state", "Ready"), task.get("schedule", "")))
        out.append("")
        return "\n".join(out), "", 0, sess["cwd"]
    return "", "ERROR: Invalid argument/option.\n", 1, sess["cwd"]


def run_sc(state, sess, tokens):
    args = [t.lower() for t in tokens[1:]]
    services = state.get("services", [])
    if not args:
        return "", "DESCRIPTION:\n        SC is a command line program used for communicating with the Service Control Manager.\n", 1, sess["cwd"]
    if args[0] == "query":
        lines = []
        for svc in services:
            lines.extend([
                "SERVICE_NAME: %s" % svc["name"],
                "        TYPE               : 10  WIN32_OWN_PROCESS",
                "        STATE              : 4  RUNNING" if svc.get("state") == "Running" else "        STATE              : 1  STOPPED",
                "        WIN32_EXIT_CODE    : 0  (0x0)",
                "",
            ])
        return "\n".join(lines) + "\n", "", 0, sess["cwd"]
    if args[0] == "qc" and len(tokens) > 2:
        name = tokens[2].lower()
        for svc in services:
            if svc["name"].lower() == name:
                out = (
                    "[SC] QueryServiceConfig SUCCESS\n\n"
                    "SERVICE_NAME: %s\n"
                    "        TYPE               : 10  WIN32_OWN_PROCESS\n"
                    "        START_TYPE         : 2   AUTO_START\n"
                    "        BINARY_PATH_NAME   : %s\n"
                    "        DISPLAY_NAME       : %s\n"
                    "        SERVICE_START_NAME : LocalSystem\n"
                    % (svc["name"], svc.get("bin", ""), svc.get("display", svc["name"]))
                )
                return out, "", 0, sess["cwd"]
        return "", "[SC] OpenService FAILED 1060:\n\nThe specified service does not exist as an installed service.\n", 1060, sess["cwd"]
    return "", "[SC] ControlService FAILED 5:\n\nAccess is denied.\n", 5, sess["cwd"]


def run_get_service(state, sess, tokens):
    lines = ["Status   Name               DisplayName",
             "------   ----               -----------"]
    for svc in state.get("services", []):
        status = "Running" if svc.get("state") == "Running" else "Stopped"
        lines.append("%-8s %-18s %s" % (status, svc["name"], svc.get("display", svc["name"])))
    return "\n".join(lines) + "\n", "", 0, sess["cwd"]


def run_tasklist(state, sess, tokens):
    rows = [
        ("System Idle Process", 0, "8", "0 K"),
        ("System", 4, "144", "1,024 K"),
        ("smss.exe", 352, "1,184", "1,024 K"),
        ("csrss.exe", 436, "2,560", "4,096 K"),
        ("wininit.exe", 540, "2,048", "4,096 K"),
        ("services.exe", 620, "8,192", "8,192 K"),
        ("lsass.exe", 636, "12,288", "12,288 K"),
        ("svchost.exe", 788, "9,216", "12,288 K"),
        ("spoolsv.exe", 1420, "6,144", "8,192 K"),
        ("svchost.exe", 1892, "7,168", "8,192 K"),
        ("agent.exe", 2260, "5,120", "8,192 K"),
        ("svchost.exe", 2410, "4,096", "6,144 K"),
    ]
    out = ["", "Image Name                     PID Session Name        Session#    Mem Usage",
           "========================= ======== ================ =========== ============"]
    for name, pid, sess_id, mem in rows:
        out.append("%-25s %8d Services                   0 %9s" % (name, pid, mem))
    out.append("")
    return "\n".join(out), "", 0, sess["cwd"]


def run_hostname(state, sess, tokens):
    return state["hostname"] + "\n", "", 0, sess["cwd"]


def run_ipconfig(state, sess, tokens):
    out = (
        "\nWindows IP Configuration\n\n"
        "Ethernet adapter Ethernet0:\n\n"
        "   Connection-specific DNS Suffix  . : corp.internal\n"
        "   IPv4 Address. . . . . . . . . . . : %s\n"
        "   Subnet Mask . . . . . . . . . . . : 255.255.255.0\n"
        "   Default Gateway . . . . . . . . . : 10.66.10.1\n\n" % state["host"]
    )
    return out, "", 0, sess["cwd"]


def run_systeminfo(state, sess, tokens):
    build = "17763" if "Server" in state.get("os", "") else "19045"
    out = (
        "\nHost Name:                 %s\n"
        "OS Name:                   %s\n"
        "OS Version:                10.0.%s N/A Build %s\n"
        "OS Manufacturer:           Microsoft Corporation\n"
        "Registered Owner:          Asterion Corp\n"
        "Product ID:                00330-80000-00000-AA123\n"
        "System Type:               x64-based PC\n"
        "Domain:                    CORP\n"
        "Logon Server:              \\\\%s\n"
        "Hotfix(s):                 3 Hotfix(s) Installed.\n"
        "Network Card(s):           1 NIC(s) Installed.\n"
        "                           [01]: Intel(R) PRO/1000 MT Network Connection\n"
        "                                 IP address(es): %s\n\n"
        % (state["hostname"], state.get("os", "Microsoft Windows 10 Pro"), build, build,
           "WIN02" if state["hostname"] != "WIN02" else "WIN02", state["host"])
    )
    return out, "", 0, sess["cwd"]


def unwrap_shell(tokens):
    i = 1
    while i < len(tokens):
        t = tokens[i]
        tl = t.lower()
        if tl in ("-command", "-c", "/c", "/k"):
            return " ".join(tokens[i + 1:])
        if tl in ("-enc", "-encodedcommand", "-e", "-ec"):
            if i + 1 < len(tokens):
                try:
                    raw = base64.b64decode(tokens[i + 1] + "===")
                    return raw.decode("utf-16le", errors="ignore")
                except Exception:
                    return ""
            return ""
        if tl in ("-noprofile", "-noninteractive", "-noexit", "-nologo", "-bypass", "-sta", "-mta"):
            i += 1
            continue
        if tl in ("-executionpolicy", "-ep", "-windowstyle", "-w", "-inputformat", "-outputformat"):
            i += 2
            continue
        if tl.startswith("-"):
            i += 1
            continue
        return " ".join(tokens[i:])
    return ""


HELP_TEXT = (
    "Supported commands on this WinRM endpoint:\n"
    "  whoami [/priv|/groups], hostname, ipconfig, systeminfo, ver, tasklist\n"
    "  dir/ls/Get-ChildItem, cd/Set-Location, pwd, type/cat/Get-Content\n"
    "  echo, Set-Content, Add-Content, Out-File, Copy-Item, Remove-Item, mkdir\n"
    "  net user, net localgroup, Get-LocalUser\n"
    "  sc query, sc qc, Get-Service, schtasks /query [/tn NAME /v], Get-ScheduledTask\n"
    "  reg query, reg save, powershell -Command/-Enc, cmd /c\n"
    "  exit, quit\n"
    "Note: output redirection (>, >>) is supported.\n"
)


def run_stmt(state, sess, stmt):
    tokens = tokenize(stmt)
    if not tokens:
        return blank_tuple(sess)
    cmd = tokens[0].lower()
    cwd = sess["cwd"]
    if cmd in ("help", "?"):
        return HELP_TEXT, "", 0, cwd
    if cmd in ("exit", "quit"):
        return "", "", 0, cwd
    if cmd in ("cls", "clear"):
        return "", "", 0, cwd
    if cmd == "whoami":
        return run_whoami(state, sess, tokens)
    if cmd == "hostname":
        return run_hostname(state, sess, tokens)
    if cmd == "ipconfig":
        return run_ipconfig(state, sess, tokens)
    if cmd == "systeminfo":
        return run_systeminfo(state, sess, tokens)
    if cmd in ("ver", "winver"):
        return "\nMicrosoft Windows [Version 10.0.17763.1234]\n", "", 0, cwd
    if cmd in ("get-date", "date", "time"):
        return time.strftime("%A, %B %d, %Y %I:%M:%S %p\n"), "", 0, cwd
    if cmd in ("dir", "ls", "gci", "get-childitem"):
        return run_dir(state, sess, tokens)
    if cmd in ("cd", "chdir", "set-location", "sl"):
        return run_cd(state, sess, tokens)
    if cmd in ("pwd", "get-location", "echo$pwd"):
        return cwd + "\n", "", 0, cwd
    if cmd in ("type", "cat", "gc", "get-content"):
        return run_type(state, sess, tokens)
    if cmd in ("echo", "write-output", "write-host"):
        if cmd == "echo" and tokens[0].lower() == "echo.":
            return "\n", "", 0, cwd
        text = " ".join(tokens[1:])
        return text + "\n", "", 0, cwd
    if cmd == "echo.":
        return "\n", "", 0, cwd
    if cmd == "set-content":
        return run_set_content(state, sess, tokens)
    if cmd == "out-file":
        return run_set_content(state, sess, tokens)
    if cmd == "add-content":
        return run_set_content(state, sess, tokens, force_append=True)
    if cmd in ("copy-item", "cp", "copy"):
        return run_copy(state, sess, tokens)
    if cmd in ("remove-item", "rm", "del", "erase"):
        return run_remove(state, sess, tokens)
    if cmd in ("mkdir", "md"):
        return run_mkdir(state, sess, tokens)
    if cmd == "new-item":
        lowered = [t.lower() for t in tokens]
        if "-itemtype" in lowered:
            idx = lowered.index("-itemtype")
            kind = tokens[idx + 1].lower() if idx + 1 < len(tokens) else ""
            if kind.startswith("dir"):
                return run_mkdir(state, sess, tokens)
        return run_set_content(state, sess, tokens)
    if cmd == "reg":
        return run_reg(state, sess, tokens)
    if cmd == "net" or cmd == "net1":
        return run_net(state, sess, tokens)
    if cmd in ("schtasks", "schtasks.exe"):
        return run_schtasks(state, sess, tokens)
    if cmd == "get-scheduledtask":
        return run_schtasks(state, sess, ["schtasks", "/query"] + tokens[1:])
    if cmd == "sc":
        return run_sc(state, sess, tokens)
    if cmd in ("get-service", "gsv"):
        return run_get_service(state, sess, tokens)
    if cmd in ("tasklist", "get-process", "gps"):
        return run_tasklist(state, sess, tokens)
    if cmd in ("get-localuser", "get-localgroup"):
        return run_net(state, sess, ["net", "user" if cmd == "get-localuser" else "localgroup"])
    if cmd in ("powershell", "powershell.exe", "pwsh", "pwsh.exe", "cmd", "cmd.exe"):
        inner = unwrap_shell(tokens)
        if not inner.strip():
            return "", "", 0, cwd
        return run_line(state, sess, inner)
    return "", "'%s' is not recognized as an internal or external command,\noperable program or batch file.\n" % tokens[0], 1, cwd


def run_line(state, sess, line):
    line = (line or "").strip()
    if not line or line.startswith("#"):
        return "", "", 0, sess["cwd"]
    line, redirect, append = extract_redirect(line)
    out_parts = []
    err_parts = []
    code = 0
    for stmt in split_statements(line):
        if stmt.startswith("#"):
            continue
        o, e, c, newcwd = run_stmt(state, sess, stmt)
        if o:
            out_parts.append(o)
        if e:
            err_parts.append(e)
        if c:
            code = c
        sess["cwd"] = newcwd
    out = "".join(out_parts)
    err = "".join(err_parts)
    if redirect:
        dest = win_norm(redirect, sess["cwd"])
        msg = write_virtual(state, dest, out, sess["role"], append=append)
        if msg:
            err = (err + ("\n" if err else "") + msg + "\n")
            code = code or 1
        else:
            after_write(state, dest)
        out = ""
    return out, err, code, sess["cwd"]


def authenticate(state, body):
    username = str(body.get("user", ""))
    password = body.get("password")
    nt_hash = body.get("hash")
    name = username.lower().split("\\")[-1].strip()
    key = None
    for candidate in state.get("users", {}):
        if candidate.lower() == name:
            key = candidate
            break
    if key is None:
        return None, "Access is denied."
    user = state["users"][key]
    ok = False
    if password is not None and user.get("passwordHash"):
        ok = hashlib.sha256(str(password).encode()).hexdigest() == user["passwordHash"].lower()
    if not ok and nt_hash:
        candidate = str(nt_hash).split(":")[-1].strip().lower()
        if user.get("ntHash") and candidate == user["ntHash"].lower():
            ok = True
    if not ok:
        return None, "Access is denied."
    token = secrets.token_hex(16)
    home = user.get("home") or "C:\\"
    TOKENS[token] = {
        "user_key": key,
        "role": int(user.get("role", 1)),
        "display": user.get("display", key),
        "home": home,
        "cwd": win_norm(home),
    }
    return token, None


class Handler(BaseHTTPRequestHandler):
    server_version = "Microsoft-HTTPAPI/2.0"
    sys_version = ""
    protocol_version = "HTTP/1.0"

    def log_message(self, *args):
        return

    def _json(self, payload, status=200):
        raw = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path.split("?")[0] in ("/", "/wsman", "/wsman/", "/healthz"):
            raw = ("%s WinRM endpoint (%s)\n" % (STATE.get("hostname", "WIN"), STATE.get("host", ""))).encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        self._json({"ok": False, "error": "Not found"}, 404)

    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length else b"{}"
            try:
                body = json.loads(raw.decode("utf-8") or "{}")
            except Exception:
                body = {}
            path = self.path.split("?")[0]
            if path == "/wsman/auth":
                token, err = authenticate(STATE, body)
                if err:
                    self._json({"ok": False, "error": err})
                    return
                sess = TOKENS[token]
                user = STATE["users"][sess["user_key"]]
                self._json({
                    "ok": True,
                    "token": token,
                    "user": sess["display"],
                    "role": sess["role"],
                    "hostname": STATE.get("hostname", ""),
                    "home": user.get("home", "C:\\"),
                })
                return
            token = body.get("token")
            with LOCK:
                sess = TOKENS.get(token)
                if sess is None:
                    self._json({"ok": False, "error": "Access is denied."})
                    return
                if path == "/wsman/exec":
                    command = str(body.get("command", ""))
                    out, err, code, cwd = run_line(STATE, sess, command)
                    self._json({
                        "ok": True,
                        "stdout": out,
                        "stderr": err,
                        "cwd": sess["cwd"],
                        "exit": code,
                    })
                    return
                if path == "/wsman/put":
                    path_in = str(body.get("path", ""))
                    try:
                        content = base64.b64decode(body.get("content_b64", "")).decode("utf-8", errors="replace")
                    except Exception:
                        self._json({"ok": False, "error": "Invalid file payload."})
                        return
                    if not path_in:
                        self._json({"ok": False, "error": "Missing path."})
                        return
                    dest = win_norm(path_in, sess["cwd"])
                    msg = write_virtual(STATE, dest, content, sess["role"], append=False)
                    if msg:
                        self._json({"ok": False, "error": msg})
                        return
                    after_write(STATE, dest)
                    self._json({"ok": True, "path": dest, "cwd": sess["cwd"]})
                    return
                if path == "/wsman/get":
                    path_in = str(body.get("path", ""))
                    dest = win_norm(path_in, sess["cwd"])
                    key = find_key(STATE.get("files", {}), dest)
                    if key is None:
                        self._json({"ok": False, "error": "The system cannot find the path specified."})
                        return
                    meta = STATE["files"][key]
                    if sess["role"] < int(meta.get("min", 0)):
                        self._json({"ok": False, "error": "Access is denied."})
                        return
                    encoded = base64.b64encode(meta.get("content", "").encode("utf-8", errors="replace")).decode()
                    self._json({"ok": True, "content_b64": encoded, "path": key})
                    return
                self._json({"ok": False, "error": "Not found"}, 404)
        except Exception as exc:
            try:
                self._json({"ok": False, "error": "Internal error: %s" % exc}, 500)
            except Exception:
                pass


def main():
    global STATE
    with open(STATE_PATH, "r", encoding="utf-8") as fh:
        STATE = json.load(fh)
    host = STATE.get("host", "10.66.10.14")
    server = ThreadingHTTPServer((host, 5985), Handler)
    server.daemon_threads = True
    server.serve_forever()


if __name__ == "__main__":
    main()
