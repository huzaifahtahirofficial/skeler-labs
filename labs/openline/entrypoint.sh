#!/bin/sh
# Skeler Labs - openline
#
# Seeds the per-session proof into an archived configuration outside the
# operator's home, removes it from the environment, then starts the loopback
# telnet line, the loopback ttyd terminal, and the public token gate under a
# hard TTL.
set -eu

if [ -z "${LAB_FLAG:-}" ]; then
  echo "openline: LAB_FLAG is required" >&2
  exit 1
fi
if ! printf '%s' "$LAB_FLAG" | grep -Eq '^SKLER\{[A-Za-z0-9_-]+\}$'; then
  echo "openline: LAB_FLAG has an invalid format" >&2
  exit 1
fi
if [ -z "${LAB_TOKEN:-}" ]; then
  echo "openline: LAB_TOKEN is required" >&2
  exit 1
fi
if ! printf '%s' "$LAB_TOKEN" | grep -Eq '^[0-9a-f]{32}$'; then
  echo "openline: LAB_TOKEN has an invalid format" >&2
  exit 1
fi

# The browser shell runs as analyst, separate from the telnet login, so the
# proof is not readable from the terminal. It also lives outside the operator's
# home in a 700 backup directory, so `ls` alone will not find it.
SHELL_UID="$(id -u analyst)"
SHELL_GID="$(id -g analyst)"

install -d -m 755 /var/backups
install -d -m 700 -o operator -g operator /var/backups/.meridian
printf '%s\n' "$LAB_FLAG" > /var/backups/.meridian/network_config.bak
chown operator:operator /var/backups/.meridian/network_config.bak
chmod 400 /var/backups/.meridian/network_config.bak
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
      echo "openline: port $1 did not open" >&2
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
# xinetd owns 127.0.0.1:2323 and forks telnetd per connection. The platform
# only publishes 8080, and the token gate is the only route to the line.
(
  while :; do
    /usr/sbin/xinetd -dontfork -pidfile /tmp/xinetd.pid -f /etc/xinetd.conf \
      >/tmp/xinetd.err 2>&1 || sleep 1
  done
) &

(
  setpriv --reuid="$SHELL_UID" --regid="$SHELL_GID" --init-groups \
    ttyd -p 8081 -i 127.0.0.1 -W /usr/local/bin/lab-shell >/tmp/ttyd.log 2>&1
) &

wait_port 2323 || { cat /tmp/xinetd.err >&2; exit 1; }
wait_port 8081 || { cat /tmp/ttyd.log >&2; exit 1; }

exec setpriv --reuid="$SHELL_UID" --regid="$SHELL_GID" --init-groups \
  timeout "${LAB_TTL_SECONDS:-3600}" node server.js
