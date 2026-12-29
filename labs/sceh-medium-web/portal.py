#!/usr/bin/env python3
"""Asterion internal staging portal for the SCEH Medium Web Machine.

Published on port 8080 behind an admin API key. The admin panel's notification
template preview renders the submitted template server side, which gives code
execution as www-data when the admin key leaks.
"""
import hashlib
import hmac
import html
import json

from flask import Flask, Response, redirect, render_template_string, request

CONFIG_PATH = "/opt/asterion/config.json"
COOKIE_NAME = "asterion_admin"
DEFAULT_TEMPLATE = "<h1>Notification preview</h1>\n<p>Hello {{ app_name }}, your export is ready.</p>"

app = Flask(__name__)


def admin_api_key():
    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return ""
    return str(data.get("admin_api_key", ""))


def cookie_digest(key):
    return hashlib.sha256(("asterion-admin:" + key).encode("utf-8")).hexdigest()


def is_admin():
    key = admin_api_key()
    if not key:
        return False
    header = request.headers.get("X-Admin-Key", "")
    if header and hmac.compare_digest(header, key):
        return True
    cookie = request.cookies.get(COOKIE_NAME, "")
    if cookie and hmac.compare_digest(cookie, cookie_digest(key)):
        return True
    return False


def login_page(error=False, status=200):
    message = '<p class="err">Invalid API key. Check the key and try again.</p>' if error else ""
    body = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Asterion Portal - Admin Login</title>
  <style>
    body { font-family: Arial, Helvetica, sans-serif; background: #eef2f8; color: #1c2230; margin: 0; }
    main { max-width: 420px; margin: 80px auto; background: #fff; border: 1px solid #d7dde8; border-radius: 6px; padding: 28px; }
    h1 { margin: 0 0 6px; font-size: 20px; }
    p { color: #4b5566; font-size: 14px; }
    label { display: block; font-size: 13px; margin: 18px 0 6px; }
    input { width: 100%%; box-sizing: border-box; padding: 10px; border: 1px solid #b9c2d1; border-radius: 4px; font-size: 14px; }
    button { margin-top: 18px; width: 100%%; padding: 10px; border: 0; border-radius: 4px; background: #14213d; color: #fff; font-size: 14px; cursor: pointer; }
    .err { background: #fde8e8; border: 1px solid #f0b4b4; color: #8a1c1c; padding: 8px 10px; border-radius: 4px; }
  </style>
</head>
<body>
  <main>
    <h1>Asterion Staging Portal</h1>
    <p>Administrator access. Sign in with your break-glass API key.</p>
    %s
    <form method="post" action="/admin/login">
      <label for="api_key">Admin API key</label>
      <input id="api_key" name="api_key" type="password" autocomplete="off" required>
      <button type="submit">Sign in</button>
    </form>
  </main>
</body>
</html>
""" % message
    return Response(body, status=status, mimetype="text/html")


def dashboard_page(message=""):
    notice = '<p class="notice">%s</p>' % html.escape(message) if message else ""
    body = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Asterion Portal - Administration</title>
  <style>
    body { font-family: Arial, Helvetica, sans-serif; background: #f4f6f9; color: #1c2230; margin: 0; }
    header { background: #14213d; color: #fff; padding: 16px 28px; display: flex; justify-content: space-between; align-items: center; }
    header a { color: #c9d2e3; font-size: 13px; text-decoration: none; }
    main { max-width: 860px; margin: 28px auto; padding: 0 20px; }
    section { background: #fff; border: 1px solid #d7dde8; border-radius: 6px; padding: 22px; margin-bottom: 22px; }
    h1 { margin-top: 0; font-size: 22px; }
    h2 { font-size: 17px; margin-top: 0; }
    p { color: #4b5566; font-size: 14px; line-height: 1.5; }
    textarea { width: 100%%; box-sizing: border-box; min-height: 180px; font-family: monospace; font-size: 13px; padding: 10px; border: 1px solid #b9c2d1; border-radius: 4px; }
    button { margin-top: 12px; padding: 9px 16px; border: 0; border-radius: 4px; background: #14213d; color: #fff; font-size: 14px; cursor: pointer; }
    .notice { background: #e7f6ec; border: 1px solid #a8d9b8; color: #1d5b33; padding: 8px 10px; border-radius: 4px; }
  </style>
</head>
<body>
  <header>
    <strong>Asterion Staging Portal</strong>
    <a href="/admin/logout">Sign out</a>
  </header>
  <main>
    <section>
      <h1>Administration</h1>
      <p>Internal staging console for customer notification templates and portal settings.</p>
      %s
    </section>
    <section>
      <h2>Notification template preview</h2>
      <p>Paste a template below to render it with the current portal context.</p>
      <form method="post" action="/admin/templates/preview">
        <textarea name="template">%s</textarea>
        <button type="submit">Render preview</button>
      </form>
    </section>
  </main>
</body>
</html>
""" % (notice, html.escape(DEFAULT_TEMPLATE))
    return Response(body, mimetype="text/html")


@app.route("/")
def index():
    body = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Asterion Staging Portal</title>
  <style>
    body { font-family: Arial, Helvetica, sans-serif; background: #14213d; color: #e8edf7; margin: 0; }
    main { max-width: 560px; margin: 110px auto; padding: 0 24px; }
    h1 { font-size: 28px; margin-bottom: 8px; }
    p { color: #b6c2d8; line-height: 1.6; }
    a { display: inline-block; margin-top: 18px; padding: 10px 18px; background: #e8edf7; color: #14213d; text-decoration: none; border-radius: 4px; font-size: 14px; }
  </style>
</head>
<body>
  <main>
    <h1>Asterion Staging Portal</h1>
    <p>Internal staging environment. Public visitors should use the corporate site on port 80.</p>
    <a href="/admin/login">Administrator sign in</a>
  </main>
</body>
</html>
"""
    return Response(body, mimetype="text/html")


@app.route("/admin/login", methods=["GET", "POST"])
def admin_login():
    if request.method == "GET":
        if is_admin():
            return redirect("/admin", code=302)
        return login_page()
    supplied = (request.form.get("api_key") or request.headers.get("X-Admin-Key") or "").strip()
    key = admin_api_key()
    if not key or not supplied or not hmac.compare_digest(supplied, key):
        return login_page(error=True, status=401)
    response = redirect("/admin", code=302)
    response.set_cookie(COOKIE_NAME, cookie_digest(key), httponly=True, samesite="Lax", path="/")
    return response


@app.route("/admin/logout")
def admin_logout():
    response = redirect("/admin/login", code=302)
    response.delete_cookie(COOKIE_NAME, path="/")
    return response


@app.route("/admin")
def admin_dashboard():
    if not is_admin():
        return login_page(status=401)
    return dashboard_page()


@app.route("/admin/templates/preview", methods=["GET", "POST"])
def admin_template_preview():
    if not is_admin():
        return login_page(status=401)
    if request.method == "GET":
        return redirect("/admin", code=302)
    template = request.form.get("template") or ""
    if not template.strip():
        return dashboard_page("Enter a template to preview.")
    if len(template) > 65536:
        return Response("template too large", status=413, mimetype="text/plain")
    try:
        rendered = render_template_string(template, app_name="Asterion Portal")
    except Exception as exc:  # surface template errors for the admin
        body = "<h1>Template error</h1><pre>%s</pre>" % html.escape(str(exc))
        return Response(body, status=400, mimetype="text/html")
    return Response(rendered, mimetype="text/html")


@app.route("/healthz")
def healthz():
    return Response("ok\n", mimetype="text/plain")


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=8080, threaded=True)
