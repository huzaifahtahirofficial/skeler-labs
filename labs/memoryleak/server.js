'use strict';

// MemoryLeak's only public listener is this token gate. ttyd and the Redis line
// bind loopback, so a shared slot URL without the per-session token reaches
// nothing. The Go API appends ?token=<LAB_TOKEN> when it hands the URL to the
// operator; the gate trades that for an HttpOnly cookie so ttyd's static
// assets and WebSocket upgrades stay authorised.

const crypto = require('node:crypto');
const http = require('node:http');
const net = require('node:net');

const TOKEN = process.env.LAB_TOKEN || '';
const TTYD_HOST = '127.0.0.1';
const TTYD_PORT = 8081;
const COOKIE = 'memoryleak_access';
const COOKIE_MAX_AGE = 7200;

if (!/^[0-9a-f]{32}$/.test(TOKEN)) {
  console.error('memoryleak: LAB_TOKEN is missing or malformed');
  process.exit(1);
}

const TOKEN_DIGEST = crypto.createHash('sha256').update(TOKEN).digest();

// Hash both sides before comparing. A direct timingSafeEqual on the UTF-8
// buffers throws when a crafted multibyte token has a different byte length,
// which would turn a bad token into an uncaught exception.
function tokenMatches(candidate) {
  if (typeof candidate !== 'string') {
    return false;
  }
  const digest = crypto.createHash('sha256').update(candidate).digest();
  return crypto.timingSafeEqual(digest, TOKEN_DIGEST);
}

function readCookie(header) {
  for (const part of String(header || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === COOKIE) {
      return part.slice(eq + 1).trim();
    }
  }
  return '';
}

// 'grant' means the token arrived in the query and the browser should receive
// the cookie; 'cookie' means a previous visit already did that.
function authorize(req) {
  let queryToken = '';
  try {
    queryToken = new URL(req.url, 'http://lab.invalid').searchParams.get('token') || '';
  } catch {
    queryToken = '';
  }
  if (queryToken && tokenMatches(queryToken)) return 'grant';
  if (tokenMatches(readCookie(req.headers.cookie))) return 'cookie';
  return '';
}

const deniedPage = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>MemoryLeak - access denied</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100dvh; display: grid; place-items: center;
    background: #08070a; color: #f4f4f5;
    font: 16px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  main { width: min(560px, calc(100vw - 40px)); }
  .tag {
    display: inline-block; margin-bottom: 18px; padding: 4px 10px;
    border: 1px solid #e11d2e; color: #ff5a67; font-size: 12px;
    letter-spacing: .14em; text-transform: uppercase;
  }
  h1 { margin: 0 0 12px; font-size: 22px; letter-spacing: -.01em; }
  p { margin: 0 0 10px; color: #b7b4bd; }
  code { color: #ff5a67; }
</style>
</head>
<body>
<main>
  <span class="tag">MemoryLeak console</span>
  <h1>Access token required</h1>
  <p>This terminal only answers a URL issued by your Skeler Labs session.</p>
  <p>Open the lab from your session page, or keep the <code>?token=</code> parameter on the URL.</p>
</main>
</body>
</html>
`;

function deny(res) {
  res.writeHead(403, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(deniedPage);
}

function upstreamHeaders(req) {
  const headers = { ...req.headers };
  headers.host = `${TTYD_HOST}:${TTYD_PORT}`;
  return headers;
}

function proxyHttp(req, res) {
  const upstream = http.request(
    {
      host: TTYD_HOST,
      port: TTYD_PORT,
      method: req.method,
      path: req.url,
      headers: upstreamHeaders(req),
    },
    (upRes) => {
      res.writeHead(upRes.statusCode || 502, upRes.headers);
      upRes.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    }
    res.end('terminal upstream unavailable');
  });
  req.pipe(upstream);
}

const server = http.createServer((req, res) => {
  if (req.url === '/healthz') {
    res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
    res.end('ok');
    return;
  }
  const mode = authorize(req);
  if (!mode) {
    deny(res);
    return;
  }
  if (mode === 'grant') {
    res.setHeader(
      'set-cookie',
      `${COOKIE}=${TOKEN}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}; Secure`,
    );
  }
  proxyHttp(req, res);
});

server.on('upgrade', (req, socket, head) => {
  if (!authorize(req)) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    socket.destroy();
    return;
  }

  const upstream = net.connect(TTYD_PORT, TTYD_HOST, () => {
    let raw = `${req.method} ${req.url} HTTP/1.1\r\n`;
    for (const [name, value] of Object.entries(req.headers)) {
      const values = Array.isArray(value) ? value : [value];
      for (const item of values) {
        raw += `${name}: ${item}\r\n`;
      }
    }
    raw += '\r\n';
    upstream.write(raw);
    if (head && head.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});

server.listen(8080, '0.0.0.0', () => {
  console.log('memoryleak: token gate on :8080 -> ttyd 127.0.0.1:8081');
});
