#!/bin/sh
# Legacy LaserCorp build-host feed sync. Pushes the current feed snapshots into
# the nested build container and runs the page-cache cleanup script.
PASS='c413d115b3d87664499624e7826d8c5a'
SSH_OPTS="-P 2222 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=4 -o PreferredAuthentications=password -o PubkeyAuthentication=no"

while :; do
  cp /opt/updates/files/jenkins-feed /srv/inner/root/feeds/ 2>/dev/null || true
  cp /opt/updates/files/graphql-feed /srv/inner/root/feeds/ 2>/dev/null || true
  cp /root/clear.sh /srv/inner/tmp/clear.sh 2>/dev/null || true
  chown inner:inner /srv/inner/root/feeds/jenkins-feed /srv/inner/root/feeds/graphql-feed /srv/inner/tmp/clear.sh 2>/dev/null || true
  chmod 644 /srv/inner/root/feeds/jenkins-feed /srv/inner/root/feeds/graphql-feed 2>/dev/null || true
  chmod 755 /srv/inner/tmp/clear.sh 2>/dev/null || true

  sshpass -p "$PASS" scp $SSH_OPTS /opt/updates/files/jenkins-feed root@127.0.0.2:/root/feeds/ >/dev/null 2>&1 || true
  sshpass -p "$PASS" scp $SSH_OPTS /opt/updates/files/graphql-feed root@127.0.0.2:/root/feeds/ >/dev/null 2>&1 || true
  sshpass -p "$PASS" ssh $SSH_OPTS root@127.0.0.2 /tmp/clear.sh >/dev/null 2>&1 || true

  sleep 5
done
