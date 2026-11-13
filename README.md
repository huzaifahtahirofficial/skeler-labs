# Skeler Labs

The SkelerSecurity **Labs Platform** — a catalog of offensive-security training operations with a
blood-and-bone interface. Skeler Labs does **not** host lab infrastructure. Every catalog entry is
one of three delivery types:

| Delivery | What the platform does | XP |
| --- | --- | --- |
| **Download** | Serves the artifact (or redirects to an external URL) and tracks completion | 0 |
| **Hosted** | Launches a third-party or self-hosted vulnerable site in a new tab | 0 |
| **Challenge** | Accepts a `SKLER{...}` flag, verifies a SHA-256 hash, awards points | lab-defined |

Completed downloads and hosted labs still count toward track progress and clearance; they simply do
not inflate the XP ladder.

- **API:** Go 1.24, stdlib `net/http`, `pgx/v5`
- **Database:** Neon Postgres (auto-migrating on boot)
- **Frontend:** static HTML/CSS/JS, no build step
- **Deploy:** Render (API) + Vercel (frontend)

---

## Repository layout

```
.
├── api/                      Go API
│   ├── cmd/api/              HTTP server entrypoint
│   ├── cmd/migrate/          standalone migration runner
│   ├── internal/config/      env + .env loader
│   ├── internal/httpapi/     routes, CORS, rate limiting, handlers
│   ├── internal/store/       queries, XP/level/streak logic, response models
│   ├── internal/migrate/     embedded SQL runner
│   ├── migrations/           001_init.sql schema, 002_seed.sql demo catalog
│   └── .env.example
├── web/                      static frontend (deploy this directory)
│   ├── index.html            dashboard
│   ├── labs.html             catalog (grid/table, filters, URL sync)
│   ├── lab.html              lab detail
│   ├── tracks.html           learning tracks
│   ├── leaderboard.html      board + personal dossier
│   ├── about.html            platform/API reference
│   ├── config.js             runtime config (API base URL, demo flag)
│   └── assets/               css/app.css and js/{core,shell,...}.js
├── render.yaml               Render blueprint
└── .gitignore
```

---

## Quick start (local)

### 1. Prerequisites

- Go **1.24+**
- A Neon project (or any Postgres 14+). The free Neon tier is enough.
- Python 3 or Node for the static file server

### 2. Configure the API

```powershell
cd api
Copy-Item .env.example .env
```

Edit `api/.env` and set the **pooled** Neon connection string:

```ini
DATABASE_URL=postgresql://USER:PASSWORD@ep-xxxx-pooler.REGION.aws.neon.tech/skeler_labs?sslmode=require
ALLOWED_ORIGINS=http://localhost:3000,http://127.0.0.1:3000
APP_ENV=development
AUTO_MIGRATE=true
PORT=8080
```

The pooled host ends in `-pooler.<region>.aws.neon.tech`. Direct (non-pooled) connections also work
locally but will exhaust Neon's connection limit faster on Render.

### 3. Run the API

```powershell
cd api
go run ./cmd/api
```

On first boot with `AUTO_MIGRATE=true` the server applies `001_init.sql` and `002_seed.sql`, then
listens on `http://localhost:8080`. Verify:

```powershell
curl http://localhost:8080/api/health
# {"database":"up","environment":"development","status":"ok",...}
```

To run migrations without starting the server:

```powershell
go run ./cmd/migrate
```

### 4. Serve the frontend

From the repository root:

```powershell
python -m http.server 3000 --directory web
```

Open **http://localhost:3000**. `web/config.js` already points at `http://localhost:8080`.

> Any static server works, but it must run on port `3000` (or `5500`) unless you also add its origin
> to `ALLOWED_ORIGINS`.

---

## Demo catalog

Five disposable labs are seeded so every flow can be exercised end to end:

| Slug | Title | Type | Difficulty | XP |
| --- | --- | --- | --- | --- |
| `phantom-gateway` | Phantom Gateway | hosted — OWASP Juice Shop public demo | easy | 0 |
| `academy-gauntlet` | Academy Gauntlet | hosted — PortSwigger Web Security Academy | medium | 0 |
| `skelera-vm` | Skelera VM | download — placeholder OVA manifest | medium | 0 |
| `rotwood-docker` | Rotwood Docker | download — placeholder Compose manifest | easy | 0 |
| `bone-vault` | Bone Vault | challenge — live demo flag | hard | 150 |

### Demo flag

```
SKLER{b0ne_v4ult_0p3n}
```

It is stored only as a SHA-256 hash (`71b3a9…2f6c44`) in `002_seed.sql`. This flag exists for testing
and is intentionally public. Replace it before the catalog goes live.

Placeholder downloads are generated manifests, clearly labelled as demo artifacts — they are not
real virtual appliances.

---

## Identity and progress

There is no login yet. The frontend creates a per-device identifier (`sk_<uuid>`) in `localStorage`
under `skeler.client.id` and sends it as the `X-Client-Id` header. The API derives a handle such as
`agent_3f9a1c` from the tail of that ID.

- **XP** comes from challenge flags only.
- **Challenges:** `POST /api/labs/{slug}/submit` verifies the flag hash and awards the lab's points once.
- **Downloads / hosted:** `POST /api/labs/{slug}/complete` records a 0-XP solve once. It clears track
  steps and clearance but does not award XP.
- **Levels:** `level = floor(sqrt(xp / 40)) + 1`; ranks are Initiate (1), Operator (4), Specialist (7),
  Phantom (10), Skeler Elite (15).
- **Streak:** consecutive ISO weeks with at least one solve.
- **Leaderboard:** seeded operators plus the current client, sorted by XP.

Client IDs are public identifiers, not credentials. Anyone who knows an ID can read that client's
progress. Do not treat XP as authoritative until real authentication is added.

---

## API reference

Base URL: `http://localhost:8080` locally, or your Render URL.

All responses are JSON. Errors use `{"error":{"code":"...","message":"..."}}`.

| Method | Path | Header | Description |
| --- | --- | --- | --- |
| `GET` | `/` | — | Service index and route list |
| `GET` | `/api/health` | — | Liveness plus database status |
| `GET` | `/api/stats` | — | Catalog totals (`total`, `downloads`, `hosted`, `challenges`, `pointsAvailable`) |
| `GET` | `/api/labs` | optional | Filtered catalog list |
| `GET` | `/api/labs/{slug}` | optional | Full lab detail (`X-Client-Id` marks `solved`) |
| `GET` | `/api/labs/{slug}/download` | — | `302` to the artifact, or a labelled demo manifest |
| `POST` | `/api/labs/{slug}/submit` | **required** | Submit a challenge flag |
| `POST` | `/api/labs/{slug}/complete` | **required** | Mark a download/hosted lab complete |
| `GET` | `/api/tracks` | optional | Tracks with per-lab solve state |
| `GET` | `/api/profile` | **required** | XP, level, rank, streak, solved labs |
| `GET` | `/api/leaderboard` | optional | Top 8 seeded operators plus the current client's `you` row |

### List parameters (`GET /api/labs`)

| Param | Values |
| --- | --- |
| `type` | `download`, `hosted`, `challenge` |
| `difficulty` | `very-easy`, `easy`, `medium`, `hard`, `insane` |
| `os` | free text (`web`, `linux`, `windows`, …) |
| `q` | title / tagline / category search |
| `track` | track slug |
| `sort` | `newest` (default), `points`, `rating`, `az` |
| `limit` | 1–100, default 50 |
| `offset` | pagination offset |

### Examples

```bash
# Catalog
curl "http://localhost:8080/api/labs?type=challenge"

# Profile for a device
curl -H "X-Client-Id: sk_0123456789abcdef" http://localhost:8080/api/profile

# Submit a flag
curl -X POST -H "Content-Type: application/json" \
  -H "X-Client-Id: sk_0123456789abcdef" \
  -d '{"flag":"SKLER{b0ne_v4ult_0p3n}"}' \
  http://localhost:8080/api/labs/bone-vault/submit

# Mark a download lab complete
curl -X POST -H "X-Client-Id: sk_0123456789abcdef" \
  http://localhost:8080/api/labs/skelera-vm/complete
```

Limits and validation:

- `X-Client-Id` must match `^[A-Za-z0-9_-]{8,64}$`.
- Flag submissions are rate limited to **8 attempts per minute per client** (in-memory, per instance).
- Flags are compared with a constant-time SHA-256 comparison after trimming whitespace.
- CORS allows the origins in `ALLOWED_ORIGINS`, including `https://*.vercel.app` patterns.

---

## Creating real labs

Labs live in the `labs` table. The `lab_type` decides which delivery columns are required
(`download_format`, `hosted_url`, or `flag_sha256`). `download_url`, `hosted_url`, and `flag_sha256`
are opaque to the frontend except through the API.

### Download lab

```sql
insert into labs (
  slug, title, tagline, description, lab_type, difficulty, os, category,
  points, rating, featured, is_demo,
  download_url, download_format, download_size_mb, download_sha256
) values (
  'my-vm', 'My VM', 'Short hook.', 'Full brief in Markdown-ish plain text.',
  'download', 'medium', 'linux', 'Privilege Escalation',
  0, 0, false, false,
  'https://cdn.example.com/my-vm.ova', 'OVA', 2140,
  'sha256-of-the-artifact-if-you-have-it'
);
```

`GET /api/labs/my-vm/download` redirects to `download_url` when it starts with `http://` or
`https://`. A `demo:` URL or an empty URL produces a placeholder manifest instead, which is useful
for staging.

### Hosted lab

```sql
insert into labs (
  slug, title, tagline, description, lab_type, difficulty, os, category,
  points, rating, featured, is_demo,
  hosted_url, hosted_provider
) values (
  'my-web-lab', 'My Web Lab', 'Short hook.', 'Full brief.',
  'hosted', 'easy', 'web', 'Web App',
  0, 0, false, false,
  'https://lab.example.com', 'Internal lab cluster'
);
```

The detail page shows a **Launch lab** button that opens `hosted_url` in a new tab, plus a
**Mark complete** action.

### Challenge lab

Generate the hash (exact flag, no trailing newline):

```powershell
# PowerShell
$bytes = [Text.Encoding]::UTF8.GetBytes('SKLER{my_real_flag}')
([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes)) -replace '-','').ToLower()
```

```bash
# bash
printf %s 'SKLER{my_real_flag}' | sha256sum
```

```sql
insert into labs (
  slug, title, tagline, description, lab_type, difficulty, os, category,
  points, rating, featured, is_demo,
  flag_sha256
) values (
  'my-challenge', 'My Challenge', 'Short hook.', 'Full brief.',
  'challenge', 'hard', 'linux', 'Digital Forensics',
  150, 0, false, false,
  'your-lowercase-hex-sha256'
);

insert into lab_hints (lab_id, position, body)
select id, 1, 'First nudge, never the answer.' from labs where slug = 'my-challenge';
insert into lab_hints (lab_id, position, body)
select id, 2, 'Second nudge.' from labs where slug = 'my-challenge';
```

Hints are ordered by `position`. Points are awarded exactly once per client and lab.

### Track membership

```sql
insert into track_labs (track_id, lab_id, position)
select t.id, l.id, 3
from tracks t, labs l
where t.slug = 'recon-fundamentals' and l.slug = 'my-web-lab';
```

Tracks are defined in the `tracks` table (`slug`, `title`, `tagline`, `description`, `difficulty`,
`icon`, `accent`, `sort_order`). Icons are names understood by `web/assets/js/core.js`.

### Replacing the demo catalog

```sql
-- Removes demo labs and their hints/track links/solves (cascade).
delete from labs where is_demo = true;
```

Then set `demo: false` in `web/config.js` so the demo chip and demo-specific copy disappear, and
redeploy the frontend. The API is catalog-agnostic — no code changes are required.

> Seeded labs use `on conflict (slug) do update`, so re-running `002_seed.sql` refreshes them rather
> than duplicating. Once you delete them, restarting with `AUTO_MIGRATE=true` will re-seed them.
> For production, set `AUTO_MIGRATE=false` after the first boot, or remove `002_seed.sql` from the
> embedded set before shipping your real catalog.

---

## Deployment

### 1. Neon

1. Create a project (the reference deployment uses `aws-ap-southeast-1`).
2. Create a database named `skeler_labs`.
3. Copy the **pooled** connection string and keep `?sslmode=require`.
4. Optionally create a dedicated role instead of using the default owner.

Migrations run automatically on the first API boot when `AUTO_MIGRATE=true`.

### 2. Render (API)

`render.yaml` is a ready blueprint:

- root directory: `api`
- build: `go build -trimpath -o bin/skeler-api ./cmd/api`
- start: `./bin/skeler-api`
- health check: `/api/health`
- region: Singapore, free plan

Steps:

1. Push this repository to GitHub.
2. In Render: **New → Blueprint**, select the repo, apply `render.yaml`.
3. Set the secret **`DATABASE_URL`** to the Neon pooled string when prompted.
4. Update **`ALLOWED_ORIGINS`** with your real Vercel domain (the blueprint ships with
   `https://skelerlabs.vercel.app,https://*.vercel.app` plus localhost).
5. Deploy, then confirm `https://<service>.onrender.com/api/health` returns `"database":"up"`.

Free Render services sleep after inactivity; the first request after sleep can take ~30–60 seconds.
The frontend shows an offline state while the API wakes.

### 3. Vercel (frontend)

1. In Vercel: **Add New → Project**, import the same repository.
2. Set **Root Directory** to `web`.
3. Framework preset: **Other**. No build command, no output directory (serve the folder as-is).
4. Edit `web/config.js` before deploying, or immediately after:

   ```js
   apiBase: "https://skeler-labs-api.onrender.com",
   demo: true, // false once real labs are live
   season: "Season 01",
   ```

5. Deploy. `vercel.json` provides clean URLs, `/lab/:slug` and `/tracks/:slug` rewrites, cache
   headers, and basic security headers.
6. Add the final Vercel domain to `ALLOWED_ORIGINS` on Render and redeploy the API if CORS blocks
   requests.

You can also run a page against a different API without redeploying by appending `?api=` to its URL
(for example `https://labs.example.com/?api=https://staging-api.example.com`). This is a per-page
override, useful for quick checks; `web/config.js` remains the source of truth.

---

## Operations

- **Health:** `GET /api/health` reports process status and database reachability.
- **Logs:** structured JSON via `log/slog` on stdout.
- **Graceful shutdown:** SIGINT/SIGTERM with a 10-second drain.
- **Connection pool:** max 6 connections, 5-minute idle timeout, 30-minute lifetime.
- **Migrations:** embedded in the binary; `cmd/migrate` applies them without serving traffic.
- **Rate limits:** in-memory, per API instance. If you run multiple instances, move the limiter to
  a shared store.

## Security notes

- This is a training catalog, not a multi-tenant auth system. Client IDs are bearer-like handles
  stored in `localStorage`; there are no passwords or sessions yet.
- Never store live flags in plaintext. Only `flag_sha256` is read by the submit path.
- Hosted labs launch third-party sites in a new tab. Review those providers' terms before linking
  them from a commercial catalog.
- Keep `api/.env` out of version control (it is already ignored). Render and Vercel should hold
  secrets in their dashboards.
- Put Cloudflare or another WAF in front of the API if the catalog becomes public and abuse-prone;
  the built-in limiter is intentionally simple.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `DATABASE_URL is required` | `api/.env` is missing or you started the binary from the wrong directory. Run from `api/`. |
| `database unreachable` | Use the pooled Neon host, keep `sslmode=require`, and check the project is awake. |
| Frontend shows **Catalog offline** | API not running, wrong `apiBase`, or origin missing from `ALLOWED_ORIGINS`. |
| CORS error in the console | Add the exact frontend origin to `ALLOWED_ORIGINS` and redeploy the API. |
| Flag always rejected | Hash must be lowercase hex of the exact trimmed flag, with no trailing newline. |
| Demo labs reappear after deletion | `AUTO_MIGRATE=true` re-runs `002_seed.sql`; set it to `false` or drop the seed migration. |
| Render cold start | Free instances sleep; the first request can take up to a minute. |
