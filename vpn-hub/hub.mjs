// Skeler Labs shared WireGuard VPN hub control server.
//
// One always-on Fly Machine in the SkelerSecurity org owns the WireGuard
// interface and a per-session peer registry. The API calls this server to
// register a session (returning the lab's private key and the player's plain
// WireGuard .conf), to poll the lab handshake, and to revoke the session when
// it stops or expires. Sessions are isolated in the forward chain: only the
// paired lab IP and player IP can reach each other.
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';

const DATA_DIR = process.env.VPN_HUB_DATA_DIR || '/data';
const KEY_PATH = `${DATA_DIR}/hub.key`;
const SESSIONS_PATH = `${DATA_DIR}/sessions.json`;
const WG_SYNC_PATH = `${DATA_DIR}/wg.sync`;
const NFT_BASE_PATH = `${DATA_DIR}/nft.base`;
const NFT_RULES_PATH = `${DATA_DIR}/nft.rules`;

const CONTROL_PORT = Number(process.env.CONTROL_PORT || 8080);
const WG_PORT = Number(process.env.WG_PORT || 51820);
// Fly Machines cannot reach another Fly app's public UDP address, so labs in
// another organisation dial the hub's WireGuard port through this TCP relay.
// Labs in the same organisation use the hub's private 6PN address instead.
// The relay is exposed as raw TCP on port 443 (no TLS handler) so networks that
// drop UDP and non-443 TCP still carry it; the HTTPS control API moves to 8443.
const RELAY_PORT = Number(process.env.RELAY_PORT || 443);
const RELAY_PUBLIC_PORT = Number(process.env.RELAY_PUBLIC_PORT || 443);
const MAX_RELAY_FRAME = 65535;
const CONTROL_TOKEN = String(process.env.VPN_HUB_CONTROL_TOKEN || '');
const ENDPOINT = String(process.env.VPN_HUB_ENDPOINT || '').trim();
const WG_INTERFACE = 'wg0';
const WG_ADDRESS = '10.20.0.1/32';
const WG_ROUTE = '10.20.0.0/16';
const MAX_SESSIONS = 300;
const MAX_BODY_BYTES = 16 * 1024;
const DEFAULT_TTL_SECONDS = 90 * 60;
const MAX_TTL_SECONDS = 24 * 60 * 60;
const SWEEP_INTERVAL_MS = 10 * 1000;
// Plan v7 includes 2 GB of egress per subscriber and requires a per-peer byte
// quota with a hard cut-off. Each session's two WireGuard peers share one
// nftables quota object so traffic in either direction counts once.
const DEFAULT_PEER_BYTE_QUOTA = 2 * 1024 * 1024 * 1024;
const PEER_BYTE_QUOTA = (() => {
  const raw = process.env.VPN_HUB_PEER_BYTE_QUOTA;
  if (!raw) return DEFAULT_PEER_BYTE_QUOTA;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1024 || n > 1024 * 1024 * 1024 * 1024) {
    console.error('[vpn-hub] VPN_HUB_PEER_BYTE_QUOTA must be a byte count between 1024 and 1 TiB');
    process.exit(1);
  }
  return Math.trunc(n);
})();

if (CONTROL_TOKEN.length < 16) {
  console.error('[vpn-hub] VPN_HUB_CONTROL_TOKEN must be set to at least 16 characters');
  process.exit(1);
}

const endpointPattern = /^[A-Za-z0-9.-]+:([0-9]{1,5})$/;
function endpointValid(value) {
  const match = endpointPattern.exec(value);
  if (!match) return false;
  const port = Number(match[1]);
  return port >= 1 && port <= 65535;
}
if (ENDPOINT && !endpointValid(ENDPOINT)) {
  console.error('[vpn-hub] VPN_HUB_ENDPOINT must look like <ip-or-host>:<port>');
  process.exit(1);
}

function run(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function writeFileAtomic(path, content, mode) {
  const tmp = `${path}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content, { mode });
  fs.renameSync(tmp, path);
  try {
    fs.chmodSync(path, mode);
  } catch {}
}

fs.mkdirSync(DATA_DIR, { recursive: true });

let hubPrivateKey;
try {
  hubPrivateKey = fs.readFileSync(KEY_PATH, 'utf8').trim();
} catch {
  hubPrivateKey = '';
}
if (!/^[A-Za-z0-9+/]{43}=$/.test(hubPrivateKey)) {
  hubPrivateKey = run('wg', ['genkey']).trim();
  writeFileAtomic(KEY_PATH, `${hubPrivateKey}\n`, 0o600);
}
function hubPubkey(privateKey) {
  return execFileSync('wg', ['pubkey'], { input: `${privateKey}\n`, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}
const HUB_PUBLIC_KEY = hubPubkey(hubPrivateKey);

function newKeypair() {
  const privateKey = run('wg', ['genkey']).trim();
  return { privateKey, publicKey: hubPubkey(privateKey) };
}

// privateEndpoint is the hub's own Fly 6PN address. Machines in the same
// organisation can dial it directly, which avoids the public UDP path.
function privateEndpoint() {
  const nets = os.networkInterfaces();
  for (const addrs of Object.values(nets)) {
    for (const a of addrs || []) {
      if (a.family === 'IPv6' && !a.internal && /^fdaa:/i.test(a.address)) {
        return `[${a.address}]:${WG_PORT}`;
      }
    }
  }
  return '';
}

function relayEndpoint() {
  if (!ENDPOINT) return '';
  const host = ENDPOINT.slice(0, ENDPOINT.lastIndexOf(':'));
  return `${host}:${RELAY_PUBLIC_PORT}`;
}

// ---------------------------------------------------------------------------
// session registry

let sessions = {};
try {
  const raw = JSON.parse(fs.readFileSync(SESSIONS_PATH, 'utf8'));
  if (raw && raw.sessions && typeof raw.sessions === 'object') {
    sessions = raw.sessions;
  }
} catch {
  sessions = {};
}

function persistSessions() {
  writeFileAtomic(SESSIONS_PATH, `${JSON.stringify({ version: 1, sessions }, null, 2)}\n`, 0o600);
}

// ---------------------------------------------------------------------------
// WireGuard + nftables application

function renderWireguard() {
  const lines = ['[Interface]', `PrivateKey = ${hubPrivateKey}`, `ListenPort = ${WG_PORT}`, ''];
  for (const s of Object.values(sessions)) {
    lines.push('[Peer]', `PublicKey = ${s.labPub}`, `AllowedIPs = ${s.labIp}/32`, '');
    lines.push('[Peer]', `PublicKey = ${s.peerPub}`, `AllowedIPs = ${s.peerIp}/32`, '');
  }
  return `${lines.join('\n')}\n`;
}

function quotaName(sessionId) {
  return `q_${crypto.createHash('sha256').update(sessionId).digest('hex').slice(0, 24)}`;
}

function renderBaseNFT() {
  return `table inet vpnhub {}
delete table inet vpnhub
table inet vpnhub {
  chain input {
    type filter hook input priority filter; policy drop;
  }
  chain forward {
    type filter hook forward priority filter; policy drop;
  }
  chain output {
    type filter hook output priority filter; policy accept;
  }
}
`;
}

function inputRules() {
  return [
    'iif "lo" accept',
    // Tunnelled packets are only ever forwarded to the paired lab or dropped.
    // A player or lab peer must never reach the hub itself (control API, SSH,
    // ICMP or anything else), so drop inbound wg0 before any accept rule.
    'iifname "wg0" drop',
    'ct state established,related accept',
    `udp dport ${WG_PORT} accept`,
    `tcp dport ${CONTROL_PORT} accept`,
    `tcp dport ${RELAY_PORT} accept`,
    'ip protocol icmp accept',
    'icmpv6 type { nd-neighbor-solicit, nd-neighbor-advert, nd-router-advert, destination-unreachable, packet-too-big, time-exceeded } accept',
  ];
}

function forwardRules() {
  const rules = [];
  for (const s of Object.values(sessions)) {
    const q = quotaName(s.sessionId);
    // The quota object is shared by both directions of the pair, so bytes
    // forwarded either way count once toward the per-session peer quota.
    // `quota name ... drop` fires once the object reports over-quota; below
    // the limit evaluation falls through to the accept rule.
    rules.push(`iifname "wg0" oifname "wg0" ip saddr ${s.peerIp} ip daddr ${s.labIp} quota name "${q}" drop`);
    rules.push(`iifname "wg0" oifname "wg0" ip saddr ${s.peerIp} ip daddr ${s.labIp} accept`);
    rules.push(`iifname "wg0" oifname "wg0" ip saddr ${s.labIp} ip daddr ${s.peerIp} quota name "${q}" drop`);
    rules.push(`iifname "wg0" oifname "wg0" ip saddr ${s.labIp} ip daddr ${s.peerIp} accept`);
  }
  return rules;
}

let quotaObjects = new Set();

function readQuotas() {
  const quotas = new Map();
  let parsed;
  try {
    parsed = JSON.parse(run('nft', ['-j', 'list', 'table', 'inet', 'vpnhub']));
  } catch {
    return quotas;
  }
  for (const entry of parsed.nftables || []) {
    if (entry.quota && entry.quota.table === 'vpnhub' && entry.quota.name) {
      quotas.set(entry.quota.name, {
        bytes: Number(entry.quota.bytes) || 0,
        used: Number(entry.quota.used) || 0,
      });
    }
  }
  return quotas;
}

function ensureNFTBase() {
  try {
    run('nft', ['list', 'table', 'inet', 'vpnhub']);
  } catch {
    writeFileAtomic(NFT_BASE_PATH, renderBaseNFT(), 0o600);
    run('nft', ['-f', NFT_BASE_PATH]);
  }
  quotaObjects = new Set(readQuotas().keys());
}

let stateDirty = false;

function applyState() {
  const desired = new Set(Object.keys(sessions).map(quotaName));
  const script = [
    'flush chain inet vpnhub input',
    'flush chain inet vpnhub forward',
    'flush chain inet vpnhub output',
  ];
  for (const name of quotaObjects) {
    if (!desired.has(name)) script.push(`delete quota inet vpnhub ${name}`);
  }
  for (const name of desired) {
    if (!quotaObjects.has(name)) {
      script.push(`add quota inet vpnhub ${name} { over ${PEER_BYTE_QUOTA} bytes ; }`);
    }
  }
  for (const rule of inputRules()) script.push(`add rule inet vpnhub input ${rule}`);
  for (const rule of forwardRules()) script.push(`add rule inet vpnhub forward ${rule}`);
  writeFileAtomic(WG_SYNC_PATH, renderWireguard(), 0o600);
  // syncconf applies only the peer diff; setconf tears down every established
  // session and zeros counters whenever a session is added or revoked.
  run('wg', ['syncconf', WG_INTERFACE, WG_SYNC_PATH]);
  writeFileAtomic(NFT_RULES_PATH, `${script.join('\n')}\n`, 0o600);
  run('nft', ['-f', NFT_RULES_PATH]);
  quotaObjects = desired;
  stateDirty = false;
}

function ensureWireguardInterface() {
  try {
    run('ip', ['link', 'show', 'dev', WG_INTERFACE]);
  } catch {
    run('ip', ['link', 'add', 'dev', WG_INTERFACE, 'type', 'wireguard']);
  }
  try {
    fs.writeFileSync('/proc/sys/net/ipv4/ip_forward', '1\n');
  } catch (err) {
    console.error('[vpn-hub] could not enable ip_forward:', err.message);
  }
  try {
    run('ip', ['addr', 'replace', WG_ADDRESS, 'dev', WG_INTERFACE]);
  } catch {
    run('ip', ['addr', 'add', WG_ADDRESS, 'dev', WG_INTERFACE]);
  }
  run('ip', ['link', 'set', 'dev', WG_INTERFACE, 'mtu', '1420', 'up']);
  run('ip', ['route', 'replace', WG_ROUTE, 'dev', WG_INTERFACE]);
}

function purgeExpired(now = Date.now()) {
  let removed = false;
  for (const [id, s] of Object.entries(sessions)) {
    const expires = Date.parse(s.expiresAt || '');
    if (!Number.isFinite(expires) || expires <= now) {
      delete sessions[id];
      removed = true;
    }
  }
  if (removed) persistSessions();
  return removed;
}

// ---------------------------------------------------------------------------
// serialisation: every mutation touches shared files, wg and nft

let tail = Promise.resolve();
function locked(fn) {
  const runTask = tail.then(fn, fn);
  tail = runTask.then(
    () => {},
    () => {},
  );
  return runTask;
}

// ---------------------------------------------------------------------------
// validation helpers

function parseIPv4(value) {
  if (typeof value !== 'string') return null;
  const parts = value.trim().split('.');
  if (parts.length !== 4) return null;
  const octets = [];
  for (const part of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    octets.push(n);
  }
  return octets;
}

function validLabIP(value) {
  const o = parseIPv4(value);
  if (!o) return false;
  if (o[0] !== 10 || o[1] !== 20) return false;
  if (o[2] < 1 || o[2] > 250) return false;
  if (o[3] < 2 || o[3] > 254) return false;
  return true;
}

function validPeerIP(value) {
  const o = parseIPv4(value);
  if (!o) return false;
  if (o[0] !== 10 || o[1] !== 20 || o[2] !== 0) return false;
  return o[3] >= 2 && o[3] <= 254;
}

const sessionIDPattern = /^[A-Za-z0-9-]{8,64}$/;
const slugPattern = /^[a-z0-9-]{2,40}$/;

// HackTheBox-style split tunnel: the player routes only the lab subnet over
// WireGuard, so normal internet traffic stays on the player's own default
// route while every lab target in 10.20.0.0/16 is reachable. The hub forward
// chain still only forwards each player to its own paired lab address.
function playerConfig(peerPrivateKey, peerIp, labIp) {
  return [
    '[Interface]',
    `PrivateKey = ${peerPrivateKey}`,
    `Address = ${peerIp}/32`,
    'MTU = 1200',
    '',
    '[Peer]',
    `PublicKey = ${HUB_PUBLIC_KEY}`,
    `AllowedIPs = ${WG_ROUTE}`,
    `Endpoint = ${ENDPOINT}`,
    'PersistentKeepalive = 25',
    '',
  ].join('\n');
}

function createResponse(s) {
  return {
    sessionId: s.sessionId,
    labPrivateKey: s.labPriv,
    labAddress: s.labIp,
    peerAddress: s.peerIp,
    hubPublicKey: HUB_PUBLIC_KEY,
    endpoint: ENDPOINT,
    labPrivateEndpoint: privateEndpoint(),
    relayEndpoint: relayEndpoint(),
    relayToken: s.relayToken || '',
    playerConfig: playerConfig(s.peerPriv, s.peerIp, s.labIp),
    expiresAt: s.expiresAt,
  };
}

function latestHandshakes() {
  const map = {};
  try {
    const out = run('wg', ['show', WG_INTERFACE, 'latest-handshakes']);
    for (const line of out.split('\n')) {
      const [pub, ts] = line.trim().split(/\s+/);
      if (pub) map[pub] = Number(ts) || 0;
    }
  } catch {}
  return map;
}

// WireGuard only exposes cumulative per-peer counters, so the hub samples
// them to notice when a player's keepalives stop arriving. A client can report
// a completed handshake while its follow-up packets never reach the hub (some
// upstream networks drop UDP after the first datagram of a flow), which shows
// up here as "seen" but not "alive".
const PEER_SILENCE_MS = 60 * 1000;
const peerActivity = new Map(); // sessionId -> { rx, lastRxAt }

function peerTransfer() {
  const map = {};
  try {
    const out = run('wg', ['show', WG_INTERFACE, 'transfer']);
    for (const line of out.split('\n')) {
      const [pub, rx, tx] = line.trim().split(/\s+/);
      if (!pub) continue;
      map[pub] = { rx: Number(rx) || 0, tx: Number(tx) || 0 };
    }
  } catch {}
  return map;
}

function samplePeerActivity(now = Date.now()) {
  const transfer = peerTransfer();
  for (const [id, s] of Object.entries(sessions)) {
    const entry = transfer[s.peerPub];
    if (!entry) continue;
    const prev = peerActivity.get(id);
    if (!prev) {
      peerActivity.set(id, { rx: entry.rx, lastRxAt: entry.rx > 0 ? now : 0 });
      continue;
    }
    if (entry.rx > prev.rx) {
      prev.rx = entry.rx;
      prev.lastRxAt = now;
    }
  }
  for (const id of Array.from(peerActivity.keys())) {
    if (!sessions[id]) peerActivity.delete(id);
  }
}

function peerLiveness(sessionId, now = Date.now()) {
  const entry = peerActivity.get(sessionId);
  if (!entry) return { seen: false, alive: false, lastRxSeconds: -1 };
  const seen = entry.rx > 0;
  const alive = seen && entry.lastRxAt > 0 && now - entry.lastRxAt <= PEER_SILENCE_MS;
  const lastRxSeconds = entry.lastRxAt > 0 ? Math.floor((now - entry.lastRxAt) / 1000) : -1;
  return { seen, alive, lastRxSeconds };
}

// ---------------------------------------------------------------------------
// HTTP

function sendJSON(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readJSON(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('invalid json'));
      }
    });
    req.on('error', reject);
  });
}

function authorized(req) {
  const header = String(req.headers.authorization || '');
  const prefix = 'Bearer ';
  if (!header.startsWith(prefix)) return false;
  const got = Buffer.from(header.slice(prefix.length), 'utf8');
  const want = Buffer.from(CONTROL_TOKEN, 'utf8');
  if (got.length !== want.length) return false;
  return crypto.timingSafeEqual(got, want);
}

async function handleCreate(req, res) {
  if (!ENDPOINT) {
    sendJSON(res, 503, { error: 'hub_not_configured' });
    return;
  }
  let body;
  try {
    body = await readJSON(req);
  } catch {
    sendJSON(res, 400, { error: 'invalid_body' });
    return;
  }
  const sessionId = String(body.sessionId || '');
  const slug = String(body.slug || '');
  const labIp = String(body.labIp || '');
  const peerIp = String(body.peerIp || '');
  let ttlSeconds = Number(body.ttlSeconds || DEFAULT_TTL_SECONDS);
  if (!sessionIDPattern.test(sessionId)) {
    sendJSON(res, 400, { error: 'bad_session_id' });
    return;
  }
  if (!slugPattern.test(slug)) {
    sendJSON(res, 400, { error: 'bad_slug' });
    return;
  }
  if (!validLabIP(labIp) || !validPeerIP(peerIp) || labIp === peerIp) {
    sendJSON(res, 400, { error: 'bad_address' });
    return;
  }
  if (!Number.isFinite(ttlSeconds)) ttlSeconds = DEFAULT_TTL_SECONDS;
  ttlSeconds = Math.trunc(ttlSeconds);
  if (ttlSeconds < 60) ttlSeconds = 60;
  if (ttlSeconds > MAX_TTL_SECONDS) ttlSeconds = MAX_TTL_SECONDS;

  await locked(() => {
    purgeExpired();
    const existing = sessions[sessionId];
    if (existing) {
      if (!existing.relayToken) {
        existing.relayToken = crypto.randomBytes(24).toString('hex');
        persistSessions();
      }
      sendJSON(res, 200, createResponse(existing));
      return;
    }
    if (Object.keys(sessions).length >= MAX_SESSIONS) {
      sendJSON(res, 503, { error: 'hub_full' });
      return;
    }
    // Addresses are owned by a slot, and the slot lease allows one session at a
    // time. A different session already holding this address is a leftover from
    // a launch whose revoke call could not reach the hub; evict it so the slot
    // can be reused. A retry of the same session id returned above.
    for (const [otherID, s] of Object.entries(sessions)) {
      if (s.labIp === labIp || s.peerIp === peerIp) {
        delete sessions[otherID];
        console.warn(`[vpn-hub] evicted stale session on address reuse old=${otherID} new=${sessionId}`);
      }
    }
    const lab = newKeypair();
    const peer = newKeypair();
    const now = Date.now();
    sessions[sessionId] = {
      sessionId,
      slug,
      labIp,
      peerIp,
      labPub: lab.publicKey,
      labPriv: lab.privateKey,
      peerPub: peer.publicKey,
      peerPriv: peer.privateKey,
      relayToken: crypto.randomBytes(24).toString('hex'),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlSeconds * 1000).toISOString(),
    };
    persistSessions();
    try {
      applyState();
    } catch (err) {
      delete sessions[sessionId];
      stateDirty = true;
      persistSessions();
      console.error('[vpn-hub] apply state failed:', err.message);
      // Re-apply the rolled-back registry so a partial kernel update cannot
      // leave the rejected session's peer configured.
      try {
        applyState();
      } catch (cleanupErr) {
        console.error('[vpn-hub] rollback apply failed:', cleanupErr.message);
      }
      sendJSON(res, 500, { error: 'apply_failed' });
      return;
    }
    console.log(`[vpn-hub] session registered id=${sessionId} slug=${slug} lab=${labIp} peer=${peerIp}`);
    sendJSON(res, 201, createResponse(sessions[sessionId]));
  });
}

async function handleStatus(res, sessionId) {
  await locked(() => {
    purgeExpired();
    samplePeerActivity();
    const s = sessions[sessionId];
    if (!s) {
      sendJSON(res, 200, {
        sessionId,
        active: false,
        labHandshake: false,
        peerHandshake: false,
        peerSeen: false,
        peerAlive: false,
        peerLastRxSeconds: -1,
      });
      return;
    }
    const handshakes = latestHandshakes();
    const quota = readQuotas().get(quotaName(sessionId));
    const bytesUsed = quota ? quota.used : 0;
    const liveness = peerLiveness(sessionId);
    const peerHandshake = (handshakes[s.peerPub] || 0) > 0;
    sendJSON(res, 200, {
      sessionId,
      active: true,
      labHandshake: (handshakes[s.labPub] || 0) > 0,
      peerHandshake,
      peerSeen: liveness.seen || peerHandshake,
      peerAlive: liveness.alive,
      peerLastRxSeconds: liveness.lastRxSeconds,
      expiresAt: s.expiresAt,
      quotaBytes: PEER_BYTE_QUOTA,
      bytesUsed,
      quotaExceeded: bytesUsed >= PEER_BYTE_QUOTA,
    });
  });
}

async function handleDelete(res, sessionId) {
  await locked(() => {
    const existing = sessions[sessionId];
    if (existing) {
      delete sessions[sessionId];
      try {
        applyState();
      } catch (err) {
        // Keep the session registered so the API's retry (and the sweeper)
        // can remove the kernel peer and forwarding rules later.
        sessions[sessionId] = existing;
        stateDirty = true;
        console.error('[vpn-hub] apply state failed on revoke:', err.message);
        sendJSON(res, 500, { error: 'apply_failed' });
        return;
      }
      persistSessions();
      console.log(`[vpn-hub] session revoked id=${sessionId}`);
    }
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
  });
}

// ---------------------------------------------------------------------------
// WireGuard TCP relay for labs outside the hub's Fly organisation

function relayAuth(sessionId, token) {
  if (!sessionIDPattern.test(sessionId)) return null;
  if (!/^[0-9a-f]{32,128}$/.test(token)) return null;
  purgeExpired();
  const s = sessions[sessionId];
  if (!s || !s.relayToken) return null;
  const got = Buffer.from(token, 'utf8');
  const want = Buffer.from(s.relayToken, 'utf8');
  if (got.length !== want.length) return null;
  return crypto.timingSafeEqual(got, want) ? s : null;
}

function relayFrame(payload) {
  const head = Buffer.alloc(2);
  head.writeUInt16BE(payload.length, 0);
  return Buffer.concat([head, payload]);
}

function handleRelay(socket) {
  socket.setNoDelay(true);
  let authed = false;
  let closed = false;
  let buf = Buffer.alloc(0);
  let udp = null;
  // Public port: drop sockets that never authenticate.
  socket.setTimeout(30000, () => {
    if (!authed) socket.destroy();
  });

  const shutdown = () => {
    if (closed) return;
    closed = true;
    if (udp) {
      try {
        udp.close();
      } catch {}
    }
  };
  socket.on('close', shutdown);
  socket.on('error', shutdown);

  socket.on('data', (chunk) => {
    if (closed) return;
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    if (!authed) {
      const nl = buf.indexOf(0x0a);
      if (nl === -1) {
        if (buf.length > 256) socket.destroy();
        return;
      }
      const line = buf.subarray(0, nl).toString('utf8').trim();
      buf = buf.subarray(nl + 1);
      const parts = line.split(' ');
      if (parts.length !== 2) {
        socket.destroy();
        return;
      }
      const session = relayAuth(parts[0], parts[1]);
      if (!session) {
        console.warn('[vpn-hub] relay rejected');
        socket.destroy();
        return;
      }
      authed = true;
      socket.setTimeout(0);
      udp = dgram.createSocket('udp4');
      udp.on('error', shutdown);
      udp.on('message', (msg) => {
        if (closed || !socket.writable) return;
        if (socket.writableLength > 1024 * 1024) return;
        socket.write(relayFrame(msg));
      });
      console.log(`[vpn-hub] relay attached id=${session.sessionId}`);
    }
    while (!closed && buf.length >= 2) {
      const len = buf.readUInt16BE(0);
      if (len === 0 || len > MAX_RELAY_FRAME) {
        socket.destroy();
        return;
      }
      if (buf.length < 2 + len) return;
      const payload = buf.subarray(2, 2 + len);
      buf = buf.subarray(2 + len);
      udp.send(payload, WG_PORT, '127.0.0.1', (err) => {
        if (err) shutdown();
      });
    }
  });
}

const relayServer = net.createServer(handleRelay);
relayServer.on('error', (err) => {
  console.error('[vpn-hub] relay server failed:', err.message);
  process.exit(1);
});

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/healthz') {
      sendJSON(res, 200, {
        status: 'ok',
        sessions: Object.keys(sessions).length,
        endpointConfigured: Boolean(ENDPOINT),
      });
      return;
    }
    if (!url.pathname.startsWith('/v1/')) {
      sendJSON(res, 404, { error: 'not_found' });
      return;
    }
    if (!authorized(req)) {
      sendJSON(res, 401, { error: 'unauthorized' });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/sessions') {
      await handleCreate(req, res);
      return;
    }
    const match = /^\/v1\/sessions\/([^/]+)$/.exec(url.pathname);
    if (match) {
      let sessionId;
      try {
        sessionId = decodeURIComponent(match[1]);
      } catch {
        sendJSON(res, 400, { error: 'bad_session_id' });
        return;
      }
      if (!sessionIDPattern.test(sessionId)) {
        sendJSON(res, 400, { error: 'bad_session_id' });
        return;
      }
      if (req.method === 'GET') {
        await handleStatus(res, sessionId);
        return;
      }
      if (req.method === 'DELETE') {
        await handleDelete(res, sessionId);
        return;
      }
    }
    sendJSON(res, 404, { error: 'not_found' });
  } catch (err) {
    console.error('[vpn-hub] request failed:', err && err.message ? err.message : String(err));
    if (!res.headersSent) sendJSON(res, 500, { error: 'internal_error' });
    else try { res.end(); } catch {}
  }
});

// ---------------------------------------------------------------------------
// boot

try {
  ensureWireguardInterface();
  ensureNFTBase();
  purgeExpired();
  applyState();
} catch (err) {
  console.error('[vpn-hub] boot failed:', err && err.message ? err.message : String(err));
  process.exit(1);
}

setInterval(() => {
  locked(() => {
    if (purgeExpired()) stateDirty = true;
    samplePeerActivity();
    if (!stateDirty) return;
    try {
      applyState();
    } catch (err) {
      console.error('[vpn-hub] sweep apply failed:', err.message);
    }
  }).catch(() => {});
}, SWEEP_INTERVAL_MS);

server.listen(CONTROL_PORT, () => {
  console.log(`[vpn-hub] control listening on :${CONTROL_PORT} udp=${WG_PORT} endpoint_configured=${Boolean(ENDPOINT)} sessions=${Object.keys(sessions).length}`);
});

relayServer.listen(RELAY_PORT, '0.0.0.0', () => {
  console.log(`[vpn-hub] wg relay listening on 0.0.0.0:${RELAY_PORT} public=${RELAY_PUBLIC_PORT}`);
});
