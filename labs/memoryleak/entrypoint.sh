#!/bin/sh
# Skeler Labs - memoryleak
#
# Starts the loopback Redis service, seeds the per-session proof as the `flag`
# key, removes it from the environment, maps the per-session pretty hostname to
# loopback, then starts the browser Redis console under a hard TTL.
set -eu

if [ -z "${LAB_FLAG:-}" ]; then
  echo "memoryleak: LAB_FLAG is required" >&2
  exit 1
fi
if ! printf '%s' "$LAB_FLAG" | grep -Eq '^SKLER\{[A-Za-z0-9_-]+\}$'; then
  echo "memoryleak: LAB_FLAG has an invalid format" >&2
  exit 1
fi

LAB_INTERNAL_IP="${LAB_INTERNAL_IP:-10.20.1.15}"
LAB_PRETTY_HOST="${LAB_PRETTY_HOST:-10-20-1-15.sslip.io}"
case "$LAB_INTERNAL_IP" in
  ""|*[!0-9.]*)
    echo "memoryleak: LAB_INTERNAL_IP has an invalid format" >&2
    exit 1
    ;;
esac
case "$LAB_PRETTY_HOST" in
  ""|*[!A-Za-z0-9.-]*)
    echo "memoryleak: LAB_PRETTY_HOST has an invalid format" >&2
    exit 1
    ;;
esac
if ! grep -Fq " ${LAB_PRETTY_HOST}" /etc/hosts 2>/dev/null; then
  printf '127.0.0.1 %s\n' "$LAB_PRETTY_HOST" >> /etc/hosts 2>/dev/null || true
fi
export LAB_INTERNAL_IP LAB_PRETTY_HOST

REDIS_UID="$(id -u redis)"
REDIS_GID="$(id -g redis)"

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
      echo "memoryleak: port $1 did not open" >&2
      return 1
    fi
    sleep 0.2
  done
}

if [ ! -x /usr/bin/redis-server ]; then
  echo "memoryleak: redis-server not found" >&2
  exit 1
fi
if [ ! -x /usr/bin/redis-cli ]; then
  echo "memoryleak: redis-cli not found" >&2
  exit 1
fi

# Stage the proof in a root-only file so nothing leaks into the shell's
# environment before it is unset.
install -d -o root -g root -m 700 /run/lab
printf '%s' "$LAB_FLAG" > /run/lab/flag
chmod 600 /run/lab/flag
unset LAB_FLAG

(
  while :; do
    setpriv --reuid="$REDIS_UID" --regid="$REDIS_GID" --init-groups \
      /usr/bin/redis-server /etc/redis/redis-lab.conf
    sleep 1
  done
) &

wait_port 6379 || { cat /tmp/redis.log >&2; exit 1; }

# -x reads the value from stdin, so the proof never appears in argv/ps.
/usr/bin/redis-cli -h 127.0.0.1 -x SET flag < /run/lab/flag >/dev/null
if [ "$(/usr/bin/redis-cli -h 127.0.0.1 --raw GET flag)" != "$(cat /run/lab/flag)" ]; then
  echo "memoryleak: failed to seed the flag key" >&2
  exit 1
fi
rm -rf /run/lab

# The console runs as operator, which cannot read the redis data dir or its
# memory; every command goes over the live unauthenticated port instead.
OPERATOR_UID="$(id -u operator)"
OPERATOR_GID="$(id -g operator)"
exec timeout "${LAB_TTL_SECONDS:-3600}" \
  setpriv --reuid="$OPERATOR_UID" --regid="$OPERATOR_GID" --init-groups \
  env HOME=/home/operator USER=operator LOGNAME=operator \
      LAB_INTERNAL_IP="$LAB_INTERNAL_IP" LAB_PRETTY_HOST="$LAB_PRETTY_HOST" \
      REDIS_HOST=127.0.0.1 REDIS_PORT=6379 \
      node /app/server.js
