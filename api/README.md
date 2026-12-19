# TempoTuner leaderboard API

Azure Functions (Node 24, v4 programming model) + Azure Table Storage. Scores
are recomputed server-side from raw tap intervals using the exact same code the
app runs (`shared/scoring.ts`), so client and server can't drift.

## Endpoints

- `GET /api/daily?day=YYYY-MM-DD` — today's challenge: title and artist only.
  The BPM (the answer) never leaves the server before a run is scored, and only
  the current day (±1 for timezones) is served so the rotation can't be scraped.
  The full song list lives in `src/lib/songs.ts` — server-side only, on purpose.
- `POST /api/score` — `{ uuid, nickname?, day, bpms[16] }`. Rescores the raw
  intervals and returns score + actual BPM + today's rank. With a nickname the
  run goes on the leaderboard (first submission per uuid+day wins; later ones
  return the recorded result). Without one it's scored but not stored. Rejects
  machine-perfect runs and stale/future days.
- `GET /api/leaderboard?day=YYYY-MM-DD&uuid=...` — top 20 for the day + top 20
  all-time. All-time is the sum of each player's best 15 scores from their
  most recent 20 attempts; players need 8 attempts to appear. The response
  still includes a provisional placement for players below that minimum.
- `GET /api/flags?code=<function key>&days=7` — **admin only** (function-key
  protected). Flagged submissions for review, newest first, with the exact
  `bpms` that were posted. See "Cheat flags" below.
- `keepwarm` timer — pings itself every 5 min so the consumption plan stays warm.
- `POST /api/push/subscribe` — `{ subscription, tz, uuid }` (a `PushSubscription.toJSON()`
  plus the browser's IANA timezone and the device uuid). The app re-sends it on
  every start while subscribed. `POST /api/push/unsubscribe` — `{ endpoint }`.
  Rows live in the `pushsubs` table, keyed by a hash of the endpoint.
- `pushDaily` timer — hourly; pings every subscriber whose local time is 10:00
  with that day's daily number and song, unless their uuid already scored a run
  that day (checked against the `reveals` table, which records anonymous runs
  too). Revoked subscriptions (404/410) are deleted as it goes.

### Web Push (VAPID) keys

`pushDaily` needs a VAPID key pair in the function app settings, otherwise it
logs a warning and does nothing. The **public** key is also hard-coded in
`src/lib/push.ts` — the two must be a pair. Generate with
`npx web-push generate-vapid-keys`, then:

```bash
az functionapp config appsettings set -n tempotuner-api -g tempotuner-rg --settings \
  VAPID_PUBLIC_KEY=<public> VAPID_PRIVATE_KEY=<private> VAPID_SUBJECT=https://tempotuner.app
```

Never commit the private key (`local.settings.json` is gitignored).

## Data model (one table: `leaderboard`)

| PartitionKey | RowKey | contents |
| --- | --- | --- |
| `2026-07-24` (day key) | uuid | nickname, score, guess, octave, wobble |
| `player` | uuid | legacy nickname/aggregate data (no longer used for ranking) |

All-time standings are calculated from the daily rows, so the new rules apply
to existing players without a migration.

## Cheat flags (warn-only)

`POST /api/score` runs a few checks (`src/lib/flags.ts`). They **never** reject
or hide a run — when one fires, the submission is copied to the `flags` table
for a human to look at. Reasons:

- `off-timer-grid` — browsers round `performance.now()` to a fixed step (5µs,
  100µs, 1ms, 1/60s), so every real interval `60000/bpm` lands on that grid.
  Two or more intervals off every grid means the numbers weren't tapped.
- `ip-saw-answer` — a leaderboard run from an IP where a *different* uuid
  already got today's answer back (e.g. an anonymous probe). Also what a
  household on shared Wi-Fi looks like, so treat it as a hint only.

The code is public, so these catch low-effort scripts, not determined ones.

| table | PartitionKey | RowKey | contents |
| --- | --- | --- | --- |
| `flags` | day | `uuid_ms` | nickname, score, reasons, detail, raw bpms, ipHash, user agent |
| `reveals` | day | `ipHash_uuid` | first time that IP+uuid got the answer |

IPs are only stored as `sha256(salt|day|ip)`, so hashes can't be reversed or
linked across days. The salt is the `IP_HASH_SALT` app setting (falls back to
the storage connection string). To act on a flag, delete the player's row in
the `leaderboard` table (PartitionKey = day, RowKey = uuid) with Storage
Explorer or the portal.

Storage uses the function app's own `AzureWebJobsStorage` account — nothing to configure.

## One-time Azure setup

```bash
az group create -n tempotuner-rg -l westeurope

# storage account name must be globally unique, lowercase, ≤24 chars
az storage account create -n tempotunerstorage -g tempotuner-rg -l westeurope --sku Standard_LRS

az functionapp create -n tempotuner-api -g tempotuner-rg \
  --consumption-plan-location westeurope \
  --runtime node --runtime-version 24 --functions-version 4 \
  --storage-account tempotunerstorage --os-type Linux

# CORS: only the app may call the API from a browser
az functionapp cors add -n tempotuner-api -g tempotuner-rg --allowed-origins https://tempotuner.app
```

If you pick different names, update `AZURE_FUNCTIONAPP_NAME` in
`.github/workflows/deploy-api.yml` (the app *name*) and `API_BASE` in
`src/lib/leaderboard.ts` (the app's full default *hostname* + `/api` — newer
apps get a unique hostname like `<name>-<hash>.<region>-01.azurewebsites.net`,
shown on the app's Overview page).

## GitHub OIDC (federated credential, no secrets)

> Actually used: the portal's Deployment Center set this up automatically
> (2026-07-23) — it created the identity + repo secrets (the
> `AZUREAPPSERVICE_*` names referenced in deploy-api.yml). One gotcha: GitHub
> presents ID-augmented OIDC subjects (`repo:owner@id/repo@id:ref:...`), so the
> federated credential's Subject in Entra must match that exact string — copy
> it from the AADSTS700213 error if login fails. The manual steps below are
> kept for reference/recreation.

```bash
# 1. App registration the workflow will log in as
az ad app create --display-name tempotuner-deploy
# note the appId (client id) it prints, then:
az ad sp create --id <appId>

# 2. Trust pushes to main of this repo
az ad app federated-credential create --id <appId> --parameters '{
  "name": "tempotuner-main",
  "issuer": "https://token.actions.githubusercontent.com",
  "subject": "repo:sgebb/TempoTuner:ref:refs/heads/main",
  "audiences": ["api://AzureADTokenExchange"]
}'

# 3. Let it deploy to (only) the function app
az role assignment create --assignee <appId> --role "Website Contributor" \
  --scope $(az functionapp show -n tempotuner-api -g tempotuner-rg --query id -o tsv)
```

Then add three GitHub repo secrets (Settings → Secrets and variables → Actions):

- `AZURE_CLIENT_ID` — the appId above
- `AZURE_TENANT_ID` — `az account show --query tenantId -o tsv`
- `AZURE_SUBSCRIPTION_ID` — `az account show --query id -o tsv`

Push to main (or run the workflow manually) and the API deploys.

## Local development

```bash
cd api
npm install
cp local.settings.sample.json local.settings.json
npm run build
func start   # needs Azure Functions Core Tools v4 + Azurite (or a real storage conn string)
```
