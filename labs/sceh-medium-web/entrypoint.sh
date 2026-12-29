#!/bin/sh
# Skeler Labs - SCEH Medium Web Machine entrypoint.
#
# Seeds the two per-session proofs and per-session portal admin key, removes the
# raw flags from the environment, starts Redis on loopback, SSH for dev_user,
# the public site on port 80 (relayed to 127.0.0.1:8000) and the staging portal
# on port 8080. Runs under a hard TTL.
set -eu

if [ -z "${LAB_FLAG:-}" ] || [ -z "${LAB_FLAG_2:-}" ]; then
  echo "sceh-medium-web: LAB_FLAG and LAB_FLAG_2 are required" >&2
  exit 1
fi
if ! printf '%s' "$LAB_FLAG" | grep -Eq '^SKLER\{[A-Za-z0-9_-]+\}$'; then
  echo "sceh-medium-web: LAB_FLAG has an invalid format" >&2
  exit 1
fi
if ! printf '%s' "$LAB_FLAG_2" | grep -Eq '^SKLER\{[A-Za-z0-9_-]+\}$'; then
  echo "sceh-medium-web: LAB_FLAG_2 has an invalid format" >&2
  exit 1
fi

install -d -m 755 /var/log/lab /run/sshd
chmod 700 /root
ssh-keygen -A >/dev/null 2>&1 || true

wait_port() {
  attempts=0
  while ! /usr/bin/python3 -c 'import socket,sys
s = socket.socket()
s.settimeout(0.5)
try:
    s.connect((sys.argv[1], int(sys.argv[2])))
except OSError:
    sys.exit(1)
finally:
    s.close()' "$1" "$2" 2>/dev/null; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 75 ]; then
      echo "sceh-medium-web: port $1:$2 did not open" >&2
      return 1
    fi
    sleep 0.2
  done
}

SAFE_PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

# Redis on loopback only; the cache holds the developer's reused password hash.
REDIS_UID="$(id -u redis)"
REDIS_GID="$(id -g redis)"
install -d -m 750 -o "$REDIS_UID" -g "$REDIS_GID" /var/lib/redis /var/log/redis /run/redis
(
  while :; do
    setpriv --reuid="$REDIS_UID" --regid="$REDIS_GID" --init-groups \
      env -i PATH="$SAFE_PATH" HOME=/var/lib/redis \
      redis-server --bind 127.0.0.1 --port 6379 --save "" --appendonly no \
        --protected-mode no --daemonize no --dir /var/lib/redis \
      >>/var/log/lab/redis.log 2>&1 || true
    sleep 1
  done
) &
wait_port 127.0.0.1 6379 || { cat /var/log/lab/redis.log >&2; exit 1; }

# Seed proofs, config, logs and the Redis cache record. Flags go over stdin so
# they never appear in a process command line.
printf '%s\n%s\n' "$LAB_FLAG" "$LAB_FLAG_2" | \
  env -i PATH="$SAFE_PATH" /usr/bin/python3 /opt/asterion/seed.py
unset LAB_FLAG LAB_FLAG_2

# SSH for the developer account.
/usr/sbin/sshd -E /var/log/lab/sshd.log
wait_port 127.0.0.1 22 || { cat /var/log/lab/sshd.log >&2; exit 1; }

WWW_UID="$(id -u www-data)"
WWW_GID="$(id -g www-data)"

# Public site: Flask app on loopback as www-data, relayed onto port 80.
: > /var/log/lab/site.log
(
  while :; do
    setpriv --reuid="$WWW_UID" --regid="$WWW_GID" --init-groups \
      env -i PATH="$SAFE_PATH" HOME=/tmp USER=www-data LOGNAME=www-data \
      /usr/bin/python3 -u /opt/asterion/site.py \
      >>/var/log/lab/site.log 2>&1 || true
    sleep 1
  done
) &
wait_port 127.0.0.1 8000 || { cat /var/log/lab/site.log >&2; exit 1; }
(
  while :; do
    socat TCP-LISTEN:80,fork,reuseaddr TCP:127.0.0.1:8000
    sleep 1
  done
) &
wait_port 127.0.0.1 80 || exit 1

# Internal staging portal on port 8080 as www-data.
: > /var/log/lab/portal.log
(
  while :; do
    setpriv --reuid="$WWW_UID" --regid="$WWW_GID" --init-groups \
      env -i PATH="$SAFE_PATH" HOME=/tmp USER=www-data LOGNAME=www-data \
      /usr/bin/python3 -u /opt/asterion/portal.py \
      >>/var/log/lab/portal.log 2>&1 || true
    sleep 1
  done
) &
wait_port 127.0.0.1 8080 || { cat /var/log/lab/portal.log >&2; exit 1; }

exec timeout "${LAB_TTL_SECONDS:-5400}" tail -f /dev/null
