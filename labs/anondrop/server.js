'use strict';
// Skeler Labs - anondrop
//
// Zero-dependency Node HTTP server that replaces the old ttyd shell with a
// browser FTP file browser on 8080. Every list, preview and download is a real
// anonymous FTP session against the vulnerable vsftpd service on 2121. The
// server process runs as `operator` and cannot read the ftp-owned proof file
// from disk; the flag is only reachable through the anonymous FTP login.
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT || 8080);
const PUBLIC_DIR = path.join(__dirname, 'public');
const FTP_HOST = process.env.FTP_HOST || '127.0.0.1';
const FTP_PORT = Number(process.env.FTP_PORT || 2121);
const FTP_USER = 'anonymous';
const FTP_PASS = 'anonymous@lab.local';
const LAB_INTERNAL_IP = process.env.LAB_INTERNAL_IP || '';
const LAB_PRETTY_HOST = process.env.LAB_PRETTY_HOST || '';
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 64 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

class FtpError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code || 0;
  }
}

class FtpControl {
  constructor() {
    this.socket = null;
    this.buf = '';
    this.lines = [];
    this.waiters = [];
    this.closed = false;
    this.error = null;
    this.transcript = [];
  }

  logOut(line) {
    this.transcript.push('< ' + line);
  }

  logIn(line) {
    this.transcript.push('> ' + line);
  }

  send(line) {
    this.logIn(line);
    this.socket.write(line + '\r\n');
  }

  async cmd(line) {
    this.send(line);
    return this.readReply();
  }

  waitLine() {
    if (this.lines.length) return Promise.resolve(this.lines.shift());
    if (this.error) return Promise.reject(this.error);
    if (this.closed) return Promise.reject(new FtpError('FTP connection closed', 421));
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }

  async readReply() {
    const first = await this.waitLine();
    this.logOut(first);
    const match = /^(\d{3})([ -])/.exec(first);
    if (!match) throw new FtpError('Unexpected FTP reply: ' + first, 500);
    const code = Number(match[1]);
    const lines = [first];
    if (match[2] === '-') {
      for (;;) {
        const next = await this.waitLine();
        this.logOut(next);
        lines.push(next);
        if (next.startsWith(match[1] + ' ')) break;
        if (lines.length > 200) throw new FtpError('FTP reply too long', code);
      }
    }
    return { code, lines, text: lines.join('\n') };
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: FTP_HOST, port: FTP_PORT });
      this.socket = socket;
      socket.setTimeout(10000, () => {
        socket.destroy(new Error('FTP connection timed out'));
      });
      socket.once('connect', resolve);
      socket.once('error', reject);
      socket.on('data', (chunk) => {
        this.buf += chunk.toString('latin1');
        let idx;
        while ((idx = this.buf.indexOf('\n')) >= 0) {
          let line = this.buf.slice(0, idx);
          this.buf = this.buf.slice(idx + 1);
          if (line.endsWith('\r')) line = line.slice(0, -1);
          this.lines.push(line);
          if (this.waiters.length) {
            const waiter = this.waiters.shift();
            waiter.resolve(this.lines.shift());
          }
        }
      });
      socket.on('error', (err) => this.fail(err));
      socket.on('close', () => {
        this.closed = true;
        this.fail(new FtpError('FTP connection closed', 421));
      });
    }).catch((err) => {
      throw new FtpError('FTP connection failed: ' + (err.code || err.message), 502);
    });
    const greeting = await this.readReply();
    if (greeting.code !== 220) throw new FtpError('FTP server refused the connection', greeting.code);
    const user = await this.cmd('USER ' + FTP_USER);
    if (user.code !== 331 && user.code !== 230) throw new FtpError('Anonymous login was rejected', user.code);
    if (user.code === 331) {
      this.logIn('PASS ********');
      this.socket.write('PASS ' + FTP_PASS + '\r\n');
      const pass = await this.readReply();
      if (pass.code !== 230) throw new FtpError('Anonymous login was rejected', pass.code);
    }
    const type = await this.cmd('TYPE I');
    if (type.code !== 200) throw new FtpError('Could not set binary transfer mode', type.code);
  }

  fail(err) {
    this.error = err;
    while (this.waiters.length) {
      const waiter = this.waiters.shift();
      waiter.reject(err);
    }
  }

  async openData() {
    const reply = await this.cmd('PASV');
    if (reply.code !== 227) throw new FtpError('PASV failed: ' + reply.text, reply.code);
    const match = /\((\d+),(\d+),(\d+),(\d+),(\d+),(\d+)\)/.exec(reply.text);
    if (!match) throw new FtpError('Could not parse PASV reply', reply.code);
    const host = [match[1], match[2], match[3], match[4]].map(Number).join('.');
    const port = Number(match[5]) * 256 + Number(match[6]);
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host, port });
      socket.setTimeout(10000, () => socket.destroy(new Error('FTP data connection timed out')));
      socket.once('connect', () => resolve(socket));
      socket.once('error', (err) => reject(new FtpError('FTP data connection failed: ' + err.message, 425)));
    });
  }

  readData(socket) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      socket.on('data', (chunk) => {
        total += chunk.length;
        if (total > MAX_FILE_BYTES) {
          socket.destroy(new Error('File exceeds transfer limit'));
          return;
        }
        chunks.push(chunk);
      });
      socket.once('end', () => resolve(Buffer.concat(chunks)));
      socket.once('error', reject);
    });
  }

  async list(virtualPath) {
    const dataSocket = await this.openData();
    const dataPromise = this.readData(dataSocket);
    this.send('LIST ' + virtualPath);
    const first = await this.readReply();
    if (first.code >= 400) {
      dataSocket.destroy();
      dataPromise.catch(() => {});
      throw new FtpError(first.text, first.code);
    }
    const data = await dataPromise;
    const done = await this.readReply();
    if (done.code >= 400) throw new FtpError(done.text, done.code);
    return data.toString('utf8');
  }

  async retrieve(virtualPath) {
    const dataSocket = await this.openData();
    const dataPromise = this.readData(dataSocket);
    this.send('RETR ' + virtualPath);
    const first = await this.readReply();
    if (first.code >= 400) {
      dataSocket.destroy();
      dataPromise.catch(() => {});
      throw new FtpError(first.text, first.code);
    }
    const data = await dataPromise;
    const done = await this.readReply();
    if (done.code >= 400) throw new FtpError(done.text, done.code);
    return data;
  }

  async close() {
    try {
      if (!this.closed && this.socket && !this.socket.destroyed) {
        this.send('QUIT');
      }
    } catch (err) {
      /* ignore */
    }
    if (this.socket && !this.socket.destroyed) this.socket.destroy();
  }
}

async function withFtp(fn) {
  const ftp = new FtpControl();
  try {
    await ftp.connect();
    const result = await fn(ftp);
    return { result, transcript: ftp.transcript.slice(-80) };
  } finally {
    await ftp.close();
  }
}

function normalizeVirtualPath(input) {
  let p = String(input == null ? '/' : input);
  if (!p.startsWith('/')) p = '/' + p;
  if (p.includes('\0') || p.includes('\n') || p.includes('\r')) {
    throw new FtpError('Invalid path', 400);
  }
  const parts = [];
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) throw new FtpError('Path escapes the FTP root', 400);
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return '/' + parts.join('/');
}

function parseListing(text) {
  const entries = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\r$/, '');
    if (!line || line.startsWith('total ')) continue;
    const m = /^([dlbcps-])([rwxstST-]{9})\s+\d+\s+\S+\s+\S+\s+(\d+)\s+([A-Z][a-z]{2}\s+\d{1,2}\s+(?:\d{2}:\d{2}|\d{4}))\s+(.+)$/.exec(line);
    if (!m) continue;
    let name = m[5];
    let target = '';
    const arrow = name.indexOf(' -> ');
    if (arrow >= 0) {
      target = name.slice(arrow + 4);
      name = name.slice(0, arrow);
    }
    entries.push({
      name: name,
      type: m[1] === 'd' ? 'dir' : 'file',
      size: Number(m[3]) || 0,
      mtime: m[4],
      mode: m[1] + m[2],
      target: target || undefined,
    });
  }
  entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return entries;
}

function looksText(buf) {
  const sample = buf.subarray(0, Math.min(buf.length, 8192));
  for (let i = 0; i < sample.length; i += 1) {
    if (sample[i] === 0) return false;
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample);
    return true;
  } catch (err) {
    return false;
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

function ftpStatus(err) {
  if (err instanceof FtpError) {
    if (err.code === 400) return 400;
    if (err.code === 550 || err.code === 450) return 404;
    return 502;
  }
  return 500;
}

function ftpMessage(err) {
  if (err instanceof FtpError) return err.message;
  return 'FTP request failed';
}

const server = http.createServer(async (req, res) => {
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
    json(res, 200, { ok: true, service: 'anondrop' });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/info') {
    json(res, 200, {
      lab: 'anondrop',
      target: LAB_INTERNAL_IP,
      host: LAB_PRETTY_HOST,
      service: { protocol: 'ftp', port: FTP_PORT, login: 'anonymous' },
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/list') {
    try {
      const virtualPath = normalizeVirtualPath(url.searchParams.get('path') || '/');
      const { result, transcript } = await withFtp((ftp) => ftp.list(virtualPath));
      const entries = parseListing(result);
      const parent = virtualPath === '/' ? '' : (virtualPath.slice(0, virtualPath.lastIndexOf('/')) || '/');
      json(res, 200, { path: virtualPath, parent, entries, transcript });
    } catch (err) {
      json(res, ftpStatus(err), { error: ftpMessage(err) });
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/file') {
    try {
      const virtualPath = normalizeVirtualPath(url.searchParams.get('path') || '');
      if (virtualPath === '/') throw new FtpError('Not a file', 400);
      const { result, transcript } = await withFtp((ftp) => ftp.retrieve(virtualPath));
      const binary = !looksText(result);
      let text = '';
      let truncated = false;
      if (!binary) {
        text = result.subarray(0, MAX_PREVIEW_BYTES).toString('utf8');
        truncated = result.length > MAX_PREVIEW_BYTES;
      }
      json(res, 200, {
        path: virtualPath,
        name: virtualPath.slice(virtualPath.lastIndexOf('/') + 1),
        size: result.length,
        binary,
        truncated,
        text,
        transcript,
      });
    } catch (err) {
      json(res, ftpStatus(err), { error: ftpMessage(err) });
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/download') {
    let virtualPath;
    try {
      virtualPath = normalizeVirtualPath(url.searchParams.get('path') || '');
      if (virtualPath === '/') throw new FtpError('Not a file', 400);
    } catch (err) {
      json(res, 400, { error: ftpMessage(err) });
      return;
    }
    try {
      const { result } = await withFtp((ftp) => ftp.retrieve(virtualPath));
      const name = virtualPath.slice(virtualPath.lastIndexOf('/') + 1).replace(/["\r\n]/g, '_');
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="' + name + '"',
        'Content-Length': result.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(result);
    } catch (err) {
      json(res, ftpStatus(err), { error: ftpMessage(err) });
    }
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
  console.log('anondrop: FTP browser listening on 0.0.0.0:' + PORT + ' -> ftp ' + FTP_HOST + ':' + FTP_PORT);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
