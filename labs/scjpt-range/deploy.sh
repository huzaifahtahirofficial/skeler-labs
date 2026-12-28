#!/bin/sh
# Asterion Corp release sync. Executed as the nix01root service account by the
# deploy agent whenever this file changes.
set -eu
mkdir -p /srv/nix01/root/releases
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
echo "release sync complete $STAMP" >> /srv/nix01/fs/tmp/deploy.log
cp /srv/nix01/root/release-note.txt /srv/nix01/root/releases/latest.txt 2>/dev/null || true
