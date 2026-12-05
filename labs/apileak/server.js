'use strict';

// Skeler Labs - apileak
//
// Intentionally vulnerable training service: a small banking API whose JWT
// middleware accepts the "none" algorithm and whose admin report endpoint
// interpolates a GraphQL argument into SQL. The per-session proof lives in a
// hidden secrets table that only the report injection can reach.
//
// The process holds no credentials that outlive a session.

const fs = require('node:fs');
const http = require('node:http');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const FLAG_FILE = process.env.LAB_FLAG_FILE || '/tmp/lab-flag';

function takeFlag() {
  let raw;
  try {
    raw = fs.readFileSync(FLAG_FILE, 'utf8').trim();
  } catch (err) {
    console.error(`apileak: cannot read ${FLAG_FILE}: ${err.message}`);
    process.exit(1);
  }
  try {
    fs.unlinkSync(FLAG_FILE);
  } catch {
    // Already removed; nothing to clean up.
  }
  if (!/^SKLER\{[A-Za-z0-9_-]+\}$/.test(raw)) {
    console.error('apileak: LAB_FLAG has an invalid format');
    process.exit(1);
  }
  return raw;
}

const flag = takeFlag();
delete process.env.LAB_FLAG;

const JWT_SECRET = 'meridian-lab-signing-key';
const TOKEN_TTL = 60 * 60 * 4;

const db = new DatabaseSync(':memory:');
db.exec(`
  create table users (
    id integer primary key,
    username text not null unique,
    password text not null,
    role text not null
  );
  create table ledger (
    id integer primary key,
    memo text not null
  );
  create table secrets (
    id integer primary key,
    value text not null
  );
`);

db.prepare('insert into users (username, password, role) values (?, ?, ?)').run(
  'analyst', 'analyst2026', 'user'
);
db.prepare('insert into users (username, password, role) values (?, ?, ?)').run(
  'admin', crypto.randomBytes(18).toString('hex'), 'admin'
);

const seedLedger = db.prepare('insert into ledger (id, memo) values (?, ?)');
seedLedger.run(1, 'Invoice 1182 paid in full.');
seedLedger.run(2, 'Invoice 1183 awaiting approval.');
seedLedger.run(3, 'Wire transfer to Northwind cleared.');
seedLedger.run(4, 'Card dispute opened by customer 44.');

db.prepare('insert into secrets (id, value) values (?, ?)').run(1, flag);
db.prepare('insert into secrets (id, value) values (?, ?)').run(2, 'meridian-internal-audit-key');

function b64url(value) {
  return Buffer.from(value).toString('base64url');
}

function sign(input) {
  return crypto.createHmac('sha256', JWT_SECRET).update(input).digest('base64url');
}

function issue(payload) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ ...payload, iat: Math.floor(Date.now() / 1000) }));
  return `${header}.${body}.${sign(header + '.' + body)}`;
}

function verify(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  // Legacy middleware: "none" skips signature verification entirely.
  if (header.alg === 'none') return payload;
  if (header.alg !== 'HS256') return null;
  const expected = sign(parts[0] + '.' + parts[1]);
  const got = parts[2];
  if (expected.length !== got.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(got))) return null;
  if (typeof payload.iat === 'number' && Date.now() / 1000 - payload.iat > TOKEN_TTL) return null;
  return payload;
}

function bearer(req) {
  const raw = String(req.headers.authorization || '');
  return raw.startsWith('Bearer ') ? raw.slice(7).trim() : '';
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

function json(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJSON(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 64 * 1024) {
        reject(new Error('payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('invalid json'));
      }
    });
    req.on('error', reject);
  });
}

// The report resolver pulls the term out of a GraphQL argument and splices it
// straight into SQL. This is the second flaw the lab demonstrates.
function runReport(query) {
  const match = /search\s*\(\s*term\s*:\s*"((?:[^"\\]|\\.)*)"\s*\)/.exec(String(query || ''));
  if (!match) throw new Error('Expected a query like { search(term: "invoice") { id memo } }');
  const term = match[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  const sql = `select id, memo from ledger where memo like '%${term}%'`;
  return db.prepare(sql).all();
}

const CSS = `
  :root{--bg:#08090b;--panel:#101216;--line:#2a2d33;--text:#eceded;--muted:#9aa0a8;--red:#e02424;--reddim:#7f1d1d}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;color:var(--text);font-family:Inter,ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif;
    background:radial-gradient(900px 500px at 85% -10%,#1c1214 0,transparent 60%),var(--bg)}
  a{color:#f0a5a5}
  .top{display:flex;align-items:center;justify-content:space-between;gap:16px;
    padding:16px 26px;border-bottom:1px solid var(--line);background:#0b0c0f}
  .brand{display:flex;align-items:center;gap:11px}
  .mark{width:34px;height:34px;border-radius:8px;display:grid;place-items:center;
    background:var(--red);color:#fff;font-weight:800;font-family:ui-monospace,Menlo,Consolas,monospace}
  .brand b{display:block;font-size:13px;letter-spacing:.16em}
  .brand span{display:block;font-size:11px;color:var(--muted);letter-spacing:.06em}
  .wrap{max-width:900px;margin:0 auto;padding:26px 22px 60px}
  h1{font-size:22px;margin:0 0 6px;letter-spacing:-.01em}
  h2{font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:var(--muted);margin:0 0 12px}
  .sub{color:var(--muted);font-size:13px;margin:0 0 24px;line-height:1.55}
  .panel{background:var(--panel);border:1px solid var(--line);border-radius:12px;margin-bottom:18px;padding:18px}
  label{display:block;font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);margin:12px 0 6px}
  input,textarea{width:100%;padding:10px 12px;border-radius:8px;border:1px solid var(--line);
    background:#0a0b0e;color:var(--text);font-size:13px;outline:none;font-family:inherit}
  textarea{min-height:84px;resize:vertical;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;line-height:1.5}
  input:focus,textarea:focus{border-color:var(--red);box-shadow:0 0 0 3px rgba(224,36,36,.18)}
  button{display:inline-flex;align-items:center;justify-content:center;height:36px;padding:0 16px;margin-top:14px;
    border:0;border-radius:8px;background:var(--red);color:#fff;font-size:13px;font-weight:600;cursor:pointer}
  button:hover{background:#c81e1e}
  button.ghost{background:#171a1f;border:1px solid var(--line);color:var(--text)}
  button.ghost:hover{background:#1d2128}
  pre{margin:14px 0 0;padding:12px 14px;border:1px solid var(--line);border-radius:8px;background:#0a0b0e;
    color:#c9cdd2;font-size:12px;line-height:1.55;white-space:pre-wrap;word-break:break-word;min-height:20px}
  .muted{color:var(--muted)}
  .mono{font-family:ui-monospace,Menlo,Consolas,monospace}
  .row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
  .err{color:#f2b8b8}
  .ok{color:#b7e3c4}
  .foot{margin-top:26px;color:#5d636b;font-size:11px;font-family:ui-monospace,Menlo,Consolas,monospace}
`;

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>${CSS}</style></head><body>
<div class="top">
  <div class="brand"><div class="mark">A</div>
    <div><b>MERIDIAN BANK</b><span>partner API</span></div></div>
  <div class="muted mono">api v0.9.1</div>
</div>
${body}
</body></html>`;
}

function appPage() {
  return page('Meridian Bank - Partner API', `
  <div class="wrap">
    <h1>Partner API console</h1>
    <p class="sub">Authenticate to receive a bearer token, then call the reporting API. Analyst credentials:
      <span class="mono">analyst / analyst2026</span>.</p>

    <div class="panel">
      <h2>Sign in</h2>
      <div class="row">
        <input id="user" placeholder="username" value="analyst" style="flex:1;min-width:140px">
        <input id="pass" placeholder="password" type="password" value="analyst2026" style="flex:1;min-width:140px">
        <button type="button" onclick="login()">Get token</button>
      </div>
      <pre id="loginout" class="muted">Not signed in.</pre>
    </div>

    <div class="panel">
      <h2>Bearer token</h2>
      <textarea id="token" spellcheck="false" placeholder="Paste or edit a JWT here."></textarea>
      <div class="row">
        <button type="button" class="ghost" onclick="whoami()">Who am I</button>
        <button type="button" onclick="report()">Run report</button>
      </div>
      <pre id="out" class="muted">Idle.</pre>
    </div>

    <div class="panel">
      <h2>Admin report query</h2>
      <textarea id="query" spellcheck="false">{ search(term: "invoice") { id memo } }</textarea>
      <p class="sub" style="margin:10px 0 0">Admin-only resolver. Requires a token with the administrator role.</p>
    </div>

    <p class="foot">GET /api/me &middot; POST /api/login &middot; POST /api/admin/graphql</p>
  </div>
  <script>
    const tokenEl = document.getElementById('token');
    const outEl = document.getElementById('out');
    tokenEl.value = localStorage.getItem('apileak_token') || '';
    tokenEl.addEventListener('input', function () { localStorage.setItem('apileak_token', tokenEl.value.trim()); });

    function show(el, text, cls) {
      el.textContent = text;
      el.className = cls || 'muted';
    }

    async function login() {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: document.getElementById('user').value,
          password: document.getElementById('pass').value
        })
      });
      const data = await res.json().catch(function () { return {}; });
      const box = document.getElementById('loginout');
      if (!res.ok) { show(box, data.error || 'Login failed.', 'err'); return; }
      tokenEl.value = data.token;
      localStorage.setItem('apileak_token', data.token);
      show(box, 'Signed in as ' + data.user + ' (' + data.role + ').', 'ok');
    }

    async function whoami() {
      const res = await fetch('/api/me', { headers: { authorization: 'Bearer ' + tokenEl.value.trim() } });
      const data = await res.json().catch(function () { return {}; });
      show(outEl, res.ok ? JSON.stringify(data, null, 2) : (data.error || 'Unauthorized.'), res.ok ? 'ok' : 'err');
    }

    async function report() {
      const res = await fetch('/api/admin/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokenEl.value.trim() },
        body: JSON.stringify({ query: document.getElementById('query').value })
      });
      const data = await res.json().catch(function () { return {}; });
      show(outEl, JSON.stringify(data, null, 2), res.ok ? '' : 'err');
    }
  </script>`);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;

  if (req.method === 'GET' && path === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok\n');
    return;
  }

  if (req.method === 'GET' && path === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(appPage());
    return;
  }

  if (req.method === 'POST' && path === '/api/login') {
    let body;
    try {
      body = await readJSON(req);
    } catch (err) {
      json(res, 400, { error: err.message });
      return;
    }
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const user = db.prepare('select username, role from users where username = ? and password = ?').get(username, password);
    if (!user) {
      json(res, 401, { error: 'Invalid username or password.' });
      return;
    }
    const token = issue({ sub: user.username, role: user.role });
    json(res, 200, { token, user: user.username, role: user.role });
    return;
  }

  if (req.method === 'GET' && path === '/api/me') {
    const claims = verify(bearer(req));
    if (!claims || !claims.sub) {
      json(res, 401, { error: 'A valid bearer token is required.' });
      return;
    }
    json(res, 200, { sub: claims.sub, role: claims.role || 'user' });
    return;
  }

  if (req.method === 'POST' && path === '/api/admin/graphql') {
    const claims = verify(bearer(req));
    if (!claims || !claims.sub) {
      json(res, 401, { error: 'A valid bearer token is required.' });
      return;
    }
    if (claims.role !== 'admin') {
      json(res, 403, { error: 'Administrator role required.' });
      return;
    }
    let body;
    try {
      body = await readJSON(req);
    } catch (err) {
      json(res, 400, { error: err.message });
      return;
    }
    try {
      const rows = runReport(body.query);
      json(res, 200, { data: { search: rows } });
    } catch (err) {
      json(res, 400, { errors: [{ message: err.message }] });
    }
    return;
  }

  json(res, 404, { error: 'Not found.' });
});

const port = Number(process.env.PORT || 8080);
server.listen(port, () => {
  console.log(`apileak: listening on :${port}`);
});
