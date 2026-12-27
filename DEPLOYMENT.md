# Deploying the labs (SkelerSecurity Fly pool)

The lab runtime runs disposable Fly.io Machines in the SkelerSecurity
organisation only. There is no free Fly pool any more:

- **Paying accounts (premium, admin, Advance Labs)** use the SkelerSecurity org:
  pre-created slot apps, 512 MB Machines, Frankfurt, 90-minute TTL.
- **Free accounts** never run a hosted machine. Starting a hosted lab returns
  `403 upgrade_required` and the UI shows an upgrade prompt. The only exception
  is an admin-enabled, auto-expiring event override (section 2), which routes
  free accounts to the paid pool for a demo.

Routing fails closed: nothing falls back to a personal Fly org or to Northflank.
Legacy Northflank credentials are still read only so sessions created before the
Fly-paid cutover can be reaped and destroyed. The SkelerSecurity org also hosts
the shared WireGuard VPN hub (`skeler-vpn-hub`) used by every hosted lab; see
section 3.

The old personal-org apps (`skeler-lab-slot-1..3`) are retired and dormant. Do
not configure them on Render or connect that org to anything.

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
session, because each slot app runs one Machine at a time. A 50-user concurrent
demo needs about 50 paid slot apps listed in `FLY_PAID_LAB_SLOTS`. Use the
script instead of creating apps by hand; it is idempotent, allocates a **shared**
IPv4 plus IPv6 per app, refuses to continue if any slot app has a dedicated
IPv4, and prints `FLY_PAID_LAB_SLOTS`:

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
EVENT_PAID_OVERRIDE_MAX_MINUTES=480
VPN_HUB_URL=https://skeler-vpn-hub.fly.dev
VPN_HUB_CONTROL_TOKEN=<same token set on the hub, see section 3>
```

Lab runtime images are per-lab GHCR packages, so the SkelerSecurity org can
pull them directly. `FLY_PAID_LAB_IMAGE` is the pool default used only for a lab
without its own `runtime_image`. The pool requires all three of
`FLY_PAID_API_TOKEN`, `FLY_PAID_LAB_IMAGE` and `FLY_PAID_LAB_SLOTS`; leaving any
one unset keeps hosted lab sessions disabled. Paid/admin launches then return
`503 lab_hosting_unavailable`, and free accounts still get
`403 upgrade_required`.

Remove the retired personal-org variables from Render if present:
`FLY_API_TOKEN`, `FLY_LAB_IMAGE`, `FLY_LAB_SLOTS`, `FLY_LAB_REGION`,
`FLY_LAB_MEMORY_MB`, `FLY_LAB_CPUS`, `FLY_LAB_TTL_SECONDS`, `APP_TIER`. The two
shared knobs `FLY_LAB_START_TIMEOUT_SECONDS` and
`FLY_LAB_QUEUE_ESTIMATE_SECONDS` remain in use for the paid pool.

Lab sessions default to 90 minutes (`FLY_PAID_LAB_TTL_SECONDS=5400`).
`MONTHLY_LAB_QUOTA_SECONDS` is the fair-use ceiling per account per calendar
month (default 144000 = 40 hours). Usage is metered from actual machine uptime;
accounts at the ceiling get `403 quota_exceeded` until the counter resets.

`FLY_PAID_MONTHLY_POOL_HOURS` (default 200) is the aggregate paid-org safety
ceiling per calendar month across every account and live session. Set it to
the plan you are actually running:

- **200 hours** — the first 50-user event only (50 users × 2 hours = 100h fits).
- **400–500 hours** — a month with 8 events of 23 users × 2 hours (368h).
- **~4,800 hours** — 200 paying users at 20 hours each (4,000h), with headroom.

The per-account 40-hour quota remains the individual cap on top of this pool
ceiling. When the sum of machine uptime reaches the ceiling, the API refuses new
launches with `503 paid_pool_budget_reached` and pauses queue promotion; existing
sessions still expire at their TTL. Raise or lower it with your budget — the
admin Hosting panel shows used/cap hours live.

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

Free accounts get an upgrade prompt by default, so a 50-user university demo
runs on the paid pool through one of two supported paths. Both still need
enough paid slot apps for concurrency: each slot app runs one Machine, so create
about 50 paid slot apps with
`scripts/create-paid-slots.sh --org <slug> --count 50` and list them in
`FLY_PAID_LAB_SLOTS`.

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
slot app. Then clear the override and confirm a new free launch returns
`403 upgrade_required`.

### 3. Every lab over WireGuard (shared hub) and IPv4

Every hosted lab (the four terminal labs plus all web labs such as `apileak`,
`authbypass`, `pixelshop`, `filedrop`, `web-exposed-backup` and any future
catalogue lab) plays HackTheBox-style over one always-on WireGuard hub app,
`skeler-vpn-hub`, in the SkelerSecurity organisation. The hub owns
`10.20.0.0/16` (`wg0` on `10.20.0.1/32`) and serves a plain WireGuard `.conf`
for the player. The hub forward chain forwards only between each session's lab
peer and its player peer, so each student only reaches their own lab. Each
session Machine is a WireGuard client of the hub, and its lab service ports
listen on `10.20.<slot>.10`, where `<slot>` is the 1-based index of the paid
slot in `FLY_PAID_LAB_SLOTS`. The paired player peer is `10.20.0.<slot+1>`.

The player `.conf` sets `AllowedIPs = 10.20.0.0/16`, a split tunnel like
HackTheBox: only lab traffic routes through WireGuard while normal internet
stays on the player's default route. Isolation is enforced at the hub, not in
the `.conf`, so the player cannot use the tunnel to reach other students, the
hub itself, or the internet.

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
everything by default and accepts only each session's paired player↔lab IPs;
the input chain drops all `iifname "wg0"` traffic, so a student or lab can
never reach the hub itself, another student, or the internet. Each session's
pair gets a named nftables quota object (`VPN_HUB_PEER_BYTE_QUOTA`, default
2 GiB — the plan v7 2 GB egress allowance) shared by both directions of the
pair; once exceeded the kernel rule drops every packet for that session until
it stops or expires (hard cut-off). `GET /v1/sessions/{id}` reports
`quotaBytes`, `bytesUsed` and `quotaExceeded`. The lab Machine's own firewall
also allows egress only to its assigned player peer and the hub UDP port.

The dedicated IPv4 is required for inbound WireGuard UDP on port 51820; shared
IPv4 cannot route arbitrary UDP ports. It is the only dedicated address in the
system — do not allocate dedicated IPv4 to slot apps. Control traffic uses the
hub's HTTPS origin on TCP 443 (`https://skeler-vpn-hub.fly.dev`), handled by
the Fly proxy. The hub persists its WireGuard key and session registry on the
`vpn_hub_data` volume.

Then set the same token and URL on the Render API service (or `render.yaml`):

```sh
VPN_HUB_URL=https://skeler-vpn-hub.fly.dev
VPN_HUB_CONTROL_TOKEN=<the same token set on the hub>
```

Leaving `VPN_HUB_URL` or `VPN_HUB_CONTROL_TOKEN` unset keeps every lab launch
disabled with `503 vpn_hub_unavailable` instead of failing mid-launch.

At launch the API reserves the slot's addresses (`openlinevpn.Addresses`), calls
`POST /v1/sessions` on the hub with a per-session TTL (slot TTL + 15-minute
grace), passes `LAB_WG_IP`, `LAB_WG_PEER`, `LAB_WG_PRIVATE_KEY`,
`VPN_HUB_PUBLIC_KEY` and `VPN_HUB_ENDPOINT` to the Machine, waits for the hub to
report the lab WireGuard handshake, and stores the player's `.conf` in
`lab_sessions.vpn_conf` (migration `050_vpn_conf.sql`). On stop, expiry, failed
launch or reaper cleanup the API calls `DELETE /v1/sessions/{id}`; the hub also
expires stale sessions on its own TTL as a backstop and evicts an address if a
revoke was ever missed.

Because every lab Machine lives in the SkelerSecurity org with the hub, it dials
the hub's private 6PN IPv6 endpoint directly. The older public TCP relay branch
for the retired personal org is no longer used by the API; neither path changes
the player `.conf`.

The Machine bootstrap is chosen per lab (`openlinevpn.Spec`): `openline` uses the
stock node image + `init.sh`, the three multi-service labs use
`init_labs.sh`, and every other lab uses the generic `init_web.sh`, which works
on both Debian and Alpine images, installs `wireguard-tools`/`nftables`, starts
`/app/entrypoint.sh` or `/usr/local/bin/lab-entrypoint.sh` with only sanitized
env, drops the app to the `lab` user when present, allows only port 8080 over
`wg0`, and blocks egress except to the session's player peer and hub UDP port.
Lab images must therefore run as root at start (no `USER lab` in the Dockerfile)
so the bootstrap can configure `wg0` and nftables; rebuild the lab images with
the Deploy Labs workflow after changing a Dockerfile or bootstrap.

Player instructions: while a session is running, the lab page's **Download
WireGuard config** button saves `skeler-<slug>.conf` and shows the target IP
(`10.20.<slot>.10`). The API clears `vpnConf` as soon as the session is no
longer running.

1. Import the `.conf` into any WireGuard client and connect (only
   `10.20.0.0/16` routes through the tunnel).
2. OpenLine: `telnet 10.20.<slot>.10 2323`, sign in as `operator` / `operator`.
3. AnonDrop: `ftp 10.20.<slot>.10 2121` (anonymous) or `http://10.20.<slot>.10:8080`.
4. MemoryLeak: `redis-cli -h 10.20.<slot>.10 -p 6379` or `http://10.20.<slot>.10:8080`.
5. Lightsaber: `http://10.20.<slot>.10:8080` (services 22, 2222, 9000, 9100 are
   also reachable over the WireGuard address).
6. Every other lab: `nmap -sT -p- 10.20.<slot>.10` and start with
   `http://10.20.<slot>.10:8080`.
   All service ports are reachable only over the WireGuard address and only from
   the player's own peer; the hub forward chain drops every other pair.

Consequences for the paid org:

- Slot apps need **shared IPv4 + IPv6** only. The dedicated IPv4 attaches to
  the hub app, not to any slot. Shared IPv4 and IPv6 do not create per-app
  charges; `scripts/create-paid-slots.sh` allocates only shared v4 + v6 and
  fails if a dedicated v4 appears.
- Fixed hosting with Vercel Free: hub 256 MB `fra` $2.53 + dedicated IPv4
  $2.00 + hub volume ~$0.15 + paid database $6.00 + domain amortised $0.90 +
  Vercel Free $0 = **~$11.58/month (~PKR 3,210)**, so break-even drops from
  ~15 paying users to **~6 paying users**. If Vercel Pro ($20) is added later,
  fixed hosting returns to **~$31.58/month** and break-even to ~15. Machine
  hours flow through `FLY_PAID_MONTHLY_POOL_HOURS`.
- Size `FLY_PAID_LAB_SLOTS` to the concurrency you need: each slot app runs one
  Machine, so a 50-user concurrent demo needs about 50 paid slot apps. This is
  for the demo only; after it, refactor lab hosting to **one paid app running
  many Machines** (one Machine per session) before scaling to 200 paying users.

Before pricing Standard, measure latency from Pakistan, UK and Saudi
Arabia against the `fra` hub/slots. Frankfurt is closer to UK/Saudi but may be
slower than Singapore for Pakistan; adjust `FLY_PAID_LAB_REGION` and the hub
region together if the numbers justify it.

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
```

A normal result is `shared_v4` + `v6` on each slot app and zero Machines when
no one is using a lab.

Then test one free account:

1. Sign in as a free (non-premium, non-admin) account and start any hosted lab.
2. Confirm the API returns `403 upgrade_required` and the UI shows the upgrade
   prompt without creating a session row.

Then test one paid session:

1. Sign in as a premium account or an admin and start `web-exposed-backup`.
2. The response should be `running` immediately, not `queued`, and the machine
   should live in the SkelerSecurity org.
3. Confirm the flag, submit it, and stop the session.
4. Confirm the Machine disappears from `fly machines list -a skeler-paid-slot-1`
   (or whichever paid slot it used).

Then verify the shared VPN hub and a VPN lab:

1. `curl -fsS https://skeler-vpn-hub.fly.dev/healthz` should report
   `status: ok` and `endpointConfigured: true`.
2. Start `openline` as a paid account (or as a free account with the event
   override active). The response should be `running`, with `internalIp`
   `10.20.<slot>.10`, `url` empty, and `vpnConf` populated. The lab page offers
   **Download WireGuard config** instead of **Open Terminal**.
3. Import `skeler-openline.conf` into a WireGuard client, connect, and run
   `telnet 10.20.<slot>.10 2323`; sign in as `operator` / `operator` and read
   the flag. Submit it on the lab page.
4. Confirm isolation: a second VPN session gets a different lab address
   (`10.20.<next>.10`) and cannot reach the first lab's address. From the
   first session confirm `10.20.0.1`, the hub control port and the internet
   are unreachable (`ping 10.20.0.1` and `curl example.com` fail), and from
   the lab Machine confirm only the assigned player peer (`LAB_WG_PEER`) is
   reachable for a reverse shell.
5. Confirm the per-session quota: `GET /v1/sessions/{id}` on the hub reports
   `quotaBytes`, `bytesUsed` and `quotaExceeded`, and with a low
   `VPN_HUB_PEER_BYTE_QUOTA` test limit traffic hard-drops once the quota is
   exceeded.
6. Stop the first session and confirm the Machine disappears from
   `fly machines list -a <slot>`, the hub `/healthz` session count drops, and
   the next session can reuse that slot address.
7. Repeat on `lightsaber` to confirm the heavy 512 MB lab starts on the hub
   path. Let one session expire (or stop it) and confirm the reaper/API revoke
   removes its hub peer.
8. Confirm billing stays on the SkelerSecurity org: every launch uses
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

- **SkelerSecurity org only.** No personal Fly org, no free pool, no Northflank
  for new sessions. Every hosted machine bills the org; free accounts get an
  upgrade prompt unless an admin event override is active.
- **No dedicated IPv4 on slot apps.** Dedicated IPv4 is paid. Slots get
  `shared_v4` and `v6` only. The single exception is the shared VPN hub
  (`skeler-vpn-hub`), which needs one dedicated IPv4 for inbound WireGuard UDP.
- **No always-on deploy Machines.** The workflow only builds and pushes images;
  it never runs `fly deploy`. The API creates one short-lived Machine per
  session, and the paid pool uses 512 MB machines.
- **One live session per account.** The API enforces this across the paid pool,
  and accounts queue on the paid slots when they are full.
- **TTL + `auto_destroy` + reaper.** Fly Machines (and legacy Northflank
  services) are temporary; CI and docs must never create permanent ones.
- **Usage is metered and capped.** `MONTHLY_LAB_QUOTA_SECONDS` (default 40h) is
  enforced per account, and `FLY_PAID_MONTHLY_POOL_HOURS` caps total org machine
  hours per calendar month. Set a Fly spend alert on the org as a backstop.

## Troubleshooting

**A new session fails because the GHCR image is missing**
Re-run **Deploy Labs** to republish the tag. If the package is new, set its
visibility to public so the SkelerSecurity org can pull it.

**A paid session fails with an image-pull error**
The GHCR package is private or the tag is wrong. Make the package public in
GitHub package settings and verify `docker pull` works without logging in. Also
confirm `FLY_PAID_LAB_SLOTS` belong to the SkelerSecurity org that owns
`FLY_PAID_API_TOKEN`.

**Free account sees the upgrade prompt on a hosted lab**
That is expected: free accounts start no hosted machines. Use the admin event
override or a short Pro grant for a demo (section 2).

**A paid/admin session returns `503 lab_hosting_unavailable`**
The API startup log lists `fly_paid_slots`, `fly_paid_region`, `fly_paid_ttl`
and `fly_paid_image`. Confirm `FLY_PAID_API_TOKEN`, `FLY_PAID_LAB_IMAGE` and
`FLY_PAID_LAB_SLOTS` are all set, that the token can manage the paid slot apps
in the SkelerSecurity org, and that the slot apps exist with shared IPv4 + IPv6.
Leave the retired `FLY_API_TOKEN`/`FLY_LAB_*` personal-org variables unset.

**The API says lab hosting is disabled**
All three paid-pool variables must be non-empty. Removing the personal-org
variables alone does not disable the paid pool.

**Free-plan usage is rising with no sessions**
The retired personal org should have no Machines at all. Check that org's apps
with `fly machines list` and destroy any leftover smoke-test Machine; the API
no longer creates any there.

**A VPN lab launch fails with `503 vpn_hub_unavailable` or `vpn tunnel did not become ready`**
Confirm Render has `VPN_HUB_URL` and `VPN_HUB_CONTROL_TOKEN` and that the token
matches the hub's `VPN_HUB_CONTROL_TOKEN`. `curl -fsS
https://skeler-vpn-hub.fly.dev/healthz` should report `endpointConfigured: true`;
the API startup log includes `vpn_hub`. If the hub was redeployed, confirm the
`vpn_hub_data` volume is mounted at `/data`, the dedicated IPv4 is still
attached, and `VPN_HUB_ENDPOINT` matches that address on port 51820.
