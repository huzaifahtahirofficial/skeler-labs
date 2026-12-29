'use strict';
// Skeler Labs - scjpt-range
//
// Zero-dependency Node HTTP + WebSocket server that replaces the old ttyd jump
// box on 8080. The browser gets a framed PTY connected to lab-shell, which
// enters the same analyst user namespace as before. Only 8080 is exposed over
// WireGuard; the five emulated Asterion hosts stay behind it on 10.66.10.11-15.
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const PORT = Number(process.env.PORT || 8080);
const PUBLIC_DIR = path.join(__dirname, 'public');
const LAB_INTERNAL_IP = process.env.LAB_INTERNAL_IP || '';
const LAB_PRETTY_HOST = process.env.LAB_PRETTY_HOST || '';
const BRIDGE_SCRIPT = process.env.PTY_BRIDGE || path.join(__dirname, 'pty_bridge.py');
const MAX_SESSIONS = 8;
const MAX_FRAME_BYTES = 1024 * 1024;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

let activeSessions = 0;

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

function encodeServerFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(len, 6);
  }
  return Buffer.concat([header, payload]);
}

class WsConnection {
  constructor(socket, onMessage, onClose) {
    this.socket = socket;
    this.onMessage = onMessage;
    this.onClose = onClose;
    this.buf = Buffer.alloc(0);
    this.fragOpcode = 0;
    this.fragChunks = [];
    this.fragSize = 0;
    this.closed = false;
    this.closedNotified = false;

    socket.on('data', (chunk) => this.feed(chunk));
    socket.on('error', () => this.teardown());
    socket.on('close', () => this.teardown());
    socket.on('end', () => this.teardown());
  }

  feed(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    while (this.buf.length >= 2) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        const high = this.buf.readUInt32BE(2);
        const low = this.buf.readUInt32BE(6);
        len = high * 4294967296 + low;
        offset = 10;
      }
      if (!masked) {
        this.close(1002, 'client frames must be masked');
        return;
      }
      if (len > MAX_FRAME_BYTES) {
        this.close(1009, 'message too big');
        return;
      }
      if (this.buf.length < offset + 4 + len) return;
      const mask = this.buf.subarray(offset, offset + 4);
      offset += 4;
      const payload = Buffer.from(this.buf.subarray(offset, offset + len));
      this.buf = this.buf.subarray(offset + len);
      for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i & 3];

      if (opcode === 0x8) {
        this.close(1000, '');
        return;
      }
      if (opcode === 0x9) {
        this.sendRaw(0xa, payload);
        continue;
      }
      if (opcode === 0xa) {
        continue;
      }
      if (opcode === 0x0) {
        if (!this.fragOpcode) continue;
        this.fragSize += payload.length;
        if (this.fragSize > MAX_FRAME_BYTES) {
          this.close(1009, 'message too big');
          return;
        }
        this.fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragChunks);
          const op = this.fragOpcode;
          this.fragOpcode = 0;
          this.fragChunks = [];
          this.fragSize = 0;
          this.onMessage(op, full);
        }
        continue;
      }
      if (opcode === 0x1 || opcode === 0x2) {
        if (!fin) {
          this.fragOpcode = opcode;
          this.fragChunks = [payload];
          this.fragSize = payload.length;
          continue;
        }
        this.onMessage(opcode, payload);
      }
    }
  }

  sendRaw(opcode, payload) {
    if (this.closed || this.socket.destroyed) return;
    try {
      this.socket.write(encodeServerFrame(opcode, payload));
    } catch (err) {
      this.teardown();
    }
  }

  sendText(text) {
    this.sendRaw(0x1, Buffer.from(text, 'utf8'));
  }

  sendBinary(buf) {
    this.sendRaw(0x2, buf);
  }

  close(code, reason) {
    if (this.closed) return;
    const reasonBuf = Buffer.from(reason || '', 'utf8').subarray(0, 120);
    const payload = Buffer.alloc(2 + reasonBuf.length);
    payload.writeUInt16BE(code || 1000, 0);
    reasonBuf.copy(payload, 2);
    this.sendRaw(0x8, payload);
    this.closed = true;
    try {
      this.socket.end();
    } catch (err) {
      /* ignore */
    }
    this.notifyClosed();
  }

  teardown() {
    this.closed = true;
    this.notifyClosed();
  }

  notifyClosed() {
    if (this.closedNotified) return;
    this.closedNotified = true;
    try {
      this.onClose();
    } catch (err) {
      /* ignore */
    }
  }
}

function frameBridge(type, payload) {
  const header = Buffer.alloc(5);
  header[0] = type;
  header.writeUInt32BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

function startSession(ws) {
  activeSessions += 1;
  const sockPath = path.join('/tmp', 'scjpt-' + crypto.randomBytes(8).toString('hex') + '.sock');
  const child = spawn('python3', ['-u', BRIDGE_SCRIPT, sockPath], {
    env: {
      PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      HOME: '/home/analyst',
      USER: 'analyst',
      LOGNAME: 'analyst',
      LANG: 'C.UTF-8',
      LAB_INTERNAL_IP: LAB_INTERNAL_IP,
      LAB_PRETTY_HOST: LAB_PRETTY_HOST,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderrTail = '';
  child.stderr.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-500);
  });

  let bridge = null;
  let ended = false;
  let connectAttempts = 0;
  let connectTimer = null;
  function endSession(message) {
    if (ended) return;
    ended = true;
    cleanup();
    if (!ws.closed) {
      ws.sendText(JSON.stringify({ type: 'exit', message: message || 'Jump box session ended' }));
      ws.close(1000, 'session ended');
    }
  }
  child.on('error', (err) => {
    endSession('Failed to start jump box: ' + (err.code || err.message));
  });
  child.on('exit', () => {
    endSession(stderrTail.trim() || 'Jump box session ended');
  });

  function cleanup() {
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
    if (bridge && !bridge.destroyed) bridge.destroy();
    if (child.pid && child.exitCode === null && !child.killed) {
      try {
        child.kill('SIGTERM');
      } catch (err) {
        /* ignore */
      }
    }
    try {
      fs.unlinkSync(sockPath);
    } catch (err) {
      /* ignore */
    }
    activeSessions -= 1;
  }

  const queue = [];
  let bridgeBuf = Buffer.alloc(0);

  function connectBridge() {
    if (ended) return;
    connectAttempts += 1;
    const socket = net.createConnection(sockPath);
    bridge = socket;
    let connected = false;
    socket.on('connect', () => {
      connected = true;
      ws.sendText(JSON.stringify({ type: 'ready' }));
      while (queue.length) socket.write(queue.shift());
    });
    socket.on('data', (chunk) => {
      bridgeBuf = bridgeBuf.length ? Buffer.concat([bridgeBuf, chunk]) : chunk;
      while (bridgeBuf.length >= 5) {
        const ftype = bridgeBuf[0];
        const len = bridgeBuf.readUInt32BE(1);
        if (bridgeBuf.length < 5 + len) break;
        const payload = bridgeBuf.subarray(5, 5 + len);
        bridgeBuf = bridgeBuf.subarray(5 + len);
        if (ftype === 2 && payload.length) ws.sendBinary(payload);
      }
    });
    socket.on('error', () => {
      if (!connected && !ended && connectAttempts < 60) {
        connectTimer = setTimeout(connectBridge, 50);
      }
    });
    socket.on('close', () => {
      if (!connected && !ended && connectAttempts < 60) {
        if (!connectTimer) connectTimer = setTimeout(connectBridge, 50);
        return;
      }
      endSession(stderrTail.trim() || 'Jump box session ended');
    });
  }

  function sendInput(data) {
    if (ended || !data.length) return;
    const framed = frameBridge(0, data);
    if (bridge && !bridge.destroyed && bridge.writable) bridge.write(framed);
    else queue.push(framed);
  }

  function sendResize(cols, rows) {
    if (ended) return;
    const c = Math.max(20, Math.min(400, Number(cols) || 100));
    const r = Math.max(5, Math.min(200, Number(rows) || 30));
    const payload = Buffer.alloc(4);
    payload.writeUInt16BE(c, 0);
    payload.writeUInt16BE(r, 2);
    const framed = frameBridge(1, payload);
    if (bridge && !bridge.destroyed && bridge.writable) bridge.write(framed);
    else queue.push(framed);
  }

  connectBridge();

  return {
    input: sendInput,
    resize: sendResize,
    close: () => endSession('Jump box session ended'),
  };
}

function rejectUpgrade(socket, status, text) {
  try {
    socket.write(
      'HTTP/1.1 ' + status + ' ' + text + '\r\n' +
      'Connection: close\r\n' +
      'Content-Type: text/plain\r\n' +
      'Content-Length: ' + Buffer.byteLength(text) + '\r\n\r\n' + text
    );
  } catch (err) {
    /* ignore */
  }
  socket.destroy();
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
    json(res, 200, { ok: true, service: 'scjpt-range', sessions: activeSessions });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/info') {
    json(res, 200, {
      lab: 'scjpt-range',
      target: LAB_INTERNAL_IP,
      host: LAB_PRETTY_HOST,
      hosts: [
        { name: 'WEB01', ip: '10.66.10.11', fqdn: 'web01.corp.internal', role: 'Public web portal' },
        { name: 'NIX01', ip: '10.66.10.12', fqdn: 'nix01.corp.internal', role: 'Software development server' },
        { name: 'NIX02', ip: '10.66.10.13', fqdn: 'nix02.corp.internal', role: 'Email server' },
        { name: 'WIN01', ip: '10.66.10.14', fqdn: 'win01.corp.internal', role: 'Windows client' },
        { name: 'WIN02', ip: '10.66.10.15', fqdn: 'win02.corp.internal', role: 'Windows management server' },
      ],
    });
    return;
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    serveStatic(req, res, pathname);
    return;
  }
  res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('method not allowed');
});

server.on('upgrade', (req, socket, head) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (err) {
    rejectUpgrade(socket, 400, 'bad request');
    return;
  }
  if (url.pathname !== '/ws') {
    rejectUpgrade(socket, 404, 'not found');
    return;
  }
  const key = req.headers['sec-websocket-key'];
  const upgrade = String(req.headers.upgrade || '').toLowerCase();
  if (!key || upgrade !== 'websocket') {
    rejectUpgrade(socket, 400, 'websocket upgrade required');
    return;
  }
  if (activeSessions >= MAX_SESSIONS) {
    rejectUpgrade(socket, 503, 'too many sessions');
    return;
  }
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
  );
  socket.setNoDelay(true);

  let session = null;
  const ws = new WsConnection(
    socket,
    (opcode, payload) => {
      if (!session) return;
      if (opcode === 0x2) {
        session.input(payload);
        return;
      }
      let msg;
      try {
        msg = JSON.parse(payload.toString('utf8'));
      } catch (err) {
        return;
      }
      if (msg.type === 'input' && typeof msg.data === 'string') {
        session.input(Buffer.from(msg.data, 'utf8'));
      } else if (msg.type === 'resize') {
        session.resize(msg.cols, msg.rows);
      } else if (msg.type === 'input-b64' && typeof msg.data === 'string') {
        session.input(Buffer.from(msg.data, 'base64'));
      }
    },
    () => {
      if (session) session.close();
    }
  );
  session = startSession(ws);
  if (head && head.length) ws.feed(head);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('scjpt-range: jump box console listening on 0.0.0.0:' + PORT);
});

process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
