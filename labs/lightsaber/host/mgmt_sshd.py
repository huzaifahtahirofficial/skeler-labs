#!/usr/bin/env python3
"""Management SSH endpoint for the LaserCorp build host.

The update routine logs in here as root with the legacy sync password. Every
authenticated request runs /tmp/clear.sh, regardless of the command the client
asked for, which is what the old maintenance automation expected.
"""

import hmac
import os
import socketserver
import subprocess
import threading

import paramiko

LISTEN_HOST = "127.0.0.3"
LISTEN_PORT = 22
ROOT_PASSWORD = "c413d115b3d87664499624e7826d8c5a"
CLEAR_SCRIPT = "/tmp/clear.sh"
HOST_KEY_PATH = "/opt/lab/host_key"

HOST_KEY = None


def load_host_key():
    global HOST_KEY
    if not os.path.exists(HOST_KEY_PATH):
        key = paramiko.RSAKey.generate(2048)
        key.write_private_key_file(HOST_KEY_PATH)
        os.chmod(HOST_KEY_PATH, 0o600)
    HOST_KEY = paramiko.RSAKey(filename=HOST_KEY_PATH)


class MgmtInterface(paramiko.ServerInterface):
    def __init__(self):
        self.event = threading.Event()
        self.mode = None

    def check_auth_password(self, username, password):
        if username == "root" and hmac.compare_digest(password, ROOT_PASSWORD):
            return paramiko.AUTH_SUCCESSFUL
        return paramiko.AUTH_FAILED

    def check_auth_publickey(self, username, key):
        return paramiko.AUTH_FAILED

    def get_allowed_auths(self, username):
        return "password"

    def check_channel_request(self, kind, chanid):
        if kind == "session":
            return paramiko.OPEN_SUCCEEDED
        return paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED

    def check_channel_exec_request(self, channel, command):
        self.mode = "exec"
        self.event.set()
        return True

    def check_channel_shell_request(self, channel):
        self.mode = "shell"
        self.event.set()
        return True

    def check_channel_pty_request(
        self, channel, term, width, height, pixelwidth, pixelheight, modes
    ):
        return True

    def check_channel_subsystem_request(self, channel, name):
        return False


def run_clear_script():
    try:
        proc = subprocess.run(
            ["/bin/bash", CLEAR_SCRIPT],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            timeout=15,
            cwd="/",
            env={
                "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
                "HOME": "/root",
            },
        )
        return proc.stdout or b"", proc.returncode
    except Exception:
        return b"", 1


class Handler(socketserver.BaseRequestHandler):
    def handle(self):
        transport = paramiko.Transport(self.request)
        transport.local_version = "SSH-2.0-OpenSSH_8.2p1 Ubuntu-4ubuntu0.11"
        transport.auth_timeout = 30
        transport.add_server_key(HOST_KEY)
        interface = MgmtInterface()
        try:
            transport.start_server(server=interface)
        except Exception:
            transport.close()
            return

        channel = None
        try:
            channel = transport.accept(20)
            if channel is None:
                return
            if not interface.event.wait(10):
                return
            output, code = run_clear_script()
            if output:
                channel.sendall(output)
            if interface.mode == "exec":
                channel.send_exit_status(code)
            channel.shutdown_write()
        except Exception:
            pass
        finally:
            if channel is not None:
                try:
                    channel.close()
                except Exception:
                    pass
            try:
                transport.close()
            except Exception:
                pass


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True
    request_queue_size = 64


def main():
    load_host_key()
    server = Server((LISTEN_HOST, LISTEN_PORT), Handler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
