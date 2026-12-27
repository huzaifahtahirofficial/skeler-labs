# Deploying the labs (SkelerSecurity Fly pool)

The lab runtime runs disposable Fly.io Machines on two Fly pools, routed by
account plan and lab type:

- **Paying accounts (premium, admin, Advance Labs)** use the SkelerSecurity org
  (`fly_paid`): pre-created paid slot apps, 512 MB Machines, Frankfurt,
  90-minute TTL, WireGuard/OpenVPN hub.
- **Free accounts** use a personal Fly org (`fly`) only for browser Web labs
  (category `Web`, OS `web`) that play entirely over a public HTTPS `sslip.io`
  link with no VPN. Those Machines use the three personal slot apps
  `skeler-lab-slot-1..3`, 256 MB shared CPU, Singapore, a 30-minute TTL, and a
  separate monthly budget guard (`FLY_LAB_MONTHLY_POOL_HOURS`, default 1600h ≈
  $4.85) to stay inside Fly's $5 monthly included credit. Free accounts starting
  a Network lab still get `403 upgrade_required` and the UI shows an upgrade
  prompt.
- **Event override (section 2)** routes free accounts to the paid pool for a
  demo, even for Web labs, until the stored expiry passes.

Routing fails closed: when a pool is unconfigured nobody gets a machine from it,
and nothing falls back to Northflank. Legacy Northflank credentials are still
read only so sessions created before the Fly-paid cutover can be reaped and
destroyed. The SkelerSecurity org also hosts the shared WireGuard VPN hub
(`skeler-vpn-hub`) used by every hosted VPN lab; see section 3. Free Web labs
never join the hub.

The workflow is `.github/workflows/deploy-labs.yml`. It is the only thing you
need to run for a normal lab image deploy. The repository is public, so the
standard GitHub-hosted runner minutes for this workflow are free.

## What the workflow does

On a push that changes `labs/**`, or when started manually, it:

1. Discovers every `labs/<slug>/Dockerfile`.
2. Builds each Dockerfile and pushes it to GHCR as
   `ghcr.io/<owner>/<repo>/<slug>:<slug>` and `:latest`.
3. Writes a summary table of the published images.

The workflow needs no Fly token and creates no Apps or Machines. The
SkelerSecurity org pulls each lab's GHCR package directly through the lab's
`runtime_image`. If a GHCR package is new, set its visibility to public.

## One-time setup

### 1. Enable the paid Fly pool in the SkelerSecurity org

Create pre-created slot apps in the SkelerSecurity org — one per concurrent
session, because each slot app runs one Machine at a time. Keep about 50 paid
slot apps listed in `FLY_PAID_LAB_SLOTS`, but do **not** advertise 50 concurrent
seats: the SkelerSecurity Developer org returned `422` "Your organization has
reached its machine limit" after 23 live lab Machines plus the hub in `fra`.
New paid launches queue at `PAID_MAX_CONCURRENT_SESSIONS` (default 23) instead
of hitting that Fly error, and larger events run in waves of at most 23 until
Fly raises the org machine limit. Use the script instead of creating apps by
hand; it is idempotent, allocates a **shared** IPv4 plus IPv6 per app, refuses
to continue if any slot app has a dedicated IPv4, and prints
`FLY_PAID_LAB_SLOTS`:

```sh
fly orgs list
scripts/create-paid-slots.sh --org <SkelerSecurity org slug> --count 50
```

Shared IPv4 and IPv6 are free on Fly; a dedicated IPv4 costs USD 2/month per
app and belongs only on `skeler-vpn-hub`. The script never calls
`allocate-v4` without `--shared`. For reference, its operations are:

```sh
fly apps create skeler-paid-slot-1 --org <SkelerSecurity org slug>
fly ips allocate-v4 --shared -a skeler-paid-slot-1
fly ips allocate-v6 -a skeler-paid-slot-1
```

Create an org-scoped token in SkelerSecurity and set these on the Render API
service (or in `render.yaml`):

```sh
FLY_PAID_API_TOKEN=<SkelerSecurity org or Machines token>
FLY_PAID_LAB_IMAGE=ghcr.io/huzaifahtahirofficial/skeler-labs/web-exposed-backup:web-exposed-backup
FLY_PAID_LAB_SLOTS=skeler-paid-slot-1,skeler-paid-slot-2,skeler-paid-slot-3
FLY_PAID_LAB_REGION=fra
FLY_PAID_LAB_MEMORY_MB=512
FLY_PAID_LAB_CPUS=1
FLY_PAID_LAB_TTL_SECONDS=5400
FLY_LAB_START_TIMEOUT_SECONDS=90
FLY_LAB_QUEUE_ESTIMATE_SECONDS=300
MONTHLY_LAB_QUOTA_SECONDS=144000
FLY_PAID_MONTHLY_POOL_HOURS=200
PAID_MAX_CONCURRENT_SESSIONS=23
EVENT_PAID_OVERRIDE_MAX_MINUTES=480
VPN_HUB_URL=https://skeler-vpn-hub.fly.dev:8443
VPN_HUB_CONTROL_TOKEN=<same token set on the hub, see section 3>
```

Lab runtime images are per-lab GHCR packages, so the SkelerSecurity org can
pull them directly. `FLY_PAID_LAB_IMAGE` is the pool default used only for a lab
without its own `runtime_image`. The pool requires all three of
`FLY_PAID_API_TOKEN`, `FLY_PAID_LAB_IMAGE` and `FLY_PAID_LAB_SLOTS`; leaving any
one unset keeps paid VPN lab sessions disabled. Paid/admin launches then return
`503 lab_hosting_unavailable`, and free accounts still get
`403 upgrade_required` for Network labs.

### Personal free Web pool

Free accounts play browser Web labs on the personal Fly org over public HTTPS
`sslip.io` links. Create three slot apps in that org with shared IPv4 + IPv6 (the
existing `skeler-lab-slot-1..3` apps are mapped to their dual-stack sslip hosts
in `flySlotHosts`; if you rebuild a slot with new IPs, set `FLY_LAB_SLOT_HOSTS`
to its new hostname, or omit it to use `<app>.fly.dev`) and set on Render:

```sh
FLY_API_TOKEN=<personal Fly org or Machines token>
FLY_LAB_IMAGE=ghcr.io/huzaifahtahirofficial/skeler-labs/web-exposed-backup:web-exposed-backup
FLY_LAB_SLOTS=skeler-lab-slot-1,skeler-lab-slot-2,skeler-lab-slot-3
# Optional: skeler-lab-slot-1=<host>,skeler-lab-slot-2=<host>,...
FLY_LAB_SLOT_HOSTS=
FLY_LAB_REGION=sin
FLY_LAB_MEMORY_MB=256
FLY_LAB_CPUS=1
FLY_LAB_TTL_SECONDS=1800
FLY_LAB_MONTHLY_POOL_HOURS=1600
```

`FLY_LAB_*` also requires all three of token, image and slots; leaving any one
unset keeps the free pool disabled, and free Web launches return
`503 free_lab_hosting_unavailable`. Free Web machines never register with the VPN
hub, never receive a WireGuard/OpenVPN config, and are not metered against
`MONTHLY_LAB_QUOTA_SECONDS`. Their usage counts toward
`FLY_LAB_MONTHLY_POOL_HOURS` (default 1600h, about $4.85/month at Fly's
$2.19/month 256 MB rate); reaching the cap refuses new free launches with
`503 free_pool_budget_reached` and pauses free queue promotion. `APP_TIER` is no
longer read. Keep `FLY_LAB_START_TIMEOUT_SECONDS` and
`FLY_LAB_QUEUE_ESTIMATE_SECONDS` as shared knobs for both pools.

Lab sessions default to 90 minutes (`FLY_PAID_LAB_TTL_SECONDS=5400`).
`MONTHLY_LAB_QUOTA_SECONDS` is the fair-use ceiling per account per calendar
month (default 144000 = 40 hours). Usage is metered from actual machine uptime;
accounts at the ceiling get `403 quota_exceeded` until the counter resets.

`FLY_PAID_MONTHLY_POOL_HOURS` (default 200) is the aggregate paid-org safety
ceiling per calendar month across every account and live session. Set it to
the plan you are actually running:

- **200 hours** — the first event only (50 users × 2 hours = 100h fits, in
  waves of at most 23 concurrent sessions).
- **400–500 hours** — a month with 8 events of 23 users × 2 hours (368h).
- **~4,800 hours** — 200 paying users at 20 hours each (4,000h), with headroom.

The per-account 40-hour quota remains the individual cap on top of this pool
ceiling. When the sum of machine uptime reaches the ceiling, the API refuses new
launches with `503 paid_pool_budget_reached` and pauses queue promotion; existing
sessions still expire at their TTL. Raise or lower it with your budget — the
admin Hosting panel shows used/cap hours live.

`PAID_MAX_CONCURRENT_SESSIONS` (default 23, clamped to 1–200) bounds how many
paid sessions may be `starting` or `running` at once. It exists because the
SkelerSecurity Developer org refused the 27th additional launch with Fly `422`
machine-limit errors at 23 live lab Machines plus the hub. At the cap, a new
paid launch is **queued** (HTTP `202`, `queued: true`, queue position and wait
estimate) with the player message "All lab seats are busy", and queue promotion
also stops at the cap. The 50 slot apps remain provisioned so raising this
value (after Fly raises the org limit) takes only an env change and restart.
The admin **Overview → Lab hosting** panel shows the cap and live session count
(`paidLiveSessions / paidMaxConcurrentSessions`).

The SkelerSecurity org has no Free-plan allowance or under-$5 waiver, so also
set a Fly usage/spend alert for the organisation. An alert is notification-only;
the API guard above is what actually blocks launches. On the first event day,
check the paid slots' machine lists daily:
`fly machines list -a skeler-paid-slot-1` (and the other paid slots).

Legacy Northflank variables (`NORTHFLANK_API_KEY`, `NORTHFLANK_PROJECT_ID`,
`NORTHFLANK_LAB_IMAGE`) are no longer used for new sessions. Keep them only
while pre-cutover sessions may still need teardown; see
[NORTHFLANK_DEPLOYMENT.md](NORTHFLANK_DEPLOYMENT.md).

### 2. Event override and bulk promotion for demos

Free accounts start browser Web labs on the personal pool by default (no VPN),
and get an upgrade prompt for Network labs, so a university demo runs on the
paid pool through one of two supported paths. Both still keep about 50 paid slot
apps listed in `FLY_PAID_LAB_SLOTS` (`scripts/create-paid-slots.sh --org <slug>
--count 50`), but concurrency is bounded by `PAID_MAX_CONCURRENT_SESSIONS`
(default 23) until Fly raises the org machine limit — run larger audiences in
waves of at most 23 concurrent sessions.

The 50-slot-app layout is a demo-only bridge. After the demo, move hosting to
one paid Fly app running many Machines (one Machine per session), because one
slot app per session does not scale to 200 paying users.

1. **Event override (recommended, time-boxed).** In the admin portal's
   **Overview → Lab hosting** panel, enter a duration up to
   `EVENT_PAID_OVERRIDE_MAX_MINUTES` (default 480) and click **Start
   override**. This stores `event_paid_override_until` in `system_settings`;
   while the timestamp is in the future, free accounts route to the paid pool
   (and are metered/quota-checked like paid accounts). The override expires
   automatically at the timestamp, and **Clear** ends it immediately. Sessions
   already running keep their normal TTL. The panel and API logging record who
   set or cleared it.
2. **Bulk promote demo accounts.** In Admin → Subscriptions, grant each demo
   account a short Pro subscription, or run a targeted SQL update for the
   cohort and revert it after the event:

   ```sql
   -- Promote the named demo cohort for 24 hours.
   update users
      set plan = 'premium', plan_tier = 'pro', payment_status = 'active',
          plan_expires_at = now() + interval '24 hours',
          subscription_ends_at = now() + interval '24 hours',
          updated_at = now()
    where email = any (array['student1@example.edu', 'student2@example.edu']);

   -- Return the same cohort to free afterwards.
   update users
      set plan = 'free', plan_tier = 'free', payment_status = 'none',
          plan_expires_at = null, subscription_ends_at = null, updated_at = now()
    where email = any (array['student1@example.edu', 'student2@example.edu']);
   ```

   Only run the revert for accounts that were not already paying subscribers.

Verify the override before the event: start one as a free account and confirm
the session row has `provider = 'fly_paid'` and the machine appears in a paid
slot app. Then clear the override and confirm a new free Web launch returns to
`provider = 'fly'` (or gets `403 upgrade_required` for a Network lab).

### 3. Every lab over WireGuard (shared hub) and IPv4

Every hosted lab (the four terminal labs plus all web labs such as `apileak`,
`authbypass`, `pixelshop`, `filedrop`, `web-exposed-backup` and any future
catalogue lab) plays HackTheBox-style over one always-on hub app,
`skeler-vpn-hub`, in the SkelerSecurity organisation. The hub owns
`10.20.0.0/16` (`wg0` on `10.20.0.1/32`) as the lab transport and runs two
OpenVPN servers for players: UDP 1194 (`tun1`, `10.21.0.0/16`) and raw TCP 443
(`tun2`, `10.22.0.0/16`). Each session Machine is a WireGuard client of the hub,
and its lab service ports listen on `10.20.<slot>.10`, where `<slot>` is the
1-based index of the paid slot in `FLY_PAID_LAB_SLOTS`. The paired legacy player
peer is `10.20.0.<slot+1>`, kept only for old session rows.

Each account gets persistent OpenVPN profiles, like HackTheBox: the hub allocates
one stable address in each OpenVPN subnet, a client certificate whose CN is the
account's `playerId`, and CCD entries pinning the addresses. The player imports
the UDP or TCP `.ovpn` once into OpenVPN Connect and keeps it connected; starting
any lab simply pairs that account's OpenVPN addresses and session lab IP in the
hub firewall. The profiles push only `route 10.20.0.0/16`, a split tunnel, so
normal internet stays on the player's default route. Isolation is enforced at
the hub, not in the `.ovpn`, so a player cannot reach other students, the hub
itself, or the internet.

Everything is billed to the SkelerSecurity org only: the hub app, its dedicated
IPv4, and every paid slot app live there. Hub cost is a fixed SkelerSecurity
expense.

One-time hub setup (SkelerSecurity org):

```sh
fly orgs list
fly apps create skeler-vpn-hub --org <SkelerSecurity org slug>
fly volumes create vpn_hub_data --region fra --size 1 -a skeler-vpn-hub
fly ips allocate-v4 -a skeler-vpn-hub
fly ips list -a skeler-vpn-hub   # note the dedicated v4
fly secrets set -a skeler-vpn-hub \
  VPN_HUB_CONTROL_TOKEN=<32+ byte random token> \
  VPN_HUB_ENDPOINT=<dedicated-ipv4>:51820
fly deploy -c vpn-hub/fly.toml -a skeler-vpn-hub
```

The hub enforces isolation server side in nftables: the forward chain drops
everything by default and accepts only each session's lab IP paired with its
owning account's OpenVPN addresses (UDP and TCP subnets) and legacy WireGuard
peer; the input chain drops all `iifname "wg0"`, `tun1` and `tun2` traffic, so a
student or lab can never reach the hub itself, another student, or the internet.
Each session's pairs get a named nftables quota object
(`VPN_HUB_PEER_BYTE_QUOTA`, default 2 GiB — the plan v7 2 GB egress allowance)
shared by both directions and both transports; once exceeded the kernel rule
drops every packet for that session until it stops or expires (hard cut-off).
`GET /v1/sessions/{id}` reports `quotaBytes`, `bytesUsed` and `quotaExceeded`.
The lab Machine's own firewall also allows egress only to its assigned player
peers and the hub UDP port.

The dedicated IPv4 is required for inbound WireGuard UDP on port 51820, OpenVPN
UDP on port 1194 and raw OpenVPN TCP on port 443; shared IPv4 cannot route
arbitrary UDP ports. It is the only dedicated address in the system — do not
allocate dedicated IPv4 to slot apps. OpenVPN TCP 443 is raw pass-through (no Fly
TLS handler), so the HTTPS control API uses TCP 8443
(`https://skeler-vpn-hub.fly.dev:8443`). The hub persists its WireGuard key,
session registry, OpenVPN PKI/clients and player registry on the `vpn_hub_data`
volume.

Then set the same token and URL on the Render API service (or `render.yaml`):

```sh
VPN_HUB_URL=https://skeler-vpn-hub.fly.dev:8443
VPN_HUB_CONTROL_TOKEN=<the same token set on the hub>
```

Leaving `VPN_HUB_URL` or `VPN_HUB_CONTROL_TOKEN` unset keeps every lab launch
disabled with `503 vpn_hub_unavailable` instead of failing mid-launch.

At launch the API reserves the slot's addresses (`openlinevpn.Addresses`), calls
`POST /v1/sessions` on the hub with a per-session TTL (slot TTL + 15-minute
grace) and the owning account's `playerId`, passes `LAB_WG_IP`, `LAB_WG_PEER`,
`LAB_WG_PRIVATE_KEY`, `VPN_HUB_PUBLIC_KEY` and `VPN_HUB_ENDPOINT` to the
Machine, waits for the hub to report the lab WireGuard handshake, and still
stores the legacy `.conf` in `lab_sessions.vpn_conf` (migration `050_vpn_conf.sql`)
for old rows. Signed-in players fetch their persistent profiles from
`GET /api/vpn/profiles` (`vpnhub.PlayerProfile` → `POST /v1/players/{id}/config`),
which returns `playerId`, `udpAddress`, `tcpAddress`, `udpConfig` and
`tcpConfig`. On stop, expiry, failed launch or reaper cleanup the API calls
`DELETE /v1/sessions/{id}`; the hub also expires stale sessions on its own TTL as
a backstop and evicts an address if a revoke was ever missed.

#### Readiness gate

The API only marks a session `running` once the lab is actually serving, closing
the "running before ready" window. Each bootstrap (`init_web.sh`, `init_labs.sh`
and `init.sh`) creates `wg0` with only its private key, starts the lab service,
waits for its listening port, installs the nftables firewall, and only then adds
the hub peer and waits for the WireGuard handshake. The hub's `labHandshake`
therefore cannot become true before the service and firewall are ready, so the
API's existing handshake poll (`waitForVPNHandshake`) is the readiness gate.
If the lab never becomes ready before the startup deadline, the launch fails
cleanly: the Fly Machine is destroyed, the session is marked `failed`
(`vpn tunnel did not become ready`), and the hub peer is revoked. The player
UI shows a provisioning state with a timer while waiting.

Because every lab Machine lives in the SkelerSecurity org with the hub, it dials
the hub's private 6PN IPv6 endpoint directly. The retired public TCP relay branch
for the old personal org is no longer used by the API, and player access no
longer uses a per-session WireGuard config.

The Machine bootstrap is chosen per lab (`openlinevpn.Spec`): `openline` uses the
stock node image + `init.sh`, the three multi-service labs use
`init_labs.sh`, and every other lab uses the generic `init_web.sh`, which works
on both Debian and Alpine images, installs `wireguard-tools`/`nftables`, starts
`/app/entrypoint.sh` or `/usr/local/bin/lab-entrypoint.sh` with only sanitized
env, drops the app to the `lab` user when present, allows only port 8080 over
`wg0`, allows egress only to the session's assigned peers, the `10.21.0.0/16`
and `10.22.0.0/16` player subnets routed over `wg0`, and hub UDP.
Lab images must therefore run as root at start (no `USER lab` in the Dockerfile)
so the bootstrap can configure `wg0` and nftables; rebuild the lab images with
the Deploy Labs workflow after changing a Dockerfile or bootstrap.

Player instructions: the lab page's **Skeler VPN profile** block downloads
`skeler-vpn-udp.ovpn` (port 1194) or `skeler-vpn-tcp.ovpn` (port 443) from
`/api/vpn/profiles`, and the running panel shows one target IP,
`10.20.<slot>.10`, with a tunnel chip. The public `sslip.io` edge name is hidden
for VPN labs because nftables drops non-`wg0` input, so there is no public-edge
**Open Terminal** button for them. The API clears `vpnHealth`/`vpnConf` as soon
as the session is no longer running.

1. Import `skeler-vpn-udp.ovpn` (or the TCP profile) once into OpenVPN Connect
   and connect (only `10.20.0.0/16` routes through the tunnel). Keep it connected
   across labs; the same profile works for every session on the account.
2. OpenLine: `telnet 10.20.<slot>.10 2323`, sign in as `operator` / `operator`.
3. AnonDrop: `ftp 10.20.<slot>.10 2121` (anonymous) or `http://10.20.<slot>.10:8080`.
4. MemoryLeak: `redis-cli -h 10.20.<slot>.10 -p 6379` or `http://10.20.<slot>.10:8080`.
5. Lightsaber: `http://10.20.<slot>.10:8080` (services 22, 2222, 9000, 9100 are
   also reachable over the tunnel address).
6. Every other lab: `nmap -sT -p- 10.20.<slot>.10` and start with
   `http://10.20.<slot>.10:8080`.
   All service ports are reachable only over the tunnel and only from the
   account's own profiles; the hub forward chain drops every other pair.

Consequences for the paid org:

- Slot apps need **shared IPv4 + IPv6** only. The dedicated IPv4 attaches to
  the hub app, not to any slot. Shared IPv4 and IPv6 do not create per-app
  charges; `scripts/create-paid-slots.sh` allocates only shared v4 + v6 and
  fails if a dedicated v4 appears.
- Fixed hosting with Vercel Free: hub 512 MB `fra` ~$4.00 + dedicated IPv4
  $2.00 + hub volume ~$0.15 + paid database $6.00 + domain amortised $0.90 +
  Vercel Free $0 = **~$13.05/month (~PKR 3,620)**, so break-even drops from
  ~15 paying users to **~7 paying users**. If Vercel Pro ($20) is added later,
  fixed hosting returns to **~$33.05/month** and break-even to ~16. Machine
  hours flow through `FLY_PAID_MONTHLY_POOL_HOURS`.
- Keep `FLY_PAID_LAB_SLOTS` around 50 slot apps, but size **advertised
  concurrency** to `PAID_MAX_CONCURRENT_SESSIONS` (23 while the Fly org machine
  limit blocks further launches). Larger events run in waves of ≤23. After the
  demo, refactor lab hosting to **one paid app running many Machines** (one
  Machine per session) before scaling to 200 paying users.

### Invoice and egress-region finding

After the first paid session, the SkelerSecurity org invoice should list only
the paid slot apps (`skeler-paid-slot-*`) and the `skeler-vpn-hub` app/volume
and its dedicated IPv4 — no personal-org or free-pool charges. Watch the
egress-region line: Machines run in `fra`, so traffic should bill at the Europe
rate rather than an edge rate; if an edge/other-region egress line appears,
investigate the hub/slot region list before scaling.

The Fly Machines API does not expose invoice line items, so this check is
confirmed in the Fly dashboard's org invoice (not by API). **Status
(2026-12-27): not yet confirmed in the dashboard** — the operator must record
the observed invoice date and egress-region line here after the first paid
session. Do not advertise 50 concurrent seats until both this check and the org
machine-limit increase are done.

Before pricing Standard, measure latency from Pakistan, UK and Saudi Arabia
against the `fra` hub/slots (the ISP/latency matrix was deferred for now; run it
before selling seats). Frankfurt is closer to UK/Saudi but may be slower than
Singapore for Pakistan; adjust `FLY_PAID_LAB_REGION` and the hub region together
if the numbers justify it.

## Triggering a deploy

The workflow runs automatically on a push to `main` or `master` that touches
`labs/**` or the workflow file. `master` is the repository's current default
branch; `main` is included so a future branch rename does not break deploys.

To run it without a code change:

1. Open **Actions → Deploy Labs**.
2. Choose **Run workflow**.
3. Pick the branch and run it.

Keep the `deploy-labs` concurrency group enabled. It prevents two image builds
from running at the same time.

## Verify a deploy

Install flyctl locally and authenticate (`fly auth login`), then:

```sh
# Paid slot apps in the SkelerSecurity org: shared_v4 and v6, zero idle Machines.
for n in 1 2 3; do
  echo "paid slot $n"
  fly ips list -a "skeler-paid-slot-$n"
  fly machines list -a "skeler-paid-slot-$n"
done

# Free Web slot apps in the personal org: shared_v4 and v6, zero idle Machines.
for n in 1 2 3; do
  echo "free slot $n"
  fly ips list -a "skeler-lab-slot-$n"
  fly machines list -a "skeler-lab-slot-$n"
done
```

A normal result is `shared_v4` + `v6` on each slot app and zero Machines when
no one is using a lab.

Then test one free account:

1. Sign in as a free (non-premium, non-admin) account and start a browser Web
   lab (for example `authbypass`). The response should be `running` on
   `provider = 'fly'` with a public `https://…sslip.io` URL and no VPN config;
   confirm the Machine appears in the personal org's `skeler-lab-slot-N` app and
   stops after the 30-minute TTL or **Stop lab**.
2. Start a Network lab (for example `openline`) as the same free account.
   Confirm the API returns `403 upgrade_required` and the UI shows the upgrade
   prompt without creating a session row.

Then test one paid session:

1. Sign in as a premium account or an admin and start `web-exposed-backup`.
2. The response should be `running` immediately, not `queued`, and the machine
   should live in the SkelerSecurity org.
3. Confirm the flag, submit it, and stop the session.
4. Confirm the Machine disappears from `fly machines list -a skeler-paid-slot-1`
   (or whichever paid slot it used).

Then verify the shared VPN hub and a VPN lab:

1. `curl -fsS https://skeler-vpn-hub.fly.dev:8443/healthz` should report
   `status: ok`, `endpointConfigured: true` and a `players` count.
2. Signed in as a paid account, `GET /api/vpn/profiles` should return `playerId`
   plus UDP and TCP `.ovpn` strings (`Cache-Control: no-store`), and the lab page
   shows **UDP profile · port 1194** and **TCP profile · port 443** without any
   per-session WireGuard download.
3. Start `openline` as a paid account (or as a free account with the event
   override active). The response should be `running`, with `internalIp`
   `10.20.<slot>.10`, `url` empty, and empty legacy `relayEndpoint`/`relayToken`.
4. Import `skeler-vpn-udp.ovpn` into OpenVPN Connect, connect, confirm the lab
   page chip flips to **Connected**, then run `telnet 10.20.<slot>.10 2323`;
   sign in as `operator` / `operator` and read the flag. Submit it on the lab
   page.
5. Repeat over the TCP profile on port 443 (deactivate UDP first or connect on
   another device) to confirm the fallback transport reaches the same target.
6. Confirm isolation: a second VPN session gets a different lab address
   (`10.20.<next>.10`) and cannot reach the first lab's address. From the
   player confirm `10.20.0.1`, the hub control port and the internet are
   unreachable (`ping 10.20.0.1` and `curl example.com` fail), and from the lab
   Machine confirm only the assigned peers are reachable for a reverse shell.
7. Confirm the per-session quota: `GET /v1/sessions/{id}` on the hub reports
   `quotaBytes`, `bytesUsed` and `quotaExceeded`, and with a low
   `VPN_HUB_PEER_BYTE_QUOTA` test limit traffic hard-drops once the quota is
   exceeded.
8. Stop the first session and confirm the Machine disappears from
   `fly machines list -a <slot>`, the hub `/healthz` session count drops, and the
   next session can reuse that slot address. The OpenVPN client can stay
   connected across the stop/start.
9. Repeat on `lightsaber` to confirm the heavy 512 MB lab starts on the hub
   path. Let one session expire (or stop it) and confirm the reaper/API revoke
   removes its hub peer.
10. Confirm billing stays on the SkelerSecurity org: every launch uses
    `skeler-paid-slot-N`, and the hub itself is the only dedicated-IPv4 app.

## Updating the lab image

Edit anything under a `labs/<slug>/` directory and push to `main` or `master`.
The workflow builds and overwrites that lab's GHCR `:<slug>` and `:latest` tags.
Sessions started after the workflow completes use the new image; sessions
already running keep the image they started with.

Each catalog lab's `runtime_image` stays
`ghcr.io/<owner>/<repo>/<slug>:<slug>`, so no Render variable changes as long as
the tag stays `<slug>`. `FLY_PAID_LAB_IMAGE` is only the pool default for a lab
without its own `runtime_image`, and legacy `NORTHFLANK_LAB_IMAGE` is kept only
for draining old sessions.

## Hosting safety rules

These are deliberate and should not be "simplified":

- **Scoped Fly orgs.** Every VPN/paid Machine runs in the SkelerSecurity org
  (`fly_paid`). The personal Fly org (`fly`) runs only free browser Web labs over
  public HTTPS, capped by `FLY_LAB_MONTHLY_POOL_HOURS` and a 30-minute TTL. No
  Northflank for new sessions, and no VPN lab ever runs on the personal org.
- **No dedicated IPv4 on slot apps.** Dedicated IPv4 is paid. Slots get
  `shared_v4` and `v6` only. The single exception is the shared VPN hub
  (`skeler-vpn-hub`), which needs one dedicated IPv4 for inbound WireGuard UDP,
  OpenVPN UDP 1194 and OpenVPN TCP 443.
- **No always-on deploy Machines.** The workflow only builds and pushes images;
  it never runs `fly deploy`. The API creates one short-lived Machine per
  session, and the paid pool uses 512 MB machines while the free pool uses
  256 MB machines.
- **One live session per account.** The API enforces this across both Fly pools,
  and accounts queue on their pool's slots when they are full.
- **TTL + `auto_destroy` + reaper.** Fly Machines (and legacy Northflank
  services) are temporary; CI and docs must never create permanent ones.
- **Usage is metered and capped.** `MONTHLY_LAB_QUOTA_SECONDS` (default 40h) is
  enforced per account on paid sessions, `FLY_PAID_MONTHLY_POOL_HOURS` caps total
  SkelerSecurity org machine hours per calendar month, and
  `FLY_LAB_MONTHLY_POOL_HOURS` caps personal-org free Web hours inside the $5
  included credit. Set a Fly spend alert on both orgs as a backstop.

## Before-event runbook

Keep this short checklist next to the event:

1. **Raise the Fly limit request.** Ask Fly support to raise the SkelerSecurity
   org machine limit above the current 23 live lab Machines + hub. Until it is
   granted, plan the audience in waves of at most 23 concurrent sessions.
2. **Set the concurrency cap.** Confirm Render `PAID_MAX_CONCURRENT_SESSIONS=23`
   (or lower) and `FLY_PAID_MONTHLY_POOL_HOURS` covers the event hours
   (`waves × 2h`). The admin **Overview → Lab hosting** panel should show the
   cap, live count and monthly budget. If the event needs free accounts, start
   the time-boxed **Event override**; it expires on its own at the timestamp.
3. **Readiness check.** Start one paid/admin session and confirm it stays
   provisioning until the lab service and firewall are ready, then flips to
   `running` with a target IP. A failed launch must end `failed` with the machine
   destroyed and hub peer revoked — never a running session pointed at a dead
   lab.
4. **ISP matrix.** Before selling seats, test PTCL, Zong, Jazz and
   StormFiber/Nayatel with both Skeler VPN profiles: UDP 1194 and TCP 443
   handshake, data flow, packet loss and time-to-connect, plus UK/Saudi latency
   to `fra`.
5. **One profile end-to-end.** Download `skeler-vpn-udp.ovpn` (and the TCP
   profile) from the lab page once, import into OpenVPN Connect, keep it
   connected, start a lab, confirm the UI shows only `10.20.<slot>.10` (no
   `sslip.io`, no public **Open Terminal**), reach the lab service and submit
   the flag.
6. **Teardown.** Stop every test session and confirm `fly machines list` on the
   used slot apps is empty, hub `/healthz` session count is back to zero, the
   event override is cleared or expired, and no demo accounts or test rows are
   left behind.

## Troubleshooting

**A new session fails because the GHCR image is missing**
Re-run **Deploy Labs** to republish the tag. If the package is new, set its
visibility to public so the SkelerSecurity org can pull it.

**A paid session fails with an image-pull error**
The GHCR package is private or the tag is wrong. Make the package public in
GitHub package settings and verify `docker pull` works without logging in. Also
confirm `FLY_PAID_LAB_SLOTS` belong to the SkelerSecurity org that owns
`FLY_PAID_API_TOKEN`.

**Free account sees the upgrade prompt on a Network lab**
That is expected: free accounts get the personal Fly pool only for browser Web
labs (category `Web`, OS `web`) that play over a public HTTPS link. Network labs
need the paid pool and VPN; use the admin event override or a short Pro grant
for a demo (section 2). A free Web lab returns `503
free_lab_hosting_unavailable` when the personal pool is not configured.

**A paid/admin session returns `503 lab_hosting_unavailable`**
The API startup log lists `fly_paid_slots`, `fly_paid_region`, `fly_paid_ttl`
and `fly_paid_image`. Confirm `FLY_PAID_API_TOKEN`, `FLY_PAID_LAB_IMAGE` and
`FLY_PAID_LAB_SLOTS` are all set, that the token can manage the paid slot apps
in the SkelerSecurity org, and that the slot apps exist with shared IPv4 + IPv6.

**A free Web launch returns `503 free_lab_hosting_unavailable` or `free_pool_budget_reached`**
Confirm the personal pool is configured with `FLY_API_TOKEN`, `FLY_LAB_IMAGE`,
`FLY_LAB_SLOTS` (the `skeler-lab-slot-1..3` apps in the personal org, shared IPv4
+ IPv6) and that the startup log shows the free pool enabled. If it reports
`free_pool_budget_reached`, the personal org has used its
`FLY_LAB_MONTHLY_POOL_HOURS` (default 1600h/month) for this calendar month; the
guard resets on the 1st.

**The API says lab hosting is disabled**
Each pool requires its own token, image and slots. Removing one pool's variables
does not disable the other pool.

**Personal-org usage is rising**
Free Web sessions are expected on the personal org; the admin Hosting panel
shows free live sessions and the monthly guard. Any Machine found in that org
that is not from an active free Web session should be destroyed with
`fly machines list -a skeler-lab-slot-N` / `fly machine destroy`.

**A paid session comes back `queued` (HTTP 202) instead of `starting`**
The pool is at `PAID_MAX_CONCURRENT_SESSIONS` or all slots are busy. That is the
intended guard; the player sees "All lab seats are busy" and the queue promotes
automatically as sessions stop or expire. In the admin panel confirm the live
count against the cap. Do not raise the cap above ~23 until Fly raises the org
machine limit, or launches will fail with Fly `422`.

**A VPN lab launch fails with `503 vpn_hub_unavailable` or `vpn tunnel did not become ready`**
Confirm Render has `VPN_HUB_URL` and `VPN_HUB_CONTROL_TOKEN` and that the token
matches the hub's `VPN_HUB_CONTROL_TOKEN`. `curl -fsS
https://skeler-vpn-hub.fly.dev:8443/healthz` should report `endpointConfigured: true`;
the API startup log includes `vpn_hub`. If the hub was redeployed, confirm the
`vpn_hub_data` volume is mounted at `/data`, the dedicated IPv4 is still
attached, and `VPN_HUB_ENDPOINT` matches that address on port 51820.
`vpn tunnel did not become ready` also covers a lab whose service never became
ready before the handshake deadline; the launch destroys the machine, marks the
session failed and revokes the hub peer.

**OpenVPN profile download fails or the client never connects**
`GET /api/vpn/profiles` returns `502 vpn_profile_unavailable` when the hub
cannot issue profiles. Check `fly logs -a skeler-vpn-hub` for `openvpn-udp` /
`openvpn-tcp` startup lines and `[vpn-hub] player profile issued`; the hub
container must be able to create `/dev/net/tun` and reach `/data/openvpn`.
Confirm the dedicated IPv4 answers UDP 1194 and TCP 443, and that the player is
connected to the profile matching their network (UDP first, TCP 443 fallback).
The tunnel chip flips to **Connected** only while the account's certificate CN
appears in the OpenVPN status files.
