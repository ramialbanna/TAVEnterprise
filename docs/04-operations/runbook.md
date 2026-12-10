# TAV-AIP Runbook

Production operations guide for the Cloudflare Workers, web app, Cox/Manheim valuation path, and incident response.

## Production Surfaces

- Main Worker: `tav-aip-production`
- Intelligence Worker: `tav-intelligence-worker-production`
- Web app: `tav-enterprise.vercel.app`
- GitHub repository: `ramialbanna/TAVEnterprise`

Use `docs/04-operations/handoff.md` for current branch/PR state.

## Deploy

Deploys are manual in this repo state.

Main Worker:

```bash
npm run deploy
```

Intelligence Worker — **always use the guarded scripts** (they run `check-intel-secrets.sh` first and block the deploy if any Manheim secret is missing):

```bash
# Staging
npm run deploy:intelligence:staging

# Production
npm run deploy:intelligence:production
```

Do not use the bare `npm run deploy:intelligence` for staging/production deploys — it skips the secret check.

> **Why this exists:** Cloudflare secrets are stored per-worker-name and per-environment. They survive normal redeployments but are silently absent when deploying to a new environment for the first time, after a worker is renamed, or after `wrangler secret delete` is run. The check script catches this before the deploy rather than discovering it after MMR lookups start returning 401.

**On Windows:** run the scripts from Git Bash or WSL. PowerShell cannot execute `.sh` scripts directly.

### Verify secrets manually

```bash
# Check without deploying (Git Bash / WSL / CI)
npm run check-secrets:intelligence:staging
npm run check-secrets:intelligence:production

# Or directly:
bash scripts/check-intel-secrets.sh --env staging
bash scripts/check-intel-secrets.sh --env production
```

Before deploying:

1. Confirm you are on the intended branch.
2. Confirm `git status -sb` has only intended changes.
3. Run the verification loop.
4. Run `npm run check-secrets:intelligence:<env>` — fix any missing secrets before continuing.
5. Deploy one Worker at a time.
6. Run smoke checks immediately after deploy.

## Smoke Checks

Health:

```bash
curl -sS https://tav-aip-production.rami-1a9.workers.dev/health
```

Admin routes require `ADMIN_API_SECRET`. Do not print the value.

Contract probe:

```bash
set +x
ADMIN_API_SECRET="$(awk -F= '/^ADMIN_API_SECRET=/{v=$0; sub(/^ADMIN_API_SECRET=/,\"\",v)} END{print v}' .dev.vars)"
curl -sS -H "Accept: application/json" \
  -H "Authorization: Bearer ${ADMIN_API_SECRET}" \
  https://tav-aip-production.rami-1a9.workers.dev/admin/valuations/contract-probe
unset ADMIN_API_SECRET
```

Expected #45 Cox path:

- catalog: `/wholesale-valuations/vehicle/mmr-lookup/*`
- valuation: `/wholesale-valuations/vehicle/mmr/search/*`
- legacy `/valuations/*`: not provisioned for this account.

## Secret Names

Never write values into docs, GitHub, Obsidian, logs, or screenshots.

Main Worker:

- `APP_API_SECRET`
- `ADMIN_API_SECRET`
- `WEBHOOK_HMAC_SECRET`
- `TAV_INGEST_SECRET` (optional; the TAV-owned Facebook scraper's own `/ingest` key, accepted for `source: "facebook"` only)
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `INTEL_WORKER_SECRET`

Intelligence Worker:

- `INTEL_SERVICE_SECRET`
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `MANHEIM_API_VENDOR`
- `MANHEIM_GRANT_TYPE`
- `MANHEIM_SCOPE`
- `MANHEIM_CLIENT_ID`
- `MANHEIM_CLIENT_SECRET`
- `MANHEIM_TOKEN_URL`
- `MANHEIM_MMR_URL`

Web/Vercel:

- `AUTH_SECRET`
- `AUTH_GOOGLE_ID`
- `AUTH_GOOGLE_SECRET`
- `APP_API_BASE_URL`
- `APP_API_SECRET`

## Rollback

Prefer rollback over uncertain hotfixes when a production incident begins immediately after a deploy.

1. Stop new merges/deploys.
2. Identify the last known-good commit.
3. Revert or redeploy the known-good Worker version.
4. Verify `/health` and the affected smoke route.
5. Open an incident note using `docs/incidents/incident-template.md`.

## MMR-First Ingest (ADR 0006)

`MMR_FIRST_REGIONS` in `wrangler.toml` lists the regions that price a car before checking its
seller, and keep dealer cars. It is an ordinary setting, not a secret. Empty means the old order.
Use region keys separated by commas, or `all`.

**Before turning on any region:**

1. Migration 0088 is applied. It must be there before the Worker that uses it.
2. The Fly seller job is redeployed. The older version marks known-dealer cars as bad leads, which
   would hide the new dealer leads.
3. Before going past the first region, the Manheim lookup limit is settled.

**To turn a region on or off:** change the setting under `[env.production.vars]`, merge, and deploy
the main Worker. A value changed only in the Cloudflare dashboard is replaced on the next deploy.

**Cars kept per seller type, per day:**

```sql
SELECT date_trunc('day', seller_type_at) AS day, seller_type, seller_type_source, count(*)
FROM tav.normalized_listings
WHERE seller_type_at > now() - interval '3 days'
GROUP BY 1, 2, 3 ORDER BY 1 DESC, 4 DESC;
```

Workers Logs has one `ingest.seller_type` line per car.

**To undo it:** empty the setting and deploy. New dealer cars are dropped again. Leads already
saved stay, and the columns can stay.

## Max Buy Refusals

When the Max buy worker turns a car down, the main worker logs `app.maxbuy_async.failed` with a `reason`:

- `validation_error (region: invalid_enum_value)`: `maxbuy-worker` is older than the region list. Redeploy it.
- `invalid_vin (...)`: the VIN is wrong. Nothing to do.

**When you add a region, redeploy `maxbuy-worker` as well as the main worker.** It is built with its own
copy of the list. From 2026-11-16 to 2026-12-10 it refused every car sent from 39 newer regions.

```
npx wrangler deploy --config workers/maxbuy-worker/wrangler.toml --env production --keep-vars
```

## Incident Response

Treat these as high priority:

- production outage
- bad valuation/scoring output
- secret exposure
- schema/data integrity regression
- stale-listing suppression regression
- browser exposure of server-only credentials
- unauthorized automation activity

First 10 minutes:

1. Identify blast radius.
2. Freeze risky changes.
3. Preserve evidence: PR, SHA, logs, payload shape, timestamps.
4. Rotate secrets immediately if any value may have leaked.
5. Prefer containment before cleanup.

## Autopilot Breach Guardrail

RuFlo / claude-flow autopilot caused unauthorized commits and a PR merge on 2026-05-17. Keep it disabled. Do not restore `.claude-flow`, `.swarm`, RuFlo MCP entries, or auto-commit hooks without a deliberate governance decision.

Evidence lives in Obsidian session notes and `ClaudeMemory/Mac-Studio/Claude-tav-aip/project_autopilot_breach.md`.
