#!/bin/sh
# Skeler Labs - anondrop
#
# Seeds the per-session proof into the anonymous FTP root, removes it from the
# environment, maps the per-session pretty hostname to loopback, then starts the
# vulnerable FTP service and the browser FTP file browser on 8080 under a hard
# TTL. The browser server runs as operator and cannot read the ftp-owned proof
# directly; every listing and download goes through the anonymous FTP login.
set -eu

if [ -z "${LAB_FLAG:-}" ]; then
  echo "anondrop: LAB_FLAG is required" >&2
  exit 1
fi
if ! printf '%s' "$LAB_FLAG" | grep -Eq '^SKLER\{[A-Za-z0-9_-]+\}$'; then
  echo "anondrop: LAB_FLAG has an invalid format" >&2
  exit 1
fi

LAB_INTERNAL_IP="${LAB_INTERNAL_IP:-10.20.1.15}"
LAB_PRETTY_HOST="${LAB_PRETTY_HOST:-10-20-1-15.sslip.io}"
case "$LAB_INTERNAL_IP" in
  ""|*[!0-9.]*)
    echo "anondrop: LAB_INTERNAL_IP has an invalid format" >&2
    exit 1
    ;;
esac
case "$LAB_PRETTY_HOST" in
  ""|*[!A-Za-z0-9.-]*)
    echo "anondrop: LAB_PRETTY_HOST has an invalid format" >&2
    exit 1
    ;;
esac
if ! grep -Fq " ${LAB_PRETTY_HOST}" /etc/hosts 2>/dev/null; then
  printf '127.0.0.1 %s\n' "$LAB_PRETTY_HOST" >> /etc/hosts 2>/dev/null || true
fi
export LAB_INTERNAL_IP LAB_PRETTY_HOST

# The proof belongs to ftp so the operator browser server cannot cat it; only
# an anonymous FTP download can.
install -d -o root -g root -m 755 /srv/ftp/pub
printf '%s\n' "$LAB_FLAG" > /srv/ftp/pub/flag.txt
chown ftp:ftp /srv/ftp/pub/flag.txt
chmod 400 /srv/ftp/pub/flag.txt
unset LAB_FLAG

wait_port() {
  attempts=0
  while ! node -e '
    const net = require("node:net");
    const socket = net.connect(Number(process.argv[1]), "127.0.0.1", () => {
      socket.destroy();
      process.exit(0);
    });
    socket.on("error", () => process.exit(1));
  ' "$1" 2>/dev/null; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 50 ]; then
      echo "anondrop: port $1 did not open" >&2
      return 1
    fi
    sleep 0.2
  done
}

if [ ! -x /usr/sbin/vsftpd ]; then
  echo "anondrop: vsftpd not found at /usr/sbin/vsftpd" >&2
  exit 1
fi

mkdir -p /var/run/vsftpd/empty
chown root:root /var/run/vsftpd/empty
chmod 755 /var/run/vsftpd/empty

# vsftpd stays in the foreground (listen=YES, background=NO), so supervise it
# in a loop like the other lab services.
(
  while :; do
    /usr/sbin/vsftpd /etc/vsftpd.conf >/tmp/vsftpd.log 2>&1 || sleep 1
  done
) &

wait_port 2121 || { cat /tmp/vsftpd.log >&2; exit 1; }

OPERATOR_UID="$(id -u operator)"
OPERATOR_GID="$(id -g operator)"

# The web file browser runs as operator and connects to vsftpd over loopback
# (in production the VPN bootstrap relays 127.0.0.1:2121 to the WireGuard
# address where vsftpd binds).
exec timeout "${LAB_TTL_SECONDS:-3600}" \
  setpriv --reuid="$OPERATOR_UID" --regid="$OPERATOR_GID" --init-groups \
  env HOME=/home/operator USER=operator LOGNAME=operator \
      LAB_INTERNAL_IP="$LAB_INTERNAL_IP" LAB_PRETTY_HOST="$LAB_PRETTY_HOST" \
      FTP_HOST=127.0.0.1 FTP_PORT=2121 \
      node /app/server.js
