#!/usr/bin/env python3
import socket, threading

HOST, PORT = "10.66.10.13", 25
BANNER = b"220 nix02.corp.internal ESMTP Asterion Mail Gateway ready\r\n"

def handle(conn):
    try:
        conn.sendall(BANNER)
        conn.settimeout(2)
        try:
            conn.recv(1024)
        except Exception:
            pass
        conn.sendall(b"421 4.7.0 Service temporarily unavailable\r\n")
    except Exception:
        pass
    finally:
        conn.close()

s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind((HOST, PORT))
s.listen(16)
while True:
    c, _ = s.accept()
    threading.Thread(target=handle, args=(c,), daemon=True).start()
