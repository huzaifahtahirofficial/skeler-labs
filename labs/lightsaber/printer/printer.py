#!/usr/bin/env python3
"""LaserCorp LaserJet 4ML PJL interpreter emulation for Lightsaber.

Listens on 127.0.0.1:9100 as the `printer` account and serves a small PJL
file system backed by the queued-jobs directory, plus a fake NVRAM with the
job encryption key. Wire framing follows what PRET expects: UEL-delimited
requests, response blocks, and an `@PJL ECHO <token>` footer.
"""

import os
import re
import socket
import socketserver
import sys
import time

UEL = b"\x1b%-12345X"
HOST = "127.0.0.1"
DEFAULT_PORT = 9100
DEFAULT_JOBS = "/opt/printer/jobs"

NVRAM = bytearray(65536)
_KEY = b"13vu94r6643rv19u"


def _seed_nvram():
    # Printer configuration block: LPARM hints and the key material the job
    # pipeline uses. Stored as raw bytes; PRET's nvram dump asciifies them.
    blob = b"LPARM:ENCRYPTION MODE=AES [CBC]\x00" + _KEY + b"\x00"
    start = 0x1040
    NVRAM[start:start + len(blob)] = blob
    # Some legacy serial / job records nearby so the dump is not all zeroes.
    note = b"LaserCorp RIP v4.2\x00jobkey\x00"
    NVRAM[0x1100:0x1100 + len(note)] = note


_seed_nvram()


class VirtualFS:
    def __init__(self, jobs_dir):
        self.jobs_dir = os.path.abspath(jobs_dir)

    @staticmethod
    def split(path):
        raw = path.strip().strip('"').strip("'")
        if raw.startswith("0:"):
            raw = raw[2:]
        raw = raw.replace("\\", "/")
        parts = [p for p in raw.split("/") if p and p != "."]
        if any(p == ".." for p in parts):
            return None
        return parts

    def resolve_dir(self, parts):
        """Return (kind, listing) for a virtual directory, or None."""
        if parts == []:
            return [("pjl", "DIR", None)]
        if parts == ["pjl"]:
            return [("jobs", "DIR", None)]
        if parts == ["pjl", "jobs"]:
            entries = []
            try:
                names = sorted(os.listdir(self.jobs_dir))
            except OSError:
                names = []
            for name in names:
                full = os.path.join(self.jobs_dir, name)
                if os.path.isfile(full):
                    try:
                        size = os.path.getsize(full)
                    except OSError:
                        size = 0
                    entries.append((name, "FILE", size))
            return entries
        return None

    def resolve_file(self, parts):
        if len(parts) == 3 and parts[0] == "pjl" and parts[1] == "jobs":
            name = parts[2]
            if "/" in name or name in (".", ".."):
                return None
            full = os.path.join(self.jobs_dir, name)
            if os.path.isfile(full):
                return full
        return None


def _block(header, body_lines=None, formfeed=True):
    out = header + "\r\n"
    if body_lines:
        for line in body_lines:
            out += line + "\r\n"
    if formfeed:
        out += "\x0c"
    return out


INFO_RESPONSES = {
    "ID": ['"LaserCorp LaserJet 4ML"'],
    "STATUS": [
        "CODE=10001",
        'DISPLAY="Ready"',
        "ONLINE=TRUE",
    ],
    "CONFIG": [
        "MODEL=LaserCorp LaserJet 4ML",
        "PJL VERSION=4.0",
        "FORMAT: HPLJ",
        "LPARM:ENCRYPTION MODE=AES [CBC]",
        "LPARM:JOBRETENTION=ON [ON, OFF]",
        "DUPLEX=OFF [ON, OFF]",
    ],
    "VARIABLES": [
        "COPIES=1 [1-999]",
        "PAPER=LETTER [A4, LETTER, LEGAL]",
        "ORIENTATION=PORTRAIT [PORTRAIT, LANDSCAPE]",
        "LPARM:ENCRYPTION MODE=AES [CBC]",
        "LPARM:JOBRETENTION=ON [ON, OFF]",
        "LPARM:PERSONALITY=AUTO [AUTO, PCL, PS]",
        "DUPLEX=OFF [ON, OFF]",
    ],
    "FILESYS": [
        "VOLUME=0:",
        "0: READWRITE",
    ],
    "MEMORY": [
        "RAM=4194304",
        "FREE=2031616",
    ],
    "PAGECOUNT": [
        "PAGE=10427",
    ],
    "USTATUS": [
        "DEVICE=BOTH [ON, OFF, DEVICE, JOB]",
        "JOB=BOTH [ON, OFF, DEVICE, JOB]",
        "PAGE=OFF [ON, OFF]",
    ],
    "LOG": [
        "TOTAL=4213",
        "LASTJOB=queued",
    ],
    "PRODINFO": [
        "SERIALNUMBER=LC4ML-77312",
        "MODELNAME=LaserCorp LaserJet 4ML",
    ],
    "SUPPLIES": [
        "BLACK=81",
    ],
    "TRACKING": [
        "PAGE=10427",
    ],
}


def parse_name(arg):
    m = re.search(r'NAME\s*=\s*"([^"]*)"', arg)
    return m.group(1) if m else ""


def handle_pjl(line, fs, response_blocks):
    body = line[4:].strip()
    if not body:
        return
    parts = body.split(None, 1)
    verb = parts[0].upper()
    rest = parts[1] if len(parts) > 1 else ""

    if verb == "ECHO":
        token = rest.strip()
        response_blocks.append("@PJL ECHO " + token + "\r\n")
        return

    if verb == "INFO":
        cat = rest.strip().split()[0].upper() if rest.strip() else "ID"
        lines = INFO_RESPONSES.get(cat, ["?"])
        response_blocks.append(_block("@PJL INFO " + cat, lines))
        return

    if verb == "FSQUERY":
        name = parse_name(rest)
        vp = fs.split(name)
        if vp is None:
            response_blocks.append(_block('@PJL FSQUERY NAME="' + name + '"', ["FILEERROR=30000"]))
            return
        entries = fs.resolve_dir(vp)
        if entries is not None:
            response_blocks.append(_block('@PJL FSQUERY NAME="' + name + '"', ["TYPE=DIR"]))
            return
        full = fs.resolve_file(vp)
        if full is not None:
            size = os.path.getsize(full)
            response_blocks.append(
                _block('@PJL FSQUERY NAME="' + name + '"', ["TYPE=FILE SIZE=" + str(size)])
            )
        else:
            response_blocks.append(_block('@PJL FSQUERY NAME="' + name + '"', ["FILEERROR=30000"]))
        return

    if verb == "FSDIRLIST":
        name = parse_name(rest)
        vp = fs.split(name)
        entries = fs.resolve_dir(vp) if vp is not None else None
        header = '@PJL FSDIRLIST NAME="' + name + '" ENTRY=1 COUNT=65535'
        if entries is None:
            response_blocks.append(_block(header, ["FILEERROR=30000"]))
            return
        lines = []
        for entry_name, kind, size in entries:
            if kind == "DIR":
                lines.append(entry_name + " TYPE=DIR")
            else:
                lines.append(entry_name + " TYPE=FILE SIZE=" + str(size))
        response_blocks.append(_block(header, lines))
        return

    if verb == "FSUPLOAD":
        name = parse_name(rest)
        vp = fs.split(name)
        full = fs.resolve_file(vp) if vp is not None else None
        if full is None:
            response_blocks.append(_block('@PJL FSUPLOAD NAME="' + name + '"', ["FILEERROR=30000"]))
            return
        m_off = re.search(r"OFFSET\s*=\s*(\d+)", rest)
        m_size = re.search(r"SIZE\s*=\s*(\d+)", rest)
        offset = int(m_off.group(1)) if m_off else 0
        with open(full, "rb") as fh:
            data = fh.read()
        if m_size:
            want = int(m_size.group(1))
            data = data[offset:offset + want]
        else:
            data = data[offset:]
        header = (
            '@PJL FSUPLOAD NAME="'
            + name
            + '" OFFSET='
            + str(offset)
            + " SIZE="
            + str(len(data))
            + "\r\n"
        )
        response_blocks.append(header.encode("latin-1") + data + b"\x0c")
        return

    if verb == "RNVRAM":
        m_addr = re.search(r"ADDRESS\s*=\s*(\d+)", rest)
        if not m_addr:
            return
        addr = int(m_addr.group(1))
        if 0 <= addr < len(NVRAM):
            val = NVRAM[addr]
        else:
            val = 0
        response_blocks.append(
            "@PJL RNVRAM ADDRESS=" + str(addr) + "\r\nDATA=" + str(val) + "\r\n\x0c"
        )
        return

    # USTATUSOFF, SET, DEFAULT, DINQUIRE, FSDOWNLOAD, FSDELETE, ... are
    # accepted silently. Anything that does not parse as PJL gets a bare "?".
    if verb in (
        "USTATUSOFF",
        "USTATUS",
        "SET",
        "DEFAULT",
        "DINQUIRE",
        "INQUIRE",
        "FSDOWNLOAD",
        "FSAPPEND",
        "FSDELETE",
        "FSMKDIR",
        "FSINIT",
        "FSCHANGEPATH",
        "EXECUTE",
        "RDYMSG",
        "OPMSG",
        "COMMENT",
        "ENTER",
    ):
        return
    response_blocks.append("?\r\n")


class PrinterHandler(socketserver.BaseRequestHandler):
    def handle(self):
        sock = self.request
        sock.settimeout(120)
        buf = b""
        while True:
            try:
                chunk = sock.recv(65536)
            except socket.timeout:
                break
            except OSError:
                break
            if not chunk:
                break
            buf += chunk
            buf = self._drain(buf, sock)
        # Trailing data without UEL: answer bare lines with "?" like the RIP.
        if buf.strip():
            self._telnet_fallback(buf, sock)

    def _drain(self, buf, sock):
        # Each request is wrapped in UEL ... UEL. Keep only the opening UEL of
        # the next request for the next pass.
        while True:
            start = buf.find(UEL)
            if start < 0:
                if len(buf) > 512 and b"\n" in buf:
                    # Non-PJL chatter on the raw line.
                    idx = buf.rfind(b"\n") + 1
                    self._telnet_fallback(buf[:idx], sock)
                    buf = buf[idx:]
                return buf
            if start > 0:
                self._telnet_fallback(buf[:start], sock)
                buf = buf[start:]
            end = buf.find(UEL, len(UEL))
            if end < 0:
                return buf
            segment = buf[len(UEL):end]
            rest = buf[end:]
            self._process_segment(segment, sock)
            buf = rest

    @staticmethod
    def _telnet_fallback(chunk, sock):
        text = chunk.decode("latin-1", "replace")
        reply = ""
        for line in re.split(r"[\r\n]+", text):
            line = line.strip()
            if line:
                reply += "?\r\n"
        if reply:
            try:
                sock.sendall(reply.encode("latin-1"))
            except OSError:
                pass

    def _process_segment(self, segment, sock):
        text = segment.decode("latin-1", "replace")
        text = text.replace("\x00", "").replace("\x04", "")
        responses = []
        for raw_line in re.split(r"\r\n|\n|\r", text):
            line = raw_line.strip()
            if not line:
                continue
            if line[:4].upper() == "@PJL":
                try:
                    handle_pjl(line, self.server.vfs, responses)
                except Exception:
                    responses.append("?\r\n")
            else:
                if not line.startswith("["):
                    responses.append("?\r\n")
        if not responses:
            return
        out = b"".join(
            item if isinstance(item, bytes) else item.encode("latin-1")
            for item in responses
        )
        try:
            sock.sendall(out)
        except OSError:
            pass


class PrinterServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, addr, jobs_dir):
        self.vfs = VirtualFS(jobs_dir)
        super().__init__(addr, PrinterHandler)


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_PORT
    jobs_dir = sys.argv[2] if len(sys.argv) > 2 else DEFAULT_JOBS
    # Third argument is the legacy log path; kept for command-line fidelity.
    server = PrinterServer((HOST, port), jobs_dir)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
