'use strict';
// Skeler Labs - lightsaber
//
// Zero-dependency Node HTTP server that replaces the old ttyd shell with the
// LaserCorp printer and feed operations console on 8080. Every panel talks to
// the real loopback services: PJL over TCP 9100 to printer.py, and Print.Feed
// over h2c gRPC to the feed engine on 9000. The Node process runs as `analyst`
// and cannot read the printer queue, NVRAM or proofs from disk; those stay
// behind the vulnerable services.
const http = require('node:http');
const net = require('node:net');
const http2 = require('node:http2');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT || 8080);
const PUBLIC_DIR = path.join(__dirname, 'public');
const PRINTER_HOST = process.env.PRINTER_HOST || '127.0.0.1';
const PRINTER_PORT = Number(process.env.PRINTER_PORT || 9100);
const FEED_HOST = process.env.FEED_HOST || '127.0.0.1';
const FEED_PORT = Number(process.env.FEED_PORT || 9000);
const LAB_INTERNAL_IP = process.env.LAB_INTERNAL_IP || '';
const LAB_PRETTY_HOST = process.env.LAB_PRETTY_HOST || '';
const UEL = '\x1b%-12345X';
const PJL_TIMEOUT_MS = 6000;
const PJL_IDLE_MS = 180;
const MAX_PJL_RESPONSE = 2 * 1024 * 1024;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_NVRAM_READ = 2048;
const MAX_FEED_PAYLOAD = 64 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

class LabError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status || 502;
  }
}

function pjlExchange(lines) {
  return new Promise((resolve, reject) => {
    const body = lines.join('\r\n');
    const payload = UEL + '\r\n' + body + '\r\n' + UEL;
    const socket = net.createConnection({ host: PRINTER_HOST, port: PRINTER_PORT });
    const chunks = [];
    let total = 0;
    let settled = false;
    let idleTimer = null;
    const hardTimer = setTimeout(() => finish(new LabError('PJL request timed out', 504)), PJL_TIMEOUT_MS);

    function finish(err) {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      if (idleTimer) clearTimeout(idleTimer);
      socket.destroy();
      if (err) reject(err);
      else resolve(Buffer.concat(chunks));
    }

    socket.on('connect', () => socket.write(payload, 'latin1'));
    socket.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_PJL_RESPONSE) {
        finish(new LabError('PJL response exceeded limit', 502));
        return;
      }
      chunks.push(chunk);
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => finish(null), PJL_IDLE_MS);
    });
    socket.on('error', (err) => {
      finish(new LabError('Printer connection failed: ' + (err.code || err.message), 502));
    });
    socket.on('close', () => {
      if (!settled) finish(null);
    });
  });
}

function parseBlocks(text) {
  return text
    .split('\x0c')
    .map((chunk) => chunk.replace(/^\r?\n+/, '').replace(/\r?\n+$/, ''))
    .filter((chunk) => chunk.length > 0);
}

function infoLines(block) {
  const lines = block.split(/\r?\n/);
  lines.shift();
  return lines;
}

async function printerInfo(cats) {
  const buf = await pjlExchange(cats.map((c) => '@PJL INFO ' + c));
  const blocks = parseBlocks(buf.toString('latin1'));
  const sections = {};
  cats.forEach((cat, idx) => {
    const block = blocks[idx];
    sections[cat] = block ? infoLines(block) : [];
  });
  return sections;
}

async function printerJobs() {
  const buf = await pjlExchange(['@PJL FSDIRLIST NAME="0:/pjl/jobs" ENTRY=1 COUNT=65535']);
  const blocks = parseBlocks(buf.toString('latin1'));
  const block = blocks[0] || '';
  if (block.includes('FILEERROR')) {
    throw new LabError('Printer file system error', 502);
  }
  const lines = block.split(/\r?\n/);
  lines.shift();
  const jobs = [];
  for (const line of lines) {
    const m = /^(\S+)\s+TYPE=FILE(?:\s+SIZE=(\d+))?$/.exec(line.trim());
    if (m) jobs.push({ name: m[1], size: Number(m[2] || 0), kind: 'file' });
  }
  jobs.sort((a, b) => a.name.localeCompare(b.name));
  return jobs;
}

async function printerFile(name) {
  if (!/^[A-Za-z0-9._-]+$/.test(name)) {
    throw new LabError('Invalid job name', 400);
  }
  const buf = await pjlExchange(['@PJL FSUPLOAD NAME="0:/pjl/jobs/' + name + '" OFFSET=0 SIZE=' + MAX_FILE_BYTES]);
  const rn = buf.indexOf('\r\n');
  if (rn < 0) throw new LabError('Malformed FSUPLOAD response', 502);
  const header = buf.subarray(0, rn).toString('latin1');
  if (header.includes('FILEERROR')) throw new LabError('Job not found', 404);
  const m = /SIZE=(\d+)/.exec(header);
  if (!m) throw new LabError('Malformed FSUPLOAD header', 502);
  const size = Number(m[1]);
  if (buf.length < rn + 2 + size) throw new LabError('Truncated FSUPLOAD response', 502);
  return buf.subarray(rn + 2, rn + 2 + size);
}

async function readNvram(start, length) {
  const lines = [];
  for (let addr = start; addr < start + length; addr += 1) {
    lines.push('@PJL RNVRAM ADDRESS=' + addr);
  }
  const buf = await pjlExchange(lines);
  const blocks = parseBlocks(buf.toString('latin1'));
  const out = Buffer.alloc(length);
  for (let i = 0; i < length; i += 1) {
    const block = blocks[i] || '';
    const m = /DATA=(\d+)/.exec(block);
    out[i] = m ? Math.min(255, Number(m[1])) : 0;
  }
  return { start, length, data: out };
}

function hexdump(buf, base) {
  const rows = [];
  for (let offset = 0; offset < buf.length; offset += 16) {
    const slice = buf.subarray(offset, offset + 16);
    const hex = [];
    let ascii = '';
    for (let i = 0; i < 16; i += 1) {
      if (i < slice.length) {
        hex.push(slice[i].toString(16).padStart(2, '0'));
        const c = slice[i];
        ascii += c >= 32 && c < 127 ? String.fromCharCode(c) : '.';
      } else {
        hex.push('  ');
      }
      if (i === 7) hex.push('');
    }
    rows.push({
      address: (base + offset).toString(16).padStart(4, '0'),
      hex: hex.join(' '),
      ascii: ascii,
    });
  }
  return rows;
}

function varint(n) {
  const bytes = [];
  let value = n;
  while (value >= 0x80) {
    bytes.push((value & 0x7f) | 0x80);
    value = Math.floor(value / 128);
  }
  bytes.push(value & 0x7f);
  return Buffer.from(bytes);
}

function encodeFeedRequest(data) {
  const payload = Buffer.from(data, 'utf8');
  const tag = Buffer.from([0x0a]);
  const msg = Buffer.concat([tag, varint(payload.length), payload]);
  const header = Buffer.alloc(5);
  header[0] = 0;
  header.writeUInt32BE(msg.length, 1);
  return Buffer.concat([header, msg]);
}

function decodeFeedResponse(body) {
  let offset = 0;
  let feed = null;
  while (offset + 5 <= body.length) {
    const marker = body[offset];
    if (marker !== 0) throw new LabError('Unsupported compressed gRPC response', 502);
    const len = body.readUInt32BE(offset + 1);
    offset += 5;
    if (offset + len > body.length) break;
    const msg = body.subarray(offset, offset + len);
    offset += len;
    let pos = 0;
    while (pos < msg.length) {
      let shift = 0;
      let wire = 0;
      let byte;
      do {
        if (pos >= msg.length) break;
        byte = msg[pos];
        pos += 1;
        wire |= (byte & 0x7f) << shift;
        shift += 7;
      } while (byte & 0x80);
      const field = wire >> 3;
      const type = wire & 7;
      if (type === 2) {
        let shift2 = 0;
        let vlen = 0;
        let b2;
        do {
          b2 = msg[pos];
          pos += 1;
          vlen |= (b2 & 0x7f) << shift2;
          shift2 += 7;
        } while (b2 & 0x80);
        const data = msg.subarray(pos, pos + vlen);
        pos += vlen;
        if (field === 1) feed = data.toString('utf8');
      } else if (type === 0) {
        let b3;
        do {
          b3 = msg[pos];
          pos += 1;
        } while (b3 & 0x80);
      } else {
        break;
      }
    }
  }
  return feed;
}

function feedRequest(data) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const client = http2.connect('http://' + FEED_HOST + ':' + FEED_PORT);
    const timeout = setTimeout(() => finish(new LabError('Feed engine timed out', 504)), 6000);

    function finish(err, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try {
        client.close();
      } catch (e) {
        /* ignore */
      }
      if (err) reject(err);
      else resolve(result);
    }

    client.on('error', (err) => {
      finish(new LabError('Feed engine connection failed: ' + (err.code || err.message), 502));
    });

    let headers = {};
    let trailers = {};
    let req;
    try {
      req = client.request({
        ':method': 'POST',
        ':path': '/Print/Feed',
        'content-type': 'application/grpc',
        te: 'trailers',
      });
    } catch (err) {
      finish(new LabError('Could not open gRPC stream', 502));
      return;
    }
    req.on('response', (h) => { headers = h; });
    req.on('trailers', (h) => { trailers = h; });
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('error', (err) => {
      finish(new LabError('Feed engine stream failed: ' + (err.code || err.message), 502));
    });
    req.on('end', () => {
      const statusText = trailers['grpc-status'] || headers['grpc-status'] || '0';
      const status = Number(statusText);
      if (status !== 0) {
        let message = trailers['grpc-message'] || headers['grpc-message'] || 'gRPC call failed';
        try {
          message = decodeURIComponent(message);
        } catch (e) {
          /* keep raw */
        }
        finish(null, { ok: false, feed: null, grpcStatus: status, message: message });
        return;
      }
      let feed = null;
      try {
        feed = decodeFeedResponse(Buffer.concat(chunks));
      } catch (err) {
        finish(err);
        return;
      }
      finish(null, { ok: true, feed: feed, grpcStatus: status, message: 'OK' });
    });
    req.end(encodeFeedRequest(data));
  });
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

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limit) {
        reject(new LabError('request body too large', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => reject(new LabError('request failed', 400)));
  });
}

function readJson(req, limit) {
  return readBody(req, limit).then((text) => {
    try {
      return JSON.parse(text || '{}');
    } catch (err) {
      throw new LabError('invalid JSON body', 400);
    }
  });
}

function sanitizePjlOutput(text) {
  return text
    .replace(/\x0c/g, '\n---- form feed ----\n')
    .replace(/[^\x09\x0a\x0d\x20-\x7e]/g, (ch) => '\\x' + ch.charCodeAt(0).toString(16).padStart(2, '0'));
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
  try {
    if (req.method === 'GET' && pathname === '/healthz') {
      json(res, 200, { ok: true, service: 'lightsaber' });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/info') {
      json(res, 200, {
        lab: 'lightsaber',
        target: LAB_INTERNAL_IP,
        host: LAB_PRETTY_HOST,
        service: { protocol: 'pjl', port: PRINTER_PORT },
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/printer/status') {
      const cats = ['ID', 'STATUS', 'CONFIG', 'FILESYS', 'MEMORY', 'PAGECOUNT', 'SUPPLIES'];
      const sections = await printerInfo(cats);
      json(res, 200, { sections: sections });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/printer/jobs') {
      const jobs = await printerJobs();
      json(res, 200, { jobs: jobs });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/printer/file') {
      const name = url.searchParams.get('name') || '';
      const data = await printerFile(name);
      const safe = name.replace(/["\r\n]/g, '_');
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="' + safe + '"',
        'Content-Length': data.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(data);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/printer/nvram') {
      const body = await readJson(req, 4096);
      const start = Number(body.start);
      const length = Number(body.length);
      if (!Number.isInteger(start) || start < 0 || start > 65535) {
        throw new LabError('start must be 0-65535', 400);
      }
      if (!Number.isInteger(length) || length < 1 || length > MAX_NVRAM_READ) {
        throw new LabError('length must be 1-' + MAX_NVRAM_READ, 400);
      }
      if (start + length > 65536) {
        throw new LabError('range exceeds NVRAM size (65536)', 400);
      }
      const result = await readNvram(start, length);
      const rows = hexdump(result.data, start);
      const visible = result.data.toString('latin1').replace(/[^\x20-\x7e]/g, '.');
      json(res, 200, { start: start, length: length, rows: rows, ascii: visible });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/printer/pjl') {
      const body = await readJson(req, 8192);
      const rawInput = typeof body.command === 'string' ? body.command : '';
      const lines = rawInput
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => (/^@PJL\b/i.test(l) ? l : '@PJL ' + l));
      if (!lines.length) throw new LabError('command is required', 400);
      if (lines.length > 64) throw new LabError('too many PJL lines (max 64)', 400);
      if (lines.join('\n').length > 4000) throw new LabError('PJL payload too large', 400);
      const buf = await pjlExchange(lines);
      json(res, 200, {
        bytes: buf.length,
        blocks: parseBlocks(buf.toString('latin1')),
        output: sanitizePjlOutput(buf.toString('latin1')),
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/feed') {
      const body = await readJson(req, MAX_FEED_PAYLOAD + 4096);
      let payload;
      if (typeof body.payload === 'string' && body.payload.trim()) {
        payload = body.payload;
      } else {
        const feedUrl = typeof body.url === 'string' ? body.url.trim() : '';
        if (!feedUrl) throw new LabError('url or payload is required', 400);
        payload = JSON.stringify({ feed_url: feedUrl });
      }
      if (Buffer.byteLength(payload, 'utf8') > MAX_FEED_PAYLOAD) {
        throw new LabError('payload too large', 413);
      }
      const result = await feedRequest(payload);
      json(res, 200, result);
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(req, res, pathname);
      return;
    }
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('method not allowed');
  } catch (err) {
    const status = err instanceof LabError ? err.status : 500;
    json(res, status, { error: err.message || 'request failed' });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(
    'lightsaber: Printer console listening on 0.0.0.0:' + PORT +
    ' -> pjl ' + PRINTER_HOST + ':' + PRINTER_PORT +
    ', feed ' + FEED_HOST + ':' + FEED_PORT
  );
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
