# Workflow Troubleshooting

## Deploy API failed

### What the logs actually show

- Run on `f225257`: `HTTP 401 {"message":"Unauthorized"}` — the API key was invalid or revoked.
- Run on `a55aed1` (8 seconds): `HTTP 404 {"message":"not found: service ..."}` — the key now
  authenticates, but `RENDER_SERVICE_ID` does not identify a service that key can see.

Both secrets were present in both runs. If either had been empty, the `-z` guard would have printed
"RENDER_API_KEY and RENDER_SERVICE_ID repository secrets are required" instead of calling Render.

### Root cause

`RENDER_SERVICE_ID` held a wrong value. The service ID is not part of the `onrender.com` hostname;
it is the `srv-...` segment in the Render dashboard URL for the service.

### Fix now in the workflow

`deploy-api.yml` no longer reads `RENDER_SERVICE_ID`. It looks the service up by its blueprint name
(`skeler-labs-api`, see `render.yaml`) with `GET /v1/services?name=...` and deploys using the ID
Render returns. If the service is ever renamed, set a repository variable `RENDER_SERVICE_NAME`
instead of editing the workflow.

### If it still fails

- `401` on lookup → regenerate the key under Account Settings → API Keys and update
  `RENDER_API_KEY`.
- `200` but "No Render service named ... is visible" → the key is scoped to a workspace that does
  not own the service. The error lists every service the key can see; use an account-scoped key or
  the key for the right workspace.
- `Deploy Labs` is independent of this workflow and is unaffected.
