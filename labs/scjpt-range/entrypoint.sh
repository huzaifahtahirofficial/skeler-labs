#!/bin/sh
# Skeler Labs - scjpt-range
#
# Seeds per-session proofs and secrets, removes the flag from the environment,
# binds the five Asterion Corp host addresses to loopback, then starts the
# WEB01 portal, NIX01/NIX02 SSH chroots, the NIX01 deploy agent, the two WinRM
# emulators and the browser jump box console under a hard TTL.
set -eu

if [ -z "${LAB_FLAG:-}" ]; then
  echo "scjpt-range: LAB_FLAG is required" >&2
  exit 1
fi
if ! printf '%s' "$LAB_FLAG" | grep -Eq '^SKLER\{[A-Za-z0-9_-]+\}$'; then
  echo "scjpt-range: LAB_FLAG has an invalid format" >&2
  exit 1
fi

LAB_INTERNAL_IP="${LAB_INTERNAL_IP:-10.20.1.10}"
LAB_PRETTY_HOST="${LAB_PRETTY_HOST:-10-20-1-10.sslip.io}"
case "$LAB_INTERNAL_IP" in
  ""|*[!0-9.]*) echo "scjpt-range: LAB_INTERNAL_IP has an invalid format" >&2; exit 1 ;;
esac
case "$LAB_PRETTY_HOST" in
  ""|*[!A-Za-z0-9.-]*) echo "scjpt-range: LAB_PRETTY_HOST has an invalid format" >&2; exit 1 ;;
esac
if ! grep -Fq " ${LAB_PRETTY_HOST}" /etc/hosts 2>/dev/null; then
  printf '127.0.0.1 %s\n' "$LAB_PRETTY_HOST" >> /etc/hosts 2>/dev/null || true
fi
export LAB_INTERNAL_IP LAB_PRETTY_HOST

install -d -m 755 /var/log/lab
install -d -m 755 /run/sshd
chmod 700 /root

# Bind the jump box and the five in-scope hosts to loopback.
for octet in 5 11 12 13 14 15; do
  ip addr add "10.66.10.${octet}/32" dev lo 2>/dev/null || true
done
for entry in \
  "10.66.10.11 web01.corp.internal web01" \
  "10.66.10.12 nix01.corp.internal nix01" \
  "10.66.10.13 nix02.corp.internal nix02" \
  "10.66.10.14 win01.corp.internal win01" \
  "10.66.10.15 win02.corp.internal win02"; do
  name="$(printf '%s' "$entry" | awk '{print $3}')"
  if ! grep -Fq " ${name}" /etc/hosts 2>/dev/null; then
    printf '%s\n' "$entry" >> /etc/hosts 2>/dev/null || true
  fi
done

# Seed per-session proofs, passwords, hashes, mail and WinRM state. The flag is
# passed on stdin so it never appears in a process command line.
printf '%s' "$LAB_FLAG" | /usr/bin/python3 /opt/lab/seed.py
unset LAB_FLAG

# Device nodes for the busybox chroots.
for fs in /srv/nix01/fs /srv/nix02/fs; do
  for dev in "null 1 3" "zero 1 5" "urandom 1 9"; do
    set -- $dev
    if [ ! -e "$fs/dev/$1" ]; then
      mknod -m 666 "$fs/dev/$1" c "$2" "$3" 2>/dev/null || {
        : > "$fs/dev/$1"
        chmod 666 "$fs/dev/$1"
      }
    fi
  done
done

ssh-keygen -A >/dev/null 2>&1 || true

WWW_UID="$(id -u wwwdata)"
WWW_GID="$(id -g wwwdata)"
DEVOPS_UID="$(id -u devops)"
DEVOPS_GID="$(id -g devops)"
NIX01ROOT_UID="$(id -u nix01root)"
NIX01ROOT_GID="$(id -g nix01root)"
WIN01_UID="$(id -u win01root)"
WIN01_GID="$(id -g win01root)"
WIN02_UID="$(id -u win02root)"
WIN02_GID="$(id -g win02root)"

wait_port() {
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
  ' "$1" "$2" 2>/dev/null; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 75 ]; then
      echo "scjpt-range: port $1:$2 did not open" >&2
      return 1
    fi
    sleep 0.2
  done
}

# WEB01: PHP portal as wwwdata on loopback, relayed to 10.66.10.11:80.
: > /var/log/lab/web01.log
(
  while :; do
    setpriv --reuid="$WWW_UID" --regid="$WWW_GID" --init-groups \
      env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
             HOME=/home/wwwdata USER=wwwdata LOGNAME=wwwdata \
      /usr/bin/php -S 127.0.0.1:8081 -t /srv/web01/www /srv/web01/www/router.php \
      >>/var/log/lab/web01.log 2>&1 || true
    sleep 1
  done
) &
wait_port 127.0.0.1 8081 || { cat /var/log/lab/web01.log >&2; exit 1; }
(
  while :; do
    socat TCP-LISTEN:80,bind=10.66.10.11,fork,reuseaddr TCP:127.0.0.1:8081
    sleep 1
  done
) &
wait_port 10.66.10.11 80 || exit 1

# NIX01 / NIX02 SSH chroots.
/usr/sbin/sshd -f /etc/ssh/sshd_config_nix01 -E /var/log/lab/sshd-nix01.log
wait_port 10.66.10.12 22 || { cat /var/log/lab/sshd-nix01.log >&2; exit 1; }
/usr/sbin/sshd -f /etc/ssh/sshd_config_nix02 -E /var/log/lab/sshd-nix02.log
wait_port 10.66.10.13 22 || { cat /var/log/lab/sshd-nix02.log >&2; exit 1; }

# NIX01 deploy agent status page as devops.
(
  while :; do
    setpriv --reuid="$DEVOPS_UID" --regid="$DEVOPS_GID" --init-groups \
      /usr/bin/python3 -u /usr/local/bin/status_server.py \
      >>/var/log/lab/status.log 2>&1 || true
    sleep 1
  done
) &
wait_port 10.66.10.12 8000 || { cat /var/log/lab/status.log >&2; exit 1; }

# NIX02 mail gateway banner on port 25.
(
  while :; do
    /usr/bin/python3 -u /usr/local/bin/smtp_banner.py \
      >>/var/log/lab/smtp.log 2>&1 || true
    sleep 1
  done
) &
wait_port 10.66.10.13 25 || { cat /var/log/lab/smtp.log >&2; exit 1; }

# NIX01 deploy daemon: runs /opt/deploy/deploy.sh as nix01root when it changes.
/usr/bin/python3 -u /opt/lab/deploy_daemon.py "$NIX01ROOT_UID" "$NIX01ROOT_GID" \
  >>/var/log/lab/deploy.log 2>&1 &

# WIN01 / WIN02 WinRM emulators.
(
  while :; do
    setpriv --reuid="$WIN01_UID" --regid="$WIN01_GID" --init-groups \
      /usr/bin/python3 -u /srv/win01/winhost.py /srv/win01/state.json \
      >>/var/log/lab/win01.log 2>&1 || true
    sleep 1
  done
) &
wait_port 10.66.10.14 5985 || { cat /var/log/lab/win01.log >&2; exit 1; }
(
  while :; do
    setpriv --reuid="$WIN02_UID" --regid="$WIN02_GID" --init-groups \
      /usr/bin/python3 -u /srv/win02/winhost.py /srv/win02/state.json \
      >>/var/log/lab/win02.log 2>&1 || true
    sleep 1
  done
) &
wait_port 10.66.10.15 5985 || { cat /var/log/lab/win02.log >&2; exit 1; }

# Jump box console on the published port, running as analyst.
ANALYST_UID="$(id -u analyst)"
ANALYST_GID="$(id -g analyst)"
exec timeout "${LAB_TTL_SECONDS:-3600}" \
  setpriv --reuid="$ANALYST_UID" --regid="$ANALYST_GID" --init-groups \
  env HOME=/home/analyst USER=analyst LOGNAME=analyst \
      LAB_INTERNAL_IP="$LAB_INTERNAL_IP" LAB_PRETTY_HOST="$LAB_PRETTY_HOST" \
      node /app/server.js
