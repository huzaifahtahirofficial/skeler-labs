#!/bin/sh
# Asterion Corp - nightly maintenance backup for developer uploads.
# Run as root via sudo; archives everything in the uploads directory.
set -eu

UPLOADS="/home/dev_user/uploads"
DEST="/var/backups/home_dev_user_uploads.tar.gz"

if [ ! -d "$UPLOADS" ]; then
  exit 0
fi

cd "$UPLOADS"
tar -czf "$DEST" * || true
chmod 600 "$DEST" 2>/dev/null || true
