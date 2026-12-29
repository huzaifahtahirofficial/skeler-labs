#!/usr/bin/env python3
"""PTY bridge for the SCJPT range jump box.

Listens on a private unix socket, forks a PTY running lab-shell once, then
relays framed messages (input, resize, output) between the socket and the PTY
master until either side closes.
"""

import fcntl
import os
import pty
import select
import signal
import socket
import struct
import sys
import termios

TYPE_INPUT = 0
TYPE_RESIZE = 1
TYPE_OUTPUT = 2

SHELL = "/usr/local/bin/lab-shell"


class Conn:
    def __init__(self, sock):
        self.sock = sock
        self.buf = bytearray()
        self.closed = False

    def read_frames(self):
        frames = []
        if self.closed:
            return frames
        try:
            chunk = self.sock.recv(65536)
        except OSError:
            chunk = b""
        if not chunk:
            self.closed = True
            return frames
        self.buf.extend(chunk)
        while len(self.buf) >= 5:
            ftype = self.buf[0]
            length = struct.unpack("!I", bytes(self.buf[1:5]))[0]
            if ftype == TYPE_RESIZE:
                if len(self.buf) < 5 + 4:
                    break
                cols, rows = struct.unpack("!HH", bytes(self.buf[5:9]))
                frames.append((TYPE_RESIZE, cols, rows))
                del self.buf[:9]
                continue
            if len(self.buf) < 5 + length:
                break
            payload = bytes(self.buf[5:5 + length])
            del self.buf[:5 + length]
            frames.append((ftype, payload))
        return frames

    def send_frame(self, ftype, payload):
        if self.closed:
            return
        header = struct.pack("!BI", ftype, len(payload))
        try:
            self.sock.sendall(header + payload)
        except OSError:
            self.closed = True


def set_winsize(master, cols, rows):
    try:
        fcntl.ioctl(
            master,
            termios.TIOCSWINSZ,
            struct.pack("HHHH", max(5, min(rows, 200)), max(20, min(cols, 400)), 0, 0),
        )
    except OSError:
        pass


def main():
    if len(sys.argv) < 2:
        sys.stderr.write("usage: pty_bridge.py <socket-path>\n")
        return 2
    sock_path = sys.argv[1]
    try:
        os.unlink(sock_path)
    except OSError:
        pass

    listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    listener.bind(sock_path)
    os.chmod(sock_path, 0o600)
    listener.listen(1)
    listener.settimeout(15)

    child_pid = None
    master = None
    conn = None
    try:
        try:
            raw_conn, _ = listener.accept()
        except (socket.timeout, OSError):
            return 1
        raw_conn.settimeout(None)
        conn = Conn(raw_conn)

        env = {
            "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            "HOME": "/home/analyst",
            "USER": "analyst",
            "LOGNAME": "analyst",
            "SHELL": "/bin/bash",
            "LANG": "C.UTF-8",
            "TERM": "xterm-256color",
            "LAB_INTERNAL_IP": os.environ.get("LAB_INTERNAL_IP", "10.20.1.10"),
            "LAB_PRETTY_HOST": os.environ.get("LAB_PRETTY_HOST", "10-20-1-10.sslip.io"),
        }

        child_pid, master = pty.fork()
        if child_pid == 0:
            try:
                os.chdir("/home/analyst")
            except OSError:
                pass
            try:
                os.execve(SHELL, [SHELL], env)
            except OSError:
                pass
            os._exit(127)

        set_winsize(master, 100, 30)
        os.set_blocking(master, False)

        running = True
        while running:
            if conn.closed:
                break
            try:
                rlist, _, _ = select.select([conn.sock, master], [], [], 1.0)
            except (OSError, ValueError):
                break
            if master in rlist:
                try:
                    data = os.read(master, 65536)
                except BlockingIOError:
                    data = b""
                except OSError:
                    data = b""
                if not data:
                    break
                conn.send_frame(TYPE_OUTPUT, data)
            if conn.sock in rlist:
                for frame in conn.read_frames():
                    ftype = frame[0]
                    if ftype == TYPE_INPUT:
                        try:
                            os.write(master, frame[1])
                        except OSError:
                            running = False
                            break
                    elif ftype == TYPE_RESIZE:
                        set_winsize(master, frame[1], frame[2])
                    elif ftype == TYPE_OUTPUT:
                        pass
    finally:
        if child_pid:
            try:
                os.killpg(child_pid, signal.SIGHUP)
            except OSError:
                try:
                    os.kill(child_pid, signal.SIGHUP)
                except OSError:
                    pass
            try:
                os.waitpid(child_pid, os.WNOHANG)
            except OSError:
                pass
        if master is not None:
            try:
                os.close(master)
            except OSError:
                pass
        if conn is not None:
            try:
                conn.sock.close()
            except OSError:
                pass
        try:
            listener.close()
        except OSError:
            pass
        try:
            os.unlink(sock_path)
        except OSError:
            pass
    return 0


def handle_term(_signum, _frame):
    raise SystemExit(0)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, handle_term)
    sys.exit(main())
