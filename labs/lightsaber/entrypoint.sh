#!/bin/sh
# Skeler Labs - lightsaber
#
# Seeds the per-session proofs, removes the flag from the environment, maps the
# per-session pretty hostname to loopback, then starts the printer, feed engine,
# search service, host SSH endpoints, nested build container and update loop,
# followed by the browser printer/feed console under a hard TTL.
set -eu

if [ -z "${LAB_FLAG:-}" ]; then
  echo "lightsaber: LAB_FLAG is required" >&2
  exit 1
fi
if ! printf '%s' "$LAB_FLAG" | grep -Eq '^SKLER\{[A-Za-z0-9_-]+\}$'; then
  echo "lightsaber: LAB_FLAG has an invalid format" >&2
  exit 1
fi

LAB_INTERNAL_IP="${LAB_INTERNAL_IP:-10.20.1.15}"
LAB_PRETTY_HOST="${LAB_PRETTY_HOST:-10-20-1-15.sslip.io}"
case "$LAB_INTERNAL_IP" in
  ""|*[!0-9.]*)
    echo "lightsaber: LAB_INTERNAL_IP has an invalid format" >&2
    exit 1
    ;;
esac
case "$LAB_PRETTY_HOST" in
  ""|*[!A-Za-z0-9.-]*)
    echo "lightsaber: LAB_PRETTY_HOST has an invalid format" >&2
    exit 1
    ;;
esac
if ! grep -Fq " ${LAB_PRETTY_HOST}" /etc/hosts 2>/dev/null; then
  printf '127.0.0.1 %s\n' "$LAB_PRETTY_HOST" >> /etc/hosts 2>/dev/null || true
fi
export LAB_INTERNAL_IP LAB_PRETTY_HOST

ANALYST_UID="$(id -u analyst)"
ANALYST_GID="$(id -g analyst)"
PRINTER_UID="$(id -u printer)"
PRINTER_GID="$(id -g printer)"
SOLR_UID="$(id -u solr)"
SOLR_GID="$(id -g solr)"
INNER_UID="$(id -u inner)"
INNER_GID="$(id -g inner)"

install -d -m 755 /var/log/lab
install -d -m 755 /run/sshd
chmod 700 /root

# Root proof: submitted to the platform.
printf '%s\n' "$LAB_FLAG" > /root/root.txt
chown root:root /root/root.txt
chmod 600 /root/root.txt

# Feed-account proof: derived milestone for the solr foothold.
USER_FLAG="$(node -e '
  const crypto = require("node:crypto");
  const hash = crypto
    .createHash("sha256")
    .update("lightsaber-user:" + process.argv[1])
    .digest("hex")
    .slice(0, 16);
  process.stdout.write("SKLER{u_" + hash + "}\n");
' "$LAB_FLAG")"
install -d -m 700 -o solr -g solr /home/solr
printf '%s' "$USER_FLAG" > /home/solr/user.txt
chown solr:solr /home/solr/user.txt
chmod 400 /home/solr/user.txt
unset LAB_FLAG USER_FLAG

# Host SSH: root logs in with a per-session key. The password is only used by
# the legacy management and nested-container logins.
install -d -m 700 /root/.ssh
if [ ! -f /root/.ssh/id_rsa ]; then
  ssh-keygen -q -t rsa -b 2048 -N '' -C 'root@laser' -f /root/.ssh/id_rsa
fi
cp /root/.ssh/id_rsa.pub /root/.ssh/authorized_keys
chmod 700 /root/.ssh
chmod 600 /root/.ssh/id_rsa /root/.ssh/authorized_keys
ssh-keygen -A >/dev/null 2>&1 || true
printf 'root:c413d115b3d87664499624e7826d8c5a\n' | chpasswd

# The maintenance script is writable by the feed account, not the analyst
# shell. The management SSH endpoint runs it on every authenticated request.
cp /root/clear.sh /tmp/clear.sh
chown root:solr /tmp/clear.sh
chmod 660 /tmp/clear.sh

# Nested build container files and runtime directories.
install -d -m 700 -o inner -g inner /srv/inner /srv/inner/run /srv/inner/tmp
install -d -m 755 -o inner -g inner /srv/inner/root /srv/inner/root/feeds
cp /root/clear.sh /srv/inner/tmp/clear.sh
chown inner:inner /srv/inner/tmp/clear.sh
chmod 755 /srv/inner/tmp/clear.sh
cp /opt/updates/files/jenkins-feed /srv/inner/root/feeds/jenkins-feed
cp /opt/updates/files/graphql-feed /srv/inner/root/feeds/graphql-feed
chown -R inner:inner /srv/inner/root /srv/inner/tmp /srv/inner/run

# Printer queue: seal the feed engine spec into the queued job.
install -d -m 700 -o printer -g printer /opt/printer /opt/printer/jobs /opt/printer/logs
node /opt/lab/seal-job.js /opt/lab/spec.pdf /opt/printer/jobs/queued
chown printer:printer /opt/printer/jobs/queued
chmod 600 /opt/printer/jobs/queued

# Resolve the internal feed hostname to loopback when the runtime allows it.
if ! grep -q 'printer.laserinternal.skeler' /etc/hosts 2>/dev/null; then
  printf '127.0.0.1 printer.laserinternal.skeler\n' >> /etc/hosts 2>/dev/null || true
fi

install -d -m 700 -o solr -g solr /run/solr
rm -f /run/solr/solr.sock /run/sshd-main.pid /srv/inner/run/inner-sshd.pid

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
      echo "lightsaber: port $1:$2 did not open" >&2
      return 1
    fi
    sleep 0.2
  done
}

wait_socket() {
  attempts=0
  while [ ! -S "$1" ]; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 75 ]; then
      echo "lightsaber: socket $1 did not open" >&2
      return 1
    fi
    sleep 0.2
  done
}

# Loopback search service on a unix socket, owned by solr.
(
  while :; do
    setpriv --reuid="$SOLR_UID" --regid="$SOLR_GID" --init-groups \
      /usr/bin/python3 -u /home/solr/feed_engine/src/solr_mock.py \
      >>/var/log/lab/solr.log 2>&1 || true
    sleep 1
  done
) &
wait_socket /run/solr/solr.sock || { cat /var/log/lab/solr.log >&2; exit 1; }

# gRPC feed engine as solr.
(
  while :; do
    setpriv --reuid="$SOLR_UID" --regid="$SOLR_GID" --init-groups \
      /usr/bin/python3 -u /home/solr/feed_engine/src/server.py \
      >>/var/log/lab/feed.log 2>&1 || true
    sleep 1
  done
) &
wait_port 127.0.0.1 9000 || { cat /var/log/lab/feed.log >&2; exit 1; }

# PJL printer emulator as printer.
(
  while :; do
    setpriv --reuid="$PRINTER_UID" --regid="$PRINTER_GID" --init-groups \
      /usr/bin/python3 -u /opt/printer/printer.py 9100 /opt/printer/jobs /opt/printer/logs/print.log \
      >>/var/log/lab/printer.log 2>&1 || true
    sleep 1
  done
) &
wait_port 127.0.0.1 9100 || { cat /var/log/lab/printer.log >&2; exit 1; }

# Host sshd: root key login on loopback.
/usr/sbin/sshd -f /etc/ssh/sshd_config_lightsaber -E /var/log/lab/sshd-main.log
wait_port 127.0.0.1 22 || { cat /var/log/lab/sshd-main.log >&2; exit 1; }

# Legacy management SSH endpoint: password login, always runs clear.sh.
(
  while :; do
    /usr/bin/python3 -u /opt/lab/mgmt_sshd.py \
      >>/var/log/lab/mgmt-sshd.log 2>&1 || true
    sleep 1
  done
) &
wait_port 127.0.0.3 22 || { cat /var/log/lab/mgmt-sshd.log >&2; exit 1; }

# Nested build container sshd (single start, no restart loop).
(
  setpriv --reuid="$INNER_UID" --regid="$INNER_GID" --init-groups \
    /usr/bin/python3 -u /srv/inner/inner_sshd.py \
    >>/var/log/lab/inner-sshd.log 2>&1
) &
wait_port 127.0.0.2 2222 || { cat /var/log/lab/inner-sshd.log >&2; exit 1; }

# Legacy feed sync loop.
/bin/sh /opt/updates/run.sh >>/var/log/lab/updates.log 2>&1 &

# The console runs as analyst, which cannot read the printer queue, NVRAM or
# proofs; every panel talks to the live loopback services on 9100 and 9000.
exec timeout "${LAB_TTL_SECONDS:-3600}" \
  setpriv --reuid="$ANALYST_UID" --regid="$ANALYST_GID" --init-groups \
  env HOME=/home/analyst USER=analyst LOGNAME=analyst \
      LAB_INTERNAL_IP="$LAB_INTERNAL_IP" LAB_PRETTY_HOST="$LAB_PRETTY_HOST" \
      PRINTER_HOST=127.0.0.1 PRINTER_PORT=9100 \
      FEED_HOST=127.0.0.1 FEED_PORT=9000 \
      node /app/server.js
