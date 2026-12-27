# Northflank legacy drain guide

Northflank is no longer used for new lab sessions. Every hosted lab now runs on
the SkelerSecurity Fly pool (see [DEPLOYMENT.md](DEPLOYMENT.md)):

| Account | Provider | Behaviour |
| --- | --- | --- |
| Free account | none | `403 upgrade_required` upgrade prompt (unless an admin event override is active) |
| Paying account, admin, Advance Labs or overridden event | Fly.io paid pool (`fly_paid`) | SkelerSecurity org slot app, 512 MB, 90-minute TTL; queues when full |

The Go API still reads the legacy Northflank credentials only so sessions
created before the Fly-paid cutover can be reaped and destroyed:

```sh
NORTHFLANK_API_KEY=<legacy token, or leave blank>
NORTHFLANK_PROJECT_ID=<legacy project id, or leave blank>
NORTHFLANK_LAB_IMAGE=ghcr.io/huzaifahtahirofficial/skeler-labs/web-exposed-backup:web-exposed-backup
NORTHFLANK_DEPLOYMENT_PLAN=nf-compute-20
NORTHFLANK_LAB_INSTANCES=1
NORTHFLANK_START_TIMEOUT_SECONDS=120
```

If any of `NORTHFLANK_API_KEY`, `NORTHFLANK_PROJECT_ID`, or
`NORTHFLANK_LAB_IMAGE` is missing, legacy cleanup is disabled. This never
affects new launches: `LeaseLabSession` rejects any provider other than
`fly_paid` (or legacy `northflank` rows for teardown), and nothing routes new
sessions to Northflank.

## What still uses the credentials

- `destroySession` and `reapLabs` delete legacy Northflank services when a
  session row has `provider = 'northflank'`.
- The reaper lists and deletes services named `lab-<12 hex>` with the
  `Skeler Labs disposable lab session` description.
- Metering still counts `northflank` rows from before the cutover.

Safe to remove the credentials once no `northflank` session rows remain in
`lab_sessions`.

## Legacy reference

Old Northflank sessions built one deployment service per session from a public
GHCR image pulled from `labs/<slug>` (published by the Deploy Labs workflow) and
created a service named `lab-<12 hex>` with the description
`Skeler Labs disposable lab session`. The API read the public URL from the
service port's `dns` value. None of this is used for new sessions.

## Troubleshooting

**A legacy Northflank service was not deleted after stopping a session**
Confirm `NORTHFLANK_API_KEY`, `NORTHFLANK_PROJECT_ID`, and
`NORTHFLANK_LAB_IMAGE` are still set so the drain path can authenticate. If the
token is gone, delete the `lab-...` service from the Northflank project by hand.

**A free account gets `upgrade_required`**
That is expected for hosted labs. Free accounts start no hosted machines. Use
the admin event override or a short Pro grant for a demo; see
[DEPLOYMENT.md](DEPLOYMENT.md#2-event-override-and-bulk-promotion-for-demos).

**A paid account gets `lab_hosting_unavailable`**
The SkelerSecurity paid Fly pool is not fully configured. Check
`FLY_PAID_API_TOKEN`, `FLY_PAID_LAB_IMAGE`, and `FLY_PAID_LAB_SLOTS` on the API
service and inspect the startup log for `fly_paid_*` fields.
