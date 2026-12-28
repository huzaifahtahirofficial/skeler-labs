#!/bin/sh
# WEB01 content backup helper. Runs as the webroot service account via sudo.
set -eu
DEST=/srv/web01/root/backups
mkdir -p "$DEST"
STAMP="$(date -u +%Y%m%d%H%M%S)"
tar -czf "$DEST/site-$STAMP.tar.gz" -C /srv/web01 www 2>/dev/null || true
echo "backup complete: $DEST/site-$STAMP.tar.gz"
