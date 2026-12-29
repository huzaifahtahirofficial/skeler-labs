#!/bin/sh
# Skeler Labs - VPN bootstrap for openline, anondrop, memoryleak, lightsaber
# and scjpt-range.
#
# One Fly Machine per session and a WireGuard client of the shared hub at
# 10.20.<slot>.10/32. The lab's real service ports listen on that address, and
# the egress firewall only allows traffic back to the player's own peer and the
# hub endpoint.
set -eu
umask 077

LAB_SLUG="${LAB_SLUG:-}"
case "$LAB_SLUG" in
  openline|anondrop|memoryleak|lightsaber|scjpt-range) ;;
  *) echo "bad LAB_SLUG"; exit 1 ;;
esac

LOG_DIR="/var/log/lab-vpn"
CONF_DIR="/opt/lab-vpn"
mkdir -p "$LOG_DIR" "$CONF_DIR"
exec >>"$LOG_DIR/init.log" 2>&1
echo "=== $LAB_SLUG vpn setup $(date -u) ==="

on_fail() {
  rc=$?
  echo "INIT_FAILED rc=$rc at $(date -u)"
  (
    node -e '
      const http = require("node:http");
      const fs = require("node:fs");
      http.createServer((req, res) => {
        let body = "";
        try { body = fs.readFileSync("/var/log/lab-vpn/init.log", "utf8").slice(-8000); } catch {}
        res.writeHead(200, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
        res.end(body);
      }).listen(8081, "0.0.0.0");
    ' >>"$LOG_DIR/init.log" 2>&1 &
  )
  sleep 300
}
trap on_fail EXIT

TTL_SECONDS="${TTL_SECONDS:-${LAB_TTL_SECONDS:-1800}}"
LAB_WG_IP="${LAB_WG_IP:-10.20.1.10}"
LAB_WG_PEER="${LAB_WG_PEER:-10.20.0.2}"
LAB_WG_PRIVATE_KEY="${LAB_WG_PRIVATE_KEY:-}"
VPN_HUB_PUBLIC_KEY="${VPN_HUB_PUBLIC_KEY:-}"
VPN_HUB_ENDPOINT="${VPN_HUB_ENDPOINT:-}"
case "$TTL_SECONDS" in
  ''|*[!0-9]*) echo "bad TTL_SECONDS"; exit 1 ;;
esac
if ! printf '%s' "$LAB_WG_IP" | grep -Eq '^10\.20\.[0-9]{1,3}\.[0-9]{1,3}$'; then
  echo "bad LAB_WG_IP"
  exit 1
fi
if ! printf '%s' "$LAB_WG_PEER" | grep -Eq '^10\.20\.[0-9]{1,3}\.[0-9]{1,3}$'; then
  echo "bad LAB_WG_PEER"
  exit 1
fi
if ! printf '%s' "$LAB_WG_PRIVATE_KEY" | grep -Eq '^[A-Za-z0-9+/]{43}=$'; then
  echo "bad LAB_WG_PRIVATE_KEY"
  exit 1
fi
if ! printf '%s' "$VPN_HUB_PUBLIC_KEY" | grep -Eq '^[A-Za-z0-9+/]{43}=$'; then
  echo "bad VPN_HUB_PUBLIC_KEY"
  exit 1
fi
if ! printf '%s' "$VPN_HUB_ENDPOINT" | grep -Eq '^(\[[0-9A-Fa-f:]+\]|[A-Za-z0-9.-]+):[0-9]{1,5}$'; then
  echo "bad VPN_HUB_ENDPOINT"
  exit 1
fi
HUB_PORT="${VPN_HUB_ENDPOINT##*:}"
if [ -z "${LAB_FLAG:-}" ]; then
  echo "LAB_FLAG is required"
  exit 1
fi
if ! printf '%s' "$LAB_FLAG" | grep -Eq '^SKLER\{[A-Za-z0-9_-]+\}$'; then
  echo "bad LAB_FLAG"
  exit 1
fi

echo "step apt"
if command -v wg >/dev/null 2>&1 && command -v nft >/dev/null 2>&1 && \
   command -v socat >/dev/null 2>&1 && command -v ip >/dev/null 2>&1 && \
   command -v ping >/dev/null 2>&1 && command -v ps >/dev/null 2>&1 && \
   command -v node >/dev/null 2>&1; then
  echo "packages already present"
else
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends \
    wireguard-tools nftables socat iproute2 iputils-ping procps >/dev/null
fi

echo "step wireguard interface"
install -d -m 700 /etc/wireguard
cat > /etc/wireguard/wg0.conf <<EOF
[Interface]
PrivateKey = ${LAB_WG_PRIVATE_KEY}
Address = ${LAB_WG_IP}/32
MTU = 1200

[Peer]
PublicKey = ${VPN_HUB_PUBLIC_KEY}
AllowedIPs = ${LAB_WG_PEER}/32, 10.21.0.0/16, 10.22.0.0/16
Endpoint = ${VPN_HUB_ENDPOINT}
PersistentKeepalive = 25
EOF
chmod 600 /etc/wireguard/wg0.conf
cat > /etc/wireguard/wg0.peer <<EOF
VPN_HUB_PUBLIC_KEY='${VPN_HUB_PUBLIC_KEY}'
VPN_HUB_ENDPOINT='${VPN_HUB_ENDPOINT}'
EOF
chmod 600 /etc/wireguard/wg0.peer
# The hub peer is added only after the lab service and firewall are ready. The
# hub treats the lab's first handshake as the readiness signal, so no handshake
# must happen while the service is still starting.
cat > /etc/wireguard/wg0.sync <<EOF
[Interface]
PrivateKey = ${LAB_WG_PRIVATE_KEY}
EOF
chmod 600 /etc/wireguard/wg0.sync
ip link add dev wg0 type wireguard
wg setconf wg0 /etc/wireguard/wg0.sync
rm -f /etc/wireguard/wg0.sync
ip addr add "${LAB_WG_IP}/32" dev wg0
ip link set dev wg0 mtu 1200 up
unset LAB_WG_PRIVATE_KEY VPN_HUB_PUBLIC_KEY VPN_HUB_ENDPOINT

echo "step service config"
case "$LAB_SLUG" in
  anondrop)
    sed -i \
      -e "s|^listen_address=.*|listen_address=${LAB_WG_IP}|" \
      -e "s|^pasv_address=.*|pasv_address=${LAB_WG_IP}|" \
      /etc/vsftpd.conf
    if ! grep -Fqx "listen_address=${LAB_WG_IP}" /etc/vsftpd.conf; then
      echo "failed to update vsftpd listen_address"
      exit 1
    fi
    if ! grep -Fqx "pasv_address=${LAB_WG_IP}" /etc/vsftpd.conf; then
      echo "failed to update vsftpd pasv_address"
      exit 1
    fi
    ;;
  memoryleak)
    sed -i "s|^bind 127\.0\.0\.1$|bind 127.0.0.1 ${LAB_WG_IP}|" /etc/redis/redis-lab.conf
    if ! grep -Fqx "bind 127.0.0.1 ${LAB_WG_IP}" /etc/redis/redis-lab.conf; then
      echo "failed to update redis bind"
      exit 1
    fi
    ;;
esac

wait_port() {
  host="$1"
  port="$2"
  attempts=0
  while ! node -e '
    const net = require("node:net");
    const host = process.argv[1];
    const port = Number(process.argv[2]);
    const socket = net.connect(port, host, () => {
      socket.destroy();
      process.exit(0);
    });
    socket.on("error", () => process.exit(1));
  ' "$host" "$port" 2>/dev/null; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 150 ]; then
      echo "$LAB_SLUG: port $host:$port did not open"
      return 1
    fi
    if ! kill -0 "$LAB_PID" 2>/dev/null; then
      echo "$LAB_SLUG: entrypoint exited before $host:$port opened"
      return 1
    fi
    sleep 0.4
  done
}

wait_listen() {
  host="$1"
  port="$2"
  attempts=0
  while ! ss -ltn | grep -Fq "${host}:${port}"; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 100 ]; then
      echo "$LAB_SLUG: listener $host:$port did not appear"
      return 1
    fi
    sleep 0.2
  done
}

start_relay() {
  listen_host="$1"
  listen_port="$2"
  target_host="$3"
  target_port="$4"
  (
    while :; do
      socat "TCP-LISTEN:${listen_port},bind=${listen_host},fork,reuseaddr" \
        "TCP:${target_host}:${target_port}"
      sleep 1
    done
  ) &
}

echo "step lab entrypoint"
export LAB_WG_IP
export LAB_INTERNAL_IP="$LAB_WG_IP"
export LAB_PRETTY_HOST="$(printf '%s' "$LAB_WG_IP" | tr '.' '-').sslip.io"
# The AnonDrop entrypoint waits on loopback 2121; vsftpd itself listens on the
# WireGuard address so PASV data sockets bind there too. Raise the loopback
# relay first so the entrypoint's readiness wait passes.
case "$LAB_SLUG" in
  anondrop)
    start_relay 127.0.0.1 2121 "$LAB_WG_IP" 2121
    ;;
esac
/app/entrypoint.sh &
LAB_PID=$!
unset LAB_FLAG

case "$LAB_SLUG" in
  openline)
    wait_port 127.0.0.1 8080
    wait_listen "$LAB_WG_IP" 2323
    WG_PORT_SET="{ 8080, 2323 }"
    ;;
  anondrop)
    wait_port 127.0.0.1 8080
    wait_listen "$LAB_WG_IP" 2121
    wait_listen 127.0.0.1 2121
    WG_PORT_SET="{ 8080, 2121, 30000-30010 }"
    ;;
  memoryleak)
    wait_port 127.0.0.1 6379
    wait_port 127.0.0.1 8080
    wait_listen "$LAB_WG_IP" 6379
    WG_PORT_SET="{ 8080, 6379 }"
    ;;
  lightsaber)
    wait_port 127.0.0.1 22
    wait_port 127.0.0.1 9000
    wait_port 127.0.0.1 9100
    wait_port 127.0.0.2 2222
    wait_port 127.0.0.1 8080
    start_relay "$LAB_WG_IP" 22 127.0.0.1 22
    start_relay "$LAB_WG_IP" 9000 127.0.0.1 9000
    start_relay "$LAB_WG_IP" 9100 127.0.0.1 9100
    start_relay "$LAB_WG_IP" 2222 127.0.0.2 2222
    wait_listen "$LAB_WG_IP" 22
    wait_listen "$LAB_WG_IP" 2222
    wait_listen "$LAB_WG_IP" 9000
    wait_listen "$LAB_WG_IP" 9100
    WG_PORT_SET="{ 8080, 22, 2222, 9000, 9100 }"
    ;;
  scjpt-range)
    wait_port 127.0.0.1 8080
    WG_PORT_SET="{ 8080 }"
    ;;
esac

echo "step firewall"
cat > /etc/nftables-lab-vpn.nft <<NFT_EOF
table inet labvpn {
  chain input {
    type filter hook input priority filter; policy drop;
    iif "lo" accept
    ct state established,related accept
    udp sport ${HUB_PORT} accept
    iifname "wg0" ip protocol icmp accept
    iifname "wg0" tcp dport ${WG_PORT_SET} accept
    iifname "wg0" tcp dport 1-65535 reject with tcp reset
    iifname "wg0" drop
    ip protocol icmp accept
    icmpv6 type { nd-neighbor-solicit, nd-neighbor-advert, nd-router-advert, destination-unreachable, packet-too-big, time-exceeded } accept
  }
  chain output {
    type filter hook output priority filter; policy drop;
    oif "lo" accept
    ct state established,related accept
    ip daddr ${LAB_WG_PEER} accept
    ip daddr 10.21.0.0/16 accept
    ip daddr 10.22.0.0/16 accept
    udp dport ${HUB_PORT} accept
    icmpv6 type { nd-neighbor-solicit, nd-neighbor-advert, nd-router-solicit } accept
    reject with icmpx type admin-prohibited
  }
  chain forward {
    type filter hook forward priority filter; policy drop;
  }
}
NFT_EOF
nft -f /etc/nftables-lab-vpn.nft

echo "step handshake (readiness gate)"
. /etc/wireguard/wg0.peer
rm -f /etc/wireguard/wg0.peer
wg set wg0 peer "$VPN_HUB_PUBLIC_KEY" \
  allowed-ips "${LAB_WG_PEER}/32,10.21.0.0/16,10.22.0.0/16" \
  endpoint "$VPN_HUB_ENDPOINT" \
  persistent-keepalive 25
unset VPN_HUB_PUBLIC_KEY VPN_HUB_ENDPOINT
ip route add "${LAB_WG_PEER}/32" dev wg0
ip route add 10.21.0.0/16 dev wg0
ip route add 10.22.0.0/16 dev wg0
# One packet towards the player's tunnel address makes WireGuard dial the hub
# immediately instead of waiting for the keepalive timer.
ping -c 1 -W 1 -I wg0 "$LAB_WG_PEER" >/dev/null 2>&1 || true
attempt=0
handshake=0
while [ "$attempt" -lt 30 ]; do
  latest=$(wg show wg0 latest-handshakes 2>/dev/null | awk 'NR==1 {print $2+0}')
  if [ "${latest:-0}" -gt 0 ]; then
    handshake=1
    break
  fi
  attempt=$((attempt + 1))
  sleep 1
done
if [ "$handshake" -ne 1 ]; then
  echo "no WireGuard handshake with the hub after 30 seconds"
  wg show wg0 || true
  exit 1
fi
echo "wireguard handshake established with the hub"

echo "LAB_VPN_READY $(date -u) slug=$LAB_SLUG lab_ip=$LAB_WG_IP peer=$LAB_WG_PEER"
trap - EXIT
DEADLINE=$(( $(date +%s) + TTL_SECONDS ))
while :; do
  NOW=$(date +%s)
  if [ "$NOW" -ge "$DEADLINE" ]; then
    echo "TTL expired at $(date -u); exiting machine"
    kill -TERM "$LAB_PID" 2>/dev/null || true
    exit 0
  fi
  if ! kill -0 "$LAB_PID" 2>/dev/null; then
    echo "lab entrypoint exited at $(date -u)"
    exit 0
  fi
  sleep 2
done
