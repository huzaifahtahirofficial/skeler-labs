#!/usr/bin/env python3
"""LaserCorp Feed Engine gRPC service.

Accepts a feed descriptor from the print job wrapper, extracts the feed_url
from the pickled JSON payload, and fetches it. Loopback port 8983 is the
build host's search service, which only listens on its unix socket; the feed
engine is the only process allowed to reach it.
"""

import base64
import io
import json
import pickle
import re
import socket
import time
from concurrent import futures
from urllib.parse import unquote, urlsplit

import grpc

import laser_pb2
import laser_pb2_grpc

LISTEN = "127.0.0.1:9000"
SOLR_SOCKET = "/run/solr/solr.sock"
LOCAL_HOSTS = {
    "localhost",
    "127.0.0.1",
    "::1",
    "printer.laserinternal.skeler",
    "0.0.0.0",
    "127.0.0.2",
    "127.0.0.3",
    "laser",
}
FETCH_TIMEOUT = 2.0


class SafeUnpickler(pickle.Unpickler):
    def find_class(self, module, name):
        raise pickle.UnpicklingError("global %s.%s is forbidden" % (module, name))


def _unbox(raw):
    try:
        return SafeUnpickler(io.BytesIO(raw)).load()
    except Exception:
        return None


def extract_feed_url(data):
    if not data:
        return None
    text = data if isinstance(data, str) else data.decode("utf-8", "replace")
    candidates = [text]

    stripped = text.strip().replace("\n", "").replace("\r", "")
    try:
        decoded = base64.b64decode(stripped, validate=False)
        candidates.append(decoded.decode("utf-8", "replace"))
        unboxed = _unbox(decoded)
        if isinstance(unboxed, bytes):
            unboxed = unboxed.decode("utf-8", "replace")
        if isinstance(unboxed, str):
            candidates.append(unboxed)
        elif isinstance(unboxed, (dict, list)):
            candidates.append(json.dumps(unboxed))
    except Exception:
        pass

    try:
        unboxed = _unbox(text.encode("latin-1", "ignore"))
        if isinstance(unboxed, bytes):
            unboxed = unboxed.decode("utf-8", "replace")
        if isinstance(unboxed, str):
            candidates.append(unboxed)
        elif isinstance(unboxed, (dict, list)):
            candidates.append(json.dumps(unboxed))
    except Exception:
        pass

    for candidate in candidates:
        match = re.search(r'"feed_url"\s*:\s*"([^"]+)"', candidate)
        if match:
            return match.group(1)
    return None


def _split_hostport(hostport, default_port):
    if hostport.startswith("["):
        end = hostport.find("]")
        if end >= 0:
            host = hostport[1:end]
            rest = hostport[end + 1:]
            if rest.startswith(":"):
                return host or "localhost", int(rest[1:])
            return host or "localhost", default_port
    if ":" in hostport:
        host, _, port_text = hostport.rpartition(":")
        try:
            return host or "localhost", int(port_text)
        except ValueError:
            pass
    return hostport or "localhost", default_port


def parse_feed_url(url):
    if url.startswith("gopher://"):
        rest = url[len("gopher://"):]
        slash = rest.find("/")
        if slash < 0:
            hostport, selector = rest, ""
        else:
            hostport, selector = rest[:slash], rest[slash + 1:]
        host, port = _split_hostport(hostport, 70)
        if selector.startswith("_"):
            selector = selector[1:]
        payload = unquote(selector).encode("latin-1", "replace")
        return "gopher", host, port, payload

    parts = urlsplit(url)
    scheme = (parts.scheme or "").lower()
    if scheme not in ("http", "https"):
        raise ValueError("unsupported feed scheme: %s" % (parts.scheme or "none"))
    host = parts.hostname or ""
    if not host:
        raise ValueError("missing feed host")
    try:
        port = parts.port or (443 if scheme == "https" else 80)
    except ValueError as exc:
        raise ValueError("invalid feed port") from exc
    path = parts.path or "/"
    if parts.query:
        path = path + "?" + parts.query
    request = (
        "GET " + path + " HTTP/1.1\r\n"
        "Host: " + parts.netloc + "\r\n"
        "User-Agent: FeedBot v1.0\r\n"
        "Accept: */*\r\n"
        "Connection: close\r\n"
        "\r\n"
    ).encode("latin-1", "replace")
    return scheme, host, port, request


def read_response(sock, timeout):
    deadline = time.monotonic() + timeout
    total = 0
    while total < 65536:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        sock.settimeout(remaining)
        try:
            chunk = sock.recv(4096)
        except (socket.timeout, TimeoutError):
            break
        except OSError:
            break
        if not chunk:
            break
        total += len(chunk)


def fetch_url(url):
    scheme, host, port, request = parse_feed_url(url)
    sock = None

    if port == 8983 and host in LOCAL_HOSTS:
        try:
            sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            sock.settimeout(FETCH_TIMEOUT)
            sock.connect(SOLR_SOCKET)
        except (FileNotFoundError, ConnectionRefusedError, OSError) as exc:
            if sock is not None:
                sock.close()
            raise ConnectionRefusedError("Connection refused") from exc
    else:
        try:
            infos = socket.getaddrinfo(host, port, socket.AF_UNSPEC, socket.SOCK_STREAM)
        except socket.gaierror as exc:
            raise LookupError("lookup %s: no such host" % host) from exc
        last_error = None
        for family, socktype, proto, _canon, sockaddr in infos:
            candidate = socket.socket(family, socktype, proto)
            candidate.settimeout(FETCH_TIMEOUT)
            try:
                candidate.connect(sockaddr)
            except OSError as exc:
                candidate.close()
                last_error = exc
                continue
            sock = candidate
            break
        if sock is None:
            raise last_error or ConnectionRefusedError("Connection refused")

    try:
        sock.settimeout(FETCH_TIMEOUT)
        sock.sendall(request)
        try:
            sock.shutdown(socket.SHUT_WR)
        except OSError:
            pass
        read_response(sock, FETCH_TIMEOUT)
    finally:
        try:
            sock.close()
        except OSError:
            pass


class PrintServicer(laser_pb2_grpc.PrintServicer):
    def Feed(self, request, context):
        url = extract_feed_url(request.data)
        if not url:
            context.abort(grpc.StatusCode.INVALID_ARGUMENT, "feed_url is missing")
        try:
            fetch_url(url)
        except ConnectionRefusedError:
            context.abort(grpc.StatusCode.INTERNAL, "Connection refused")
        except (TimeoutError, socket.timeout):
            context.abort(grpc.StatusCode.INTERNAL, "i/o timeout")
        except LookupError as exc:
            context.abort(grpc.StatusCode.INTERNAL, str(exc))
        except ValueError as exc:
            context.abort(grpc.StatusCode.INVALID_ARGUMENT, str(exc))
        except Exception as exc:
            context.abort(grpc.StatusCode.INTERNAL, str(exc) or "feed fetch failed")
        return laser_pb2.Data(feed="Pushing feeds")


def main():
    server = grpc.server(
        futures.ThreadPoolExecutor(max_workers=32),
        options=[
            ("grpc.max_send_message_length", 8 * 1024 * 1024),
            ("grpc.max_receive_message_length", 8 * 1024 * 1024),
        ],
    )
    laser_pb2_grpc.add_PrintServicer_to_server(PrintServicer(), server)
    server.add_insecure_port(LISTEN)
    server.start()
    server.wait_for_termination()


if __name__ == "__main__":
    main()
