#!/bin/sh
# Skeler Labs - seed the per-session proof for the command-injection lab.
#
# Unlike the other labs, this challenge is solved by reading a file through the
# vulnerable shell command, so the proof has to live on disk. The orchestrator
# passes LAB_FLAG in the environment; this script validates it, writes it to
# /flag.txt, removes it from the environment, and starts the app under a hard
# TTL. The file is owned by the unprivileged lab user so the injected `cat` can
# read it.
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

FLAG_PATH=/flag.txt
printf '%s' "$LAB_FLAG" > "$FLAG_PATH"
chmod 600 "$FLAG_PATH"
unset LAB_FLAG

exec timeout "${LAB_TTL_SECONDS:-3600}" node server.js
