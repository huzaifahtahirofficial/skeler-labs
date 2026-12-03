'use strict';

// Skeler Labs - authbypass
//
// Intentionally vulnerable training service: a small operations portal backed
// by SQLite whose login handler builds the query with string concatenation.
// The per-session proof is seeded into the administrator's private note, so the
// only way to read it is to log in as the administrator without the password.
//
// The process holds no credentials that outlive a session.

const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');
const { DatabaseSync } = require('node:sqlite');

const FLAG_FILE = process.env.LAB_FLAG_FILE || '/tmp/lab-flag';

function takeFlag() {
  let raw;
  try {
    raw = fs.readFileSync(FLAG_FILE, 'utf8').trim();
  } catch (err) {
    console.error(`authbypass: cannot read ${FLAG_FILE}: ${err.message}`);
    process.exit(1);
  }
  try {
    fs.unlinkSync(FLAG_FILE);
  } catch {
    // Already removed; nothing to clean up.
  }
  if (!/^SKLER\{[A-Za-z0-9_-]+\}$/.test(raw)) {
    console.error('authbypass: LAB_FLAG has an invalid format');
    process.exit(1);
  }
  return raw;
}

const flag = takeFlag();
delete process.env.LAB_FLAG;

const db = new DatabaseSync(':memory:');
db.exec(`
  create table users (
    id integer primary key,
    username text not null unique,
    password text not null,
    role text not null,
    note text not null default ''
  );
`);

const seed = db.prepare('insert into users (username, password, role, note) values (?, ?, ?, ?)');
seed.run(
  'admin',
  'M3ridian!Ops#2026',
  'administrator',
  `Session proof for the platform team: ${flag}\nDo not paste this into tickets.`
);
seed.run('analyst', 'analyst2026', 'analyst', 'Routine shift handover. Nothing to report.');
seed.run('support', 'support2026', 'support', 'Queue is clear.');

const app = express();
app.disable('x-powered-by');
app.use(express.urlencoded({ extended: false }));

const sessions = new Map();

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
  .center{min-height:100vh;display:grid;place-items:center}
  .card{width:min(400px,92vw);background:var(--panel);border:1px solid var(--line);border-radius:12px;
    padding:30px 28px;box-shadow:0 20px 60px rgba(0,0,0,.55)}
  .brand{display:flex;align-items:center;gap:11px;margin-bottom:24px}
  .mark{width:34px;height:34px;border-radius:8px;display:grid;place-items:center;
    background:var(--red);color:#fff;font-weight:800;font-family:ui-monospace,Menlo,Consolas,monospace}
  .brand b{display:block;font-size:13px;letter-spacing:.16em}
  .brand span{display:block;font-size:11px;color:var(--muted);letter-spacing:.06em}
  h1{font-size:19px;margin:0 0 4px;letter-spacing:-.01em}
  .sub{color:var(--muted);font-size:13px;margin:0 0 20px;line-height:1.5}
  label{display:block;font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);margin:14px 0 6px}
  input{width:100%;height:42px;padding:0 12px;border-radius:8px;border:1px solid var(--line);
    background:#0a0b0e;color:var(--text);font-size:14px;outline:none}
  input:focus{border-color:var(--red);box-shadow:0 0 0 3px rgba(224,36,36,.18)}
  button{width:100%;height:44px;margin-top:22px;border:0;border-radius:8px;background:var(--red);
    color:#fff;font-size:14px;font-weight:600;cursor:pointer}
  button:hover{background:#c81e1e}
  .err{margin:16px 0 0;padding:10px 12px;border:1px solid var(--reddim);background:#1a0f0f;
    border-radius:8px;color:#f2b8b8;font-size:13px}
  .foot{margin-top:22px;padding-top:16px;border-top:1px solid var(--line);color:#5d636b;
    font-size:11px;font-family:ui-monospace,Menlo,Consolas,monospace;display:flex;justify-content:space-between}
  .top{display:flex;align-items:center;justify-content:space-between;gap:16px;
    padding:16px 26px;border-bottom:1px solid var(--line);background:#0b0c0f}
  .top .brand{margin:0}
  .who{font-size:12px;color:var(--muted);display:flex;gap:14px;align-items:center}
  .who a{color:#f0a5a5;text-decoration:none}
  .wrap{max-width:960px;margin:0 auto;padding:26px 22px 50px}
  .sub2{color:var(--muted);font-size:13px;margin:0 0 24px}
  .panel{background:var(--panel);border:1px solid var(--line);border-radius:12px;margin-bottom:18px;overflow:hidden}
  .panel h2{margin:0;padding:13px 18px;font-size:11px;letter-spacing:.14em;text-transform:uppercase;
    color:var(--muted);border-bottom:1px solid var(--line)}
  table{width:100%;border-collapse:collapse;font-size:13px}
  th,td{text-align:left;padding:11px 18px;border-bottom:1px solid #1b1e23;vertical-align:top}
  th{font-size:10px;letter-spacing:.12em;text-transform:uppercase;color:#6d737b;font-weight:600}
  tr:last-child td{border-bottom:0}
  .mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px}
  .role{display:inline-block;padding:2px 8px;border-radius:999px;font-size:10px;letter-spacing:.08em;
    text-transform:uppercase;border:1px solid var(--line);color:var(--muted)}
  .role.admin{color:#fff;background:var(--red);border-color:var(--red)}
  .note{white-space:pre-wrap;color:#c9cdd2;line-height:1.55}
`;

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>${CSS}</style></head><body>${body}</body></html>`;
}

function loginPage(error) {
  return page('Meridian Ops - Sign in', `
  <div class="center"><form class="card" method="post" action="/login">
    <div class="brand"><div class="mark">M</div>
      <div><b>MERIDIAN OPS</b><span>operations portal</span></div></div>
    <h1>Sign in</h1>
    <p class="sub">Internal staff only. Use your directory credentials.</p>
    <label for="username">Username</label>
    <input id="username" name="username" autocomplete="username" autocapitalize="none">
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password">
    ${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
    <button type="submit">Continue</button>
    <div class="foot"><span>portal v0.4.2</span><span>legacy auth</span></div>
  </form></div>
  <!-- TODO(platform): move login to the shared identity service before Q1 -->`);
}

function adminPage(sess, users) {
  const rows = users.map((u) => `
    <tr>
      <td class="mono">${esc(u.username)}</td>
      <td><span class="role${u.role === 'administrator' ? ' admin' : ''}">${esc(u.role)}</span></td>
      <td class="note">${esc(u.note)}</td>
    </tr>`).join('');

  return page('Meridian Ops - Console', `
  <div class="top">
    <div class="brand"><div class="mark">M</div><b>MERIDIAN OPS</b></div>
    <div class="who"><span>signed in as <b>${esc(sess.user)}</b></span><a href="/logout">Sign out</a></div>
  </div>
  <div class="wrap">
    <h1>Operations console</h1>
    <p class="sub2">Staff directory and private notes. Visible to administrators only.</p>
    <div class="panel"><h2>Directory</h2>
      <table>
        <thead><tr><th>User</th><th>Role</th><th>Note</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </div>`);
}

function deniedPage(sess) {
  return page('Meridian Ops - Restricted', `
  <div class="center"><div class="card">
    <div class="foot" style="margin:0 0 14px;padding:0;border:0;color:var(--red);letter-spacing:.14em">403 &middot; RESTRICTED</div>
    <h1>Administrator area</h1>
    <p class="sub">This page is limited to the administrator role. You are signed in as
      <b>${esc(sess.user)}</b> (${esc(sess.role)}).</p>
    <a href="/logout" style="color:#f0a5a5;font-size:13px;text-decoration:none">Sign out</a>
  </div></div>`);
}

app.get('/', (req, res) => {
  res.send(loginPage(''));
});

app.post('/login', (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');

  if (!username || !password) {
    res.status(400).send(loginPage('Username and password are required.'));
    return;
  }

  // Legacy query builder: values are interpolated straight into the statement.
  // This is the flaw the lab demonstrates.
  const sql = "select username, role from users where username = '" + username +
    "' and password = '" + password + "' limit 1";

  let row;
  try {
    row = db.prepare(sql).get();
  } catch {
    row = undefined;
  }
  if (!row) {
    res.status(401).send(loginPage('Invalid username or password.'));
    return;
  }

  const token = crypto.randomBytes(16).toString('hex');
  sessions.set(token, { user: row.username, role: row.role });
  res.setHeader('Set-Cookie', `ops_session=${token}; Path=/; HttpOnly; SameSite=Lax`);
  res.redirect(303, '/admin');
});

app.get('/admin', (req, res) => {
  const token = cookies(req.headers.cookie).ops_session;
  const sess = token ? sessions.get(token) : undefined;
  if (!sess) {
    res.redirect(303, '/');
    return;
  }
  if (sess.role !== 'administrator') {
    res.status(403).send(deniedPage(sess));
    return;
  }
  const users = db.prepare('select username, role, note from users order by id').all();
  res.send(adminPage(sess, users));
});

app.get('/logout', (req, res) => {
  const token = cookies(req.headers.cookie).ops_session;
  if (token) sessions.delete(token);
  res.setHeader('Set-Cookie', 'ops_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
  res.redirect(303, '/');
});

app.get('/healthz', (req, res) => {
  res.type('text/plain').send('ok\n');
});

const port = Number(process.env.PORT || 8080);
app.listen(port, () => {
  console.log(`authbypass: listening on :${port}`);
});
