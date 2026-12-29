#!/bin/sh
# Skeler Labs - openline
#
# Seeds the per-session proof into an archived configuration outside the
# operator's home, removes it from the environment, maps the per-session pretty
# hostname to loopback, then starts the vulnerable telnet line and the browser
# telnet console on 8080 under a hard TTL. The browser server runs as analyst
# and only bridges bytes to telnetd; it never reads the proof directly.
set -eu

if [ -z "${LAB_FLAG:-}" ]; then
  echo "openline: LAB_FLAG is required" >&2
  exit 1
fi
if ! printf '%s' "$LAB_FLAG" | grep -Eq '^SKLER\{[A-Za-z0-9_-]+\}$'; then
  echo "openline: LAB_FLAG has an invalid format" >&2
  exit 1
fi

LAB_INTERNAL_IP="${LAB_INTERNAL_IP:-10.20.1.15}"
LAB_PRETTY_HOST="${LAB_PRETTY_HOST:-10-20-1-15.sslip.io}"
case "$LAB_INTERNAL_IP" in
  ""|*[!0-9.]*)
    echo "openline: LAB_INTERNAL_IP has an invalid format" >&2
    exit 1
    ;;
esac
case "$LAB_PRETTY_HOST" in
  ""|*[!A-Za-z0-9.-]*)
    echo "openline: LAB_PRETTY_HOST has an invalid format" >&2
    exit 1
    ;;
esac
if ! grep -Fq " ${LAB_PRETTY_HOST}" /etc/hosts 2>/dev/null; then
  printf '127.0.0.1 %s\n' "$LAB_PRETTY_HOST" >> /etc/hosts 2>/dev/null || true
fi
export LAB_INTERNAL_IP LAB_PRETTY_HOST

BIND="${LAB_WG_IP:-127.0.0.1}"
case "$BIND" in
  ""|*[!0-9.]*)
    echo "openline: LAB_WG_IP has an invalid format" >&2
    exit 1
    ;;
esac

# The proof lives outside the operator's home in a 700 backup directory owned
# by operator, so the browser server account cannot read it directly.
install -d -m 755 /var/backups
install -d -m 700 -o operator -g operator /var/backups/.meridian
printf '%s\n' "$LAB_FLAG" > /var/backups/.meridian/network_config.bak
chown operator:operator /var/backups/.meridian/network_config.bak
chmod 400 /var/backups/.meridian/network_config.bak
unset LAB_FLAG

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
    if [ "$attempts" -ge 50 ]; then
      echo "openline: port $host:$port did not open" >&2
      return 1
    fi
    sleep 0.2
  done
}

if [ ! -x /usr/sbin/telnetd ]; then
  echo "openline: telnetd not found at /usr/sbin/telnetd" >&2
  exit 1
fi
if [ ! -x /usr/sbin/xinetd ]; then
  echo "openline: xinetd not found" >&2
  exit 1
fi

# inetutils telnetd only speaks over a socket handed to it by an inetd, so
# xinetd owns the line and forks telnetd per connection. In production the line
# binds the WireGuard lab address so direct telnet clients reach it over the
# tunnel; a local container run defaults to loopback.
sed -i -E "s|^([[:space:]]*bind[[:space:]]*=[[:space:]]*).*|\1${BIND}|" /etc/xinetd.d/openline
if ! grep -Eq "^[[:space:]]*bind[[:space:]]*=[[:space:]]*${BIND}[[:space:]]*$" /etc/xinetd.d/openline; then
  echo "openline: failed to bind telnetd to ${BIND}" >&2
  exit 1
fi
(
  while :; do
    /usr/sbin/xinetd -dontfork -pidfile /tmp/xinetd.pid -f /etc/xinetd.conf \
      >/tmp/xinetd.err 2>&1 || sleep 1
  done
) &

wait_port "$BIND" 2323 || { cat /tmp/xinetd.err >&2; exit 1; }

ANALYST_UID="$(id -u analyst)"
ANALYST_GID="$(id -g analyst)"

# The web console runs as analyst and bridges the browser to telnetd on 2323.
exec timeout "${LAB_TTL_SECONDS:-3600}" \
  setpriv --reuid="$ANALYST_UID" --regid="$ANALYST_GID" --init-groups \
  env HOME=/home/analyst USER=analyst LOGNAME=analyst \
      LAB_INTERNAL_IP="$LAB_INTERNAL_IP" LAB_PRETTY_HOST="$LAB_PRETTY_HOST" \
      TELNET_HOST="$BIND" TELNET_PORT=2323 \
      node /app/server.js
