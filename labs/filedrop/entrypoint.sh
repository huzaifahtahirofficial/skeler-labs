#!/bin/sh
# Skeler Labs - seed the per-session proof before Apache starts.
#
# The orchestrator passes LAB_FLAG in the container environment. This script
# validates it, copies it into the application's own environment as OPS_PROOF,
# unsets LAB_FLAG, and starts Apache under a hard TTL. Mod_php inherits the
# process environment, so the proof is reachable with getenv('OPS_PROOF') from
# an uploaded shell but is never written to disk.
set -eu

if [ -z "${LAB_FLAG:-}" ]; then
    echo "lab-entrypoint: LAB_FLAG is required" >&2
    exit 1
fi

# Generated flags only contain letters, digits, braces, underscores and hyphens.
if ! printf '%s' "$LAB_FLAG" | grep -Eq '^SKLER\{[A-Za-z0-9_-]+\}$'; then
    echo "lab-entrypoint: LAB_FLAG has an invalid format" >&2
    exit 1
fi

OPS_PROOF="$LAB_FLAG"
export OPS_PROOF
unset LAB_FLAG

mkdir -p /var/www/html/uploads
chown -R www-data:www-data /var/www/html/uploads

exec timeout "${LAB_TTL_SECONDS:-3600}" apache2-foreground
