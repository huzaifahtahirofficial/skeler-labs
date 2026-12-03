#!/bin/sh
# Skeler Labs - seed the per-session proof before the app starts.
#
# The orchestrator passes LAB_FLAG in the container environment. This script
# validates it, hands it to the app through a private file, unlinks it from the
# environment, and starts the app under a hard TTL. The app reads the file,
# seeds its database, and deletes it, so the proof exists only in memory.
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

FLAG_FILE="$(mktemp /tmp/lab-flag.XXXXXX)"
chmod 600 "$FLAG_FILE"
printf '%s' "$LAB_FLAG" > "$FLAG_FILE"
unset LAB_FLAG
export LAB_FLAG_FILE="$FLAG_FILE"

exec timeout "${LAB_TTL_SECONDS:-3600}" node server.js
