'use strict';

// Skeler Labs - commandinjection
//
// Intentionally vulnerable training service: a network diagnostics console
// that pastes the operator-supplied hostname into a shell command and runs it
// with child_process.exec. The per-session proof is seeded at /flag.txt by the
// entrypoint, so a shell metacharacter is enough to read it.
//
// The process holds no credentials that outlive a session.

const { exec } = require('node:child_process');
const http = require('node:http');

const PORT = Number(process.env.PORT || 8080);
const MAX_INPUT = 400;
const EXEC_TIMEOUT_MS = 15000;

function json(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readJSON(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 8192) {
        reject(new Error('request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

// The vulnerable part: the operator value is concatenated into a command
// string that /bin/sh executes. Nothing separates the hostname from the shell,
// so a semicolon, pipe or command substitution runs a second command as the
// lab user.
function runPing(host) {
  return new Promise((resolve) => {
    const command = `ping -c 1 -W 2 ${host}`;
    const started = Date.now();
    exec(command, { timeout: EXEC_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      const parts = [];
      if (stdout) parts.push(stdout.replace(/\s+$/, ''));
      if (stderr) parts.push(stderr.replace(/\s+$/, ''));
      let output = parts.join('\n').trim();
      let exitCode = 0;
      if (error) {
        exitCode = typeof error.code === 'number' ? error.code : 1;
        if (!output) {
          output = error.killed ? 'Command timed out.' : (error.message || 'Command failed.');
        }
      }
      resolve({
        exitCode,
        output: output || '(no output)',
        durationMs: Date.now() - started,
      });
    });
  });
}

function page() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>NetPulse - network diagnostics</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; padding:24px;
    background:#0b1114; color:#e5f2ee; font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif; }
  .card { width:min(760px,100%); background:#111b1f; border:1px solid #23343a;
    border-radius:12px; padding:28px; box-shadow:0 18px 50px #0008; }
  h1 { margin:0 0 4px; font-size:24px; letter-spacing:.02em; }
  .sub { margin:0 0 22px; color:#8aa3a0; }
  .bar { display:flex; gap:8px; }
  input { flex:1; min-width:0; padding:11px 12px; border-radius:8px;
    border:1px solid #2a3f45; background:#0b1518; color:#e5f2ee; }
  input:focus { outline:2px solid #2fbf9b; outline-offset:1px; }
  button { padding:11px 18px; border:0; border-radius:8px; background:#2fbf9b;
    color:#04211a; font-weight:700; cursor:pointer; }
  button:disabled { opacity:.6; cursor:wait; }
  .meta { margin:14px 0 0; color:#6f8783; font-size:12px; min-height:16px; }
  pre { margin:16px 0 0; padding:14px; min-height:120px; white-space:pre-wrap;
    word-break:break-word; background:#0b1518; border:1px solid #23343a;
    border-radius:8px; color:#a9c8c1; font-size:13px; }
</style>
</head>
<body>
<main class="card">
  <h1>NetPulse</h1>
  <p class="sub">Edge diagnostics for Meridian's network operations centre. Enter a host or IP and the node will ping it from the server.</p>
  <form id="ping-form">
    <div class="bar">
      <input id="host" name="host" type="text" placeholder="1.1.1.1"
             value="1.1.1.1" maxlength="400" autocomplete="off" spellcheck="false" required>
      <button id="go" type="submit">Run ping</button>
    </div>
  </form>
  <p class="meta" id="meta">The check runs from the edge node, not from your browser.</p>
  <pre id="result" hidden></pre>
</main>
<script>
  const form = document.getElementById('ping-form');
  const input = document.getElementById('host');
  const button = document.getElementById('go');
  const meta = document.getElementById('meta');
  const result = document.getElementById('result');

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    button.disabled = true;
    result.hidden = false;
    result.textContent = 'Running diagnostics...';
    meta.textContent = 'Contacting edge node...';
    try {
      const response = await fetch('/ping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: input.value }),
      });
      const data = await response.json();
      if (!response.ok) {
        result.textContent = data.error || 'Diagnostic failed';
        meta.textContent = 'Request rejected';
      } else {
        result.textContent = data.output;
        meta.textContent = 'Exit ' + data.exitCode + ' - ' + data.durationMs + ' ms';
      }
    } catch (err) {
      result.textContent = 'Request error: ' + err.message;
      meta.textContent = 'Request error';
    } finally {
      button.disabled = false;
    }
  });
</script>
</body>
</html>`;
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, `http://127.0.0.1:${PORT}`);

  if (req.method === 'GET' && pathname === '/') {
    const body = page();
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
    return;
  }

  if (req.method === 'GET' && pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ok');
    return;
  }

  if (req.method === 'POST' && pathname === '/ping') {
    let body;
    try {
      body = await readJSON(req);
    } catch (err) {
      json(res, 400, { error: err.message });
      return;
    }
    const host = String(body.host == null ? '' : body.host).trim();
    if (!host) {
      json(res, 400, { error: 'Enter a host or IP address.' });
      return;
    }
    if (host.length > MAX_INPUT) {
      json(res, 400, { error: 'That host is too long.' });
      return;
    }
    const result = await runPing(host);
    json(res, 200, result);
    return;
  }

  json(res, 404, { error: 'not found' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`commandinjection listening on 0.0.0.0:${PORT}`);
});
