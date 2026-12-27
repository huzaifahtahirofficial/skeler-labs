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
- **Database:** Prisma Postgres (auto-migrating on boot)
- **Frontend:** static HTML/CSS/JS, no build step
- **Deploy:** Render (API) + Vercel (frontend)

**Live:** https://skelerlabs.vercel.app · API https://skeler-labs-api-skully.onrender.com (`/api/health`)

---

## Repository layout

```
.
├── api/                      Go API
│   ├── cmd/api/              HTTP server entrypoint
│   ├── cmd/migrate/          standalone migration runner
│   ├── internal/config/      env + .env loader
│   ├── internal/httpapi/     routes, auth middleware, CORS, rate limiting, handlers
│   ├── internal/store/       queries, auth/session queries, XP/level/streak logic, models
│   ├── internal/migrate/     embedded SQL runner
│   ├── migrations/           001_init.sql, 002_seed.sql, 003_auth.sql (users + sessions)
│   └── .env.example
├── web/                      static frontend (deploy this directory)
│   ├── login.html            sign in / create account
│   ├── reset-password.html   request a reset link / set a new password
│   ├── index.html            dashboard
│   ├── labs.html             catalog (grid/table, filters, URL sync)
│   ├── lab.html              lab detail
│   ├── tracks.html           learning tracks
│   ├── leaderboard.html      board + personal dossier
│   ├── account.html          profile, handle, password, sessions
│   ├── about.html            platform/API reference
│   ├── admin.html            role-gated admin portal
│   ├── config.js             runtime config (API base URL, demo flag)
│   └── assets/               css/app.css and js/{core,shell,admin,...}.js
├── render.yaml               Render blueprint
└── .gitignore
```

---

## Quick start (local)

### 1. Prerequisites

- Go **1.24+**
- A Postgres 14+ database (the reference deployment uses Prisma Postgres).
- Python 3 or Node for the static file server

### 2. Configure the API

```powershell
cd api
Copy-Item .env.example .env
```

Edit `api/.env` and set the **pooled** Prisma Postgres connection string:

```ini
DATABASE_URL=postgresql://USER:PASSWORD@pooled.db.prisma.io:5432/skeler_labs?sslmode=require
ALLOWED_ORIGINS=http://localhost:3000,http://127.0.0.1:3000
ADMIN_TOKEN=replace-with-a-long-random-token
BOOTSTRAP_ADMIN_EMAIL=admin@example.com
BOOTSTRAP_ADMIN_PASSWORD=change-this-before-first-boot
APP_ENV=development
AUTO_MIGRATE=true
PORT=8080
```

`ADMIN_TOKEN` is an optional automation token for `/api/admin/*`. Real administration uses an
account with the `admin` role.

Mail is optional locally. Without `SMTP_*` the API logs and skips transactional email; to receive
verification and payment mail while developing, set `PUBLIC_WEB_URL`, `MAIL_FROM`, and the
`SMTP_HOST`/`SMTP_PORT`/`SMTP_USER`/`SMTP_PASS` pair from [step 4](#4-email-verification-and-payments).

Phone verification is optional and off by default (`PHONE_VERIFICATION_REQUIRED=false`). Verifying a
US or Canada (+1) number adds 7 days of Pro through Pingram; with no `PINGRAM_API_KEY` the
development server writes the six-digit code to its log instead of sending an SMS, so the flow can
still be exercised. New registrations are limited to Gmail, `skelersecurity.com`, `.edu.pk` and
`.edu.in` addresses — existing accounts are never re-checked. See
[step 5](#5-phone-verification-pingram).

On startup the API creates the `BOOTSTRAP_ADMIN_*` account if it does not exist and promotes it to
`admin` if it already exists. **The password is only used at creation time; restarting never resets
it.** If those variables are unset the defaults in `internal/config` apply — set explicit values
before deploying to production.

The pooled host ends in `pooled.db.prisma.io`. Direct (non-pooled) connections also work
but can exhaust the database connection limit faster on Render.

### 3. Run the API

```powershell
cd api
go run ./cmd/api
```

On first boot with `AUTO_MIGRATE=true` the server applies `001_init.sql`, `002_seed.sql` and
`003_auth.sql`, creates the bootstrap administrator, then listens on `http://localhost:8080`. Verify:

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

Open **http://localhost:3000** and sign in. `web/config.js` already points at
`http://localhost:8080`.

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

## Accounts, sessions and progress

Create an account from `login.html` with an email, a password (8–72 bytes) and an optional handle.
Passwords are bcrypt-hashed. Signing in returns a 32-byte session token once; the browser stores it
under `skeler.session` and sends it as `Authorization: Bearer <token>`. The database stores only the
SHA-256 hash of the token in `sessions`, with a 30-day expiry.

- **Client binding:** every account owns a stable `client_id` (`sk_<32 hex>`). A new account adopts the
  browser's anonymous id when it is unclaimed, and signing in merges solves and staged flags earned
  before login into the account. Solve, XP, streak and leaderboard queries key off that ID, so progress
  follows the account across devices.
- **Roles:** `member` and `admin`. Administrators manage the catalog and the account directory.
  Suspending an account revokes all of its sessions immediately.
- **XP** comes from challenge flags only.
- **Challenges:** `POST /api/labs/{slug}/submit` verifies the flag hash and awards the lab's points once.
- **Downloads / hosted:** `POST /api/labs/{slug}/complete` records a 0-XP solve once. It clears track
  steps and clearance but does not award XP.
- **Levels:** reaching level L takes `25·(L−1)² + (L−1)³` XP in total — 26 XP for level 2, 2,754 for
  level 10, 177,674 for level 50. The curve steepens with every level, so the high ranks stay rare.
- **Ranks:** each rank upgrades at three milestone levels (grades I, II, III): Newbie 1/3/5, Prowler
  8/11/14, Breaker 18/22/26, Operator 31/36/41, Reaper 47/53/59, Ghost 66/73/80, Revenant 88/96/104,
  Elite 113/125/140. Elite is shown with its global board position (`Elite #37`).
- **Streak:** consecutive ISO weeks with at least one solve.
- **Leaderboard:** real active accounts only, ranked by the XP recorded in `solves` (top 8 plus your
  row). The seeded demo operators were retired by migration `009`.
- **Phone verification (optional):** an account may link one number with a six-digit one-time code
  (ten-minute lifetime, stored as a bcrypt hash). Verification is only offered for US and Canada
  (+1) numbers because Pingram delivers nowhere else; any other number returns
  `422 phone_region_unsupported`. Confirming the number grants 7 days of Pro unless the
  account already has paid time. Starting a machine does **not** require a phone. A number can be
  verified on only one account, and an unverified claim is released when another account proves it,
  so a typo or a squatter cannot lock the real owner out. Codes are sent through Pingram (see
  [step 5](#5-phone-verification-pingram)).
- **Sign-up email domains:** new registrations must use Gmail (`gmail.com`/`googlemail.com`),
  `skelersecurity.com`, `.edu.pk` or `.edu.in`; anything else returns `422 email_domain_not_allowed`.
  The check runs at registration only, so every existing account keeps signing in.
- **Plans:** `free`, `pro` and `squad` live on `users.plan_tier` with `payment_status`
  (`none`/`pending`/`active`/`rejected`) and `subscription_ends_at`. Paid access changes only after
  an administrator approves a receipt; Squad approval also mints two one-time friend codes that each
  grant 30 days of Pro. A verified US/Canada number adds a free 7-day Pro grant without a receipt.
  Paid lab time is metered per calendar month and capped at 40 hours
  (`403 quota_exceeded`). Every hosted machine runs in the SkelerSecurity Fly org for paying
  accounts and admins; free accounts get `403 upgrade_required` on hosted labs (the only exception
  is an admin-enabled event window). Legacy `plan='premium'` and
  `plan_expires_at` stay in sync for the older voucher flow.
- **Rate limits:** registration 10 requests / 10 minutes per IP; login 10 / 5 minutes per IP+email.
  OTP sends are capped at 5 per 10 minutes per account (15 per hour per IP) and code checks at 8 per
  10 minutes; upgrade requests at 4 per hour.
- **Completion card:** finishing a lab opens a 1200×630 share card (operator handle, lab, XP, streak)
  rendered on a canvas, with **Download PNG**, a LinkedIn share link and a copyable caption.
- **Password changes** revoke every other session; the current session survives.

Profile, solve, submit and complete routes require a valid session. Catalog reads remain public.

---

## API reference

Base URL: `http://localhost:8080` locally, or your Render URL.

All responses are JSON. Errors use `{"error":{"code":"...","message":"..."}}`.

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/` | – | Service index and route list |
| `GET` | `/api/ping` | – | Dependency-free liveness probe (never touches Postgres) |
| `GET` | `/api/health` | – | Liveness plus database status |
| `GET` | `/api/stats` | — | Catalog totals (`total`, `downloads`, `hosted`, `challenges`, `pointsAvailable`) |
| `GET` | `/api/labs` | optional | Filtered catalog list |
| `GET` | `/api/labs/{slug}` | optional | Full lab detail (bearer token marks `solved`) |
| `GET` | `/api/labs/{slug}/download` | — | `302` to the artifact, or a labelled demo manifest |
| `POST` | `/api/auth/register` | — | Create an account (Gmail, skelersecurity.com, .edu.pk or .edu.in only); returns a session |
| `POST` | `/api/auth/login` | — | Exchange email + password for a session |
| `POST` | `/api/auth/logout` | **bearer** | Revoke the current session |
| `GET` | `/api/auth/me` | **bearer** | Current account and role |
| `PATCH` | `/api/auth/profile` | **bearer** | Change the public handle |
| `POST` | `/api/auth/password` | **bearer** | Rotate password, revoke other sessions |
| `POST` | `/api/auth/verify-email` | — | Consume a one-time verification token |
| `POST` | `/api/auth/verification/resend` | **bearer** | Send a fresh verification link (3 per 15 min) |
| `POST` | `/api/auth/password/forgot` | — | Email a single-use reset link (generic answer; 8 per 15 min per IP) |
| `POST` | `/api/auth/password/reset` | — | Consume a reset link, set a new password and revoke every session |
| `POST` | `/api/auth/send-otp` | **bearer** | Send a six-digit code to a US/Canada number; re-sending for an already-verified number answers `alreadyVerified` |
| `POST` | `/api/auth/verify-otp` | **bearer** | Check the code and mark the number verified |
| `POST` | `/api/subscription/request-upgrade` | **bearer** | Submit a manual upgrade with a receipt (multipart `screenshot` or JSON `screenshotUrl`) |
| `GET` | `/api/subscription/requests` | **bearer** | The account's upgrade requests, current tier, payment status and squad codes |
| `GET` | `/api/subscription/squad-invites` | **bearer** | Friend codes minted for the signed-in Squad owner |
| `POST` | `/api/labs/{slug}/submit` | **bearer** | Submit a challenge flag |
| `POST` | `/api/labs/{slug}/complete` | **bearer** | Mark a download/hosted lab complete |
| `GET` | `/api/tracks` | optional | Tracks with per-lab solve state |
| `GET` | `/api/profile` | **bearer** | XP, level, rank, streak, solved labs |
| `GET` | `/api/leaderboard` | optional | Top 8 real accounts plus your `you` row |
| `GET` | `/api/onboarding` | — | Active onboarding flash cards in deck order |
| `GET` | `/api/admin/users` | **admin** | Account directory with XP, solves and session counts |
| `PATCH` | `/api/admin/users/{id}` | **admin** | Change a role or suspend/activate an account |

### Admin endpoints

Every `/api/admin/*` route accepts either a signed-in account with `role=admin` or the optional
`ADMIN_TOKEN` automation token sent as `Authorization: Bearer $ADMIN_TOKEN`. With neither a valid
session nor a configured token the routes return `401 unauthorized`; a suspended account gets
`403 account_suspended`.

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/admin/session` | Validate the token; returns version and environment |
| `GET` | `/api/admin/labs` | Every lab including drafts, plus `tracks` and an `overview` summary |
| `POST` | `/api/admin/labs` | Create a lab. Send the flag in plaintext; the API hashes it |
| `PUT` | `/api/admin/labs/{id}` | Update a lab by UUID. A blank `flag` keeps the stored hash |
| `DELETE` | `/api/admin/labs/{id}` | Delete a lab and its hints, track links and solves (cascade) |
| `GET` | `/api/admin/storage` | R2 status: `configured`, `bucket`, `maxBytes` |
| `POST` | `/api/admin/storage/presign` | Presign a direct browser `PUT` for a payload; returns `key`, `uploadUrl`, `expiresAt` |
| `GET` | `/api/admin/labs/{slug}/payload` | Presign a ten-minute `GET` for the lab's stored payload, bypassing the subscriber ticket |
| `GET` | `/api/admin/onboarding` | Every card including retired ones |
| `POST` | `/api/admin/onboarding` | Create a card; no `position` appends to the deck |
| `PUT` | `/api/admin/onboarding/{id}` | Replace a card's copy, image, CTA and active state |
| `DELETE` | `/api/admin/onboarding/{id}` | Delete a card |
| `POST` | `/api/admin/onboarding/{id}/move` | Move a card one slot with `{"direction":"up"\|"down"}` |
| `POST` | `/api/admin/payments/purge` | Delete screenshots past the 3-business-day window (also a boot sweep) |
| `POST` | `/api/admin/mail/drain` | Drain the email outbox; returns `pending`, `failed`, `recentFailures` |
| `GET` | `/api/admin/subscription-requests` | Every manual upgrade request, pending first |
| `GET` | `/api/admin/subscription-requests/{id}/image` | The stored receipt image, `inline` and `no-store` |
| `POST` | `/api/admin/approve-upgrade` | Grant the requested tier (`{"requestId":"..."}`); Squad also returns its two codes |
| `POST` | `/api/admin/subscription-requests/{id}/reject` | Reject with a customer-facing `note` |

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" http://localhost:8080/api/admin/labs
```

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
# Catalog (public)
curl "http://localhost:8080/api/labs?type=challenge"

# Sign in and keep the token
TOKEN=$(curl -s -X POST http://localhost:8080/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"you@example.com","password":"..."}' | jq -r .token)

# Profile for the signed-in account
curl -H "Authorization: Bearer $TOKEN" http://localhost:8080/api/profile

# Submit a flag
curl -X POST -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"flag":"SKLER{b0ne_v4ult_0p3n}"}' \
  http://localhost:8080/api/labs/bone-vault/submit

# Mark a download lab complete
curl -X POST -H "Authorization: Bearer $TOKEN" \
  http://localhost:8080/api/labs/skelera-vm/complete
```

Limits and validation:

- Emails are normalised to lowercase; passwords are 8–72 bytes; handles match `^[A-Za-z0-9][A-Za-z0-9._-]{2,23}$`.
- Registration is limited to **10 requests per 10 minutes per IP**; login to **10 per 5 minutes per IP+email**.
- Flag submissions are rate limited to **8 attempts per minute per account** (in-memory, per instance).
- Flags are compared with a constant-time SHA-256 comparison after trimming whitespace.
- CORS allows the origins in `ALLOWED_ORIGINS`, including `https://*.vercel.app` patterns.

---

## Admin portal

Sign in with an account whose role is `admin`, then open `web/admin.html`. The page also accepts the
optional `ADMIN_TOKEN` (kept in `sessionStorage` for that tab only) so scripts and CI can administer
the catalog without a user session.

The portal provides:

- an overview strip (total, published, drafts, challenges, solves, XP available);
- a searchable lab table with live/draft/challenge filters;
- a create/edit drawer covering identity, classification, delivery payload, tracks and hints. For
  download labs the drawer uploads the artifact straight to private R2 storage and stores only the
  object key;
- **Publish / Unpublish** per row without leaving the page;
- **Delete** with an explicit confirmation that spells out the cascade;
- an **Accounts** directory with role, status, XP, solves, active sessions and last login. You can
  promote members or suspend accounts, but not change your own role or status;
- an **Avatars** library that curates the portraits members can pick from;
- a **Ranks** panel that assigns an image link to each rung of the operator ladder. A configured
  icon applies to all three grades of that rank and replaces the default skull on dashboards,
  dossiers and the leaderboard. Clearing it restores the default.
- a **Guide** panel that edits the flash-card deck on `onboarding.html`: card order, markdown-ish
  body text, image link and alt text, an optional button, and a retire toggle.

Server-side behaviour:

- New labs default to published in the UI; uncheck **Published** to stage a draft.
- Drafts are excluded from the public catalog, track listings and leaderboard totals. Fetching a
  draft's detail page directly returns `404`.
- Challenge flags are hashed (SHA-256) inside the API; the stored value is never returned. On update,
  leave the flag field blank to keep the existing hash.
- Slugs must match `^[a-z0-9][a-z0-9-]{1,80}$`. Hints are capped at 12 × 600 characters; a lab can
  belong to at most 24 tracks.
- Downloads require a format, hosted labs require an `http(s)` launch URL, and a challenge must have
  a flag on creation.
- Rank icons are stored in `rank_icons` keyed by rank name. The URL must be an `http(s)` image link
  or a site-relative path (500 characters max); the ladder itself stays in code, so only the eight
  published ranks are accepted.
- Deleting a lab cascades to its hints, track membership and solves.

The admin page is static and marked `noindex`, but the API enforces the gate: admin sessions and
the legacy token are both checked server-side. Serve the frontend over HTTPS, keep
`BOOTSTRAP_ADMIN_PASSWORD` out of source control, and leave `ADMIN_TOKEN` unset when you do not need
token automation.

---

## Creating real labs

The admin portal is the preferred way to add entries. The SQL below documents the underlying tables
for bulk imports or seeding.

Labs live in the `labs` table. The `lab_type` decides which delivery columns are required
(`download_format`, `hosted_url`, or `flag_sha256`). `download_url`, `hosted_url`, and `flag_sha256`
are opaque to the frontend except through the API.

### Payload storage (Cloudflare R2)

Download payloads live in a **private** R2 bucket. The browser uploads directly to R2 with a
short-lived presigned `PUT`, so neither Render nor Postgres ever handles the file. The lab row keeps
`download_key` (for example `payloads/skelera-vm/1731691200000-skelera-vm.ova`), not a public URL.
`GET /api/labs/{slug}/download` re-checks access, presigns a 10-minute `GET`, and redirects.

Create the bucket and credentials once:

1. **Cloudflare dashboard → R2 → Create bucket.** Name it `skeler-labs` (or your own). Choose a
   location hint near your users. Leave public access, custom domains and r2.dev disabled — the
   bucket stays private. Buckets created in the **EU** or **FedRAMP** jurisdiction get a different
   endpoint (`<account>.eu.r2.cloudflarestorage.com`); note which one you used for step 4.
2. **R2 → Manage R2 API Tokens → Create API token.** Permission: **Object Read & Write**. Scope it
   to that one bucket. Copy the **Access Key ID**, **Secret Access Key** and the **Account ID** shown
   on the R2 overview page. The secret is shown once.
3. **Bucket → Settings → CORS policy.** The browser `PUT` is cross-origin, so add every frontend
   origin that may open the admin portal. A presigned `GET` is a normal top-level navigation and
   does not need CORS, but `GET`/`HEAD` do not hurt:

   ```json
   [
     {
       "AllowedOrigins": [
         "https://app.skelersecurity.space",
         "https://lab.skelersecurity.space",
         "https://skelerlabs.vercel.app"
       ],
       "AllowedMethods": ["PUT", "GET", "HEAD"],
       "AllowedHeaders": ["*"],
       "ExposeHeaders": ["ETag"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

   Add `http://localhost:3000` and `http://127.0.0.1:5500` only while testing locally.
4. **Render → Environment.** Add the four core values plus the optional jurisdiction, then redeploy
   (Render only reads env on boot):

   | Variable | Value |
   | --- | --- |
   | `R2_ACCOUNT_ID` | your Cloudflare account ID |
   | `R2_ACCESS_KEY_ID` | token access key ID |
   | `R2_SECRET_ACCESS_KEY` | token secret (mark sensitive) |
   | `R2_BUCKET` | `skeler-labs` |
   | `R2_JURISDICTION` | `eu` for EU buckets, empty otherwise |

   Storage is enabled only when the four core values are set. A partial set logs
   `storage disabled` and the upload panel reports `storage_disabled`; external `download_url` labs
   keep working either way.
5. **Verify.** `GET /api/admin/storage` must return `{"configured":true,"bucket":"skeler-labs",…}`.
   Open **Admin → Labs → New lab**, choose **Download**, pick a file and watch the progress bar.
   Then open the lab page and start the download — it should redirect to an R2 URL that expires.

Constraints: one presigned `PUT` per payload, so the artifact is limited to **5 GiB** (R2's
single-part ceiling) and 15 minutes of upload time. The lab editor accepts `ova`, `iso`, `zip`,
`tar.gz`, `7z`, `qcow2`, `vmdk`, `vhd`, `ovf` and `raw`. A lab may either store an R2 key or point at
an external `download_url`, never both; setting the external URL clears the key. Keys must match
`payloads/<slug>/<timestamp>-<filename>` and are validated server-side.

To promote an R2 upload with SQL instead of the portal:

```sql
update labs
   set download_url = null,
       download_key = 'payloads/my-vm/1731691200000-my-vm.ova',
       download_format = 'OVA',
       download_size_mb = 2140,
       is_demo = false
 where slug = 'my-vm';
```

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

Hints are ordered by `position`. Points are awarded exactly once per account and lab.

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

### Current live deployment

| Piece | Where | Notes |
| --- | --- | --- |
| Frontend | https://app.skelersecurity.space | Vercel project `skelerlabs`, Root Directory `web`; `lab.skelersecurity.space` and `skelerlabs.vercel.app` serve the same deployment |
| API | https://skeler-labs-api-skully.onrender.com | Render service `skeler-labs-api-skully` (`srv-dc6kkdu7bikc73eojtk0`), Skully workspace, Singapore, free. The legacy Go service `skeler-labs-api` lives in a separate Render workspace and is not reachable from the current account; delete it there. |
| Database | Prisma Postgres | pooled `?sslmode=require` string in `DATABASE_URL` |

`ALLOWED_ORIGINS` on Render must list every custom frontend origin (`https://app.skelersecurity.space`
and `https://lab.skelersecurity.space`); CORS is exact-match apart from the `https://*.vercel.app`
wildcard, so adding a domain in Vercel without updating this variable produces "Cannot reach the
Skeler API". `PUBLIC_WEB_URL` points at `https://app.skelersecurity.space` so email links use the
branded domain.

Pushes to `master` deploy both halves automatically (Render auto-deploy + Vercel Git integration);
`.github/workflows/deploy-api.yml` additionally triggers Render through its API whenever `api/**` or
`render.yaml` changes, which covers pushes where Render's webhook does not fire.
`web/config.js` holds the API base URL and must be updated if the Render service is renamed.

The steps below reproduce this setup from scratch.

### 1. Prisma Postgres

1. Create a Prisma Postgres database.
2. Copy the **pooled** connection string and keep `?sslmode=require`.

Migrations run automatically on the first API boot when `AUTO_MIGRATE=true`.

### 2. Render (API)

`render.yaml` is a ready blueprint:

- root directory: `api`
- build: `go build -trimpath -o bin/skeler-api ./cmd/api`
- start: `./bin/skeler-api`
- health check: `/api/ping`
- region: Singapore, free plan

Steps:

1. Push this repository to GitHub.
2. In Render: **New → Blueprint**, select the repo, apply `render.yaml`.
3. Set the secret **`DATABASE_URL`** to the Prisma Postgres pooled string when prompted.
4. Set **`BOOTSTRAP_ADMIN_EMAIL`** and **`BOOTSTRAP_ADMIN_PASSWORD`** so the first administrator is
   created on boot, and optionally **`ADMIN_TOKEN`** for token-based automation. Add
   **`MAINTENANCE_TOKEN`** (a separate `openssl rand -hex 32` value) for the scheduled retention jobs;
   GitHub Actions should hold that one, not the full admin token.
5. Update **`ALLOWED_ORIGINS`** with your real Vercel domain (the blueprint ships with
   `https://skelerlabs.vercel.app,https://*.vercel.app` plus localhost).
6. Set **`MAIL_RELAY_SECRET`** to the same value used by the Vercel project. `MAIL_RELAY_URL` and the
   sender addresses are already in `render.yaml`; the secret is marked `sync: false` and must be
   pasted after the first deploy (Render blocks outbound SMTP, so without it mail is skipped).
7. Deploy, then confirm `https://<service>.onrender.com/api/health` returns `"database":"up"`.

Free Render services sleep after inactivity; the first request after sleep can take ~30–60 seconds.
The frontend shows an offline state while the API wakes.

The health check deliberately points at `/api/ping`, which answers without touching Postgres. Render
probes it every five seconds, and a DB-backed probe would keep the Postgres compute awake around the
clock (~182 CU-hours/month, almost the whole free allowance).

There is no keep-warm job. Holding a GitHub-hosted runner open around the clock costs far more than
the private repo's monthly Actions allowance allows — the previous version spent ~1,400 billed
minutes *per day* against a 2,000-minute *monthly* quota — and any heartbeat frequent enough to beat
Render's 15-minute sleep timer costs at least as much. Accepting the cold start is the free option.

Receipt deletion is a hard promise made in the receipt email, so it does not depend on the API
staying awake. `.github/workflows/receipt-retention.yml` runs daily at **03:17 UTC** (and on
demand): it calls `POST /api/admin/payments/purge`, retries three times, and fails the job if the
purge does not return 200. The same run flushes the mail outbox (`POST /api/admin/mail/drain`).

Both calls authenticate with `MAINTENANCE_TOKEN`, a credential the API accepts on those two endpoints
only, so a leaked GitHub secret cannot reach the rest of the admin portal. Set `MAINTENANCE_TOKEN` in
Render and a `SKELER_MAINTENANCE_TOKEN` repository secret in GitHub; the workflows use that secret
only — the full `ADMIN_TOKEN` is not stored in Actions at all — and they fail immediately when it is
missing instead of pretending to enforce retention.

Failures do not rely on someone watching the Actions tab: a failed run opens (or comments on) a
single `retention-failure` issue, and the next healthy run closes it. Nothing can alert you if the
schedule itself is disabled, so keep a free external cron (cron-job.org, UptimeRobot) posting to the
purge endpoint as the outer safety net.

Receipts are kept for three business days (Monday–Friday, Asia/Karachi); the payment row survives for
accounting, and `purged_at` records when the screenshot was removed. Refunds are only possible within
48 hours of the payment.

> GitHub pauses scheduled workflows after 60 days without repository activity; push a commit or run
> the retention workflow manually if it stops.

### 3. Vercel (frontend)

1. In Vercel: **Add New → Project**, import the same repository.
2. Set **Root Directory** to `web`.
3. Framework preset: **Other**. No build command, no output directory (serve the folder as-is).
4. Edit `web/config.js` before deploying, or immediately after:

   ```js
   apiBase: "https://skeler-labs-api-skully.onrender.com",
   demo: true, // false once real labs are live
   season: "Season 01",
   ```

5. Deploy. `vercel.json` provides clean URLs, `/lab/:slug` and `/tracks/:slug` rewrites, cache
   headers, and basic security headers.
6. Add the final Vercel domain to `ALLOWED_ORIGINS` on Render and redeploy the API if CORS blocks
   requests.

You can also run a page against a different API without redeploying by appending `?api=` to its URL
(for example `http://localhost:8080/?api=https://staging-api.example.com`). The override is honoured
only on loopback pages so a crafted production link cannot redirect the login form or bearer tokens
to another origin; a hosted staging deployment can opt in by setting `apiOverride: true` in
`web/config.js`. `web/config.js` remains the source of truth.

### 4. Email (verification and payments)

Transactional mail is sent from `skelerlabs@skelersecurity.com` through the mailbox's own SMTP
server (`smtp.stackmail.com:465`, implicit TLS). Free Render instances **cannot open outbound SMTP
ports 25/465/587**, so in production the Go API does not talk SMTP directly. It POSTs the message to
a Vercel Function, `web/api/mail.js`, which holds the SMTP credentials and relays the message:

```
Go API (Render) --HTTPS POST /api/mail--> Vercel Function --SMTP 465--> smtp.stackmail.com
```

The relay accepts only a **template name plus parameters**, never rendered HTML, a free-form subject,
or a free-form recipient for admin alerts. Six templates exist: `verification`, `payment_received`,
`payment_alert`, `payment_approved`, `payment_rejected` and `delivery_failure`; unknown names get
`422 unknown_template`. The sender always comes from `MAIL_FROM`. Every request is signed:

```
X-Skeler-Timestamp: <unix seconds>
X-Skeler-Signature: <hex HMAC-SHA256(secret, canonical string)>
```

The canonical string starts with the timestamp, the template name and the recipient, then each data
key in sorted order as `key:byteLength:value` lines. Because the recipient is signed, a captured
request cannot be replayed to another address, and a timestamp outside ±300 seconds is rejected
(`401 stale_timestamp`). The relay rate-limits per client IP (60/min), per template (30/min) and
globally (150/min), caps bodies at 64 KB and data at 20 keys / 2000 characters each. If
`MAIL_RELAY_URL` is unset (local development), the API falls back to direct SMTP over
`SMTP_HOST`/`SMTP_PORT`/`SMTP_USER`/`SMTP_PASS` and renders the same templates locally.

| Variable | Where | Value |
| --- | --- | --- |
| `PUBLIC_WEB_URL` | Render, local | `https://skelerlabs.vercel.app` (base for email links) |
| `MAIL_FROM` | Render, Vercel, local | `Skeler Labs <skelerlabs@skelersecurity.com>` — the relay refuses to start without it |
| `MAIL_ADMIN` | Render, Vercel, local | `skelerlabs@skelersecurity.com` (receives new-receipt and delivery-failure alerts; the relay forces this recipient for admin templates) |
| `MAIL_RELAY_URL` | Render | `https://skelerlabs.vercel.app/api/mail` |
| `MAIL_RELAY_SECRET` | Render + Vercel | shared HMAC secret, at least 32 characters, identical on both sides |
| `SMTP_HOST` | Vercel, local | `smtp.stackmail.com` |
| `SMTP_PORT` | Vercel, local | `465` |
| `SMTP_USER` | Vercel, local | `skelerlabs@skelersecurity.com` |
| `SMTP_PASS` | Vercel, local | mailbox password |
| `MAINTENANCE_TOKEN` | Render, local | optional purge/drain-only token; prefer it over `ADMIN_TOKEN` in GitHub Actions |

Set the Vercel values in **Project → Settings → Environment Variables** (mark them sensitive), or
with the CLI from `web/`:

```bash
npm install
npx vercel env add SMTP_PASS production --sensitive
```

Secrets live only in `api/.env` (gitignored) and in the Vercel/Render dashboards. Nothing in this
repository contains the mailbox password.

Accounts created before migration `011_email_verification.sql` are backfilled as verified; bootstrap
admins are verified on creation. New accounts are usable immediately but unverified: the topbar shows
**Verify email** and `account.html` offers a resend until the link is confirmed. Tokens are hashed,
single use, and expire after 24 hours; resend is limited to 3 per 15 minutes per account and 10 per
hour per IP.

Verification links carry the token in the URL **fragment** (`/verify-email#token=…`). Fragments never
reach the server, so proxy and CDN logs cannot capture the token; `vercel.json` also sends
`Referrer-Policy: no-referrer` on `/verify-email`. The page does not spend the token on load — link
scanners and prefetchers would burn it — instead it shows a **Confirm email** button that POSTs
`/api/auth/verify-email`, then strips the fragment with `history.replaceState`.

Submitted payments require a verified address (`403 email_unverified`); browsing and solving labs do
not. The upgrade page reacts to that code by showing the verification panel with a resend button
instead of the upload form.

Forgotten-password links use the same fragment pattern (`/reset-password#token=…`) and are stored in
`password_reset_tokens` (migration `018`). They expire after 60 minutes, issuing a new one invalidates
the previous link, and a completed reset revokes every session. `POST /api/auth/password/forgot`
answers identically for known, unknown and suspended addresses, so it cannot be used to enumerate
members; deliveries are capped at 3 per 15 minutes per account and 8 per 15 minutes per IP.

Payment mail goes through an outbox table (`email_outbox`, migration `012`) so a relay outage does not
lose an order. Writes are non-blocking: the API inserts the job, returns, and drains the queue in the
background. There is deliberately **no always-on ticker** — a constant timer would keep Postgres awake
around the clock. A drain pass starts:

- on API boot (so every Render wake flushes what accumulated while asleep);
- immediately after any mail is enqueued;
- when an admin opens the billing tab;
- from a best-effort in-process timer scheduled for the retry's backoff;
- from the scheduled `POST /api/admin/mail/drain`, which the daily retention workflow calls.

The database is the source of truth, not the timer: Render can sleep mid-backoff and kill it, but the
job keeps its `next_attempt_at` and the next pass (a new submission, an admin visit, boot, or the
03:17 UTC job) picks it up. Failed sends retry at 1 min, 5 min, 15 min, 1 h, 6 h and 24 h; after the
sixth attempt the job is marked `failed` and `MAIL_ADMIN` receives a `delivery_failure` alert.
`POST /api/admin/mail/drain` reports queue health (`pending`, `failed`, `recentFailures`), and
`POST /api/admin/payments/purge` performs the receipt sweep. Both accept `MAINTENANCE_TOKEN` as well
as an admin session or `ADMIN_TOKEN`.

The submitter gets a receipt confirmation (with the 48-hour refund window and the 3-business-day
receipt purge date), `MAIL_ADMIN` gets an alert linking to `/admin#billing`, and approval/rejection
sends the matching outcome message. The rejection reason is sent verbatim to the operator, so the
admin portal asks for customer-facing wording, not internal notes. If email is not configured at all,
the API logs and skips it; only the explicit resend endpoint returns `503 email_unavailable`.

#### Deliverability

Checked 2026-11-15 against public DNS:

- **SPF:** `v=spf1 include:spf.stackmail.com a mx -all` — present, covers the Stackmail smarthost.
- **DMARC:** `v=DMARC1; p=reject; pct=100;` on `_dmarc.skelersecurity.com` — present and strict.
- **DKIM:** no key found. `default`, `stackmail`, `hostingermail1..3`, `hostingermail-a/b/c`,
  `s1`, `s2` and `k1` selectors all return `ENODATA`, and `_domainkey` has no TXT record.
  With `p=reject`, messages currently authenticate on SPF alignment alone, and SPF does not survive
  forwarding — a provider that forwards the receipt can get it rejected. **Launch blocker:** open the
  mailbox in Hostinger hPanel → **Emails → DKIM**, enable signing for `skelersecurity.com`, publish
  the selector TXT record it shows, then re-run the selector lookup above.
- **Hostinger sending limits** (per the [Hostinger Mail limits page](https://www.hostinger.com/support/4625828-parameters-and-limits-of-hostinger-email/)):
  Business mailboxes allow **1,000–3,000 outbound messages per day** depending on plan, **100
  recipients per message**, and **35 MB** per message. Verification and payment mail will never come
  close; if the newsletter list grows, move bulk mail to a dedicated provider (Resend or similar)
  rather than raising the mailbox limit.

### 5. Phone verification (Pingram)

Phone verification is optional. Verifying a US or Canada number adds **7 days of Pro**,
and the API sends a six-digit code through [Pingram](https://pingram.io), storing only a bcrypt hash
plus a ten-minute expiry on the account (`users.otp_hash`, `users.otp_expires_at`). A partial unique
index allows each verified number on exactly one account.

Pingram only delivers SMS/MMS inside the United States and Canada, so the API rejects any other
number up front with `422 phone_region_unsupported` rather than accepting a send that can never
arrive.

| Variable | Where | Value |
| --- | --- | --- |
| `PINGRAM_API_KEY` | Render, local | `pingram_sk_...` key; leave empty to disable SMS |
| `PINGRAM_API_BASE_URL` | Render, local | `https://api.pingram.io` |
| `PINGRAM_OTP_TYPE` | Render, local | notification type Pingram renders (default `otp`); it must match a category created in the Pingram dashboard |
| `PINGRAM_SENDER` | Render, local | optional sender id shown on the message |
| `PHONE_VERIFICATION_REQUIRED` | Render, local | `false` (default); setting `true` re-enables the `403 phone_verification_required` launch gate (renamed from `REQUIRE_PHONE_VERIFICATION` so a stale `true` cannot re-block labs) |

`account.html` offers the verification action on its phone card (admins see it as optional too), and
`S.verifyPhone` opens the shared dialog with a phone form and a six-digit code form. When the optional
gate is switched on, `lab.js` catches `403 phone_verification_required`, opens the same dialog and
retries the launch after the number is confirmed. The verified claim is promoted to Pro only when the
account has no active paid time, so a week is never deducted from someone who already paid.

Without a key, development logs the code (`slog.Warn` with the masked number) so the flow works end to
end; in production a missing key returns `503 sms_unavailable` instead of pretending to verify. Sends
are rate limited to 5 per 10 minutes per account and 15 per hour per IP, checks to 8 per 10 minutes.

### 6. Membership tiers and manual upgrades

`/api/plans` drives the public pricing grid: **Free**, **Pro** and **Squad** (Squad is seeded by
migration `027` at the same PKR 1,500/30 days). Pro, Squad, Advance Labs and admins run hosted labs
on the SkelerSecurity Fly pool; free accounts get an upgrade prompt instead of a machine. Selecting a tier on `upgrade.html` swaps the QR/till block and the amount, and the
upload POSTs to `/api/subscription/request-upgrade` with `planTier`, `months`, `method`, `reference`,
`note` and a `screenshot` file. The server recomputes the price from `plans`, so a client cannot buy a
cheaper grant, and one pending request per account is enforced by a unique index.

Approval lives in the admin portal's **Billing** tab, where pending requests show the receipt thumbnail,
the requested tier and the amount. `POST /api/admin/approve-upgrade` sets `plan_tier`,
`payment_status='active'` and `subscription_ends_at = now() + months`; for Squad it also mints two
`SQ…` friend codes (30 days of Pro each) and returns them for the admin to pass on. Rejection stores a
customer-facing note. Receipt bytes follow the same three-business-day purge as payment proofs.

Paid lab time is metered from actual paid machine uptime into `users.monthly_lab_seconds`. At
144,000 seconds (40 hours) in a calendar month the API answers `403 quota_exceeded` until the first
of the next month. Admins are exempt. Paid Fly sessions default to a 90-minute TTL
`FLY_PAID_LAB_TTL_SECONDS`). Free accounts start no hosted machines, so they consume neither quota
nor Fly budget; machines launched during an admin event override bill the same org pool.

The SkelerSecurity org bills all `fly_paid` sessions, so the API also enforces a pool-wide monthly
machine-hour ceiling (`FLY_PAID_MONTHLY_POOL_HOURS`, default 200). Size it to the campaign and change
it with the budget:
- 200h: the first event (50 users x 2h = 100h fits in waves of at most 23 concurrent sessions).
- 400–500h: a schedule of 8 events x 23 users x 2h = 368h.
- ~4,800h: 200 paying users x 20h = 4,000h.

The per-account 40h quota remains the individual cap in every case. Once the pool ceiling is
reached, new paid launches answer `503 paid_pool_budget_reached` and queue promotion pauses until
the next calendar month. Usage and the current cap are shown in the admin portal's **Lab hosting
pools** panel.

Paid concurrency is capped by `PAID_MAX_CONCURRENT_SESSIONS` (default 23, clamped 1–200) because
the SkelerSecurity Developer org returned Fly `422` machine-limit errors after 23 live lab Machines
plus the hub. The 50 slot apps stay provisioned, but launches beyond the cap queue (HTTP `202`
`queued: true`) instead of failing, and paid queue promotion stops at the same cap; advertise
waves of at most 23 concurrent seats until Fly raises the org machine limit. The admin hosting
panel shows the cap and live session count.

A session is marked `running` only after a readiness gate: each lab bootstrap starts its service,
waits for the listening port and loads nftables before adding the WireGuard hub peer, so the hub
handshake (and the API's handshake poll) completes only once the lab is actually serving. If the
lab never becomes ready, the Machine is destroyed, the hub peer revoked and the session marked
`failed`. The lab page shows one target, `10.20.<slot>.10`, with the `.conf` download; the public
`sslip.io` name and public **Open Terminal** button are hidden for WireGuard labs because
nftables drops non-`wg0` input.

For a time-boxed demo, an admin can enable the **event override** from that same panel
(`POST /api/admin/settings/event-override` with `{"minutes": N}`). It is off by default, capped by
`EVENT_PAID_OVERRIDE_MAX_MINUTES` (default 480), stored as `event_paid_override_until` in
`system_settings`, and auto-expires; free accounts then launch on `fly_paid` until it ends. Clearing
it takes effect immediately. The bulk-promote SQL alternative is in [DEPLOYMENT.md](DEPLOYMENT.md).

Every hosted lab (terminal and web) plays HackTheBox-style over one always-on WireGuard hub
app, `skeler-vpn-hub`, in the SkelerSecurity org. The hub owns `10.20.0.0/16`, needs its own
dedicated IPv4 for UDP 51820 and the raw TCP 443 relay, and is controlled by the API with
`VPN_HUB_URL` (HTTPS on port 8443) and `VPN_HUB_CONTROL_TOKEN`. Each session Machine joins the
hub as a WireGuard client on
`10.20.<slot>.10`; the API registers the session before launch and revokes it on stop,
expiry and reaping (the hub TTL is a backstop). Players always dial the hub's public UDP
endpoint. Lab Machines are in the same Fly org as the hub, so they dial the hub's private 6PN
IPv6 endpoint directly; the player `.conf` is unchanged.

The hub enforces isolation and quota in nftables, not in the client config: inbound `wg0` is dropped
before any accept (players and labs cannot reach the hub itself), the forward chain only accepts
traffic between each session's paired peer and lab IPs, and a named per-session quota
(`VPN_HUB_PEER_BYTE_QUOTA`, default 2 GiB shared across both directions) hard-drops all traffic for
that session once exceeded. The lab firewall only accepts its service ports from its assigned peer
and only allows egress to that peer plus hub UDP, so lab-to-internet and student-to-student are
denied. Session status reports `quotaBytes`, `bytesUsed` and `quotaExceeded`.

Some upstream networks drop UDP toward the hub after the first datagram of a flow (measured on a
Pakistani ISP path: TCP 443 stable, every UDP destination port to the hub IP affected in the same
windows), so the hub exposes a raw WireGuard-over-TCP relay on TCP 443 (no TLS handler; the Fly
service forwards TCP 443 straight to the relay listener on `0.0.0.0:443`, and the HTTPS control
API uses 8443). The relay authenticates
each connection with `${sessionId} ${relayToken}` on its first line and then carries 2-byte
big-endian length-prefixed datagrams to the hub's local `wg0` socket; WireGuard roams the session's
peer to the relay's ephemeral port automatically. No lab image or hub firewall rule changes are
involved — the relay is a player-side transport for the same hub session.

The session payload carries `transport` (`udp` by default, `tcp_relay` once the UDP data-plane is
degraded and relay details exist) and `vpnRelay` (`sessionId`, `endpoint`, `token`, `localPort`
51920 and the relay `config`, whose `Endpoint` is `127.0.0.1:51920`). The lab page always offers the
plain `skeler-<slug>.conf` and, next to it, **1. Relay helper** (a generated
`skeler-relay-windows.cmd` launcher with embedded PowerShell/C# or `skeler-relay-unix.py`;
templates live in `web/assets/downloads/`) plus **2. TCP relay config**
(`skeler-<slug>-relay.conf`). The Windows launcher wraps the `.ps1` template because a
downloaded `.ps1` carries Mark-of-the-Web and is blocked by the default `RemoteSigned`
execution policy; the `.cmd` runs it through `ScriptBlock.Create` with `-ExecutionPolicy
Bypass` and pauses on errors. Running the helper (keep its window open) binds UDP
`127.0.0.1:51920`, tunnels datagrams over TCP to the hub, and the relay config imports
unchanged into WireGuard. Deactivate the plain `skeler-<slug>` tunnel before activating the
relay tunnel, since both configs use the same lab address and `10.20.0.0/16` route.

Both the hub and the API sample peer liveness (`wg show wg0 transfer`) to catch a client whose
handshake succeeded but whose data-plane stalled. The API exposes `vpnHealth.state`:
`connected` (peer packets flowing), `degraded` (peer seen, no packets recently), `waiting` (no peer
packets yet) or `unknown` (hub unreachable / session inactive). A degraded session flips
`transport` to `tcp_relay` and the lab page shows a **UDP stalled** chip and a "Switch to TCP
relay" prompt. The page polls the session every 15 seconds while it is running. When present,
`peerLastRxSeconds`, `bytesUsed` and `quotaBytes` are included for the player.

The API logs privacy-safe network diagnostics (`vpn network diagnostic` with `event`, `session`,
`asn`, `network` and `country`) by resolving the client IP against Team Cymru's DNS origin/ASN
records. It skips private/loopback addresses, runs asynchronously with a 3-second timeout and is
rate-limited to one lookup per session and event every 5 minutes, so the raw client IP is never
logged. This is groundwork for auto-selecting UDP vs TCP relay per network later.

The lab page offers **Download WireGuard config** for a plain `skeler-<slug>.conf` — no chisel
client — and shows a single target IP. The player `.conf` routes only `10.20.0.0/16` (split tunnel,
like HackTheBox) and the player attacks the target IP directly: `telnet 10.20.<slot>.10 2323`
with `operator` / `operator` for OpenLine, `ftp` 2121 / `redis-cli` 6379 for AnonDrop / MemoryLeak,
or `nmap -sT -p- 10.20.<slot>.10` and `http://10.20.<slot>.10:8080` for every web lab. Every lab
image runs the generic `init_web.sh` WireGuard bootstrap (root at start, app dropped to `lab`),
except the four wrapper labs with their specialized bootstraps.
Only the hub app needs a dedicated IPv4; slot apps keep shared IPv4 + IPv6 (both free), so the 50
slot apps add no per-app IPv4 charges. Use `scripts/create-paid-slots.sh --org <SkelerSecurity org slug>
--count 50` to create them; it is idempotent, allocates shared IPv4 + IPv6 only, and stops if any
slot app has a dedicated IPv4. Each slot app runs one concurrent session, so 50 apps is a demo-only
layout whose effective concurrency is capped at `PAID_MAX_CONCURRENT_SESSIONS` (23); after the
demo, refactor lab hosting to one paid app running many Machines (one per session) before scaling
toward 200 paying users.

Fixed hosting with Vercel Free: hub 256 MB `fra` ~$2.53 + dedicated IPv4 $2.00 + hub volume ~$0.15
+ paid database $6.00 + domain amortised $0.90 + Vercel Free $0 = **~$11.58/month (~PKR 3,210)**,
break-even around **6 paying users**. If Vercel Pro is added later, fixed cost returns to
**~$31.58/month** and break-even moves to ~15 paying users.

---

## Operations

- **Health:** `GET /api/health` reports process status and database reachability; `GET /api/ping`
  answers without a database call and is what Render probes.
- **Logs:** structured JSON via `log/slog` on stdout.
- **Graceful shutdown:** SIGINT/SIGTERM with a 10-second drain.
- **Connection pool:** max 6 connections, 5-minute idle timeout, 30-minute lifetime.
- **Migrations:** embedded in the binary; `cmd/migrate` applies them without serving traffic.
- **Rate limits:** in-memory, per API instance. If you run multiple instances, move the limiter to
  a shared store.

### Performance

Database work is deliberately one round trip per request, because every extra statement is another
hop to Postgres (and, on a suspended compute, another wake-up):

| Endpoint | Before | Now |
| --- | --- | --- |
| `GET /api/labs` | count query + page query (+ solve lookup) | page query with `count(*) over()` (+ solve lookup) |
| `GET /api/labs/{slug}` | lab + hints + tracks + solved | one statement with `json_agg` and `exists` |
| `GET /api/leaderboard` | XP query + rank query + list | one CTE ranking real accounts |

Measured from Render's logs, handlers finish in **1–9 ms**. What a browser sees is dominated by the
network path (Singapore region), so the win is in round trips, not query micro-tuning:

- the dashboard fires its five requests with `Promise.allSettled`, over one warm HTTP/2 connection;
- every page `<head>` preconnects (and DNS-prefetches) the API origin;
- responses are Brotli-compressed by Render and marked `Cache-Control: no-store` so dashboards never
  show stale XP or solves;
- `web/vercel.json` serves assets with `stale-while-revalidate`, so repeat visits never block on a
  304, and sends HSTS on both halves.

## Security notes

- Sessions are bearer tokens in `localStorage`; treat XSS as account takeover. The API stores only
  token hashes, so a database leak does not expose usable sessions.
- Rotate the bootstrap administrator password after the first deployment. `EnsureAdmin` never
  overwrites an existing password on restart.
- Never store live flags in plaintext. Only `flag_sha256` is read by the submit path.
- Hosted labs launch third-party sites in a new tab. Review those providers' terms before linking
  them from a commercial catalog.
- The mail relay is template-only and HMAC-signed; never widen it back to accepting HTML or a
  caller-supplied recipient, or it becomes an open phishing proxy for the branded domain.
- Verification tokens live in the URL fragment and are spent only by an explicit button POST, so
  link scanners cannot consume them. Keep `Referrer-Policy: no-referrer` on that page.
- Keep `api/.env` out of version control (it is already ignored). Render and Vercel should hold
  secrets in their dashboards.
- Put Cloudflare or another WAF in front of the API if the catalog becomes public and abuse-prone;
  the built-in limiter is intentionally simple.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `DATABASE_URL is required` | `api/.env` is missing or you started the binary from the wrong directory. Run from `api/`. |
| `database unreachable` | Use the pooled Prisma Postgres host, keep `sslmode=require`, and check the database is reachable. |
| Frontend shows **Catalog offline** | API not running, wrong `apiBase`, or origin missing from `ALLOWED_ORIGINS`. |
| CORS error in the console | Add the exact frontend origin to `ALLOWED_ORIGINS` and redeploy the API. |
| Flag always rejected | Hash must be lowercase hex of the exact trimmed flag, with no trailing newline. |
| Demo labs reappear after deletion | `AUTO_MIGRATE=true` re-runs `002_seed.sql`; set it to `false` or drop the seed migration. |
| Render cold start | Free instances sleep; the first request can take up to a minute. |
