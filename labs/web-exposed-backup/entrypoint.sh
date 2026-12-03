#!/bin/sh
# Skeler Labs - inject the per-session proof before nginx starts.
#
# The image ships a placeholder, never a live flag. The orchestrator passes
# LAB_FLAG in the Machine environment; this script rewrites the dump once and
# then hands the process to nginx under a hard TTL. When timeout fires, nginx
# exits, and Fly's auto_destroy deletes the Machine.
set -eu

FLAG_FILE=/usr/share/nginx/html/backup/db.sql

if [ -z "${LAB_FLAG:-}" ]; then
    echo "lab-entrypoint: LAB_FLAG is required" >&2
    exit 1
fi

# Keep the rewrite safe for sed and reject anything that is not the expected
# challenge shape. Generated flags only contain hex, braces and underscores.
if ! printf '%s' "$LAB_FLAG" | grep -Eq '^SKLER\{[A-Za-z0-9_-]+\}$'; then
    echo "lab-entrypoint: LAB_FLAG has an invalid format" >&2
    exit 1
fi

sed -i "s|__LAB_FLAG__|$LAB_FLAG|g" "$FLAG_FILE"
chmod 644 "$FLAG_FILE"

exec timeout "${LAB_TTL_SECONDS:-2100}" nginx -g 'daemon off;'
