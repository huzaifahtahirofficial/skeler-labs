'use strict';
// Skeler Labs - memoryleak
//
// Zero-dependency Node HTTP server that replaces the old ttyd shell with a
// browser Redis console on 8080. Every command is a real RESP2 request to the
// unauthenticated redis-server on 127.0.0.1:6379. The Node process runs as
// `operator` and cannot read the proof from disk or the server's memory; the
// flag is only reachable through the open Redis port.
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT || 8080);
const PUBLIC_DIR = path.join(__dirname, 'public');
const REDIS_HOST = process.env.REDIS_HOST || '127.0.0.1';
const REDIS_PORT = Number(process.env.REDIS_PORT || 6379);
const LAB_INTERNAL_IP = process.env.LAB_INTERNAL_IP || '';
const LAB_PRETTY_HOST = process.env.LAB_PRETTY_HOST || '';
const COMMAND_TIMEOUT_MS = 4000;
const MAX_OUTPUT_CHARS = 100 * 1024;
const MAX_KEYS = 200;
const MAX_ARGV = 256;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

class RedisError extends Error {
  constructor(message) {
    super(message);
    this.redis = true;
  }
}

function encodeCommand(args) {
  const parts = [Buffer.from('*' + args.length + '\r\n', 'latin1')];
  for (const arg of args) {
    const buf = Buffer.isBuffer(arg) ? arg : Buffer.from(String(arg), 'utf8');
    parts.push(Buffer.from('$' + buf.length + '\r\n', 'latin1'));
    parts.push(buf);
    parts.push(Buffer.from('\r\n', 'latin1'));
  }
  return Buffer.concat(parts);
}

class RespReader {
  constructor() {
    this.buf = Buffer.alloc(0);
  }

  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
  }

  line() {
    const idx = this.buf.indexOf('\r\n');
    if (idx < 0) return null;
    const line = this.buf.subarray(0, idx).toString('utf8');
    this.buf = this.buf.subarray(idx + 2);
    return line;
  }

  parse() {
    if (!this.buf.length) return undefined;
    const type = this.buf[0];
    if (type === 0x2b || type === 0x2d || type === 0x3a) {
      const line = this.line();
      if (line === null) return undefined;
      if (type === 0x2b) return { type: 'status', value: line.slice(1) };
      if (type === 0x2d) return { type: 'error', value: line.slice(1) };
      return { type: 'integer', value: Number(line.slice(1)) };
    }
    if (type === 0x24) {
      const line = this.line();
      if (line === null) return undefined;
      const len = Number(line.slice(1));
      if (len < 0) return { type: 'nil', value: null };
      if (this.buf.length < len + 2) return undefined;
      const data = this.buf.subarray(0, len);
      this.buf = this.buf.subarray(len + 2);
      return { type: 'bulk', value: Buffer.from(data) };
    }
    if (type === 0x2a) {
      const line = this.line();
      if (line === null) return undefined;
      const count = Number(line.slice(1));
      if (count < 0) return { type: 'nil', value: null };
      const out = [];
      for (let i = 0; i < count; i += 1) {
        const item = this.parse();
        if (item === undefined) {
          throw new Error('incomplete array parse');
        }
        out.push(item);
      }
      return { type: 'array', value: out };
    }
    if (type === 0x5f) {
      const line = this.line();
      if (line === null) return undefined;
      return { type: 'nil', value: null };
    }
    throw new Error('unexpected RESP type 0x' + type.toString(16));
  }
}

function runCommands(commands) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: REDIS_HOST, port: REDIS_PORT });
    const reader = new RespReader();
    const replies = [];
    let pending = 0;
    let settled = false;
    const timer = setTimeout(() => finish(new Error('Redis command timed out')), COMMAND_TIMEOUT_MS);

    function finish(err) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(replies);
    }

    socket.on('connect', () => {
      const payload = Buffer.concat(commands.map(encodeCommand));
      pending = commands.length;
      socket.write(payload);
    });
    socket.on('data', (chunk) => {
      reader.push(chunk);
      try {
        while (pending > 0) {
          const reply = reader.parse();
          if (reply === undefined) break;
          replies.push(reply);
          pending -= 1;
        }
      } catch (err) {
        finish(new Error('Malformed Redis reply'));
        return;
      }
      if (pending === 0) finish(null);
    });
    socket.on('error', (err) => {
      finish(new Error('Redis connection failed: ' + (err.code || err.message)));
    });
    socket.on('close', () => {
      if (pending > 0) finish(new Error('Redis connection closed'));
    });
  });
}

function tokenize(text) {
  const tokens = [];
  let current = '';
  let quote = null;
  let has = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && i + 1 < text.length) {
        const next = text[i + 1];
        if (next === 'n') current += '\n';
        else if (next === 'r') current += '\r';
        else if (next === 't') current += '\t';
        else if (next === '"' || next === '\\' || next === "'") current += next;
        else if (next === 'x' && i + 3 < text.length && /^[0-9a-fA-F]{2}$/.test(text.slice(i + 2, i + 4))) {
          current += String.fromCharCode(parseInt(text.slice(i + 2, i + 4), 16));
          i += 2;
        } else {
          current += next;
        }
        i += 1;
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (has) {
        tokens.push(current);
        current = '';
        has = false;
      }
    } else {
      current += ch;
      has = true;
    }
  }
  if (quote) throw new RedisError('unterminated quote');
  if (has) tokens.push(current);
  return tokens;
}

function splitCommands(input) {
  const list = [];
  for (const raw of String(input).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const argv = tokenize(line);
    if (argv.length) list.push({ line: line.replace(/\s+/g, ' '), argv });
  }
  return list;
}

function safeUtf8(buf) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch (err) {
    return null;
  }
}

function formatBulk(buf) {
  const text = safeUtf8(buf);
  if (text === null) {
    const sample = buf.subarray(0, 64).toString('hex').replace(/(..)/g, '$1 ').trim();
    return '\\x00 binary (' + buf.length + ' bytes): ' + sample + (buf.length > 64 ? ' ...' : '');
  }
  return text;
}

function formatReply(reply, indent) {
  const pad = indent || '';
  if (reply.type === 'status') return [pad + reply.value];
  if (reply.type === 'error') return [pad + '(error) ' + reply.value];
  if (reply.type === 'integer') return [pad + '(integer) ' + reply.value];
  if (reply.type === 'nil') return [pad + '(nil)'];
  if (reply.type === 'bulk') return [pad + formatBulk(reply.value)];
  if (reply.type === 'array') {
    if (!reply.value.length) return [pad + '(empty array)'];
    const lines = [];
    reply.value.forEach((item, idx) => {
      const prefix = idx + 1 + ') ';
      const inner = formatReply(item, '');
      lines.push(pad + prefix + inner[0]);
      for (let i = 1; i < inner.length; i += 1) lines.push(pad + ' '.repeat(prefix.length) + inner[i]);
    });
    return lines;
  }
  return [pad + String(reply.value)];
}

function clampOutput(results) {
  const lines = [];
  let total = 0;
  for (const item of results) {
    for (const line of [item.prompt].concat(item.lines)) {
      total += line.length + 1;
      if (total > MAX_OUTPUT_CHARS) {
        lines.push('... output truncated ...');
        return lines.join('\n');
      }
      lines.push(line);
    }
  }
  return lines.join('\n');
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
        reject(new RedisError('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => reject(new RedisError('request failed')));
  });
}

async function handleCommand(req, res) {
  let body;
  try {
    body = JSON.parse(await readBody(req, 64 * 1024));
  } catch (err) {
    json(res, 400, { error: err instanceof RedisError ? err.message : 'invalid JSON body' });
    return;
  }
  let commands;
  try {
    commands = splitCommands(body.command || '');
  } catch (err) {
    json(res, 400, { error: err.message });
    return;
  }
  if (!commands.length) {
    json(res, 400, { error: 'command is required' });
    return;
  }
  if (commands.length > 50) {
    json(res, 400, { error: 'too many commands in one request (max 50)' });
    return;
  }
  for (const cmd of commands) {
    if (cmd.argv.length > MAX_ARGV) {
      json(res, 400, { error: 'too many arguments (max ' + MAX_ARGV + ')' });
      return;
    }
  }
  const started = Date.now();
  let replies;
  try {
    replies = await runCommands(commands.map((c) => c.argv));
  } catch (err) {
    json(res, 502, { error: err.message });
    return;
  }
  const results = commands.map((cmd, idx) => {
    const reply = replies[idx];
    return {
      command: cmd.line,
      prompt: 'redis> ' + cmd.line,
      type: reply.type,
      error: reply.type === 'error',
      lines: formatReply(reply, ''),
    };
  });
  const anyError = results.some((r) => r.error);
  json(res, 200, {
    ok: !anyError,
    elapsedMs: Date.now() - started,
    results,
    output: clampOutput(results),
  });
}

async function handleKeys(res) {
  const replies = await runCommands([['KEYS', '*']]);
  const keysReply = replies[0];
  if (keysReply.type === 'error') {
    json(res, 502, { error: keysReply.value });
    return;
  }
  let keys = [];
  if (keysReply.type === 'array') {
    keys = keysReply.value
      .filter((k) => k.type === 'bulk')
      .map((k) => k.value);
  }
  const total = keys.length;
  keys = keys.slice(0, MAX_KEYS);
  const entries = [];
  if (keys.length) {
    const batch = [];
    for (const key of keys) {
      batch.push(['TYPE', key]);
      batch.push(['TTL', key]);
    }
    const meta = await runCommands(batch);
    keys.forEach((key, idx) => {
      const typeReply = meta[idx * 2];
      const ttlReply = meta[idx * 2 + 1];
      entries.push({
        key: formatBulk(key),
        type: typeReply && typeReply.type === 'status' ? typeReply.value : 'unknown',
        ttl: ttlReply && ttlReply.type === 'integer' ? ttlReply.value : -2,
      });
    });
  }
  entries.sort((a, b) => a.key.localeCompare(b.key));
  json(res, 200, { total, truncated: total > MAX_KEYS, entries });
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
    json(res, 200, { ok: true, service: 'memoryleak' });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/info') {
    json(res, 200, {
      lab: 'memoryleak',
      target: LAB_INTERNAL_IP,
      host: LAB_PRETTY_HOST,
      service: { protocol: 'redis', port: REDIS_PORT, auth: 'none' },
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/keys') {
    try {
      await handleKeys(res);
    } catch (err) {
      json(res, 502, { error: err.message });
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/command') {
    await handleCommand(req, res);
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
  console.log('memoryleak: Redis console listening on 0.0.0.0:' + PORT + ' -> redis ' + REDIS_HOST + ':' + REDIS_PORT);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
