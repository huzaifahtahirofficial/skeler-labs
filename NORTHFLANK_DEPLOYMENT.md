# Deploying the API and paid labs on Northflank

Skeler Labs has two lab-hosting paths from the same Go codebase:

| Account / deployment | Provider | Behaviour |
| --- | --- | --- |
| Free account on `APP_TIER=free` | Fly.io slot apps | Queued behind three 256 MB Machines |
| Paying account on `APP_TIER=free` | Northflank | Dedicated container, no Fly queue |
| Paying account or admin on `APP_TIER=paid` | Northflank | Paid-only host; free accounts get `upgrade_required` |

Render can remain the central API and free-tier host. Northflank can run either
a second API instance or only the paid lab containers created by the API. The
API image is built from `api/Dockerfile`; the lab image is built by the
**Deploy Labs** workflow and published to GHCR.

## 1. Publish the public lab image

The API creates one Northflank deployment service per paid session from a
public image. The image must be pullable without Northflank registry
credentials.

1. Open **Actions → Deploy Labs → Run workflow** on `main` or `master`.
2. The workflow pushes the image to both registries:

   ```
   registry.fly.io/skeler-lab-slot-1:web-exposed-backup
   ghcr.io/huzaifahtahirofficial/skeler-labs/web-exposed-backup:web-exposed-backup
   ```

3. On the first run, open the repository's **Packages** page, select the
   `web-exposed-backup` package, and change its visibility to **Public**.
   Northflank pulls it anonymously, so a private GHCR package will fail with
   an image-pull error.

Verify the public image before configuring the API:

```sh
docker logout ghcr.io
docker pull ghcr.io/huzaifahtahirofficial/skeler-labs/web-exposed-backup:web-exposed-backup
docker inspect \
  ghcr.io/huzaifahtahirofficial/skeler-labs/web-exposed-backup:web-exposed-backup
```

The image listens on port `8080`, requires `LAB_FLAG` at runtime, and exits
after `LAB_TTL_SECONDS`. The per-session flag is injected by the API; there is
no live flag in the image.

## 2. Create the API service from the Dockerfile

The container image contains only the compiled Go binary, CA roots, and tzdata.
All configuration comes from environment variables.

1. In Northflank, create or select the project and region that will host the
   API.
2. Create a **Deployment service** from the Git repository.
3. Use these build settings:
   - Repository: `huzaifahtahirofficial/skeler-labs`
   - Branch: `master` (or `main` after a rename)
   - Build context / working directory: `api`
   - Dockerfile path: `Dockerfile` (or `api/Dockerfile` if the UI resolves
     the path from the repository root)
4. Add a **public HTTP port**:
   - Name: `http`
   - Internal port: `8080`
   - Protocol: `HTTP`
5. Set the health check path to `/api/ping`. The same path is used by the
   container `HEALTHCHECK` and the Render blueprint.
6. Use one instance. The API is stateless; the database and provider APIs hold
   the state. Scale horizontally only after checking the lab queue locking.
7. Deploy the service and wait for the first build to pass.

The API reads `PORT` from the environment. The image defaults it to `8080`;
Northflank must route the public port to that internal port.

## 3. Environment variables

Copy the values already used by the Render service. Do not commit real secrets
to the repository. The variables below mirror `render.yaml`.

### Required for any API instance

```sh
DATABASE_URL=postgresql://user:password@ep-xxxx-pooler.region.aws.neon.tech/skeler_labs?sslmode=require
APP_ENV=production
APP_VERSION=1.0.0
AUTO_MIGRATE=true

ALLOWED_ORIGINS=https://skelerlabs.vercel.app,https://*.vercel.app,http://localhost:3000,http://127.0.0.1:3000
PUBLIC_WEB_URL=https://skelerlabs.vercel.app

ADMIN_TOKEN=<long-random-token>
BOOTSTRAP_ADMIN_EMAIL=<initial-admin-email>
BOOTSTRAP_ADMIN_PASSWORD=<initial-admin-password>
```

### Mail and payload storage

Use the same values as the Render service so verification, password reset, and
payment notifications keep working:

```sh
MAIL_FROM=Skeler Labs <skelerlabs@skelersecurity.com>
MAIL_ADMIN=skelerlabs@skelersecurity.com
MAIL_RELAY_URL=https://skelerlabs.vercel.app/api/mail
MAIL_RELAY_SECRET=<same-32+-character-secret-as-vercel>

R2_ACCOUNT_ID=<cloudflare-account-id>
R2_ACCESS_KEY_ID=<r2-access-key>
R2_SECRET_ACCESS_KEY=<r2-secret>
R2_BUCKET=<bucket-name>
R2_JURISDICTION=
```

### Lab hosting

For the normal dual-cloud setup, the Render API keeps the free Fly queue and
sends paying accounts to Northflank:

```sh
APP_TIER=free

FLY_API_TOKEN=<Fly org or Machines token>
FLY_LAB_IMAGE=registry.fly.io/skeler-lab-slot-1:web-exposed-backup
FLY_LAB_SLOTS=skeler-lab-slot-1,skeler-lab-slot-2,skeler-lab-slot-3
FLY_LAB_REGION=sin
FLY_LAB_TTL_SECONDS=2100
FLY_LAB_START_TIMEOUT_SECONDS=90

NORTHFLANK_API_KEY=<token-with-Services-write-access>
NORTHFLANK_PROJECT_ID=<northflank-project-id>
NORTHFLANK_LAB_IMAGE=ghcr.io/huzaifahtahirofficial/skeler-labs/web-exposed-backup:web-exposed-backup
NORTHFLANK_DEPLOYMENT_PLAN=nf-compute-20
NORTHFLANK_LAB_INSTANCES=1
MONTHLY_LAB_QUOTA_SECONDS=180000
NORTHFLANK_START_TIMEOUT_SECONDS=120
```

Paid sessions are hard-capped at 2 hours in code (`config.NorthflankLabTTL`).
`MONTHLY_LAB_QUOTA_SECONDS` (default 180000 = 50 hours) is the per-account
fair-use ceiling; usage is metered from actual container uptime and resets on
the first of each calendar month.

Use `APP_TIER=paid` only on an API deployment that should reject free lab
sessions entirely. Paid-only mode still needs a verified email and either a
premium subscription or an admin account.

If any of `NORTHFLANK_API_KEY`, `NORTHFLANK_PROJECT_ID`, or
`NORTHFLANK_LAB_IMAGE` is missing, the paid path is disabled. Free accounts
continue to use Fly when it is configured; paying accounts fall back to Fly on
a `free` tier only.

## 4. Create the Northflank API token

Create a token with access to the project that will own the lab services. It
needs permission to:

- List services.
- Create deployment services.
- Get a service and its ports.
- Delete a service.

The API stores the token only in the environment. The project ID is visible in
the Northflank project URL and settings; paste it into
`NORTHFLANK_PROJECT_ID`.

Each paid session creates a service named from the first 12 hex characters of
the session UUID, for example `lab-1234567890ab`, with the description
`Skeler Labs disposable lab session`. The public URL is read from the service
port's `dns` value; nothing is constructed locally.

## 5. Verify the deployment

Check the API health endpoint first:

```sh
curl -fsS https://<northflank-api-host>/api/ping
curl -fsS https://<northflank-api-host>/api/health
```

Expected responses are `200 OK`. If the health check fails, inspect the
Northflank build and runtime logs. The most common causes are:

- The service is routing to a port other than `8080`.
- `DATABASE_URL` is missing or the database is unreachable.
- `ALLOWED_ORIGINS` does not include the browser origin.

Then test a paid lab:

1. Sign in as an account with an active premium subscription (or as an admin).
2. Start `web-exposed-backup`.
3. The response should be `running` immediately, not `queued`, and should
   contain a `https://p01--...code.run` URL.
4. Open `/backup/db.sql` and confirm it contains a fresh `SKLER{...}` flag.
5. Submit the flag, then stop the session.
6. In Northflank, confirm the `lab-...` service was deleted.

The API's 10-minute reaper deletes expired services, closes sessions whose
service disappeared, and removes orphaned `lab-...` services that have the
Skeler Labs description. Northflank also applies
`createOptions.expiryTime`, so the provider pauses and schedules deletion even
if the API process dies.

## 6. Troubleshooting

**`401 Unauthorized` from Northflank**

The API token is missing, expired, or does not have access to
`NORTHFLANK_PROJECT_ID`. Create a new token and redeploy the API.

**`ErrImagePull` / image not found**

The GHCR package is still private, the tag is wrong, or the Deploy Labs
workflow has not completed. Make the package public and confirm
`docker pull ghcr.io/...:web-exposed-backup` works without credentials.

**`lab_hosting_unavailable` for a paid account**

The Northflank values are not set on the API process, or the tier is `paid`
without Northflank configured. Check the startup log for
`lab hosting enabled` and the `northflank_*` fields.

**`upgrade_required` for a free account**

The API is running with `APP_TIER=paid`. Change it to `free` if free sessions
should use Fly.

**The session stays `queued`**

Paid sessions never queue. A queued session is on the Fly path, meaning the
account is not premium or Northflank is not configured. Check the user's
subscription and the paid-path environment variables.

**The public URL is empty**

The create call succeeded but the port's `dns` value was not readable. Confirm
the service has a public HTTP port on internal port `8080`, then retry. The
launcher deletes the half-created service instead of returning an empty URL.

**A build fails on `api/Dockerfile`**

Build from the `api` directory, not the repository root. The Dockerfile expects
`go.mod`, `go.sum`, `cmd/`, `internal/`, and `migrations/` in its build context.
