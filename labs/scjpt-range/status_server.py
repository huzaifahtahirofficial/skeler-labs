#!/usr/bin/env python3
from http.server import BaseHTTPRequestHandler, HTTPServer

class Handler(BaseHTTPRequestHandler):
    server_version = "AsterionDeployAgent/2.4"
    sys_version = ""

    def do_GET(self):
        body = (
            "Asterion Deploy Agent 2.4\n"
            "Host: nix01.corp.internal (10.66.10.12)\n"
            "Watches: /opt/deploy/deploy.sh (edited by devops)\n"
            "Account: nix01root\n"
            "Status: active\n"
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        return

HTTPServer(("10.66.10.12", 8000), Handler).serve_forever()
