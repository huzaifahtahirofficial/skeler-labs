#!/usr/bin/env python3
"""SSH endpoint for the nested LaserCorp build container.

Listens on 127.0.0.2:2222 as the `inner` account. The real uid is unprivileged;
the shims in /srv/inner/bin give the session the same view the old container
had. Accepts root plus the legacy sync password only.
"""

import fcntl
import hmac
import os
import pty
import re
import signal
import socketserver
import struct
import subprocess
import sys
import termios
import threading

import paramiko

LISTEN_HOST = "127.0.0.2"
LISTEN_PORT = 2222
PASSWORD = "c413d115b3d87664499624e7826d8c5a"
BASE = "/srv/inner"
ROOT_DIR = BASE + "/root"
BIN_DIR = BASE + "/bin"
RC_FILE = ROOT_DIR + "/.bashrc"
PIDFILE = BASE + "/run/inner-sshd.pid"
HOSTKEY_PATH = BASE + "/host_key"
HOSTNAME = "20e3289bc183"

HOST_KEY = None


def load_host_key():
    global HOST_KEY
    if not os.path.exists(HOSTKEY_PATH):
        key = paramiko.RSAKey.generate(2048)
        key.write_private_key_file(HOSTKEY_PATH)
        os.chmod(HOSTKEY_PATH, 0o600)
    HOST_KEY = paramiko.RSAKey(filename=HOSTKEY_PATH)


def inner_env():
    return {
        "HOME": ROOT_DIR,
        "USER": "root",
        "LOGNAME": "root",
        "HOSTNAME": HOSTNAME,
        "SHELL": "/bin/bash",
        "TERM": "xterm-256color",
        "PATH": BIN_DIR + ":/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        "LANG": "C.UTF-8",
    }


def translate_paths(command):
    if BASE in command:
        return command
    translated = command.replace("/root/", ROOT_DIR + "/")
    translated = translated.replace("/tmp/", BASE + "/tmp/")
    translated = re.sub(r"/root(?=$|\s)", ROOT_DIR, translated)
    translated = re.sub(r"/tmp(?=$|\s)", BASE + "/tmp", translated)
    return translated


def pump_to_channel(channel, fd):
    try:
        while True:
            try:
                data = os.read(fd, 4096)
            except OSError:
                break
            if not data:
                break
            channel.sendall(data)
    except Exception:
        pass


def pump_to_stdin(channel, stdin):
    try:
        while True:
            data = channel.recv(4096)
            if not data:
                break
            stdin.write(data)
            stdin.flush()
    except Exception:
        pass
    try:
        stdin.close()
    except Exception:
        pass


def run_exec(channel, command):
    try:
        proc = subprocess.Popen(
            ["/bin/bash", "-c", translate_paths(command)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            cwd=ROOT_DIR,
            env=inner_env(),
            start_new_session=True,
        )
    except Exception:
        channel.send_exit_status(127)
        channel.shutdown_write()
        channel.close()
        return
    reader = threading.Thread(
        target=pump_to_channel, args=(channel, proc.stdout.fileno()), daemon=True
    )
    writer = threading.Thread(
        target=pump_to_stdin, args=(channel, proc.stdin), daemon=True
    )
    reader.start()
    writer.start()
    code = proc.wait()
    reader.join(timeout=2)
    try:
        channel.send_exit_status(code)
        channel.shutdown_write()
    except Exception:
        pass
    try:
        channel.close()
    except Exception:
        pass


def run_shell(channel, term, width, height):
    env = inner_env()
    env["TERM"] = term or "xterm-256color"
    pid, master = pty.fork()
    if pid == 0:
        try:
            os.chdir(ROOT_DIR)
            os.execve("/bin/bash", ["/bin/bash", "--rcfile", RC_FILE, "-i"], env)
        except Exception:
            pass
        os._exit(127)
    try:
        fcntl.ioctl(
            master,
            termios.TIOCSWINSZ,
            struct.pack("HHHH", height or 24, width or 80, 0, 0),
        )
    except Exception:
        pass

    def master_to_channel():
        try:
            while True:
                try:
                    data = os.read(master, 4096)
                except OSError:
                    break
                if not data:
                    break
                channel.sendall(data)
        except Exception:
            pass

    def channel_to_master():
        try:
            while True:
                data = channel.recv(4096)
                if not data:
                    break
                os.write(master, data)
        except Exception:
            pass
        try:
            os.kill(pid, signal.SIGHUP)
        except Exception:
            pass

    reader = threading.Thread(target=master_to_channel, daemon=True)
    writer = threading.Thread(target=channel_to_master, daemon=True)
    reader.start()
    writer.start()
    reader.join()
    try:
        _pid, status = os.waitpid(pid, 0)
        code = os.waitstatus_to_exitcode(status)
    except Exception:
        code = 0
    try:
        channel.send_exit_status(code)
        channel.shutdown_write()
    except Exception:
        pass
    try:
        channel.close()
    except Exception:
        pass
    try:
        os.close(master)
    except Exception:
        pass


class InnerInterface(paramiko.ServerInterface):
    def __init__(self):
        self.event = threading.Event()
        self.mode = None
        self.command = ""
        self.term = "xterm-256color"
        self.width = 80
        self.height = 24

    def check_auth_password(self, username, password):
        if username == "root" and hmac.compare_digest(password, PASSWORD):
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
        self.command = command.decode("utf-8", "replace")
        self.event.set()
        return True

    def check_channel_shell_request(self, channel):
        self.mode = "shell"
        self.event.set()
        return True

    def check_channel_pty_request(
        self, channel, term, width, height, pixelwidth, pixelheight, modes
    ):
        self.term = term or "xterm-256color"
        self.width = width or 80
        self.height = height or 24
        return True

    def check_channel_subsystem_request(self, channel, name):
        return False


class Handler(socketserver.BaseRequestHandler):
    def handle(self):
        transport = paramiko.Transport(self.request)
        transport.local_version = "SSH-2.0-OpenSSH_8.2p1 Ubuntu-4ubuntu0.11"
        transport.auth_timeout = 30
        transport.add_server_key(HOST_KEY)
        interface = InnerInterface()
        try:
            transport.start_server(server=interface)
        except Exception:
            transport.close()
            return

        try:
            channel = transport.accept(20)
            if channel is None:
                return
            if not interface.event.wait(10):
                return
            if interface.mode == "exec":
                run_exec(channel, interface.command)
            else:
                run_shell(channel, interface.term, interface.width, interface.height)
        except Exception:
            pass
        finally:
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
    os.makedirs(BASE + "/run", exist_ok=True)
    with open(PIDFILE, "w") as handle:
        handle.write(str(os.getpid()) + "\n")
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    server = Server((LISTEN_HOST, LISTEN_PORT), Handler)
    try:
        server.serve_forever()
    except (KeyboardInterrupt, SystemExit):
        pass
    finally:
        server.server_close()
        try:
            if os.path.exists(PIDFILE):
                os.remove(PIDFILE)
        except OSError:
            pass


if __name__ == "__main__":
    main()
