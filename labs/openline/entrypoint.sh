#!/bin/sh
# Skeler Labs - openline
#
# Seeds the per-session proof into an archived configuration outside the
# operator's home, removes it from the environment, maps the per-session pretty
# hostname to loopback, then starts the loopback telnet line and the public ttyd
# terminal under a hard TTL.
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

# The browser shell starts from analyst in a root user namespace, separate from
# the telnet login, so the proof is not readable from the terminal. It also
# lives outside the operator's home in a 700 backup directory, so `ls` alone
# will not find it.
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
# only publishes 8080, where ttyd serves the root attack shell.
(
  while :; do
    /usr/sbin/xinetd -dontfork -pidfile /tmp/xinetd.pid -f /etc/xinetd.conf \
      >/tmp/xinetd.err 2>&1 || sleep 1
  done
) &

wait_port 2323 || { cat /tmp/xinetd.err >&2; exit 1; }

# ttyd runs as root on the published port; lab-shell drops into the backing
# lab account inside a root user namespace before handing over bash.
exec timeout "${LAB_TTL_SECONDS:-3600}" \
  ttyd -p 8080 -i 0.0.0.0 -W /usr/local/bin/lab-shell
