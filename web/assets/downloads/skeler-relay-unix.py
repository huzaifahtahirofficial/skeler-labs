#!/usr/bin/env python3
"""Skeler Labs WireGuard-over-TCP relay helper.

Forwards WireGuard UDP datagrams over the hub's TCP relay so a lab still works
on networks that drop UDP. Generated for session __SESSION_ID__: this file
carries a per-session relay token, so do not share it.

Usage:
    python3 skeler-relay-unix.py [--bind 127.0.0.1] [--port __LOCAL_PORT__]

While the helper runs, import the relay WireGuard config (skeler-<lab>-relay.conf)
whose Endpoint is 127.0.0.1:__LOCAL_PORT__.
"""
import argparse
import socket
import struct
import threading
import time

SESSION_ID = "__SESSION_ID__"
RELAY_TOKEN = "__RELAY_TOKEN__"
RELAY_ENDPOINT = "__RELAY_ENDPOINT__"
DEFAULT_LOCAL_PORT = int("__LOCAL_PORT__")


def parse_endpoint(value):
    host, _, port = value.rpartition(":")
    return host.strip("[]"), int(port)


def main():
    parser = argparse.ArgumentParser(description="Skeler Labs WireGuard TCP relay helper")
    parser.add_argument("--bind", default="127.0.0.1", help="local UDP bind address (default 127.0.0.1)")
    parser.add_argument("--port", type=int, default=DEFAULT_LOCAL_PORT, help="local UDP port")
    args = parser.parse_args()

    relay_host, relay_port = parse_endpoint(RELAY_ENDPOINT)
    udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    udp.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    udp.bind((args.bind, args.port))
    udp.settimeout(1.0)
    print("[skeler-relay] listening on udp %s:%d -> tcp %s" % (args.bind, args.port, RELAY_ENDPOINT), flush=True)
    print("[skeler-relay] keep this window open, then import and connect the TCP relay WireGuard config", flush=True)

    state = {"tcp": None, "client": None}
    lock = threading.Lock()
    stop = threading.Event()

    def pump_udp():
        while not stop.is_set():
            try:
                data, addr = udp.recvfrom(65535)
            except socket.timeout:
                continue
            except OSError:
                return
            if not data:
                continue
            with lock:
                state["client"] = addr
                conn = state["tcp"]
            if conn is None:
                continue
            frame = struct.pack(">H", len(data)) + data
            try:
                with lock:
                    if state["tcp"] is conn:
                        conn.sendall(frame)
            except OSError:
                pass

    pump = threading.Thread(target=pump_udp, daemon=True)
    pump.start()

    try:
        while True:
            conn = None
            try:
                conn = socket.create_connection((relay_host, relay_port), timeout=10)
                conn.settimeout(None)
                conn.sendall((SESSION_ID + " " + RELAY_TOKEN + "\n").encode("ascii"))
                opened_at = time.monotonic()
                with lock:
                    state["tcp"] = conn
                print("[skeler-relay] relay link open to %s" % RELAY_ENDPOINT, flush=True)
                buf = b""
                while True:
                    chunk = conn.recv(65535)
                    if not chunk:
                        break
                    buf += chunk
                    while len(buf) >= 2:
                        length = struct.unpack(">H", buf[:2])[0]
                        if length == 0:
                            buf = buf[2:]
                            continue
                        if len(buf) < 2 + length:
                            break
                        payload = buf[2:2 + length]
                        buf = buf[2 + length:]
                        with lock:
                            client = state["client"]
                        if client is not None:
                            try:
                                udp.sendto(payload, client)
                            except OSError:
                                pass
                if time.monotonic() - opened_at < 1.5:
                    print("[skeler-relay] relay rejected or closed immediately - the session may have expired; download a fresh helper from the lab page", flush=True)
                else:
                    print("[skeler-relay] relay closed; reconnecting", flush=True)
            except OSError as exc:
                print("[skeler-relay] relay error: %s; reconnecting" % exc, flush=True)
            finally:
                with lock:
                    if state["tcp"] is conn:
                        state["tcp"] = None
                if conn is not None:
                    try:
                        conn.close()
                    except OSError:
                        pass
            time.sleep(2)
    except KeyboardInterrupt:
        print("\n[skeler-relay] stopped", flush=True)
    finally:
        stop.set()
        udp.close()


if __name__ == "__main__":
    main()
