// Skeler Labs shared VPN hub control server.
//
// One always-on Fly Machine in the SkelerSecurity org owns the WireGuard
// interface (10.20.0.0/16) for lab machines and two OpenVPN servers (UDP 1194
// and TCP 443) for players. Every account gets persistent OpenVPN profiles with
// a stable tunnel address; starting any lab simply adds firewall rules pairing
// that account's tunnel address with the lab's 10.20.<slot>.10 address, like
// HackTheBox. The API calls this server to register a session, poll the lab
// handshake, fetch player profiles and revoke the session when it stops or
// expires.
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';

const DATA_DIR = process.env.VPN_HUB_DATA_DIR || '/data';
const KEY_PATH = `${DATA_DIR}/hub.key`;
const SESSIONS_PATH = `${DATA_DIR}/sessions.json`;
const WG_SYNC_PATH = `${DATA_DIR}/wg.sync`;
const NFT_BASE_PATH = `${DATA_DIR}/nft.base`;
const NFT_RULES_PATH = `${DATA_DIR}/nft.rules`;

const CONTROL_PORT = Number(process.env.CONTROL_PORT || 8080);
const WG_PORT = Number(process.env.WG_PORT || 51820);
// OpenVPN owns the player plane: UDP on 1194 and raw TCP on 443 (no TLS
// handler) so networks that drop UDP and non-443 TCP still carry the tunnel.
const OPENVPN_UDP_PORT = Number(process.env.OPENVPN_UDP_PORT || 1194);
const OPENVPN_TCP_PORT = Number(process.env.OPENVPN_TCP_PORT || 443);
const OPENVPN_DIR = `${DATA_DIR}/openvpn`;
const OPENVPN_UDP_DEV = 'tun1';
const OPENVPN_TCP_DEV = 'tun2';
const OPENVPN_UDP_SUBNET = '10.21.0.0';
const OPENVPN_TCP_SUBNET = '10.22.0.0';
const OPENVPN_SUBNET_MASK = '255.255.0.0';
const OPENVPN_CCD_UDP_DIR = `${OPENVPN_DIR}/ccd-udp`;
const OPENVPN_CCD_TCP_DIR = `${OPENVPN_DIR}/ccd-tcp`;
const OPENVPN_CLIENTS_DIR = `${OPENVPN_DIR}/clients`;
const OPENVPN_CA_CRT = `${OPENVPN_DIR}/ca.crt`;
const OPENVPN_CA_KEY = `${OPENVPN_DIR}/ca.key`;
const OPENVPN_SERVER_CRT = `${OPENVPN_DIR}/server.crt`;
const OPENVPN_SERVER_KEY = `${OPENVPN_DIR}/server.key`;
const OPENVPN_TLS_CRYPT = `${OPENVPN_DIR}/tls-crypt.key`;
const OPENVPN_STATUS_UDP = `${OPENVPN_DIR}/status-udp.txt`;
const OPENVPN_STATUS_TCP = `${OPENVPN_DIR}/status-tcp.txt`;
const OPENVPN_UDP_CONFIG = `${OPENVPN_DIR}/server-udp.conf`;
const OPENVPN_TCP_CONFIG = `${OPENVPN_DIR}/server-tcp.conf`;
const PLAYERS_PATH = `${OPENVPN_DIR}/players.json`;
// 254 hosts x 253 addresses per /16 keeps each player in a stable, valid
// address that avoids the OpenVPN server's .1 and broadcast addresses.
const MAX_PLAYERS = 254 * 253;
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

function endpointHost() {
  if (!ENDPOINT) return '';
  return ENDPOINT.slice(0, ENDPOINT.lastIndexOf(':'));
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
// OpenVPN player plane
//
// Players import one persistent profile per transport (UDP or TCP 443) into
// OpenVPN Connect, exactly like HackTheBox. Each account keeps a certificate,
// a stable tunnel address in both OpenVPN subnets, and a client-config-dir
// entry that pins that address. The kernel forward chain pairs the player's
// tunnel address with whichever lab session the API registers.

const PLAYER_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

let playerState = { nextIndex: 0, players: {} };
try {
  const raw = JSON.parse(fs.readFileSync(PLAYERS_PATH, 'utf8'));
  if (raw && raw.players && typeof raw.players === 'object') {
    playerState.players = raw.players;
    const maxIndex = Object.values(raw.players).reduce(
      (max, p) => Math.max(max, Number(p && p.index) || 0),
      -1,
    );
    playerState.nextIndex = Math.max(Number.isInteger(raw.nextIndex) ? raw.nextIndex : 0, maxIndex + 1);
  }
} catch {
  playerState = { nextIndex: 0, players: {} };
}

function persistPlayers() {
  writeFileAtomic(
    PLAYERS_PATH,
    `${JSON.stringify({ version: 1, nextIndex: playerState.nextIndex, players: playerState.players }, null, 2)}\n`,
    0o600,
  );
}

function allocatePlayerAddress(index) {
  if (!Number.isInteger(index) || index < 0 || index >= MAX_PLAYERS) return null;
  const a = 1 + Math.floor(index / 253);
  const b = 2 + (index % 253);
  return { udpIp: `${OPENVPN_UDP_SUBNET.split('.').slice(0, 2).join('.')}.${a}.${b}`, tcpIp: `${OPENVPN_TCP_SUBNET.split('.').slice(0, 2).join('.')}.${a}.${b}` };
}

function ensureOpenVPNPKI() {
  fs.mkdirSync(OPENVPN_DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(OPENVPN_CCD_UDP_DIR, { recursive: true, mode: 0o755 });
  fs.mkdirSync(OPENVPN_CCD_TCP_DIR, { recursive: true, mode: 0o755 });
  fs.mkdirSync(OPENVPN_CLIENTS_DIR, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(OPENVPN_CA_KEY) || !fs.existsSync(OPENVPN_CA_CRT)) {
    run('openssl', ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', OPENVPN_CA_KEY]);
    fs.chmodSync(OPENVPN_CA_KEY, 0o600);
    run('openssl', [
      'req', '-x509', '-new', '-key', OPENVPN_CA_KEY, '-sha256', '-days', '3650',
      '-subj', '/CN=Skeler Labs VPN CA',
      '-addext', 'basicConstraints=critical,CA:TRUE',
      '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
      '-out', OPENVPN_CA_CRT,
    ]);
  }
  if (!fs.existsSync(OPENVPN_SERVER_KEY) || !fs.existsSync(OPENVPN_SERVER_CRT)) {
    run('openssl', ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', OPENVPN_SERVER_KEY]);
    fs.chmodSync(OPENVPN_SERVER_KEY, 0o600);
    const csr = `${OPENVPN_DIR}/server.csr`;
    const ext = `${OPENVPN_DIR}/server.ext`;
    run('openssl', ['req', '-new', '-key', OPENVPN_SERVER_KEY, '-subj', '/CN=skeler-vpn-hub', '-out', csr]);
    writeFileAtomic(
      ext,
      'basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:skeler-vpn-hub\n',
      0o600,
    );
    run('openssl', [
      'x509', '-req', '-in', csr, '-CA', OPENVPN_CA_CRT, '-CAkey', OPENVPN_CA_KEY, '-CAcreateserial',
      '-out', OPENVPN_SERVER_CRT, '-days', '3650', '-sha256', '-extfile', ext,
    ]);
    fs.rmSync(csr, { force: true });
    fs.rmSync(ext, { force: true });
  }
  if (!fs.existsSync(OPENVPN_TLS_CRYPT)) {
    run('openvpn', ['--genkey', 'secret', OPENVPN_TLS_CRYPT]);
    fs.chmodSync(OPENVPN_TLS_CRYPT, 0o600);
  }
}

function ensureClientCert(playerId) {
  const keyPath = `${OPENVPN_CLIENTS_DIR}/${playerId}.key`;
  const crtPath = `${OPENVPN_CLIENTS_DIR}/${playerId}.crt`;
  if (!fs.existsSync(keyPath) || !fs.existsSync(crtPath)) {
    run('openssl', ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', keyPath]);
    fs.chmodSync(keyPath, 0o600);
    const csr = `${OPENVPN_CLIENTS_DIR}/${playerId}.csr`;
    const ext = `${OPENVPN_CLIENTS_DIR}/${playerId}.ext`;
    run('openssl', ['req', '-new', '-key', keyPath, '-subj', `/CN=${playerId}`, '-out', csr]);
    writeFileAtomic(
      ext,
      'basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n',
      0o600,
    );
    run('openssl', [
      'x509', '-req', '-in', csr, '-CA', OPENVPN_CA_CRT, '-CAkey', OPENVPN_CA_KEY, '-CAcreateserial',
      '-out', crtPath, '-days', '3650', '-sha256', '-extfile', ext,
    ]);
    fs.rmSync(csr, { force: true });
    fs.rmSync(ext, { force: true });
  }
  return { cert: fs.readFileSync(crtPath, 'utf8'), key: fs.readFileSync(keyPath, 'utf8') };
}

function ensurePlayer(playerId) {
  if (!PLAYER_ID_PATTERN.test(playerId)) throw new Error('bad_player_id');
  let player = Object.prototype.hasOwnProperty.call(playerState.players, playerId)
    ? playerState.players[playerId]
    : null;
  if (!player) {
    const address = allocatePlayerAddress(playerState.nextIndex);
    if (!address) throw new Error('player_capacity');
    player = {
      index: playerState.nextIndex,
      udpIp: address.udpIp,
      tcpIp: address.tcpIp,
      createdAt: new Date().toISOString(),
    };
    playerState.players[playerId] = player;
    playerState.nextIndex += 1;
    persistPlayers();
    console.log(`[vpn-hub] player allocated id=${playerId} udp=${player.udpIp} tcp=${player.tcpIp}`);
  }
  const ccdUdp = `${OPENVPN_CCD_UDP_DIR}/${playerId}`;
  const ccdTcp = `${OPENVPN_CCD_TCP_DIR}/${playerId}`;
  if (!fs.existsSync(ccdUdp)) {
    writeFileAtomic(ccdUdp, `ifconfig-push ${player.udpIp} ${OPENVPN_SUBNET_MASK}\n`, 0o644);
  }
  if (!fs.existsSync(ccdTcp)) {
    writeFileAtomic(ccdTcp, `ifconfig-push ${player.tcpIp} ${OPENVPN_SUBNET_MASK}\n`, 0o644);
  }
  return player;
}

// Fly only forwards inbound UDP to a socket bound to the special
// fly-global-services address and replies must use that address as source.
// Binding the wildcard leaves the OpenVPN handshake unanswered.
function resolveFlyGlobalServices() {
  try {
    const out = execFileSync('getent', ['ahostsv4', 'fly-global-services'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    for (const line of out.split('\n')) {
      const ip = line.trim().split(/\s+/)[0];
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip;
    }
  } catch {}
  return '';
}

function writeOpenVPNConfigs() {
  const common = [
    'topology subnet',
    'persist-key',
    'persist-tun',
    'keepalive 10 60',
    'max-clients 500',
    'remote-cert-tls client',
    'auth SHA256',
    'data-ciphers AES-256-GCM:AES-128-GCM:CHACHA20-POLY1305',
    // Keep TCP payloads well under the 1420-byte WireGuard MTU on the lab leg
    // so large transfers never hit a PMTU blackhole.
    'mssfix 1280',
    'dh none',
    `tls-crypt ${OPENVPN_TLS_CRYPT}`,
    `ca ${OPENVPN_CA_CRT}`,
    `cert ${OPENVPN_SERVER_CRT}`,
    `key ${OPENVPN_SERVER_KEY}`,
    'push "route 10.20.0.0 255.255.0.0"',
    'verb 3',
  ];
  // Missing CCD entries are rejected rather than assigned a dynamic address,
  // so removed players cannot silently join with an address the forward chain
  // will never route to a lab.
  const udpLocal = resolveFlyGlobalServices();
  const udp = [
    ...(udpLocal ? [`local ${udpLocal}`] : []),
    `port ${OPENVPN_UDP_PORT}`,
    'proto udp',
    `dev ${OPENVPN_UDP_DEV}`,
    `server ${OPENVPN_UDP_SUBNET} ${OPENVPN_SUBNET_MASK}`,
    `client-config-dir ${OPENVPN_CCD_UDP_DIR}`,
    'ccd-exclusive',
    `status ${OPENVPN_STATUS_UDP} 5`,
    'status-version 2',
    ...common,
    '',
  ].join('\n');
  const tcp = [
    `port ${OPENVPN_TCP_PORT}`,
    'proto tcp-server',
    `dev ${OPENVPN_TCP_DEV}`,
    `server ${OPENVPN_TCP_SUBNET} ${OPENVPN_SUBNET_MASK}`,
    `client-config-dir ${OPENVPN_CCD_TCP_DIR}`,
    'ccd-exclusive',
    `status ${OPENVPN_STATUS_TCP} 5`,
    'status-version 2',
    ...common,
    '',
  ].join('\n');
  writeFileAtomic(OPENVPN_UDP_CONFIG, udp, 0o600);
  writeFileAtomic(OPENVPN_TCP_CONFIG, tcp, 0o600);
  if (udpLocal) {
    console.log(`[vpn-hub] openvpn udp local bind ${udpLocal}`);
  } else {
    console.warn('[vpn-hub] fly-global-services did not resolve; openvpn udp bound to wildcard');
  }
}

const openvpnChildren = [];
let shuttingDown = false;

function startOpenVPNServer(name, configPath) {
  const launch = () => {
    if (shuttingDown) return;
    let child;
    try {
      child = spawn('openvpn', ['--config', configPath], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      console.error(`[vpn-hub] openvpn ${name} spawn failed: ${err.message}`);
      setTimeout(launch, 5000);
      return;
    }
    openvpnChildren.push(child);
    const pipe = (stream) => (chunk) => {
      const text = chunk.toString('utf8').trim();
      if (text) stream.write(`[vpn-hub] openvpn-${name}: ${text}\n`);
    };
    child.stdout.on('data', pipe(process.stdout));
    child.stderr.on('data', pipe(process.stderr));
    child.on('error', (err) => console.error(`[vpn-hub] openvpn ${name} error: ${err.message}`));
    child.on('exit', (code, signal) => {
      console.error(`[vpn-hub] openvpn ${name} exited code=${code} signal=${signal}`);
      const idx = openvpnChildren.indexOf(child);
      if (idx >= 0) openvpnChildren.splice(idx, 1);
      if (!shuttingDown) setTimeout(launch, 5000);
    });
    console.log(`[vpn-hub] openvpn ${name} starting pid=${child.pid}`);
  };
  launch();
}

function ensureTunDevice() {
  try {
    fs.accessSync('/dev/net/tun', fs.constants.R_OK | fs.constants.W_OK);
    return;
  } catch {}
  try {
    fs.mkdirSync('/dev/net', { recursive: true });
    run('mknod', ['/dev/net/tun', 'c', '10', '200']);
    try {
      fs.chmodSync('/dev/net/tun', 0o600);
    } catch {}
  } catch (err) {
    console.error('[vpn-hub] could not create /dev/net/tun:', err.message);
  }
}

function startOpenVPNPlane() {
  ensureTunDevice();
  ensureOpenVPNPKI();
  writeOpenVPNConfigs();
  startOpenVPNServer('udp', OPENVPN_UDP_CONFIG);
  startOpenVPNServer('tcp', OPENVPN_TCP_CONFIG);
}

function shutdownOpenVPN() {
  shuttingDown = true;
  for (const child of openvpnChildren) {
    try {
      child.kill('SIGTERM');
    } catch {}
  }
}

function openvpnProfile(proto, port, playerId) {
  const { cert, key } = ensureClientCert(playerId);
  const ca = fs.readFileSync(OPENVPN_CA_CRT, 'utf8').trim();
  const tlsCrypt = fs.readFileSync(OPENVPN_TLS_CRYPT, 'utf8').trim();
  const lines = [
    'client',
    'dev tun',
    `proto ${proto}`,
    `remote ${endpointHost()} ${port}`,
    'resolv-retry infinite',
    'nobind',
    'persist-key',
    'persist-tun',
    'remote-cert-tls server',
    'auth SHA256',
    'data-ciphers AES-256-GCM:AES-128-GCM:CHACHA20-POLY1305',
    'mssfix 1280',
    'verb 3',
    '<ca>',
    ca,
    '</ca>',
    '<cert>',
    cert.trim(),
    '</cert>',
    '<key>',
    key.trim(),
    '</key>',
    '<tls-crypt>',
    tlsCrypt,
    '</tls-crypt>',
    '',
  ];
  return lines.join('\n');
}

function parseOpenVPNStatus(path) {
  const entries = [];
  let text;
  try {
    text = fs.readFileSync(path, 'utf8');
  } catch {
    return entries;
  }
  for (const line of text.split('\n')) {
    if (!line.startsWith('CLIENT_LIST')) continue;
    // OpenVPN 2.6 writes status v2 as comma-separated rows on Linux; older
    // builds and some distros emit tab-separated rows, so accept both.
    const cols = line.split(line.includes('\t') ? '\t' : ',');
    if (cols.length < 9 || cols[0] !== 'CLIENT_LIST') continue;
    entries.push({
      cn: cols[1],
      virtualAddress: cols[3],
      bytesReceived: Number(cols[5]) || 0,
      bytesSent: Number(cols[6]) || 0,
      connectedSince: Number(cols[8]) || 0,
    });
  }
  return entries;
}

function openvpnPlayerClients(playerId) {
  const udp = parseOpenVPNStatus(OPENVPN_STATUS_UDP).filter((c) => c.cn === playerId);
  const tcp = parseOpenVPNStatus(OPENVPN_STATUS_TCP).filter((c) => c.cn === playerId);
  return [...udp, ...tcp];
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
    // Players and labs must never reach the hub itself (control API, SSH, ICMP
    // or anything else), so drop inbound tunnel interfaces before any accept.
    'iifname "wg0" drop',
    `iifname "${OPENVPN_UDP_DEV}" drop`,
    `iifname "${OPENVPN_TCP_DEV}" drop`,
    'ct state established,related accept',
    `udp dport ${WG_PORT} accept`,
    `udp dport ${OPENVPN_UDP_PORT} accept`,
    `tcp dport ${OPENVPN_TCP_PORT} accept`,
    `tcp dport ${CONTROL_PORT} accept`,
    'ip protocol icmp accept',
    'icmpv6 type { nd-neighbor-solicit, nd-neighbor-advert, nd-router-advert, destination-unreachable, packet-too-big, time-exceeded } accept',
  ];
}

function forwardRules() {
  const rules = [];
  for (const s of Object.values(sessions)) {
    const q = quotaName(s.sessionId);
    // Each session pairs its lab IP with the legacy per-session WireGuard peer
    // and with the owning account's persistent OpenVPN addresses. All pairs
    // share one quota object, so bytes in either direction count once toward
    // the per-session peer quota.
    const pairs = [{ iface: 'wg0', playerIp: s.peerIp }];
    if (s.playerId) {
      const player = playerState.players[s.playerId];
      if (player && player.udpIp) pairs.push({ iface: OPENVPN_UDP_DEV, playerIp: player.udpIp });
      if (player && player.tcpIp) pairs.push({ iface: OPENVPN_TCP_DEV, playerIp: player.tcpIp });
    }
    for (const pair of pairs) {
      // `quota name ... drop` fires once the object reports over-quota; below
      // the limit evaluation falls through to the accept rule.
      rules.push(`iifname "${pair.iface}" oifname "wg0" ip saddr ${pair.playerIp} ip daddr ${s.labIp} quota name "${q}" drop`);
      rules.push(`iifname "${pair.iface}" oifname "wg0" ip saddr ${pair.playerIp} ip daddr ${s.labIp} accept`);
      rules.push(`iifname "wg0" oifname "${pair.iface}" ip saddr ${s.labIp} ip daddr ${pair.playerIp} quota name "${q}" drop`);
      rules.push(`iifname "wg0" oifname "${pair.iface}" ip saddr ${s.labIp} ip daddr ${pair.playerIp} accept`);
    }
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
    playerId: s.playerId || '',
    labPrivateKey: s.labPriv,
    labAddress: s.labIp,
    peerAddress: s.peerIp,
    hubPublicKey: HUB_PUBLIC_KEY,
    endpoint: ENDPOINT,
    labPrivateEndpoint: privateEndpoint(),
    relayEndpoint: '',
    relayToken: '',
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
  const playerId = String(body.playerId || '');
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
  if (playerId && !PLAYER_ID_PATTERN.test(playerId)) {
    sendJSON(res, 400, { error: 'bad_player_id' });
    return;
  }
  if (!Number.isFinite(ttlSeconds)) ttlSeconds = DEFAULT_TTL_SECONDS;
  ttlSeconds = Math.trunc(ttlSeconds);
  if (ttlSeconds < 60) ttlSeconds = 60;
  if (ttlSeconds > MAX_TTL_SECONDS) ttlSeconds = MAX_TTL_SECONDS;

  await locked(() => {
    purgeExpired();
    if (playerId) {
      try {
        ensurePlayer(playerId);
      } catch (err) {
        if (err.message === 'player_capacity') {
          sendJSON(res, 503, { error: 'player_capacity' });
          return;
        }
        sendJSON(res, 400, { error: 'bad_player_id' });
        return;
      }
    }
    const existing = sessions[sessionId];
    if (existing) {
      if (playerId && existing.playerId !== playerId) {
        existing.playerId = playerId;
        persistSessions();
        try {
          applyState();
        } catch (err) {
          stateDirty = true;
          console.error('[vpn-hub] apply state failed updating player:', err.message);
        }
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
      playerId,
      labPub: lab.publicKey,
      labPriv: lab.privateKey,
      peerPub: peer.publicKey,
      peerPriv: peer.privateKey,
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
    // Player presence is the account's OpenVPN client showing up in either
    // server's status file. The device is attached to the player's persistent
    // tunnel, not to a single session, like HackTheBox.
    const clients = s.playerId ? openvpnPlayerClients(s.playerId) : [];
    const connected = clients.length > 0;
    sendJSON(res, 200, {
      sessionId,
      active: true,
      labHandshake: (handshakes[s.labPub] || 0) > 0,
      peerHandshake: connected,
      peerSeen: connected,
      peerAlive: connected,
      peerLastRxSeconds: connected ? 0 : -1,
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
// Player OpenVPN profiles

function handlePlayerConfig(res, playerId) {
  if (!ENDPOINT) {
    sendJSON(res, 503, { error: 'hub_not_configured' });
    return;
  }
  locked(() => {
    let player;
    try {
      player = ensurePlayer(playerId);
    } catch (err) {
      if (err.message === 'player_capacity') {
        sendJSON(res, 503, { error: 'player_capacity' });
        return;
      }
      sendJSON(res, 400, { error: 'bad_player_id' });
      return;
    }
    let udpConfig;
    let tcpConfig;
    try {
      udpConfig = openvpnProfile('udp', OPENVPN_UDP_PORT, playerId);
      tcpConfig = openvpnProfile('tcp', OPENVPN_TCP_PORT, playerId);
    } catch (err) {
      console.error(`[vpn-hub] profile build failed id=${playerId}:`, err.message);
      sendJSON(res, 500, { error: 'profile_failed' });
      return;
    }
    console.log(`[vpn-hub] player profile issued id=${playerId} udp=${player.udpIp} tcp=${player.tcpIp}`);
    sendJSON(res, 200, {
      playerId,
      udpAddress: player.udpIp,
      tcpAddress: player.tcpIp,
      udpConfig,
      tcpConfig,
    });
  }).catch((err) => {
    console.error('[vpn-hub] player config failed:', err && err.message ? err.message : String(err));
    if (!res.headersSent) sendJSON(res, 500, { error: 'internal_error' });
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/healthz') {
      sendJSON(res, 200, {
        status: 'ok',
        sessions: Object.keys(sessions).length,
        players: Object.keys(playerState.players).length,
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
    const playerMatch = /^\/v1\/players\/([^/]+)\/config$/.exec(url.pathname);
    if (playerMatch) {
      if (req.method !== 'POST') {
        sendJSON(res, 405, { error: 'method_not_allowed' });
        return;
      }
      let playerId;
      try {
        playerId = decodeURIComponent(playerMatch[1]);
      } catch {
        sendJSON(res, 400, { error: 'bad_player_id' });
        return;
      }
      if (!PLAYER_ID_PATTERN.test(playerId)) {
        sendJSON(res, 400, { error: 'bad_player_id' });
        return;
      }
      handlePlayerConfig(res, playerId);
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
  startOpenVPNPlane();
  purgeExpired();
  applyState();
} catch (err) {
  console.error('[vpn-hub] boot failed:', err && err.message ? err.message : String(err));
  process.exit(1);
}

function shutdown() {
  shutdownOpenVPN();
  try {
    server.close();
  } catch {}
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

setInterval(() => {
  locked(() => {
    if (purgeExpired()) stateDirty = true;
    if (!stateDirty) return;
    try {
      applyState();
    } catch (err) {
      console.error('[vpn-hub] sweep apply failed:', err.message);
    }
  }).catch(() => {});
}, SWEEP_INTERVAL_MS);

server.listen(CONTROL_PORT, () => {
  console.log(`[vpn-hub] control listening on :${CONTROL_PORT} udp=${WG_PORT} openvpn_udp=${OPENVPN_UDP_PORT} openvpn_tcp=${OPENVPN_TCP_PORT} endpoint_configured=${Boolean(ENDPOINT)} sessions=${Object.keys(sessions).length}`);
});
