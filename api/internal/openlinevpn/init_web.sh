#!/bin/sh
# Skeler Labs - generic WireGuard bootstrap for web lab images.
#
# One Fly Machine per session joins the shared hub as a WireGuard client at
# 10.20.<slot>.10/32. The lab's own entrypoint is started under the image's
# unprivileged user, its HTTP port is exposed only on the WireGuard address,
# and the egress firewall only allows traffic back to the player's peer and
# the hub endpoint.
set -eu
umask 077

LAB_SLUG="${LAB_SLUG:-}"
case "$LAB_SLUG" in
  ''|*[!a-z0-9-]*) echo "bad LAB_SLUG"; exit 1 ;;
esac

LOG_DIR="/var/log/lab-vpn"
mkdir -p "$LOG_DIR"
exec >>"$LOG_DIR/init.log" 2>&1
echo "=== $LAB_SLUG web vpn setup $(date -u) ==="

on_fail() {
  rc=$?
  echo "INIT_FAILED rc=$rc at $(date -u)"
}
trap on_fail EXIT

if [ "$(id -u)" != "0" ]; then
  echo "vpn bootstrap requires root (image must not pin USER)"
  exit 1
fi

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
if ! printf '%s' "$VPN_HUB_ENDPOINT" | grep -Eq '^[A-Za-z0-9.-]+:[0-9]{1,5}$'; then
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
LAB_INTERNAL_IP="${LAB_INTERNAL_IP:-$LAB_WG_IP}"
LAB_PRETTY_HOST="${LAB_PRETTY_HOST:-$(printf '%s' "$LAB_WG_IP" | tr '.' '-').sslip.io}"

echo "step packages"
if command -v apk >/dev/null 2>&1; then
  apk add --no-cache wireguard-tools nftables iproute2 iputils socat >/dev/null
elif command -v apt-get >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends \
    wireguard-tools nftables iproute2 iputils-ping socat >/dev/null
else
  echo "unsupported package manager"
  exit 1
fi

echo "step wireguard client"
install -d -m 700 /etc/wireguard
cat > /etc/wireguard/wg0.conf <<EOF
[Interface]
PrivateKey = ${LAB_WG_PRIVATE_KEY}
Address = ${LAB_WG_IP}/32
MTU = 1200

[Peer]
PublicKey = ${VPN_HUB_PUBLIC_KEY}
AllowedIPs = ${LAB_WG_PEER}/32
Endpoint = ${VPN_HUB_ENDPOINT}
PersistentKeepalive = 25
EOF
chmod 600 /etc/wireguard/wg0.conf
# wg setconf accepts only Interface/Peer keys; Address, MTU and route are
# applied by hand below.
cat > /etc/wireguard/wg0.sync <<EOF
[Interface]
PrivateKey = ${LAB_WG_PRIVATE_KEY}

[Peer]
PublicKey = ${VPN_HUB_PUBLIC_KEY}
AllowedIPs = ${LAB_WG_PEER}/32
Endpoint = ${VPN_HUB_ENDPOINT}
PersistentKeepalive = 25
EOF
chmod 600 /etc/wireguard/wg0.sync
ip link add dev wg0 type wireguard
wg setconf wg0 /etc/wireguard/wg0.sync
rm -f /etc/wireguard/wg0.sync
ip addr add "${LAB_WG_IP}/32" dev wg0
ip link set dev wg0 mtu 1200 up
ip route add "${LAB_WG_PEER}/32" dev wg0

echo "step handshake"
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

echo "step lab entrypoint"
if [ -x /app/entrypoint.sh ]; then
  LAB_ENTRY=/app/entrypoint.sh
elif [ -x /usr/local/bin/lab-entrypoint.sh ]; then
  LAB_ENTRY=/usr/local/bin/lab-entrypoint.sh
else
  echo "lab entrypoint not found"
  exit 1
fi
SAFE_PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
# Seed only the variables the lab entrypoint needs. WireGuard keys, the hub
# endpoint and the raw bootstrap environment must never reach the vulnerable
# application process.
if id lab >/dev/null 2>&1; then
  # Node lab images ship an unprivileged `lab` user. The bootstrap keeps root
  # only for WireGuard/nftables and the app still runs as `lab`.
  su -p -s /bin/sh lab -c "exec env -i \
    PATH=$SAFE_PATH \
    HOME=/tmp \
    LAB_FLAG=\"\$LAB_FLAG\" \
    LAB_TTL_SECONDS=\"\$LAB_TTL_SECONDS\" \
    LAB_SESSION=\"\$LAB_SESSION\" \
    LAB_USER=\"\$LAB_USER\" \
    LAB_SLUG=\"\$LAB_SLUG\" \
    LAB_INTERNAL_IP=\"\$LAB_INTERNAL_IP\" \
    LAB_PRETTY_HOST=\"\$LAB_PRETTY_HOST\" \
    $LAB_ENTRY" &
  LAB_PID=$!
else
  env -i \
    PATH="$SAFE_PATH" \
    HOME=/tmp \
    LAB_FLAG="$LAB_FLAG" \
    LAB_TTL_SECONDS="$LAB_TTL_SECONDS" \
    LAB_SESSION="${LAB_SESSION:-}" \
    LAB_USER="${LAB_USER:-}" \
    LAB_SLUG="$LAB_SLUG" \
    LAB_INTERNAL_IP="$LAB_INTERNAL_IP" \
    LAB_PRETTY_HOST="$LAB_PRETTY_HOST" \
    "$LAB_ENTRY" &
  LAB_PID=$!
fi
unset LAB_FLAG LAB_WG_PRIVATE_KEY VPN_HUB_PUBLIC_KEY VPN_HUB_ENDPOINT

wait_http() {
  attempts=0
  while ! ss -ltn 2>/dev/null | grep -Eq '[:.]8080[[:space:]]'; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 150 ]; then
      echo "$LAB_SLUG: port 8080 did not open"
      return 1
    fi
    if ! kill -0 "$LAB_PID" 2>/dev/null; then
      echo "$LAB_SLUG: entrypoint exited before port 8080 opened"
      return 1
    fi
    sleep 0.2
  done
}
wait_http

echo "step firewall"
WG_PORT_SET="{ 8080 }"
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
    udp dport ${HUB_PORT} accept
    icmpv6 type { nd-neighbor-solicit, nd-neighbor-advert, nd-router-solicit } accept
  }
  chain forward {
    type filter hook forward priority filter; policy drop;
  }
}
NFT_EOF
nft -f /etc/nftables-lab-vpn.nft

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
