# Deploying the labs (Fly.io free queue + Northflank paid containers)

The lab runtime has two hosting paths from the same Go API:

- **Free accounts** use one of three pre-created Fly.io slot apps and wait in a
  Postgres-backed queue. The Free plan permits three concurrent 256 MB
  Machines.
- **Paying accounts** bypass the Fly queue and get a dedicated Northflank
  deployment service for the length of their session.

Render can stay as the central API and free-tier host. The paid path is
configured with `NORTHFLANK_API_KEY`, `NORTHFLANK_PROJECT_ID`, and the public
GHCR image. The full Northflank service setup is in
[NORTHFLANK_DEPLOYMENT.md](NORTHFLANK_DEPLOYMENT.md).

The workflow is `.github/workflows/deploy-labs.yml`. It is the only thing you
need to run for a normal lab deploy. The repository is public, so the standard
GitHub-hosted runner minutes for this workflow are free.

## What the workflow does

On a push that changes `labs/**`, or when started manually, it:

1. Checks that `skeler-lab-slot-1`, `skeler-lab-slot-2`, and
   `skeler-lab-slot-3` exist, and creates any missing app.
2. Gives each slot a free shared IPv4 (`shared_v4`) and an IPv6 address, unless
   that address type is already allocated.
3. Builds `labs/web-exposed-backup/Dockerfile` once on Fly's remote builder and
   pushes it to the Fly registry as:

   ```
   registry.fly.io/skeler-lab-slot-1:web-exposed-backup
   ```

4. Builds and pushes the same lab to the public GHCR mirror used by Northflank:

   ```
   ghcr.io/huzaifahtahirofficial/skeler-labs/web-exposed-backup:web-exposed-backup
   ```

   The GHCR package must be public. See
   [NORTHFLANK_DEPLOYMENT.md](NORTHFLANK_DEPLOYMENT.md#1-publish-the-public-lab-image)
   if this is the first publish.

5. Records a release-only deploy of the Fly image on each **idle** slot app
   with `fly deploy --update-only`. This makes a real release without creating a
   Machine. If a slot already has a Machine, the step skips that app so an
   active session is not restarted.

Step 5 is intentionally not a normal `fly deploy`: a normal deploy would create
an always-on Machine in every slot, and three idle Machines consume the entire
Fly Free-plan Machine allowance. The API handles Machines, not CI.

## One-time setup

### 1. Create a Fly API token

The workflow creates apps and allocates IPs, so an app-scoped deploy token is
not enough. Create an organization token:

```sh
fly auth login
fly orgs list
fly tokens create org --org <your-org-slug> \
  --name skeler-labs-ci \
  --expiry 2160h
```

`2160h` is 90 days. Copy the whole output, including the `FlyV1 ` prefix and
the space after it. Do not commit it.

If you prefer not to use an expiring token, omit `--expiry`, but put a calendar
reminder on the token anyway.

### 2. Add the GitHub secret

In the GitHub repository:

1. Open **Settings → Secrets and variables → Actions**.
2. Create a repository secret named `FLY_API_TOKEN`.
3. Paste the complete token value.

The workflow fails early with a clear error if the secret is missing.

### 3. Optional: set the Fly organization

If the token can see only one organization, skip this. If it can see more than
one and `fly apps create` asks for an organization, add a repository
**variable**:

- Name: `FLY_ORG`
- Value: your Fly organization slug (from `fly orgs list`)

It is a variable, not a secret. The workflow reads it as `vars.FLY_ORG`.

### 4. Set the API environment on Render

The Go API needs the same Fly organization and the image the workflow built.
In the Render service environment (or `render.yaml`) set:

```sh
APP_TIER=free
FLY_API_TOKEN=<a Fly org or Machines token that can manage all three slots>
FLY_LAB_IMAGE=registry.fly.io/skeler-lab-slot-1:web-exposed-backup
FLY_LAB_SLOTS=skeler-lab-slot-1,skeler-lab-slot-2,skeler-lab-slot-3
FLY_LAB_REGION=sin
FLY_LAB_MEMORY_MB=256
FLY_LAB_CPUS=1
FLY_LAB_TTL_SECONDS=2100
FLY_LAB_START_TIMEOUT_SECONDS=90
```

`FLY_LAB_SLOTS` and `APP_TIER` are already set in `render.yaml`; the image and
token are marked `sync: false`, so paste them in the Render dashboard.

You can reuse the CI token on Render, or create a second organization token
named `skeler-labs-api` so the two can be rotated independently.

### 5. Enable paid labs on Northflank

Paid sessions need a Northflank API token, project, and the public GHCR image.
Set these on the Render API service (or the Northflank API service if it is the
control plane):

```sh
NORTHFLANK_API_KEY=<token with Services write access>
NORTHFLANK_PROJECT_ID=<project that owns lab services>
NORTHFLANK_LAB_IMAGE=ghcr.io/huzaifahtahirofficial/skeler-labs/web-exposed-backup:web-exposed-backup
NORTHFLANK_DEPLOYMENT_PLAN=nf-compute-20
NORTHFLANK_LAB_INSTANCES=1
MONTHLY_LAB_QUOTA_SECONDS=180000
NORTHFLANK_START_TIMEOUT_SECONDS=120
```

Paid sessions are hard-capped at 2 hours in code (`config.NorthflankLabTTL`);
there is no TTL environment variable. `MONTHLY_LAB_QUOTA_SECONDS` is the
fair-use ceiling per account per calendar month (default 50 hours). Accounts at
the ceiling get `403 quota_exceeded` until the counter resets.

Leaving any of the key, project, or image unset keeps the paid path disabled;
free Fly sessions continue to work. Follow
[NORTHFLANK_DEPLOYMENT.md](NORTHFLANK_DEPLOYMENT.md) for the project, token,
health check, and public image details.

## Triggering a deploy

The workflow runs automatically on a push to `main` or `master` that touches
`labs/**` or the workflow file. `master` is the repository's current default
branch; `main` is included so a future branch rename does not break deploys.

To run it without a code change:

1. Open **Actions → Deploy Labs**.
2. Choose **Run workflow**.
3. Pick the branch and run it.

Keep the `deploy-labs` concurrency group enabled. It prevents two deploys from
building or releasing at the same time.

## Verify a deploy

Install flyctl locally and authenticate (`fly auth login`), then:

```sh
# All three apps should exist.
fly apps list

# Every slot should show shared_v4 and v6.
for n in 1 2 3; do
  echo "slot $n"
  fly ips list -a "skeler-lab-slot-$n"
done

# No CI-created Machines should be left behind.
for n in 1 2 3; do
  echo "slot $n"
  fly machines list -a "skeler-lab-slot-$n"
done

# The release should reference the pushed image.
fly releases -a skeler-lab-slot-1 --image
```

A normal result is: three apps, `shared_v4` + `v6` on each, zero Machines when
no one is using a lab, and a release whose image is
`registry.fly.io/skeler-lab-slot-1:web-exposed-backup`.

Then test one free session end to end:

1. Sign in with a verified email that is not premium, then start
   `web-exposed-backup`.
2. The session may be `queued`; wait for it to become `running`.
3. Open the returned `https://skeler-lab-slot-N.fly.dev` URL.
4. Confirm `/backup/` lists files and `/backup/db.sql` contains that session's
   `SKLER{...}` flag.
5. Submit the flag on the lab page, then stop the session and confirm the
   Machine disappears from `fly machines list`.

Then test one paid session:

1. Sign in as a premium account or an admin and start `web-exposed-backup`.
2. The response should be `running` immediately, not `queued`, with a
   `https://p01--...code.run` URL.
3. Confirm the flag, submit it, and stop the session.
4. Confirm the `lab-...` deployment service disappears from Northflank.

## Updating the lab image

Edit anything under `labs/web-exposed-backup/` and push to `main` or `master`.
The workflow builds and overwrites the stable
`:web-exposed-backup` tag. Sessions started after the workflow completes use the
new image; sessions already running keep the image they started with.

The API's `FLY_LAB_IMAGE` and `NORTHFLANK_LAB_IMAGE` do not change as long as
the tag stays `web-exposed-backup`. If you ever change `IMAGE_LABEL` in the
workflow, update both variables to match. The workflow rebuilds both the Fly
registry tag and the GHCR mirror on every lab change.

## Free-plan safety rules

These are deliberate and should not be "simplified":

- **Three slot apps, no per-session apps.** App and certificate churn is slow
  and the Free plan only allows three concurrent Machines anyway.
- **No dedicated IPv4.** Dedicated IPv4 is paid. The workflow only allocates
  `shared_v4` and `v6`.
- **No always-on deploy Machines.** Use `--build-only --push` for the image and
  `--update-only` for the release. Do not run a plain `fly deploy --ha=false`
  against a slot and leave it there.
- **One live session per account, three globally on Fly.** The API already
  enforces this. Paid Northflank sessions bypass the Fly queue but still use
  one live session per account.
- **TTL + `auto_destroy` + reaper.** Fly Machines and Northflank services are
  temporary; CI must not create permanent ones.
- **Monthly machine-hour budget guard.** This belongs in the API, not this
  workflow, and still needs to be added before opening registration widely.
  The Fly $5 allowance is not a hard spending cap.

If you ever need to deploy manually for a smoke test, destroy the Machine
afterwards:

```sh
cd labs/web-exposed-backup
fly deploy --ha=false -a skeler-lab-slot-1
fly machines list -a skeler-lab-slot-1
fly machines destroy <machine-id> -a skeler-lab-slot-1 --force
```

## Troubleshooting

**`FLY_API_TOKEN repository secret is missing`**
Add the repository secret described above. Environment secrets are not visible
to this workflow, so use a repository secret.

**`fly apps create` asks for an organization**
Set the optional `FLY_ORG` repository variable, or put the organization in the
token. The workflow is non-interactive.

**The registry push succeeds but a slot cannot pull the image**
The image is organization-scoped. Confirm all three apps and the token belong
to the same organization. Re-run the workflow and check the image reference in
the release step's log.

**A slot deploy was skipped**
The slot has at least one Machine, usually an active lab session. That is
intentional: deploying over it would restart the user's session. The image was
still pushed and new sessions will use it.

**A new session fails because the registry image is missing**
Fly keeps registry images that existing Machines use, but an image that has been
unused for a long time may be garbage-collected. Re-run **Deploy Labs** to
republish the stable tag. Rebuilding after a long idle period avoids the
surprise.

**A paid session fails with an image-pull error**
The GHCR package is private or the tag is wrong. Make the package public in
GitHub package settings and verify `docker pull` works without logging in. See
[NORTHFLANK_DEPLOYMENT.md](NORTHFLANK_DEPLOYMENT.md).

**The workflow created a Machine anyway**
Check that the release step still has `--update-only`. That flag is what
prevents `fly deploy` from creating a Machine.

**Free-plan usage is rising with no sessions**
List Machines in every slot. A manually deployed smoke-test Machine or a failed
deploy may still be running. Destroy it with
`fly machines destroy <id> -a <slot> --force`.

**A paid session is not queued but still fails**
Check the API startup log for the `northflank_project`, `northflank_plan`, and
`northflank_image` fields. Then check the API token's Services permissions and
the project ID. The 10-minute reaper cleans up expired and orphaned
`lab-...` services, but it cannot fix a bad credential.
