#!/bin/sh
# Skeler Labs - memoryleak
#
# Starts the loopback Redis service, seeds the per-session proof as the `flag`
# key, removes it from the environment, then starts the loopback ttyd terminal
# and the public token gate under a hard TTL.
set -eu

if [ -z "${LAB_FLAG:-}" ]; then
  echo "memoryleak: LAB_FLAG is required" >&2
  exit 1
fi
if ! printf '%s' "$LAB_FLAG" | grep -Eq '^SKLER\{[A-Za-z0-9_-]+\}$'; then
  echo "memoryleak: LAB_FLAG has an invalid format" >&2
  exit 1
fi
if [ -z "${LAB_TOKEN:-}" ]; then
  echo "memoryleak: LAB_TOKEN is required" >&2
  exit 1
fi
if ! printf '%s' "$LAB_TOKEN" | grep -Eq '^[0-9a-f]{32}$'; then
  echo "memoryleak: LAB_TOKEN has an invalid format" >&2
  exit 1
fi

LAB_UID="$(id -u operator)"
LAB_GID="$(id -g operator)"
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

(
  setpriv --reuid="$LAB_UID" --regid="$LAB_GID" --init-groups \
    ttyd -p 8081 -i 127.0.0.1 -W /usr/local/bin/lab-shell >/tmp/ttyd.log 2>&1
) &

wait_port 8081 || { cat /tmp/ttyd.log >&2; exit 1; }

exec setpriv --reuid="$LAB_UID" --regid="$LAB_GID" --init-groups \
  timeout "${LAB_TTL_SECONDS:-3600}" node server.js
