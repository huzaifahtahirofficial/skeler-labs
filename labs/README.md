# Skeler Labs - lab images (SkelerSecurity Fly paid pool)

This directory holds the disposable lab images. Each lab is a self-contained
directory with its own `Dockerfile`; the Deploy Labs workflow discovers every
`labs/<slug>/Dockerfile` and builds all of them. Current labs:

| Lab | Stack | Vulnerability |
| --- | --- | --- |
| `web-exposed-backup` | nginx | exposed backup directory |
| `authbypass` | Node/Express + SQLite | SQL injection login bypass |
| `cookiehijack` | Node/Express + SQLite | unsigned `role` cookie escalation |
| `openline` | Node telnet session page + xinetd + inetutils telnetd | passwordless-culture cleartext telnet line, weak `operator` login |
| `anondrop` | Node FTP file browser + vsftpd | anonymous FTP file tree |
| `memoryleak` | Node Redis console + redis-server | unauthenticated Redis command interface |
| `lightsaber` | Node printer/feed console + PJL printer + gRPC feed engine + Solr mock | PJL job crypto, gRPC SSRF/gopher to Solr Velocity RCE, nested container escape |
| `scjpt-range` | Node WebSocket jump-box console + five emulated hosts | five-host Asterion Corp internal segment (WEB01, NIX01, NIX02, WIN01, WIN02) |

All VPN/Network hosted sessions run on the SkelerSecurity paid Fly pool
(`fly_paid`) for paying accounts, admins and admin-overridden event windows.
Free accounts play browser Web labs (category `Web`, OS `web`) on the personal
Fly pool (`fly`) over public HTTPS `sslip.io` links with a 30-minute TTL and no
VPN; free accounts get an upgrade prompt for Network labs (legacy Northflank is
drain-only). Paid labs now play over the shared WireGuard hub,
including the web labs; see [Universal WireGuard play](#universal-wireguard-play)
and [Browser target labs](#browser-target-labs-openline-anondrop-memoryleak-lightsaber-scjpt-range).

## Why a web lab first, not SSH

The original $0 architecture had hard blockers for a raw SSH/Telnet/FTP lab:

1. **Raw TCP needs a dedicated IPv4.** Fly's shared IPv4 only routes HTTP on
   ports 80/443 (or TLS with SNI on another port). A raw `ssh host -p 30022`
   connection needs a dedicated IPv4, which costs $2/month per app.
2. **`ports[].port: 10000` is not random.** The port is part of the app's
   shared public endpoint; every machine in the same app on port 10000 is
   load-balanced behind that one port. It does not give each user their own
   port.
3. **The Free plan allows only 3 Machines.** The personal free pool is limited
   to `skeler-lab-slot-1..3` and runs only free browser Web labs; VPN/Network
   labs run on the SkelerSecurity paid pool.

Hosted labs now solve raw TCP with the shared WireGuard hub: only the hub needs
a dedicated IPv4 for UDP 51820, and players reach each lab at its private
`10.20.<slot>.10` address over the tunnel. Slot apps keep free shared IPv4 +
IPv6.

## What is in this image

```
labs/web-exposed-backup/
  Dockerfile          nginx:alpine, TTL timeout, healthcheck
  entrypoint.sh       injects the per-session flag, then runs nginx
  nginx.conf          autoindex on, dotfiles intentionally not denied
  fly.toml            sin region, 256 MB, smoke-test config
  site/
    index.html        staging portal, links to /backup/
    .env              fake staging credentials (intentionally exposed)
    backup/
      db.sql          fake pg_dump with the __LAB_FLAG__ placeholder
      deploy-notes.txt
```

The image ships `__LAB_FLAG__`, not a live flag. At Machine start,
`entrypoint.sh` rewrites `/usr/share/nginx/html/backup/db.sql` from the
`LAB_FLAG` environment variable, then starts nginx under `timeout`. The API
generates a fresh flag for every session, passes it to the Machine, and stores
only its SHA-256 in `lab_sessions.flag_sha256`. The raw flag is never returned by
the API or written to Postgres.

For a local demo, supply a flag that matches `SKLER{...}` yourself.

### Node labs (authbypass, cookiehijack)

These are tiny Express apps on port 8080. `entrypoint.sh` validates `LAB_FLAG`,
writes it to a private `/tmp/lab-flag` file, unsets the variable, and starts
`node server.js` under `timeout "${LAB_TTL_SECONDS:-3600}"`. The app reads the
file, seeds its in-memory SQLite database with the proof, deletes the file, and
drops `LAB_FLAG` from `process.env`. Without Docker, run the entrypoint
directly:

```sh
cd labs/authbypass
npm ci --omit=dev
LAB_FLAG='SKLER{local_demo_only}' LAB_TTL_SECONDS=600 PORT=8080 sh entrypoint.sh
```

Open `http://localhost:8080/`. AuthBypass is solved by submitting
`admin'--` as the username; CookieHijack by changing the `role=user` cookie to
`role=admin` and visiting `/admin`.

### Browser target labs (openline, anondrop, memoryleak, lightsaber, scjpt-range)

These labs publish a purpose-built browser surface on `0.0.0.0:8080` instead
of an interactive terminal. Each one is a zero-dependency Node server that runs
as the lab's unprivileged backing account and talks to the vulnerable service
on loopback, so the service and its host-owned proof stay outside the web
process. There is no token gate and no `?token=` in the URL.

Each session gets a lab address derived from its Fly slot: `internalIp` is
`10.20.<slot>.10`, and `prettyHost` is the dashed sslip form of that address
(e.g. `10-20-1-10.sslip.io`). The API returns both on the session payload (only
the lab IP is the attack target). Players do not download a per-session config:
`GET /api/vpn/profiles` returns the account's persistent UDP and TCP OpenVPN
profiles, which the student imports once into OpenVPN Connect and keeps
connected, then opens `http://10.20.<slot>.10:8080/` or attacks the target
directly with local tooling (telnet, ftp, redis-cli, PRET, grpcurl, evil-winrm).
The browser surface is a convenience; every lab remains solvable from the
player's terminal over the WireGuard-exposed ports.

- `openline` — the 8080 page is a telnet session rendered in the browser
  (canvas VT100 emulator fed by a server-side telnet client). Sign in as
  `operator` / `operator`; the proof is `/var/backups/.meridian/network_config.bak`,
  owned by `operator` (mode 400), which the backing `analyst` server cannot read.
  Debian's `inetutils-telnetd` has no standalone mode, so `xinetd` owns loopback
  `2323` and hands each connection to telnetd the way inetd would.
- `anondrop` — the 8080 page is an FTP file browser backed by a server-side
  PASV FTP client to `vsftpd` on `2121` (anonymous login). The proof is
  `/srv/ftp/pub/flag.txt`, owned by the `ftp` account, so the backing `operator`
  process only sees it through the service.
- `memoryleak` — the 8080 page is a Redis console (keyspace table, quick
  chips, history and Tab completion) that sends RESP2 commands to the
  unauthenticated `redis-server` on `6379`. The proof is the `flag` key.
- `lightsaber` — the 8080 page is a LaserCorp device console exposing PJL
  status, the queued job list with downloads, NVRAM hex dumps, a raw PJL
  command box and the gRPC `Print.Feed` push form. It runs as `analyst` and
  talks only to the PJL emulator on `9100` and the feed engine on `9000`.
  The attack chain is unchanged: `PRET` or the raw PJL box against the LaserJet
  4ML PJL emulator on 9100 (`printer` account) → `get` the AES-CBC sealed job
  and `nvram dump` the key → decrypt `spec.pdf` → gRPC `Print.Feed` on 9000
  (`solr` account) → gopher/HTTP into a Solr-compatible unix socket (port 8983
  only reachable through the feed engine) → Velocity template RCE as `solr` →
  read `/home/solr/user.txt` (derived milestone `SKLER{u_<16 hex>}`, not
  submittable) → watch the root update loop's `sshpass -p` argument for the
  sync password → log into the nested container on `127.0.0.2:2222` → overwrite
  host `/tmp/clear.sh` (group-writable by `solr`) → `service ssh stop` inside
  the nested container and `socat` its SSH port to the host gateway
  `127.0.0.3:22` → the management sshd runs `/tmp/clear.sh` as root, so a
  key-exfil script hands over `/root/.ssh/id_rsa` → `ssh root@127.0.0.1` →
  `/root/root.txt` (the submittable per-session flag). The real OpenSSH host
  daemon is on `127.0.0.1:22`; the management endpoint on `127.0.0.3:22` and
  the nested container on `127.0.0.2:2222` are paramiko emulations. Relative to
  the old in-lab ttyd shell, the player runs the later chain from their own
  terminal over WireGuard ports 22, 2222, 9000 and 9100; the firewall allows
  egress back to the player's WireGuard peer address, so Solr RCE exfil from a
  player-side listener works as before.
- `scjpt-range` — only port 8080 is exposed over WireGuard, so the 8080 page
  is a full jump-box console: a Node WebSocket server bridges the browser to a
  Python PTY running `/usr/local/bin/lab-shell` as `analyst`. `lab-shell`
  prints the engagement banner, then enters
  `unshare --user --map-root-user --mount --pid --fork --mount-proc bash -l`
  (falling back to user-only unshare, then plain bash if the provider blocks
  namespaces) so the analyst sees a root shell with the full toolset (`nmap`,
  `dirb`, `curl`, `ssh`, `sshpass`, `python3`, `evil-winrm`) while the five
  emulated Asterion hosts (`10.66.10.11`–`15`) and their proofs stay outside
  the namespace as overflow uids. The page also lists the host directory and
  quick commands; the remaining labs' browser surfaces run as the same
  backing accounts (`analyst` 10002 or `operator` 10001), never as root.

Runtime behaviour:

- `entrypoint.sh` validates `LAB_FLAG`, validates and maps `LAB_PRETTY_HOST` to
  `127.0.0.1`, seeds the proof, and unsets `LAB_FLAG` before the Node surface
  starts, so its environment never holds it. `openline` seeds the operator
  backup; `anondrop` seeds `/srv/ftp/pub` as `ftp`; `memoryleak` seeds the Redis
  key with `redis-cli -x` so the value never appears in argv.
- The readiness probe uses `/healthz` and the production hub publishes the
  Node surface on `8081` internally, with WireGuard exposing `8080` plus each
  lab's vulnerable service ports.
- Each session is a dedicated container from the provider; there is no shared
  slot or cross-user network path.

All five are `access_tier = 'premium'` on purpose: hosted labs only run for
paying accounts and admins on the SkelerSecurity pool, behind per-session flags
and hub-enforced isolation. Do not expose them to free accounts without keeping
the same egress and isolation controls.

### Universal WireGuard play

Every hosted lab joins the shared hub (`skeler-vpn-hub`) as a WireGuard client
on `10.20.<slot>.10`; players reach it through persistent per-account OpenVPN
profiles (UDP 1194 on `10.21.0.0/16`, TCP 443 on `10.22.0.0/16`) that the hub
forwards only to that account's active session. The four labs above use their
specialized bootstraps (`init.sh`, `init_labs.sh`); every other lab uses the
generic `api/internal/openlinevpn/init_web.sh`, which:

- supports both Alpine (`apk`) and Debian (`apt-get`) images;
- installs `wireguard-tools`, `nftables`, `iproute2`, `iputils`, `socat`;
- brings up `wg0`, waits for the hub handshake, then starts
  `/app/entrypoint.sh` or `/usr/local/bin/lab-entrypoint.sh` with a sanitized
  environment (WireGuard keys never reach the app);
- drops the app to the `lab` user when the image defines it, while keeping root
  for `wg0`/nftables;
- allows only TCP 8080 over `wg0`, routes `10.21.0.0/16` and `10.22.0.0/16`
  over `wg0`, and blocks egress except to the session's assigned peers and the
  hub UDP port.

Because the bootstrap needs root, lab Dockerfiles must **not** end with
`USER lab` (the Node Alpine labs let `init_web.sh` drop to `lab` instead).
Rebuild lab images through `.github/workflows/deploy-labs.yml` after changing a
bootstrap or Dockerfile.

The player's OpenVPN profile pushes only `route 10.20.0.0/16`, so only lab
traffic uses the tunnel while normal internet stays direct. The hub forward
chain still only forwards each account's OpenVPN addresses to its paired lab
IP, so students cannot reach other students, the hub itself, or the internet.

Local run:

```sh
cd labs/openline
LAB_FLAG='SKLER{local_demo_only}' \
LAB_TTL_SECONDS=600 sh entrypoint.sh

cd ../anondrop
LAB_FLAG='SKLER{local_demo_only}' \
LAB_TTL_SECONDS=600 sh entrypoint.sh

cd ../memoryleak
LAB_FLAG='SKLER{local_demo_only}' \
LAB_TTL_SECONDS=600 sh entrypoint.sh

cd ../lightsaber
LAB_FLAG='SKLER{local_demo_only}' \
LAB_TTL_SECONDS=600 sh entrypoint.sh

cd ../scjpt-range
LAB_FLAG='SKLER{local_demo_only}' \
LAB_TTL_SECONDS=600 sh entrypoint.sh
```

Open `http://localhost:8080/`; each lab serves its browser surface immediately
with no token: `openline` is the telnet session page (`operator` / `operator`),
`anondrop` the anonymous FTP file browser (`ftp localhost 2121` from a terminal
too), `memoryleak` the Redis console (`GET flag`), `lightsaber` the LaserCorp
printer and feed console, and `scjpt-range` the Asterion jump box shell
(`nmap -sT -Pn -n 10.66.10.11-15`).



## Run it locally

Docker is not installed on this machine, so these are the commands to run where
Docker is available:

```sh
cd labs/web-exposed-backup
docker build -t skeler-lab-web-exposed-backup:dev .
docker run --rm -p 8080:8080 \
  -e LAB_FLAG='SKLER{local_demo_only}' \
  -e LAB_TTL_SECONDS=600 \
  skeler-lab-web-exposed-backup:dev
```

Open:

- `http://localhost:8080/` - staging portal
- `http://localhost:8080/backup/` - directory listing (the bug)
- `http://localhost:8080/backup/db.sql` - dump with the flag
- `http://localhost:8080/.env` - fake credentials

The container exits by itself after `LAB_TTL_SECONDS` (default 2100 seconds;
the API sets this per Machine).

## Build and push the image

Production image builds run in GitHub Actions. See
[`DEPLOYMENT.md`](../DEPLOYMENT.md) and `.github/workflows/deploy-labs.yml`.
The workflow discovers every `labs/<slug>/Dockerfile`, builds each lab, and
pushes the GHCR package
`ghcr.io/huzaifahtahirofficial/skeler-labs/<slug>:<slug>` plus `:latest`. It
needs no Fly token and leaves no Machine running. Every GHCR package must be
public so the SkelerSecurity org can pull it for paid sessions.

A lab's catalog row points `runtime_image` at its GHCR tag, for example
`ghcr.io/huzaifahtahirofficial/skeler-labs/authbypass:authbypass`.

The manual commands below are only a local fallback. You do not need local
Docker either way:

```sh
cd labs/web-exposed-backup
GITHUB_TOKEN=<your ghcr token>
image="ghcr.io/huzaifahtahirofficial/skeler-labs/web-exposed-backup"
echo "$GITHUB_TOKEN" | docker login ghcr.io -u <your-username> --password-stdin
docker build -t "${image}:web-exposed-backup" -t "${image}:latest" .
docker push "${image}:web-exposed-backup"
docker push "${image}:latest"
```

## Production orchestration: paid slot apps

Do not create one app per session and do not connect the personal Fly org.

Pre-create paid slot apps in the **SkelerSecurity org**, one per concurrent
session, and list them in `FLY_PAID_LAB_SLOTS`:

```sh
scripts/create-paid-slots.sh --org <SkelerSecurity org slug> --count 50
```

The script creates the apps and allocates a shared IPv4 and IPv6 to each. A
50-user demo needs about 50 slot apps; after the demo, refactor to one paid app
running many Machines.

Each active session gets one Machine in a `skeler-paid-slot-N` app in the
SkelerSecurity org. The slot lease is tracked in Postgres
(`lab_sessions.slot_app`, `machine_id`, `id`, `expires_at`). When the machine
exits and `auto_destroy` deletes it, the reaper closes the row and the slot is
free again. No app/DNS/certificate churn per session. Players reach the lab
over the shared WireGuard hub at `10.20.<slot>.10`.

## Correct Machine create payload

This replaces the blueprint's `port: 10000` payload. Every session Machine joins
the shared WireGuard hub and is reached only over the tunnel at `10.20.<slot>.10`:

```json
{
  "name": "lab-<12 hex chars of session_id>",
  "region": "fra",
  "config": {
    "image": "ghcr.io/huzaifahtahirofficial/skeler-labs/web-exposed-backup:web-exposed-backup",
    "guest": { "cpu_kind": "shared", "cpus": 1, "memory_mb": 512 },
    "auto_destroy": true,
    "restart": { "policy": "no" },
    "env": {
      "LAB_FLAG": "SKLER{webexposedba_<per-session-random>}",
      "LAB_TTL_SECONDS": "5400",
      "LAB_SESSION": "<session_id>",
      "LAB_USER": "<user_uuid>",
      "LAB_SLUG": "web-exposed-backup",
      "LAB_WG_IP": "10.20.<slot>.10",
      "LAB_WG_PEER": "10.20.0.<slot+1>",
      "LAB_WG_PRIVATE_KEY": "<per-session key>",
      "VPN_HUB_PUBLIC_KEY": "<hub public key>",
      "VPN_HUB_ENDPOINT": "<hub private 6PN endpoint>",
      "LAB_INTERNAL_IP": "10.20.<slot>.10",
      "LAB_PRETTY_HOST": "10-20-<slot>-10.sslip.io"
    },
    "services": [
      {
        "protocol": "tcp",
        "internal_port": 8080,
        "autostart": true,
        "autostop": "off",
        "ports": [
          { "port": 80, "handlers": ["http"], "force_https": true },
          { "port": 443, "handlers": ["tls", "http"] }
        ]
      }
    ]
  }
}
```

Then poll `GET /v1/apps/skeler-paid-slot-N/machines/<id>` until `state` is
`started` (the Go client does this every two seconds with a 90-second ceiling),
wait for the hub to report the lab WireGuard handshake, and return the session
with `internalIp` (`10.20.<slot>.10`). Do **not** return `private_ip` as a
player target; that is the 6PN address. The hub itself is the only app with a
dedicated IPv4; players connect to it with their persistent OpenVPN profiles
over UDP 1194 or TCP 443 (HTTPS control stays on 8443).

The env-based flag injection keeps the image clean. `config.files` with a
base64 `raw_value` is an alternative, but it duplicates the whole dump per
session and makes it easier to accidentally log the proof. Environment values
are only visible inside the Machine.

## Paid-pool guardrails (important)

The SkelerSecurity org is Pay As You Go and bills every Machine hour. Add all
of these:

1. **One live session per account, slot queue for concurrency.** Each
   `skeler-paid-slot-N` app runs one Machine; extra paid sessions queue.
2. **Per-account monthly quota.** `MONTHLY_LAB_QUOTA_SECONDS` (default 40h) is
   enforced from actual paid machine uptime; at the cap the API returns
   `403 quota_exceeded` until the calendar month resets.
3. **Org monthly budget guard.** `FLY_PAID_MONTHLY_POOL_HOURS` (default 200h)
   pauses new launches and queue promotion with `503 paid_pool_budget_reached`.
4. **Reaper every 5 minutes.** List machines in each slot app; delete any
   machine older than its TTL and revoke stale hub sessions.
5. **Spend alert** in the Fly dashboard on the SkelerSecurity org as a
   notification-only backstop.
6. **Per-session flags.** Generate the flag server-side, inject it, store the
   hash, and verify on submit.

## Use the existing email verification, not phone OTP

SMS OTP is not free and adds a vendor plus per-message cost, especially for
Pakistan. This repo already has email verification (`011_email_verification`,
the mailer, and `verify-email.html`). Gate lab creation on the existing
verified-email flag instead of building `PhoneVerified`. Add phone verification
later only if a paid tier needs it.

## Safety rules for future lab images

The static web lab is safe by construction: no shell, no upload, no RCE, no
outbound requests. Do not relax that for SSH/Telnet/FTP or RCE labs without:

- blocking outbound traffic and the 6PN private network inside the machine
  (the hub bootstrap already allows only the paired player peer and hub UDP);
- blocking SMTP ports so the lab cannot send spam;
- running the vulnerable service as an unprivileged user where possible;
- per-session credentials, no shared persistent volumes;
- `auto_destroy`, `restart: "no"`, a TTL, and the reaper;
- keeping VPN/Network labs paid-only on the SkelerSecurity org so abuse cannot
  touch a personal Fly account; only browser Web labs run on the personal org
  over public HTTPS, capped by `FLY_LAB_MONTHLY_POOL_HOURS`.

## Orchestration status

The API now implements:

1. verified-email gate and a per-account rate limit;
2. atomic slot leasing and a Postgres-backed queue (`lab_sessions`) per pool
   (`fly` and `fly_paid`), with one live session per account;
3. a fresh flag per session, with only the SHA-256 stored;
4. stale-machine cleanup before launch, Machine create, poll to `started`,
   WireGuard hub registration and session return;
5. a 15-second queue promoter and a 5-minute reaper;
6. `GET`/`DELETE /api/lab-sessions/{id}` for polling and early teardown;
7. session-flag verification in `POST /api/labs/{slug}/submit`;
8. start, queue, cancel, and open controls on the lab page (`web/assets/js/lab.js`);
9. provider routing: paying accounts, admins and admin-overridden event windows
   run on `fly_paid`; free accounts run browser Web labs on the personal `fly`
   pool over public HTTPS and get `403 upgrade_required` for Network labs.
   Northflank is drain-only for pre-cutover rows.

The GitHub Actions workflow (`.github/workflows/deploy-labs.yml`) only builds
and publishes the GHCR lab images; it does not create Fly apps or Machines.
Remaining deployment work is listed in [`DEPLOYMENT.md`](../DEPLOYMENT.md):
configure `FLY_PAID_API_TOKEN`, `FLY_PAID_LAB_IMAGE`, `FLY_PAID_LAB_SLOTS` and
the shared VPN hub, configure the personal free pool (`FLY_API_TOKEN`,
`FLY_LAB_IMAGE`, `FLY_LAB_SLOTS`, `FLY_LAB_TTL_SECONDS=1800`,
`FLY_LAB_MONTHLY_POOL_HOURS=1600`), and create the slot apps with
`scripts/create-paid-slots.sh`.
