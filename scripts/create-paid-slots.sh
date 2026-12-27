#!/usr/bin/env bash
# Create the pre-created paid Fly slot apps (one app per concurrent paid
# session) in the SkelerSecurity organisation, each with a shared IPv4 and an
# IPv6 address only. Never allocates a dedicated IPv4 to a slot app: shared
# IPv4 and IPv6 are free, dedicated IPv4 costs USD 2/month per app and belongs
# only on skeler-vpn-hub.
#
# Usage:
#   scripts/create-paid-slots.sh --org <SkelerSecurity org slug> [options]
#
# Options:
#   --org SLUG     Fly organisation slug that will own every paid slot app
#                  (or set PAID_SLOT_ORG).
#   --count N      Number of slot apps to ensure, default 50 (or set
#                  PAID_SLOT_COUNT).
#   --start N      First slot number, default 1 (or set PAID_SLOT_START).
#   --prefix NAME  App name prefix, default skeler-paid-slot (or set
#                  PAID_SLOT_PREFIX).
#   --dry-run      Print the Fly commands without changing anything.
#
# The script is idempotent: existing apps and addresses are reused. Every app
# is checked for a dedicated IPv4 and the run fails if one is found, so a
# stray billable address is never silently accepted.
#
# Requires the Fly CLI (`fly`) authenticated with a token that can manage apps
# in the target organisation, and Node.js for JSON parsing.

set -euo pipefail

FLY_BIN="${FLY_BIN:-fly}"
ORG="${PAID_SLOT_ORG:-}"
COUNT="${PAID_SLOT_COUNT:-50}"
START="${PAID_SLOT_START:-1}"
PREFIX="${PAID_SLOT_PREFIX:-skeler-paid-slot}"
DRY_RUN=0

usage() {
  sed -n '2,27p' "$0" | sed 's/^# \{0,1\}//'
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --org) ORG="${2:-}"; shift 2 ;;
    --count) COUNT="${2:-}"; shift 2 ;;
    --start) START="${2:-}"; shift 2 ;;
    --prefix) PREFIX="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "error: unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -z "$ORG" ]]; then
  echo "error: --org <SkelerSecurity org slug> (or PAID_SLOT_ORG) is required" >&2
  exit 2
fi
if ! [[ "$COUNT" =~ ^[0-9]+$ ]] || (( COUNT < 1 )); then
  echo "error: --count must be a positive integer" >&2
  exit 2
fi
if ! [[ "$START" =~ ^[0-9]+$ ]] || (( START < 1 )); then
  echo "error: --start must be a positive integer" >&2
  exit 2
fi

if ! command -v node >/dev/null 2>&1; then
  echo "error: node is required for JSON parsing" >&2
  exit 1
fi
if (( ! DRY_RUN )) && ! command -v "$FLY_BIN" >/dev/null 2>&1; then
  echo "error: Fly CLI '$FLY_BIN' not found (install flyctl or set FLY_BIN)" >&2
  exit 1
fi

list_app_names() {
  "$FLY_BIN" apps list --json | node -e '
    const fs = require("fs");
    const data = JSON.parse(fs.readFileSync(0, "utf8"));
    const list = Array.isArray(data) ? data : (data.apps || data.Apps || []);
    for (const a of list) {
      const name = a.Name || a.name || a.ID || a.id;
      if (name) console.log(name);
    }
  '
}

list_ips() {
  "$FLY_BIN" ips list --json -a "$1" | node -e '
    const fs = require("fs");
    const data = JSON.parse(fs.readFileSync(0, "utf8"));
    const list = Array.isArray(data) ? data : (data.ips || data.IPs || []);
    for (const x of list) {
      const rawType = String(x.type || x.Type || "").toLowerCase();
      const shared = Boolean(x.shared ?? x.Shared) || rawType.startsWith("shared_");
      const type = rawType.replace(/^shared_/, "");
      const ip = x.ip || x.IP || x.address || x.Address || "";
      console.log(type + "\t" + (shared ? "shared" : "dedicated") + "\t" + ip);
    }
  '
}

existing_apps=""
if (( ! DRY_RUN )); then
  existing_apps="$(list_app_names)"
fi

apps=()
for (( i = START; i < START + COUNT; i++ )); do
  app="${PREFIX}-${i}"
  apps+=("$app")

  if (( DRY_RUN )); then
    echo "[dry-run] $FLY_BIN apps create $app --org $ORG"
    echo "[dry-run] $FLY_BIN ips allocate-v4 --shared -a $app   # only if no shared v4"
    echo "[dry-run] $FLY_BIN ips allocate-v6 -a $app             # only if no v6"
    continue
  fi

  if ! grep -Fxq "$app" <<<"$existing_apps"; then
    echo "creating app $app in org $ORG"
    "$FLY_BIN" apps create "$app" --org "$ORG"
  fi

  ips="$(list_ips "$app")"
  dedicated_v4="$(awk -F '\t' '$1 == "v4" && $2 == "dedicated" { print $3 }' <<<"$ips")"
  if [[ -n "$dedicated_v4" ]]; then
    echo "error: $app has a dedicated IPv4 (billable at USD 2/month): $dedicated_v4" >&2
    echo "       release it with: $FLY_BIN ips release <ip> -a $app" >&2
    echo "       paid slot apps must use --shared IPv4 only; skeler-vpn-hub is the only dedicated IPv4." >&2
    exit 1
  fi

  shared_v4="$(awk -F '\t' '$1 == "v4" && $2 == "shared" { c++ } END { print c + 0 }' <<<"$ips")"
  v6="$(awk -F '\t' '$1 == "v6" { c++ } END { print c + 0 }' <<<"$ips")"

  if (( shared_v4 == 0 )); then
    echo "allocating shared IPv4 for $app"
    "$FLY_BIN" ips allocate-v4 --shared -a "$app"
  fi
  if (( v6 == 0 )); then
    echo "allocating IPv6 for $app"
    "$FLY_BIN" ips allocate-v6 -a "$app"
  fi

  ips="$(list_ips "$app")"
  dedicated_v4="$(awk -F '\t' '$1 == "v4" && $2 == "dedicated" { print $3 }' <<<"$ips")"
  if [[ -n "$dedicated_v4" ]]; then
    echo "error: $app now has a dedicated IPv4: $dedicated_v4" >&2
    exit 1
  fi
  shared_v4="$(awk -F '\t' '$1 == "v4" && $2 == "shared" { c++ } END { print c + 0 }' <<<"$ips")"
  v6="$(awk -F '\t' '$1 == "v6" { c++ } END { print c + 0 }' <<<"$ips")"
  if (( shared_v4 < 1 || v6 < 1 )); then
    echo "error: $app is missing addresses (shared v4=$shared_v4, v6=$v6)" >&2
    exit 1
  fi
done

IFS=,
slot_list="${apps[*]}"
unset IFS

echo
if (( DRY_RUN )); then
  echo "dry run: would ensure ${COUNT} paid slot apps in org ${ORG}"
else
  echo "paid slot apps ready: ${COUNT} in org ${ORG}"
  echo "IPv4: ${COUNT} shared (free), 0 dedicated"
  echo "IPv6: ${COUNT} (free)"
  echo "Fly app IPv4 billing check: no dedicated IPv4 was allocated to any slot app."
fi
echo
echo "Set on the Render API service:"
echo "FLY_PAID_LAB_SLOTS=${slot_list}"
