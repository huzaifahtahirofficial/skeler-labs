#!/bin/sh
# Skeler Labs - OpenLine VPN lab machine bootstrap.
# One Fly Machine per session: the machine is a WireGuard client of the shared
# hub (10.20.<slot>.10/32), and OpenLine telnet 2323 binds to that address only.
set -eu
umask 077
mkdir -p /var/log/openline-vpn
exec >>/var/log/openline-vpn/init.log 2>&1
echo "=== openline vpn setup $(date -u) ==="

on_fail() {
  rc=$?
  echo "INIT_FAILED rc=$rc at $(date -u)"
  (
    node -e '
      const http = require("node:http");
      const fs = require("node:fs");
      http.createServer((req, res) => {
        let body = "";
        try { body = fs.readFileSync("/var/log/openline-vpn/init.log", "utf8").slice(-8000); } catch {}
        res.writeHead(200, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
        res.end(body);
      }).listen(8080, "0.0.0.0");
    ' >>/var/log/openline-vpn/init.log 2>&1 &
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

echo "step apt"
if command -v wg >/dev/null 2>&1 && command -v nft >/dev/null 2>&1 && \
   command -v ip >/dev/null 2>&1 && command -v ping >/dev/null 2>&1 && \
   command -v xinetd >/dev/null 2>&1 && [ -x /usr/sbin/telnetd ]; then
  echo "packages already present"
else
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends \
    wireguard-tools nftables iproute2 iputils-ping xinetd inetutils-telnetd login passwd \
    netcat-openbsd procps >/dev/null
fi

echo "step operator account"
if ! getent group operator >/dev/null 2>&1; then
  groupadd operator
fi
if ! id operator >/dev/null 2>&1; then
  useradd -m -u 10001 -g operator -s /bin/bash operator
fi
usermod --password '$6$skeleropenline$vsixO/3MYAZU4QK1x.au8uDJVgNcGEFImeG.UZR6HRBDU4qYdRBHVbNUaE1GBlMWe2oleuE1Ugumk/iduF/XZ0' operator
printf '%s\n' \
  'OpenLine maintenance console - Meridian Field Services' \
  'Legacy cleartext line. Authorised operators only.' \
  > /etc/issue

if [ -z "${LAB_FLAG:-}" ]; then
  LAB_FLAG="SKLER{openline_$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')}"
fi
if ! printf '%s' "$LAB_FLAG" | grep -Eq '^SKLER\{[A-Za-z0-9_-]+\}$'; then
  echo "bad LAB_FLAG"
  exit 1
fi
install -d -m 755 /var/backups
install -d -m 700 -o operator -g operator /var/backups/.meridian
printf '%s\n' "$LAB_FLAG" > /var/backups/.meridian/network_config.bak
chown operator:operator /var/backups/.meridian/network_config.bak
chmod 400 /var/backups/.meridian/network_config.bak
unset LAB_FLAG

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

echo "step xinetd telnet"
install -d /etc/xinetd.d
cat > /etc/xinetd.conf <<'XINETD_EOF'
defaults
{
    instances      = 60
    log_type       = FILE /tmp/xinetd.log
    log_on_success = PID HOST EXIT DURATION
    log_on_failure = HOST ATTEMPT
    cps            = 50 10
}

includedir /etc/xinetd.d
XINETD_EOF
cat > /etc/xinetd.d/openline <<XINETD_SVC_EOF
service openline
{
    type        = UNLISTED
    socket_type = stream
    protocol    = tcp
    wait        = no
    user        = root
    server      = /usr/sbin/telnetd
    port        = 2323
    bind        = ${LAB_WG_IP}
    flags       = REUSE
    disable     = no
    instances   = UNLIMITED
}
XINETD_SVC_EOF
/usr/sbin/xinetd -dontfork -pidfile /run/xinetd.pid -f /etc/xinetd.conf \
  >/var/log/openline-vpn/xinetd.log 2>&1 &
sleep 1
if ! ss -ltn | grep -Fq "${LAB_WG_IP}:2323"; then
  echo "xinetd did not bind ${LAB_WG_IP}:2323"
  cat /var/log/openline-vpn/xinetd.log || true
  exit 1
fi

echo "step firewall"
cat > /etc/nftables-openline-vpn.nft <<NFT_EOF
table inet openline {
  chain input {
    type filter hook input priority filter; policy drop;
    iif "lo" accept
    ct state established,related accept
    udp sport ${HUB_PORT} accept
    iifname "wg0" ip protocol icmp accept
    iifname "wg0" tcp dport 2323 accept
    iifname "wg0" tcp dport != 2323 reject with tcp reset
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
nft -f /etc/nftables-openline-vpn.nft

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

echo "OPENLINE_VPN_READY $(date -u)"
trap - EXIT
DEADLINE=$(( $(date +%s) + TTL_SECONDS ))
while :; do
  NOW=$(date +%s)
  if [ "$NOW" -ge "$DEADLINE" ]; then
    echo "TTL expired at $(date -u); exiting machine"
    exit 0
  fi
  sleep 2
done
