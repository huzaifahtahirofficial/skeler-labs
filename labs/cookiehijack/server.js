'use strict';

// Skeler Labs - cookiehijack
//
// Intentionally vulnerable training service: the customer portal stores the
// session's access level in a plain, unsigned cookie. Editing `role=user` to
// `role=admin` unlocks the internal console, which reveals the per-session
// proof seeded at startup.
//
// The process holds no credentials that outlive a session.

const fs = require('node:fs');
const express = require('express');
const { DatabaseSync } = require('node:sqlite');

const FLAG_FILE = process.env.LAB_FLAG_FILE || '/tmp/lab-flag';

function takeFlag() {
  let raw;
  try {
    raw = fs.readFileSync(FLAG_FILE, 'utf8').trim();
  } catch (err) {
    console.error(`cookiehijack: cannot read ${FLAG_FILE}: ${err.message}`);
    process.exit(1);
  }
  try {
    fs.unlinkSync(FLAG_FILE);
  } catch {
    // Already removed; nothing to clean up.
  }
  if (!/^SKLER\{[A-Za-z0-9_-]+\}$/.test(raw)) {
    console.error('cookiehijack: LAB_FLAG has an invalid format');
    process.exit(1);
  }
  return raw;
}

const flag = takeFlag();
delete process.env.LAB_FLAG;

const db = new DatabaseSync(':memory:');
db.exec('create table vault (name text primary key, value text not null)');
db.prepare('insert into vault (name, value) values (?, ?)').run('flag', flag);

const app = express();
app.disable('x-powered-by');

function cookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const raw = part.slice(eq + 1).trim();
    try {
      out[part.slice(0, eq).trim()] = decodeURIComponent(raw);
    } catch {
      out[part.slice(0, eq).trim()] = raw;
    }
  }
  return out;
}

function esc(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

const CSS = `
  :root{--bg:#08090b;--panel:#101216;--line:#2a2d33;--text:#eceded;--muted:#9aa0a8;--red:#e02424;--reddim:#7f1d1d}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;color:var(--text);font-family:Inter,ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif;
    background:radial-gradient(900px 500px at 85% -10%,#1c1214 0,transparent 60%),var(--bg)}
  a{color:#f0a5a5;text-decoration:none}
  .top{display:flex;align-items:center;justify-content:space-between;gap:16px;
    padding:16px 26px;border-bottom:1px solid var(--line);background:#0b0c0f}
  .brand{display:flex;align-items:center;gap:11px}
  .mark{width:30px;height:30px;border-radius:7px;display:grid;place-items:center;
    background:var(--red);color:#fff;font-weight:800;font-family:ui-monospace,Menlo,monospace}
  .brand b{font-size:12px;letter-spacing:.16em}
  .who{font-size:12px;color:var(--muted);display:flex;gap:14px;align-items:center}
  .wrap{max-width:880px;margin:0 auto;padding:26px 22px 50px}
  h1{font-size:22px;margin:0 0 6px}
  .sub{color:var(--muted);font-size:13px;margin:0 0 24px}
  .panel{background:var(--panel);border:1px solid var(--line);border-radius:12px;margin-bottom:18px;overflow:hidden}
  .panel h2{margin:0;padding:13px 18px;font-size:11px;letter-spacing:.14em;text-transform:uppercase;
    color:var(--muted);border-bottom:1px solid var(--line)}
  .body{padding:16px 18px;font-size:13px;color:#c9cdd2;line-height:1.6}
  .row{display:flex;justify-content:space-between;gap:12px;padding:9px 0;border-bottom:1px dashed #1d2026}
  .row:last-child{border-bottom:0}
  .row span:first-child{color:var(--muted)}
  .mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px}
  .pill{display:inline-block;padding:2px 9px;border-radius:999px;font-size:10px;letter-spacing:.08em;
    text-transform:uppercase;border:1px solid var(--line);color:var(--muted)}
  .pill.admin{color:#fff;background:var(--red);border-color:var(--red)}
  .flag{margin-top:10px;padding:14px 16px;border:1px solid var(--reddim);background:#160d0d;border-radius:10px;
    font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px;color:#ffb4b4;word-break:break-all}
  .center{min-height:calc(100vh - 63px);display:grid;place-items:center}
  .card{width:min(400px,92vw);background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:28px}
  .code{font-family:ui-monospace,Menlo,monospace;color:var(--red);font-size:12px;letter-spacing:.14em}
  h2.t{margin:10px 0 8px;font-size:19px}
  p.p{color:var(--muted);font-size:13px;line-height:1.6;margin:0}
`;

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>${CSS}</style></head><body>${body}</body></html>`;
}

function chrome(role, body) {
  return `
  <div class="top">
    <div class="brand"><div class="mark">M</div><b>MERIDIAN PORTAL</b></div>
    <div class="who">
      <span>guest session &middot; <span class="pill${role === 'admin' ? ' admin' : ''}">${esc(role)}</span></span>
      <a href="/logout">Sign out</a>
    </div>
  </div>
  <div class="wrap">${body}</div>`;
}

function dashboardPage(role) {
  const adminLink = role === 'admin'
    ? '<a href="/admin">Open the admin console &rarr;</a>'
    : '<a href="/admin">Admin console</a>';

  return page('Meridian Portal - Account', chrome(role, `
    <h1>Account overview</h1>
    <p class="sub">Signed in through the shared kiosk session. Access is granted by the role cookie.</p>

    <div class="panel"><h2>Plan</h2>
      <div class="body">
        <div class="row"><span>Plan</span><span class="mono">Business &middot; monthly</span></div>
        <div class="row"><span>Seats</span><span class="mono">12 / 25</span></div>
        <div class="row"><span>Next invoice</span><span class="mono">2026-12-28 &middot; $480.00</span></div>
        <div class="row"><span>Access level</span><span class="mono">${esc(role)}</span></div>
      </div>
    </div>

    <div class="panel"><h2>Session</h2>
      <div class="body">
        <div class="row"><span>Cookie</span><span class="mono">role=${esc(role)}</span></div>
        <div class="row"><span>Admin tools</span><span>${adminLink}</span></div>
      </div>
    </div>`));
}

function adminPage() {
  const row = db.prepare("select value from vault where name = 'flag'").get();
  const flagValue = row ? row.value : 'unavailable';

  return page('Meridian Portal - Admin Console', chrome('admin', `
    <h1>Admin console</h1>
    <p class="sub">Internal tools for support staff. Keep this window closed when away from the desk.</p>

    <div class="panel"><h2>Integration proof</h2>
      <div class="body">
        <p class="p">Current deployment token, used to verify this instance against the
          platform. Do not share it outside the support team.</p>
        <div class="flag">${esc(flagValue)}</div>
      </div>
    </div>

    <div class="panel"><h2>Support queue</h2>
      <div class="body">
        <div class="row"><span>#4812</span><span>Invoice address change &middot; assigned</span></div>
        <div class="row"><span>#4811</span><span>Export request &middot; waiting on customer</span></div>
        <div class="row"><span>#4809</span><span>Seat removal &middot; resolved</span></div>
      </div>
    </div>`));
}

function restrictedPage(role) {
  return page('Meridian Portal - Restricted', `
  <div class="center"><div class="card">
    <div class="code">403 &middot; RESTRICTED</div>
    <h2 class="t">Admin console</h2>
    <p class="p">This area requires the administrator role. Your session is
      <span class="mono">role=${esc(role)}</span>.</p>
    <p class="p" style="margin-top:14px"><a href="/">&larr; Back to account</a></p>
  </div></div>`);
}

app.get('/', (req, res) => {
  const jar = cookies(req.headers.cookie);
  let role = String(jar.role || '').trim();
  if (!role) {
    role = 'user';
    res.setHeader('Set-Cookie', 'role=user; Path=/; SameSite=Lax');
  }
  res.send(dashboardPage(role));
});

app.get('/admin', (req, res) => {
  const role = String(cookies(req.headers.cookie).role || '').trim();
  if (role !== 'admin') {
    res.status(403).send(restrictedPage(role || 'none'));
    return;
  }
  res.send(adminPage());
});

app.get('/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'role=; Path=/; Max-Age=0; SameSite=Lax');
  res.redirect(303, '/');
});

app.get('/healthz', (req, res) => {
  res.type('text/plain').send('ok\n');
});

const port = Number(process.env.PORT || 8080);
app.listen(port, () => {
  console.log(`cookiehijack: listening on :${port}`);
});
