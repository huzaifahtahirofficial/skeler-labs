#!/usr/bin/env python3
"""Asterion Corp public site for the SCEH Medium Web Machine.

Serves the marketing site, a JSON document API with a missing authorization
check, and a log exporter that joins the caller-supplied filename onto the log
directory without sanitising it. The client bundle advertises the internal
staging portal on port 8080.
"""
import os

from flask import Flask, Response, jsonify, request, render_template_string

BASE = "/opt/asterion"
LOG_DIR = os.path.join(BASE, "logs")

app = Flask(__name__)

DOCUMENTS = {
    "1": {
        "id": 1,
        "title": "Employee Handbook",
        "classification": "public",
        "updated": "2026-11-02",
        "body": (
            "Asterion Corp Employee Handbook\n\n"
            "1. Working hours are 09:00 to 17:00 local time.\n"
            "2. Annual leave requests go through the intranet portal.\n"
            "3. Report security incidents to the platform team immediately.\n"
        ),
    },
    "2": {
        "id": 2,
        "title": "Remote Work Policy",
        "classification": "public",
        "updated": "2026-10-18",
        "body": (
            "Remote Work Policy\n\n"
            "Employees may work remotely up to three days per week with manager approval.\n"
            "Company devices must use the corporate VPN while accessing internal services.\n"
        ),
    },
    "3": {
        "id": 3,
        "title": "Office Directory",
        "classification": "public",
        "updated": "2026-09-30",
        "body": (
            "Office Directory\n\n"
            "Reception: extension 100\n"
            "IT Service Desk: extension 204\n"
            "Platform Engineering: extension 317\n"
        ),
    },
    "4": {
        "id": 4,
        "title": "Internal Operations Onboarding",
        "classification": "internal",
        "updated": "2026-12-12",
        "body": (
            "Asterion Corp - Internal Operations Onboarding (Engineering)\n\n"
            "Break-glass access\n"
            "------------------\n"
            "The staging portal is published on port 8080 of this host:\n"
            "    http://<host>:8080/admin\n\n"
            "The portal admin API key is deployed on this web host at:\n"
            "    /opt/asterion/config.json\n\n"
            "Paste the key into the admin login form (field api_key, or send it as\n"
            "the X-Admin-Key header). The platform team rotates the key by re-running\n"
            "the deployment seed; never commit the key to the marketing repository.\n\n"
            "Notes\n"
            "-----\n"
            "- Notification email templates are previewed inside the portal admin panel.\n"
            "- The legacy portal cache has not been decommissioned yet.\n"
        ),
    },
}

HOME_HTML = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Asterion Corp</title>
  <style>
    body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #1c2230; background: #f4f6f9; }
    header { background: #14213d; color: #fff; padding: 18px 32px; display: flex; align-items: center; gap: 18px; }
    header strong { font-size: 20px; letter-spacing: 0.04em; }
    nav a { color: #c9d2e3; margin-right: 18px; text-decoration: none; font-size: 14px; }
    main { max-width: 960px; margin: 32px auto; padding: 0 24px; }
    .hero { background: #fff; border: 1px solid #d7dde8; border-radius: 6px; padding: 28px; }
    h1 { margin-top: 0; font-size: 28px; }
    p { line-height: 1.6; color: #3c4657; }
    table { width: 100%; border-collapse: collapse; margin-top: 24px; background: #fff; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #e1e6ee; font-size: 14px; }
    th { background: #eef2f8; }
    footer { text-align: center; color: #7a8699; font-size: 12px; padding: 28px; }
  </style>
</head>
<body>
  <header>
    <strong>ASTERION</strong>
    <nav>
      <a href="/">Home</a>
      <a href="/api/documents">Documents</a>
      <a href="/api/status">Status</a>
    </nav>
  </header>
  <main>
    <section class="hero">
      <h1>Engineering reliable infrastructure for modern teams</h1>
      <p>Asterion Corp builds document automation and notification tooling for
      regulated industries. Our platform processes operational reports and
      customer notifications around the clock.</p>
      <p>Customers can browse published documents and export service logs through
      our public API. Employees should sign in through the internal portal.</p>
    </section>
    <table>
      <thead><tr><th>Document</th><th>Classification</th><th>Updated</th></tr></thead>
      <tbody>
        <tr><td>Employee Handbook</td><td>public</td><td>2026-11-02</td></tr>
        <tr><td>Remote Work Policy</td><td>public</td><td>2026-10-18</td></tr>
        <tr><td>Office Directory</td><td>public</td><td>2026-09-30</td></tr>
      </tbody>
    </table>
  </main>
  <footer>Asterion Corp &middot; Internal systems must not be exposed to the public internet.</footer>
  <script src="/assets/app.js"></script>
</body>
</html>
"""

APP_JS = """/* Asterion Corp site bundle v2.4.1 */
(function () {
  "use strict";

  var API = {
    documents: "/api/documents",
    viewDocument: "/api/documents/view?id=",
    exportLog: "/api/logs/export?file=",
    status: "/api/status"
  };

  // Internal staging portal runs on the same host on port 8080.
  // Admin console: /admin (login form at /admin/login).
  var PORTAL = {
    base: "http://" + window.location.hostname + ":8080",
    admin: "/admin",
    login: "/admin/login"
  };

  function loadDocuments() {
    return fetch(API.documents, { credentials: "same-origin" }).then(function (res) {
      return res.json();
    });
  }

  function openDocument(id) {
    window.location.href = API.viewDocument + encodeURIComponent(id);
  }

  function exportLog(name) {
    window.location.href = API.exportLog + encodeURIComponent(name || "app.log");
  }

  window.AsterionSite = {
    api: API,
    portal: PORTAL,
    loadDocuments: loadDocuments,
    openDocument: openDocument,
    exportLog: exportLog
  };
})();
"""


@app.route("/")
def home():
    return render_template_string(HOME_HTML)


@app.route("/assets/app.js")
def app_js():
    return Response(APP_JS, mimetype="application/javascript")


@app.route("/api/documents")
def api_documents():
    items = []
    for key in sorted(DOCUMENTS, key=lambda value: int(value)):
        doc = DOCUMENTS[key]
        items.append({
            "id": doc["id"],
            "title": doc["title"],
            "classification": doc["classification"],
            "updated": doc["updated"],
        })
    return jsonify({"items": items})


@app.route("/api/documents/view")
def api_document_view():
    doc_id = (request.args.get("id") or "").strip()
    doc = DOCUMENTS.get(doc_id)
    if doc is None:
        return jsonify({"error": "document not found"}), 404
    return jsonify({
        "id": doc["id"],
        "title": doc["title"],
        "classification": doc["classification"],
        "updated": doc["updated"],
        "body": doc["body"],
    })


@app.route("/api/logs/export")
def api_log_export():
    name = request.args.get("file") or "app.log"
    path = os.path.join(LOG_DIR, name)
    if not os.path.isfile(path):
        return jsonify({"error": "log not found"}), 404
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            content = fh.read()
    except OSError:
        return jsonify({"error": "log not readable"}), 500
    return Response(content, mimetype="text/plain")


@app.route("/api/status")
def api_status():
    return jsonify({
        "service": "asterion-site",
        "version": "2.4.1",
        "environment": "production",
        "portal_port": 8080,
    })


@app.route("/healthz")
def healthz():
    return Response("ok\n", mimetype="text/plain")


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=8000, threaded=True)
