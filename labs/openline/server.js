'use strict';
// Skeler Labs - openline
//
// Zero-dependency Node HTTP server that replaces the old ttyd shell with a
// browser telnet session page on 8080. The real vulnerable line stays xinetd +
// telnetd on 2323; this server only bridges bytes between an SSE/HTTP client
// and the telnet socket, performing the minimal telnet option negotiation a
// terminal client needs (TTYPE, NAWS, SGA, ECHO, BINARY). No shell is forked
// here; the login prompt and operator account come from telnetd.
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 8080);
const PUBLIC_DIR = path.join(__dirname, 'public');
const TELNET_HOST = process.env.TELNET_HOST || '127.0.0.1';
const TELNET_PORT = Number(process.env.TELNET_PORT || 2323);
const LAB_INTERNAL_IP = process.env.LAB_INTERNAL_IP || '';
const LAB_PRETTY_HOST = process.env.LAB_PRETTY_HOST || '';

const MAX_SESSIONS = 16;
const MAX_INPUT_BYTES = 16384;
const sessions = new Map();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
};

const IAC = 255;
const DONT = 254;
const DO = 253;
const WONT = 252;
const WILL = 251;
const SB = 250;
const SE = 240;
const OPT_BINARY = 0;
const OPT_ECHO = 1;
const OPT_SGA = 3;
const OPT_TTYPE = 24;
const OPT_NAWS = 31;

class TelnetClient {
  constructor(session, socket) {
    this.session = session;
    this.socket = socket;
    this.state = 0;
    this.verb = 0;
    this.option = 0;
    this.sb = [];
  }

  send(bytes) {
    if (!this.socket || this.socket.destroyed) return;
    try {
      this.socket.write(bytes);
    } catch (err) {
      /* socket closed */
    }
  }

  command(verb, option) {
    this.send(Buffer.from([IAC, verb, option]));
  }

  sendNaws() {
    const cols = this.session.cols;
    const rows = this.session.rows;
    this.send(Buffer.from([
      IAC, SB, OPT_NAWS,
      (cols >> 8) & 0xff, cols & 0xff,
      (rows >> 8) & 0xff, rows & 0xff,
      IAC, SE,
    ]));
  }

  subnegotiation(option, payload) {
    this.send(Buffer.concat([
      Buffer.from([IAC, SB, option]),
      payload,
      Buffer.from([IAC, SE]),
    ]));
  }

  // Escape literal 0xFF bytes in client input and send to telnetd.
  writeData(bytes) {
    const out = [];
    for (let i = 0; i < bytes.length; i += 1) {
      const b = bytes[i];
      out.push(b);
      if (b === IAC) out.push(IAC);
    }
    this.send(Buffer.from(out));
  }

  resize() {
    if (this.session.naws) this.sendNaws();
  }

  // Strip and answer server-side telnet negotiation. Returns display bytes.
  feed(chunk) {
    const out = [];
    for (let i = 0; i < chunk.length; i += 1) {
      const b = chunk[i];
      switch (this.state) {
        case 0:
          if (b === IAC) {
            this.state = 1;
          } else if (b !== 0) {
            out.push(b);
          }
          break;
        case 1:
          if (b === IAC) {
            out.push(IAC);
            this.state = 0;
          } else if (b === WILL || b === WONT || b === DO || b === DONT) {
            this.verb = b;
            this.state = 2;
          } else if (b === SB) {
            this.sb = [];
            this.state = 3;
          } else {
            this.state = 0;
          }
          break;
        case 2:
          this.negotiate(this.verb, b);
          this.state = 0;
          break;
        case 3:
          if (b === IAC) {
            this.state = 4;
          }
          break;
        case 4:
          if (b === SE) {
            this.state = 0;
          } else if (b !== IAC) {
            this.state = 3;
          }
          break;
        default:
          this.state = 0;
      }
    }
    return Buffer.from(out);
  }

  negotiate(verb, option) {
    if (verb === WILL) {
      if (option === OPT_ECHO || option === OPT_SGA || option === OPT_BINARY) {
        this.command(DO, option);
      } else {
        this.command(DONT, option);
      }
      return;
    }
    if (verb === WONT) {
      this.command(DONT, option);
      return;
    }
    if (verb === DO) {
      if (option === OPT_TTYPE) {
        this.command(WILL, OPT_TTYPE);
        this.subnegotiation(OPT_TTYPE, Buffer.concat([Buffer.from([0]), Buffer.from('xterm-256color', 'ascii')]));
      } else if (option === OPT_NAWS) {
        this.command(WILL, OPT_NAWS);
        this.session.naws = true;
        this.sendNaws();
      } else if (option === OPT_SGA || option === OPT_BINARY) {
        this.command(WILL, option);
      } else {
        this.command(WONT, option);
      }
      return;
    }
    if (verb === DONT) {
      this.command(WONT, option);
    }
  }
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  try {
    rel = decodeURIComponent(rel);
  } catch (err) {
    res.writeHead(400);
    res.end('bad request');
    return;
  }
  const full = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!full.startsWith(PUBLIC_DIR + path.sep) && full !== PUBLIC_DIR) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  fs.readFile(full, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const type = MIME[path.extname(full).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'Content-Length': data.length,
    });
    res.end(data);
  });
}

function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (err) {
        reject(new Error('invalid json'));
      }
    });
    req.on('error', reject);
  });
}

function sseWrite(session, event, payload) {
  if (session.closed) return;
  try {
    session.res.write('event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n');
  } catch (err) {
    /* client gone */
  }
}

function closeSession(session, reason) {
  if (session.closed) return;
  session.closed = true;
  if (session.pingTimer) clearInterval(session.pingTimer);
  sessions.delete(session.id);
  if (session.socket && !session.socket.destroyed) session.socket.destroy();
  if (!session.res.writableEnded) {
    sseWriteRaw(session, 'close', { reason: reason || 'closed' });
    try {
      session.res.end();
    } catch (err) {
      /* ignore */
    }
  }
}

function sseWriteRaw(session, event, payload) {
  try {
    session.res.write('event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n');
  } catch (err) {
    /* ignore */
  }
}

function handleStream(req, res, url) {
  if (sessions.size >= MAX_SESSIONS) {
    json(res, 503, { error: 'too many active sessions' });
    return;
  }
  const cols = clampInt(url.searchParams.get('cols'), 20, 240, 100);
  const rows = clampInt(url.searchParams.get('rows'), 5, 90, 30);
  const id = crypto.randomBytes(9).toString('hex');

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': openline\n\n');

  const session = {
    id,
    res,
    cols,
    rows,
    naws: false,
    closed: false,
    socket: null,
    client: null,
    pingTimer: 0,
  };
  sessions.set(id, session);

  const socket = net.connect(TELNET_PORT, TELNET_HOST);
  session.socket = socket;
  session.client = new TelnetClient(session, socket);
  socket.setNoDelay(true);

  socket.on('connect', () => {
    if (session.closed) return;
    sseWrite(session, 'ready', { id });
  });
  socket.on('data', (chunk) => {
    if (session.closed) return;
    const clean = session.client.feed(chunk);
    if (clean.length > 0) {
      sseWrite(session, 'data', { b: clean.toString('base64') });
    }
  });
  socket.on('error', () => {
    closeSession(session, 'telnet connection failed');
  });
  socket.on('close', () => {
    closeSession(session, 'telnet connection closed');
  });

  session.pingTimer = setInterval(() => {
    if (session.closed) return;
    try {
      res.write(': ping\n\n');
    } catch (err) {
      closeSession(session, 'stream closed');
    }
  }, 15000);

  res.on('close', () => closeSession(session, 'stream closed'));
  req.on('aborted', () => closeSession(session, 'stream aborted'));
}

async function handleInput(req, res) {
  try {
    const body = await readJsonBody(req, MAX_INPUT_BYTES);
    const session = sessions.get(String(body.id || ''));
    if (!session || session.closed || !session.client) {
      json(res, 404, { error: 'session not found' });
      return;
    }
    const data = typeof body.data === 'string' ? Buffer.from(body.data, 'base64') : Buffer.alloc(0);
    if (data.length > MAX_INPUT_BYTES) {
      json(res, 413, { error: 'input too large' });
      return;
    }
    session.client.writeData(data);
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
  } catch (err) {
    json(res, 400, { error: err.message });
  }
}

async function handleResize(req, res) {
  try {
    const body = await readJsonBody(req, 4096);
    const session = sessions.get(String(body.id || ''));
    if (!session || session.closed || !session.client) {
      json(res, 404, { error: 'session not found' });
      return;
    }
    session.cols = clampInt(body.cols, 20, 240, session.cols);
    session.rows = clampInt(body.rows, 5, 90, session.rows);
    session.client.resize();
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
  } catch (err) {
    json(res, 400, { error: err.message });
  }
}

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (err) {
    res.writeHead(400);
    res.end('bad request');
    return;
  }
  const pathname = url.pathname;

  if (req.method === 'GET' && pathname === '/healthz') {
    json(res, 200, { ok: true, service: 'openline', sessions: sessions.size });
    return;
  }
  if (req.method === 'GET' && pathname === '/api/info') {
    json(res, 200, {
      lab: 'openline',
      target: LAB_INTERNAL_IP,
      host: LAB_PRETTY_HOST,
      service: { protocol: 'telnet', port: TELNET_PORT },
    });
    return;
  }
  if (req.method === 'GET' && pathname === '/api/stream') {
    handleStream(req, res, url);
    return;
  }
  if (req.method === 'POST' && pathname === '/api/input') {
    handleInput(req, res);
    return;
  }
  if (req.method === 'POST' && pathname === '/api/resize') {
    handleResize(req, res);
    return;
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    serveStatic(req, res, pathname);
    return;
  }
  res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('method not allowed');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('openline: telnet console listening on 0.0.0.0:' + PORT + ' -> ' + TELNET_HOST + ':' + TELNET_PORT);
});

process.on('SIGTERM', () => {
  for (const session of sessions.values()) closeSession(session, 'server stopping');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
});
