#!/usr/bin/env python3
"""Loopback search service for the LaserCorp build host.

Apache Solr during development listened on a local unix socket only. The mock
keeps the two endpoints the feed engine can reach: a config update that turns
on the Velocity response writer and a select endpoint that renders a custom
template.
"""

import os
import re
import signal
import socketserver
import subprocess
import sys
import threading
import time
from urllib.parse import parse_qs, urlsplit

SOCKET_PATH = "/run/solr/solr.sock"
ENABLED_CORES = set()
LOCK = threading.Lock()


def send_response(conn, status, body, content_type="application/json"):
    reasons = {200: "OK", 400: "Bad Request", 404: "Not Found", 500: "Error"}
    head = (
        "HTTP/1.1 %d %s\r\n"
        "Content-Type: %s\r\n"
        "Content-Length: %d\r\n"
        "Connection: close\r\n"
        "\r\n"
        % (status, reasons.get(status, "OK"), content_type, len(body))
    ).encode("latin-1")
    try:
        conn.sendall(head + body)
    except OSError:
        pass


def read_request(conn):
    conn.settimeout(0.35)
    chunks = []
    total = 0
    expected = None
    header_done = False
    while total < 262144:
        try:
            chunk = conn.recv(4096)
        except OSError:
            break
        if not chunk:
            break
        chunks.append(chunk)
        total += len(chunk)
        data = b"".join(chunks)
        if not header_done and b"\r\n\r\n" in data:
            header_done = True
            head, _, _body = data.partition(b"\r\n\r\n")
            match = re.search(rb"content-length\s*:\s*(\d+)", head, re.I)
            if match:
                expected = int(match.group(1))
        if header_done:
            _, _, body = data.partition(b"\r\n\r\n")
            if expected is not None and len(body) >= expected:
                break
    return b"".join(chunks)


def run_command(command):
    env = {
        "HOME": "/home/solr",
        "USER": "solr",
        "LOGNAME": "solr",
        "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        "SHELL": "/bin/bash",
        "TERM": "xterm-256color",
        "LANG": "C.UTF-8",
    }
    try:
        subprocess.Popen(
            ["/bin/bash", "-c", command],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            cwd="/tmp",
            env=env,
            start_new_session=True,
        )
    except Exception:
        pass


def handle_request(conn):
    raw = read_request(conn)
    if not raw:
        return
    head = raw.split(b"\r\n\r\n", 1)[0].decode("latin-1", "replace")
    body = raw.split(b"\r\n\r\n", 1)[1] if b"\r\n\r\n" in raw else b""
    lines = head.split("\r\n")
    if not lines:
        return
    parts = lines[0].split()
    if len(parts) < 2:
        send_response(conn, 400, b'{"error":"bad request"}')
        return
    method = parts[0].upper()
    target = parts[1]
    split = urlsplit(target)
    path = split.path
    match = re.match(r"^/solr/([^/]+)/(config|select)/?$", path)
    if match and method == "POST" and match.group(2) == "config":
        core = match.group(1)
        text = body.decode("latin-1", "replace")
        if "VelocityResponseWriter" in text or "resource.loader.enabled" in text:
            with LOCK:
                ENABLED_CORES.add(core)
            send_response(conn, 200, b'{"responseHeader":{"status":0,"QTime":1}}')
        else:
            send_response(conn, 400, b'{"error":{"msg":"unknown config"}}')
        return
    if match and method == "GET" and match.group(2) == "select":
        core = match.group(1)
        params = parse_qs(split.query, keep_blank_values=True)
        template = ""
        if params.get("v.template", [""])[0] == "custom":
            template = params.get("v.template.custom", [""])[0]
        with LOCK:
            enabled = core in ENABLED_CORES
        if enabled and template:
            exec_match = re.search(r"\.exec\(\s*(['\"])(.*?)\1\s*\)", template, re.S)
            if exec_match:
                run_command(exec_match.group(2))
                time.sleep(0.25)
        send_response(conn, 200, b'{"responseHeader":{"status":0,"QTime":3}}')
        return
    send_response(conn, 200, b"LaserCorp search service", "text/plain")


class Handler(socketserver.BaseRequestHandler):
    def handle(self):
        try:
            handle_request(self.request)
        except Exception:
            pass


class Server(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True


def main():
    directory = os.path.dirname(SOCKET_PATH)
    if directory:
        os.makedirs(directory, exist_ok=True)
    try:
        os.unlink(SOCKET_PATH)
    except OSError:
        pass
    server = Server(SOCKET_PATH, Handler)
    try:
        os.chmod(SOCKET_PATH, 0o600)
    except OSError:
        pass
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    try:
        server.serve_forever()
    except (KeyboardInterrupt, SystemExit):
        pass
    finally:
        server.server_close()
        try:
            os.unlink(SOCKET_PATH)
        except OSError:
            pass


if __name__ == "__main__":
    main()
