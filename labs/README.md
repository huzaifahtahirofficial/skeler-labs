# Skeler Labs - lab images (Fly.io free queue + Northflank paid containers)

This directory holds the disposable lab images. Each lab is a self-contained
directory with its own `Dockerfile`; the Deploy Labs workflow discovers every
`labs/<slug>/Dockerfile` and builds all of them. Current labs:

| Lab | Stack | Vulnerability |
| --- | --- | --- |
| `web-exposed-backup` | nginx | exposed backup directory |
| `authbypass` | Node/Express + SQLite | SQL injection login bypass |
| `cookiehijack` | Node/Express + SQLite | unsigned `role` cookie escalation |
| `openline` | ttyd + xinetd + inetutils telnetd | passwordless-culture cleartext telnet line, root attack shell |
| `anondrop` | ttyd + vsftpd | anonymous FTP, root attack shell |
| `memoryleak` | ttyd + redis-server | unauthenticated Redis, root attack shell |
| `lightsaber` | ttyd + PJL printer + gRPC feed engine + Solr mock | PJL job crypto, gRPC SSRF/gopher to Solr Velocity RCE, nested container escape |

Free sessions run the HTTP labs in Fly slot apps, and paid sessions run on the
SkelerSecurity paid Fly pool (legacy Northflank is drain-only). Every hosted lab
now plays HackTheBox-style over the shared WireGuard hub, including the web labs;
see [Universal WireGuard play](#universal-wireguard-play) and
[Terminal wrapper labs](#terminal-wrapper-labs-openline-anondrop-memoryleak-lightsaber).

## Why a web lab first, not SSH

The $0 architecture in the original blueprint has three hard blockers for a
raw SSH/Telnet/FTP lab:

1. **Raw TCP needs a dedicated IPv4.** Fly's shared IPv4 only routes HTTP on
   ports 80/443 (or TLS with SNI on another port). A raw `ssh host -p 30022`
   connection needs a dedicated IPv4, which is **$2/month and not available on
   the Free plan**.
2. **`ports[].port: 10000` is not random.** The port is part of the app's
   shared public endpoint; every machine in the same app on port 10000 is
   load-balanced behind that one port. It does not give each user their own
   port.
3. **The Free plan allows 3 Machines.** It can serve hundreds of users
   *sequentially* through a queue, but not hundreds *concurrently*.

A web lab uses the free shared IPv4, free `*.fly.dev` TLS, and the Fly HTTP
proxy. No port allocator, no dedicated IP, no collision. It also has no shell
or RCE, so it cannot be used as a pivot.

SSH/Telnet/FTP labs can come later, on Pay As You Go, or behind a single TCP
gateway, or as a browser terminal over HTTPS. They are not a $0-first lab.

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

### Terminal wrapper labs (openline, anondrop, memoryleak, lightsaber)

These labs publish an interactive terminal instead of a web page. `ttyd` binds
`0.0.0.0:8080` directly as root and starts `/usr/local/bin/lab-shell`; the
vulnerable services sit behind it on loopback. There is no token gate and no
`?token=` in the URL.

Each session gets a WireGuard lab address derived from its Fly slot: `internalIp`
is `10.20.<slot>.10`, and `prettyHost` is the dashed sslip form of that address
(e.g. `10-20-1-10.sslip.io`). The API returns both on the session payload (only
the lab IP is the attack target) along with the player's WireGuard `.conf`. The
student connects with WireGuard and attacks `10.20.<slot>.10` directly, exactly
like a HackTheBox target.

`lab-shell` runs as root, prints the lab banner and Target, drops to the
unprivileged backing account (`analyst` 10002 for openline and lightsaber,
`operator` 10001 for anondrop and memoryleak), then enters
`unshare --user --map-root-user --mount --pid --fork --mount-proc bash -l`
(falling back to user-only unshare, then plain bash if the provider blocks
namespaces). Inside the namespace `id` shows root, `sudo` works, and the full
attack toolset is available (`nmap`, `python3`, `pip`, `grpcio`, `socat`,
`netcat`, `git`, plus the service clients). Host-owned proofs and service
accounts stay unmapped overflow uids, so root in the namespace still cannot
read them directly. Each session runs in its own provider container, so
network, mount and pid spaces are isolated per user.

- `openline` — root attack shell → `nmap` → `telnet 127.0.0.1 2323` →
  `inetutils-telnetd` with the weak `operator` / `operator` login. The proof is
  `/var/backups/.meridian/network_config.bak`, owned by `operator` (mode 400),
  which the backing `analyst` shell cannot read. Debian's `inetutils-telnetd`
  has no standalone mode, so `xinetd` owns loopback `2323` and hands each
  connection to telnetd the way inetd would.
- `anondrop` — root attack shell → `ftp localhost 2121` → `vsftpd` with
  anonymous login. The proof is `/srv/ftp/pub/flag.txt`, owned by the `ftp`
  account, so the backing `operator` shell can only read it through the
  service.
- `memoryleak` — root attack shell → `redis-cli` → unauthenticated
  `redis-server` on 6379. The proof is the `flag` key.

- `lightsaber` — same namespaced root shell and toolset, hard multi-stage lab.
  `PRET` against the LaserJet 4ML PJL emulator on 9100 (`printer` account) →
  `get` the AES-CBC sealed queued job and `nvram dump` the key → decrypt
  `spec.pdf` → gRPC `Print.Feed` on 9000 (`solr` account) → gopher/HTTP into a
  Solr-compatible unix socket (port 8983 only reachable through the feed
  engine) → Velocity template RCE as `solr` → read `/home/solr/user.txt`
  (derived milestone `SKLER{u_<16 hex>}`, not submittable) → watch the root
  update loop's `sshpass -p` argument for the sync password → log into the
  nested container on `127.0.0.2:2222` → overwrite host `/tmp/clear.sh`
  (group-writable by `solr`) → `service ssh stop` inside the nested container
  and `socat` its SSH port to the host gateway `127.0.0.3:22` → the management
  sshd runs `/tmp/clear.sh` as root, so a key-exfil script hands over
  `/root/.ssh/id_rsa` → `ssh root@127.0.0.1` → `/root/root.txt` (the
  submittable per-session flag). The real OpenSSH host daemon is on
  `127.0.0.1:22`; the management endpoint on `127.0.0.3:22` and the nested
  container on `127.0.0.2:2222` are paramiko emulations. Setuid helpers are
  stripped, so the leaked root password only works against the emulated
  endpoints.

Runtime behaviour:

- `entrypoint.sh` validates `LAB_FLAG`, validates and maps `LAB_PRETTY_HOST` to
  `127.0.0.1`, seeds the proof, and unsets `LAB_FLAG` before ttyd starts, so
  the shell's environment never holds it. `openline` seeds the operator backup;
  `anondrop` seeds `/srv/ftp/pub` as `ftp`; `memoryleak` seeds the Redis key
  with `redis-cli -x` so the value never appears in argv.
- The Northflank readiness probe uses `/` against ttyd.
- Each session is a dedicated container from the provider plus the shell
  namespace; there is no shared slot or cross-user network path.

All four are `access_tier = 'premium'` on purpose: a shell in a free Fly slot
could be used as a pivot or spam source from the shared free-tier IPs. Do not
move them to the free queue without egress controls.

### Universal WireGuard play

Every hosted lab joins the shared hub (`skeler-vpn-hub`) as a WireGuard client
on `10.20.<slot>.10`. The four labs above use their specialized bootstraps
(`init.sh`, `init_labs.sh`); every other lab uses the generic
`api/internal/openlinevpn/init_web.sh`, which:

- supports both Alpine (`apk`) and Debian (`apt-get`) images;
- installs `wireguard-tools`, `nftables`, `iproute2`, `iputils`, `socat`;
- brings up `wg0`, waits for the hub handshake, then starts
  `/app/entrypoint.sh` or `/usr/local/bin/lab-entrypoint.sh` with a sanitized
  environment (WireGuard keys never reach the app);
- drops the app to the `lab` user when the image defines it, while keeping root
  for `wg0`/nftables;
- allows only TCP 8080 over `wg0` and blocks egress except to the session's
  player peer and the hub UDP port.

Because the bootstrap needs root, lab Dockerfiles must **not** end with
`USER lab` (the Node Alpine labs let `init_web.sh` drop to `lab` instead).
Rebuild lab images through `.github/workflows/deploy-labs.yml` after changing a
bootstrap or Dockerfile.

The player's WireGuard `.conf` sets `AllowedIPs = 10.20.0.0/16`, so only lab
traffic uses the tunnel while normal internet stays direct. The hub forward
chain still only forwards each player to their paired lab IP, so students
cannot reach other students, the hub itself, or the internet.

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
```

Open `http://localhost:8080/`; the terminal opens immediately with no token.
At the shell: `openline` prints the Target and enters the namespace root shell
(run `nmap -sT -p- 127.0.0.1`, then `telnet 127.0.0.1 2323` and sign in as
`operator` / `operator`); `anondrop` takes `ftp localhost 2121` with any
anonymous password; `memoryleak` takes `redis-cli` then `GET flag`.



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
[`DEPLOYMENT.md`](../DEPLOYMENT.md),
[`NORTHFLANK_DEPLOYMENT.md`](../NORTHFLANK_DEPLOYMENT.md), and
`.github/workflows/deploy-labs.yml`. The workflow discovers every
`labs/<slug>/Dockerfile`, creates the slot apps and their shared IPs once, then
builds each lab on Fly's remote builder (matrix job) and pushes
`registry.fly.io/skeler-lab-slot-1:<slug>` plus the matching GHCR package
`ghcr.io/huzaifahtahirofficial/skeler-labs/<slug>:<slug>`, without leaving a
Machine running. Every GHCR package must be public so Northflank can pull it
for paid sessions.

A lab's catalog row points `runtime_image` at its GHCR tag, for example
`ghcr.io/huzaifahtahirofficial/skeler-labs/authbypass:authbypass`.

The manual commands below are only a fallback/smoke-test path. You do not need
local Docker either way; Fly can build remotely and push to its registry:

```sh
cd labs/web-exposed-backup
fly auth login
fly apps create skeler-lab-exposed-backup
fly ips allocate-v4 --shared -a skeler-lab-exposed-backup
fly ips allocate-v6 -a skeler-lab-exposed-backup

# Build in Fly's builder and push to registry.fly.io (no deploy yet).
# Copy the image reference printed by the builder and use it as FLY_LAB_IMAGE.
fly deploy --build-only --push -a skeler-lab-exposed-backup

# Optional smoke test: one machine, then the URL https://skeler-lab-exposed-backup.fly.dev
fly deploy --ha=false -a skeler-lab-exposed-backup
fly machines list -a skeler-lab-exposed-backup
# Destroy the smoke-test machine afterwards. The Free plan counts it against
# the same 3-Machine limit as the production slots.
fly machines destroy <machine-id> -a skeler-lab-exposed-backup --force
```

To push with local Docker instead:

```sh
fly auth docker
docker build -t registry.fly.io/skeler-lab-exposed-backup:latest .
docker push registry.fly.io/skeler-lab-exposed-backup:latest
```

## Production orchestration: slot apps

Do not create one app per session and do not put every user in one app.

Pre-create **3 apps** (the Free plan's machine limit), one per slot:

```
skeler-lab-slot-1
skeler-lab-slot-2
skeler-lab-slot-3
```

Allocate a shared IPv4 and IPv6 to each **once**:

```sh
for n in 1 2 3; do
  fly ips allocate-v4 --shared -a "skeler-lab-slot-$n"
  fly ips allocate-v6 -a "skeler-lab-slot-$n"
done
```

Each active user gets one machine in a free slot, and the public URL is:

```
https://skeler-lab-slot-1.fly.dev
```

The slot lease is tracked in Postgres (`lab_sessions.slot_app`,
`machine_id`, `id`, `expires_at`). When the machine exits and `auto_destroy`
deletes it, the reaper closes the row and the slot is free again. No
app/DNS/certificate churn per session.

## Correct Machine create payload

This replaces the blueprint's `port: 10000` payload:

```json
{
  "name": "lab-<12 hex chars of session_id>",
  "region": "sin",
  "config": {
    "image": "registry.fly.io/skeler-lab-slot-1:web-exposed-backup",
    "guest": { "cpu_kind": "shared", "cpus": 1, "memory_mb": 256 },
    "auto_destroy": true,
    "restart": { "policy": "no" },
    "env": {
      "LAB_FLAG": "SKLER{webexposedba_<per-session-random>}",
      "LAB_TTL_SECONDS": "2100",
      "LAB_SESSION": "<session_id>",
      "LAB_USER": "<user_uuid>",
      "LAB_SLUG": "web-exposed-backup"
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

Then poll `GET /v1/apps/skeler-lab-slot-1/machines/<id>` until `state` is
`started` (the Go client does this every two seconds with a 90-second ceiling).
Return `https://skeler-lab-slot-1.fly.dev` to the frontend. Do **not** return
`private_ip`; that is the 6PN address and is not reachable from the user's
machine. The user connects through the app's shared IP / hostname. The API also
derives `internalIp` (`10.20.x.y`) and `prettyHost` (`<dashed>.sslip.io`) from
the session id and returns them alongside the URL for the target display and
`LAB_INTERNAL_IP` / `LAB_PRETTY_HOST` injection; they are not stored in
Postgres.

The env-based flag injection keeps the image clean. `config.files` with a
base64 `raw_value` is an alternative, but it duplicates the whole dump per
session and makes it easier to accidentally log the proof. Environment values
are only visible inside the Machine.

For a paid 512 MB / 3-hour lab, use the same payload with:

```json
"guest": { "cpu_kind": "shared", "cpus": 1, "memory_mb": 512 },
"env": { "LAB_TTL_SECONDS": "10800", ... }
```

## Free-plan guardrails (important)

The $5 is a monthly **allowance**, not a hard cap. If usage crosses $5, Fly
moves the organization to Pay As You Go and bills the whole month at standard
rates from the first cent. There is no "stop at $5" switch.

Add all of these:

1. **Hard concurrency guard.** Max 3 active labs on Free. Queue or reject
   beyond that. `user.ActiveLabs < 1` only limits one user; you also need a
   global count.
2. **Hard monthly minute budget.** Roughly 1,200 machine-hours is about
   $4.30-4.60 at 256 MB in `sin`. Stop creating labs at the cap and show
   "capacity full - upgrade".
3. **Reaper every 10 minutes.** List machines in each slot app; delete any
   machine older than `TTL + 300s` with `DELETE ...?force=true`. `created_at`
   is the reliable clock, not `updated_at`.
4. **Spend alert** in the Fly dashboard at $3 and $4.50.
5. **Per-session flags.** Generate the flag server-side, inject it, store the
   hash, and verify on submit.

Cost sanity check for `sin` (256 MB shared): about **$2.60-2.80/month** of
continuous runtime, so about **$0.0036/hour**. A 30-minute free lab is about
**$0.0018**. Fifty 30-minute sessions are about **$0.09**, not $0.05, but the
same order of magnitude. The 3-machine cap, not the $5, is the real Free-plan
limit.

## Use the existing email verification, not phone OTP

SMS OTP is not free and adds a vendor plus per-message cost, especially for
Pakistan. This repo already has email verification (`011_email_verification`,
the mailer, and `verify-email.html`). Gate lab creation on the existing
verified-email flag instead of building `PhoneVerified`. Add phone verification
later only if a paid tier needs it.

## Safety rules for future lab images

The static web lab is safe by construction: no shell, no upload, no RCE, no
outbound requests. Do not relax that for SSH/Telnet/FTP or RCE labs without:

- blocking outbound traffic and the 6PN private network inside the machine;
- blocking SMTP ports so the lab cannot send spam;
- running the vulnerable service as an unprivileged user where possible;
- per-session credentials, no shared persistent volumes;
- `auto_destroy`, `restart: "no"`, a TTL, and the reaper;
- a separate Fly organization if possible, because abuse from the lab IPs can
  get the whole account banned.

## Orchestration status

The API now implements:

1. verified-email gate and a per-account rate limit;
2. atomic slot leasing and a Postgres-backed queue (`lab_sessions`), capped at
   three slots and one live session per account;
3. a fresh flag per session, with only the SHA-256 stored;
4. stale-machine cleanup before launch, Machine create, poll to `started`, and
   URL return;
5. a 15-second queue promoter and a 10-minute reaper;
6. `GET`/`DELETE /api/lab-sessions/{id}` for polling and early teardown;
7. session-flag verification in `POST /api/labs/{slug}/submit`;
8. start, queue, cancel, and open controls on the lab page (`web/assets/js/lab.js`);
9. tier routing: free accounts stay on the Fly queue, while paying accounts and
   admins get a dedicated Northflank deployment when it is configured.

The GitHub Actions workflow (`.github/workflows/deploy-labs.yml`) now handles
the first infrastructure step: it creates the three slot apps, allocates a
shared IPv4 and IPv6 on each, and publishes the image without leaving a Machine
running. Remaining deployment work:

1. set `FLY_API_TOKEN`, `FLY_LAB_IMAGE`, and `FLY_LAB_SLOTS` on Render, then run
   the workflow from the Actions tab;
2. set `NORTHFLANK_API_KEY`, `NORTHFLANK_PROJECT_ID`, and
   `NORTHFLANK_LAB_IMAGE` to enable paid sessions, following
   [`NORTHFLANK_DEPLOYMENT.md`](../NORTHFLANK_DEPLOYMENT.md);
3. add a monthly machine-hour budget guard before opening registration widely.
