#!/bin/sh
# Skeler Labs - anondrop
#
# Seeds the per-session proof into the anonymous FTP root, removes it from the
# environment, then starts the loopback FTP service, the loopback ttyd
# terminal, and the public token gate under a hard TTL.
set -eu

if [ -z "${LAB_FLAG:-}" ]; then
  echo "anondrop: LAB_FLAG is required" >&2
  exit 1
fi
if ! printf '%s' "$LAB_FLAG" | grep -Eq '^SKLER\{[A-Za-z0-9_-]+\}$'; then
  echo "anondrop: LAB_FLAG has an invalid format" >&2
  exit 1
fi
if [ -z "${LAB_TOKEN:-}" ]; then
  echo "anondrop: LAB_TOKEN is required" >&2
  exit 1
fi
if ! printf '%s' "$LAB_TOKEN" | grep -Eq '^[0-9a-f]{32}$'; then
  echo "anondrop: LAB_TOKEN has an invalid format" >&2
  exit 1
fi

LAB_UID="$(id -u operator)"
LAB_GID="$(id -g operator)"

# The proof belongs to ftp so the operator shell cannot cat it; only an
# anonymous FTP download can.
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

(
  setpriv --reuid="$LAB_UID" --regid="$LAB_GID" --init-groups \
    ttyd -p 8081 -i 127.0.0.1 -W /usr/local/bin/lab-shell >/tmp/ttyd.log 2>&1
) &

wait_port 2121 || { cat /tmp/vsftpd.log >&2; exit 1; }
wait_port 8081 || { cat /tmp/ttyd.log >&2; exit 1; }

exec setpriv --reuid="$LAB_UID" --regid="$LAB_GID" --init-groups \
  timeout "${LAB_TTL_SECONDS:-3600}" node server.js
