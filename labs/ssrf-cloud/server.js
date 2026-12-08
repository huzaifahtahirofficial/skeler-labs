'use strict';

// Skeler Labs - ssrf-cloud
//
// Intentionally vulnerable training service: a cloud image-fetcher proxy that
// accepts any URL from the browser and retrieves it from the server. A private
// admin route is bound to loopback only, so the proof cannot be requested
// directly over the public listener; the fetcher is the way to reach it.
//
// The process holds no credentials that outlive a session.

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const dns = require('node:dns');
const { URL } = require('node:url');

const PORT = Number(process.env.PORT || 8080);
const FLAG_FILE = process.env.LAB_FLAG_FILE || '/tmp/lab-flag';
const MAX_FETCH_BYTES = 1024 * 1024;
const FETCH_TIMEOUT_MS = 5000;

function takeFlag() {
  let raw;
  try {
    raw = fs.readFileSync(FLAG_FILE, 'utf8').trim();
  } catch (err) {
    console.error(`ssrf-cloud: cannot read ${FLAG_FILE}: ${err.message}`);
    process.exit(1);
  }
  try {
    fs.unlinkSync(FLAG_FILE);
  } catch {
    // Already removed; nothing to clean up.
  }
  if (!/^SKLER\{[A-Za-z0-9_-]+\}$/.test(raw)) {
    console.error('ssrf-cloud: LAB_FLAG has an invalid format');
    process.exit(1);
  }
  return raw;
}

const flag = takeFlag();
delete process.env.LAB_FLAG;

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

// The vulnerable part: the fetcher accepts any http(s) URL and chooses the
// target itself. Loopback is intentionally allowed, which is how the private
// admin route is reached. As a platform safety measure only, private and
// link-local addresses (RFC1918, artifact-registry/6PN ULA, cloud metadata) are
// refused after DNS resolution, so the same bug cannot be used to pivot into
// the host network.
function isLoopback(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1' || ip.startsWith('127.');
}

function isBlockedAddress(ip) {
  if (isLoopback(ip)) return false;
  if (net.isIPv4(ip)) {
    const octets = ip.split('.').map(Number);
    const [a, b] = octets;
    if (a === 0 || a === 10) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 169 && b === 254) return true; // link-local and cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower.startsWith('::ffff:')) return isBlockedAddress(lower.slice(7));
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA, incl. Fly 6PN
    if (lower.startsWith('fe80')) return true; // link-local
    if (lower === '::' || lower === '0:0:0:0:0:0:0:0') return true;
    return false;
  }
  return true;
}

// Resolve once and hand the vetted address to the socket, so a hostname cannot
// pass the check and then rebind to a private address before connect.
function guardedLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) {
      callback(err);
      return;
    }
    if (!addresses || !addresses.length) {
      callback(new Error('target did not resolve'));
      return;
    }
    if (addresses.some((entry) => isBlockedAddress(entry.address))) {
      callback(new Error('target address is not permitted'));
      return;
    }
    if (options && options.all) {
      callback(null, addresses);
      return;
    }
    const preferred = addresses.find((entry) => entry.family === 4) || addresses[0];
    callback(null, preferred.address, preferred.family);
  });
}

function fetchTarget(rawUrl) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(String(rawUrl || ''));
    } catch {
      reject(new Error('invalid URL'));
      return;
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      reject(new Error('unsupported URL scheme'));
      return;
    }

    let hostname = target.hostname;
    if (hostname.startsWith('[') && hostname.endsWith(']')) hostname = hostname.slice(1, -1);
    if (net.isIP(hostname) && isBlockedAddress(hostname)) {
      reject(new Error('target address is not permitted'));
      return;
    }

    const transport = target.protocol === 'https:' ? https : http;
    const req = transport.request(target, { method: 'GET', lookup: guardedLookup }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_FETCH_BYTES) {
          req.destroy(new Error('response too large'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        resolve({
          status: res.statusCode || 0,
          headers: res.headers,
          body,
        });
      });
    });
    req.setTimeout(FETCH_TIMEOUT_MS, () => req.destroy(new Error('fetch timed out')));
    req.on('error', reject);
    req.end();
  });
}

function page() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CloudLens - image fetcher</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; padding:24px;
    background:#0d1117; color:#e6edf3; font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif; }
  .card { width:min(720px,100%); background:#161b22; border:1px solid #30363d;
    border-radius:12px; padding:28px; box-shadow:0 18px 50px #0008; }
  h1 { margin:0 0 6px; font-size:24px; }
  p { color:#9198a1; margin:0 0 20px; }
  form { display:flex; gap:8px; }
  input { flex:1; min-width:0; padding:10px 12px; border-radius:8px;
    border:1px solid #30363d; background:#0d1117; color:#e6edf3; }
  button { padding:10px 16px; border:0; border-radius:8px; background:#2f81f7;
    color:#fff; font-weight:600; cursor:pointer; }
  button:disabled { opacity:.6; cursor:wait; }
  pre { margin:20px 0 0; padding:14px; white-space:pre-wrap; word-break:break-word;
    background:#0d1117; border:1px solid #30363d; border-radius:8px; color:#8b949e; }
  img { display:block; max-width:100%; max-height:420px; margin:20px auto 0; border-radius:8px; }
</style>
</head>
<body>
<main class="card">
  <h1>CloudLens</h1>
  <p>Enter a URL and our servers will fetch the image for you.</p>
  <form id="fetch-form">
    <input id="url" name="url" type="url" placeholder="http://example.com/image.jpg"
           value="http://example.com/image.jpg" required>
    <button id="go" type="submit">Fetch image</button>
  </form>
  <pre id="result" hidden></pre>
  <img id="preview" alt="Fetched image preview" hidden>
</main>
<script>
  const form = document.getElementById('fetch-form');
  const input = document.getElementById('url');
  const button = document.getElementById('go');
  const result = document.getElementById('result');
  const preview = document.getElementById('preview');

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    button.disabled = true;
    result.hidden = false;
    preview.hidden = true;
    result.textContent = 'Fetching...';
    try {
      const response = await fetch('/fetch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: input.value }),
      });
      const data = await response.json();
      if (!response.ok) {
        result.textContent = data.error || 'Fetch failed';
      } else if (data.contentType && data.contentType.startsWith('image/')) {
        result.textContent = 'Fetched ' + data.contentType + ' (' + data.status + ')';
        preview.src = 'data:' + data.contentType + ';base64,' + data.bodyBase64;
        preview.hidden = false;
      } else {
        const body = data.body !== undefined ? data.body : '[binary response, ' + data.size + ' bytes]';
        result.textContent = 'Status ' + data.status + '\\n' + data.contentType + '\\n\\n' + body;
      }
    } catch (err) {
      result.textContent = 'Request error: ' + err.message;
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

  // Private admin route. Bound to loopback only: a direct public request to
  // the container port cannot reach it, but the server-side fetcher can. The
  // Host check keeps it private even if a platform proxy connects over
  // loopback, since a public request still carries the public hostname.
  if (req.method === 'GET' && pathname === '/internal/admin-flag') {
    const remote = req.socket.remoteAddress || '';
    const loopbackRemote =
      remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    let loopbackHost = false;
    try {
      const host = new URL(`http://${req.headers.host || ''}`).hostname;
      loopbackHost = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
    } catch {
      loopbackHost = false;
    }
    if (!loopbackRemote || !loopbackHost) {
      json(res, 403, { error: 'forbidden' });
      return;
    }
    json(res, 200, { flag });
    return;
  }

  if (req.method === 'POST' && pathname === '/fetch') {
    let body;
    try {
      body = await readJSON(req);
    } catch (err) {
      json(res, 400, { error: err.message });
      return;
    }
    try {
      const fetched = await fetchTarget(body.url);
      const contentType = String(fetched.headers['content-type'] || 'application/octet-stream');
      const isText = contentType.startsWith('text/') || contentType.includes('json') || contentType.includes('xml');
      json(res, 200, {
        status: fetched.status,
        contentType,
        size: fetched.body.length,
        body: isText ? fetched.body.toString('utf8') : undefined,
        bodyBase64: fetched.body.toString('base64'),
      });
      return;
    } catch (err) {
      json(res, 502, { error: `fetch failed: ${err.message}` });
      return;
    }
  }

  json(res, 404, { error: 'not found' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`ssrf-cloud listening on 0.0.0.0:${PORT}`);
});
