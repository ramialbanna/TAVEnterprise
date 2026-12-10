# Next Steps — MMR Lab

**Last updated:** 2026-10-30 · **Goal:** **near-100% MMR hit rate on eligible inventory.** Everything else is secondary.

Cox will not return a price without a style (`bodyname` is a required path segment — `manheimHttp.ts` short-circuits trimless calls with `cox_ymm_requires_trim`). So **"raise the MMR hit rate" and "resolve a complete Year + Make + Model + Style" are the same task.** There is no partial-credit valuation.

**Legend:** `[x]` done · `[~]` in progress · `[ ]` not done

---

## Fresh chat handoff (2026-10-19)

**Read this first.** Detail lives in the item sections below. Do not re-run the §74 48h soak — it is closed.

### Repo

- Path: `TAVEnterprise-main/TAVEnterprise-main/` (workspace root may be `TAV Enterprise/`)
- **Git:** the `afd97231` upload is this commit. Fly was not redeployed.
- `.gitignore` excludes `scripts/_tmp-*`.

### Production

| Surface | ID / version | What shipped |
|---------|----------------|--------------|
| **Worker** | `7bce148f` (`tav-aip-production`) | Block list auto-save needs **3** live cars. Prior same day: `f6f5e0f7` (Haiku 5.5 style calls, seller-photo cap, decision reuse). Deployed 2026-10-30 with `--keep-vars`. Secrets not touched. Before that: `252c2d38` (financing offers, 2026-10-27). |
| **Web** | `6f37651` on Vercel (auto from `main`; app still `ca0700d` behavior) | Docs + SQL only in `6f37651`. Needs action client filter **24h**. Secrets not touched. |
| **Fly enrich** | no redeploy 2026-10-19 | Enrich window is **not** the sheet window. The `scraper_dealership` queue skip is in the repo only. Health: https://tav-seller-enrich.fly.dev/ |

### This session (2026-10-30)

Spend check, then two production deploys. Secrets were not touched. A Cursor rule now says secret changes are done by hand in the Cloudflare dashboard (`.cursor/rules/cloudflare-worker-secrets.mdc`).

- **Style calls are Haiku 5.5.** `LLM_YMMS_MODEL` is `claude-haiku-5-5` on production. Sonnet was still the Year/Make/Model/Style model. Seller classification was already Haiku. Logged Sonnet from Oct 24–29 was about **$188**. The same listing was being asked again every scrape.
- **Do not pay twice for a style.** A paid decision from the last 24 hours is reused. A `needs_review` is reused until the listing is gone, because those never become aliases. A Cox "no price" retry does not fire on a reused decision. Two copies of the same URL in one scrape share one call. Lookup is `tav.latest_paid_llm_ymms_decisions` (migration `0081`).
- **Seller photos are smaller and remembered.** Cap is **4**, and Facebook thumbnail size is sent (`ctp=s261x260` stays or is put back). The verdict is stored in `tav.seller_classify_cache` by listing URL, including ads that are rejected before a listing row exists. Live on Worker `f6f5e0f7`.
- **Block list saves at 3 live cars, not 2.** The ad still drops. A buyer flag can still save one profile. Profiles already on the list were left there. Since the gallery check went live on Oct 19, **1,253** profiles were auto-added, almost all under personal names. Live on Worker `7bce148f`.
- **Financing auto-reject was left on.** "Easy financing" / "financing available" / "financiado" still drop the car. That was the newest wide net (73 unique ads overnight) and was paused on purpose.
- **Overnight from 11pm Oct 29:** 1,699 scrape rows, 201 new stored cars, **11 leads** (6 good, 5 fair). Most rejects were the same dealer ads seen again. Of the 201 that got through, the rest scored a pass and never reached Needs action.

### This session (2026-10-27)

- **Financing offers drop the car.** Live Worker `252c2d38`. "Easy financing", "financing options", "financiamento", and "financiado" auto-reject. "No financing" does not. 165 stored offers were marked `bad_lead`. They were **not** added to `blocked_sellers`.
- **Seller unchecked is off.** The chip is no longer sent. The web strip is in the repo and not deployed.
- **Scraper `details` is null** since 2026-10-26. New Facebook rows have no description and no seller, so the financing rule cannot see the Facebook copy. Example items `1845619419779730` and `1629210865369899`.
- **§82 is not started.** Second financing offer from the same profile URL should blacklist that URL. Write it up below. Do not build it in this chat.

### This session (2026-10-21)

- **§81 hit-rate regression found and fixed. Live** Worker `9c0a15bf` 2026-10-21 14:13Z (`--keep-vars`, secrets not touched; Claude `llm_hit` rows confirmed after deploy). Rollback: `npx wrangler rollback --env production afd97231-b7d8-4c63-8e08-6b6004a37014`. Deduped hit was **90–91%** Oct 11–14 and **77–79%** Oct 19–21. `model_variant_missing` went **~1% → ~9%**. Cause: §81 skipped Claude when the scraper make/model was clean. A clean model is not a Cox style. Since Oct 19, listings with no Claude call hit **75.2%** (mvm **11.4%**); listings Claude saw hit **84.8%** (mvm **0.7%**). Claude calls fell from ~5k/day to ~1k/day. Fix `80a59d6` on branch `fix/72-restore-claude-style-pick`: the skip is removed. The scraper make/model is still stored and still fed to Claude. Expect Claude spend to return to the ~5k calls/day level.
- **No ingest snapshots Oct 16–18.** Not investigated.
- **§73 eval upgraded** `dc4c945`: gallery (up to 4 photos), a VIN-decoded truth slice (221 single-style VIN decodes in the last 3 days), keys from env first. Not run yet.

### This session (2026-10-19 evening)

- **§71 gallery dealer check — live** Worker `afd97231-b7d8-4c63-8e08-6b6004a37014`. Haiku gets the stored gallery, cap **20**, including when make/model and a profile URL are already clean. Prompt tells it a driveway in frame one does not override a lot later. **0.85 was not tightened.** Deploy was `npx wrangler deploy --env production --keep-vars`. Secrets not touched. Web not deployed. Fly not redeployed. **Git catch-up is this commit.**
- **Halt SMS worker change rode along** in that same upload. If the halt number is unset, the Worker uses the deal-alert number and returns Twilio's error code on failure. The Fly log line that prints that code is still local only. A text has not been confirmed.
- **Anthropic credits and GoLogin traffic are funded.** Those are not next steps.

### This session (2026-10-19)

- **§81 — live** Worker `2a216392`. Build 0.0.6 fields are stored. Old field names still work. Secrets not touched. Git catch-up is this commit.
- **§80 rode along in that same upload** because the contact-key files were already in the working tree. Migration `0078` is applied (2026-10-15). `tav.listing_contact_keys` exists and has **0 rows**, so `contact_repeat` has not dropped a car yet. Migration `0079` (`public.listings` RLS) is applied (2026-10-17).

### This session (2026-09-21)

- **Needs action 24h / enrich 1h — live.** Tab was 1h (same constant as GoLogin), so the sheet showed ~9 leads. Split: Worker + web `ca0700d` / Worker `b9cad046`. Fly still only visits the last hour of would-be Needs action so a proxy refill does not walk a 24h backlog.
- **Disk 81% — leak stopped, prune applied, VACUUM FULL done 2026-09-21.** `schema_drift_events` had **3.1M** `unexpected_field` rows (`isPending` / `isLive` / `isSold` / `isHidden` on every listing). Truncated. `raw_listings` kept last **14d** (~281k); older payloads deleted. Migration `0074` (`ON DELETE SET NULL`, `prune_ingest_payloads`, FK indexes). Daily cron calls prune (cap 25k). Worker `6aeff6a4`. `VACUUM (FULL, ANALYZE)` ran: `raw_listings` 2034 MB → 752 MB, DB 4962 MB → 3681 MB. Dashboard % may lag.
- **§78 — Worker live `6aeff6a4`.** Matcher no longer prices GLC 300 as AMG 43; ingest writes Cox make/model/style onto the listing. Existing queue rows stay wrong until re-ingest. **Git catch-up done** (this commit).
- **§75 RLS — live + git `6f37651` pushed.** Migration `0075` on all 54 `tav` tables, no FORCE, no anon policies. `anon`/`authenticated` SELECT + RPC execute revoked. `service_role` still reads (207k listings). Verified permission denied for Data API roles.

### Earlier session (2026-09-07 afternoon)

- **Fly recovery confirmed** after the proxy refill: health ok, `ok wrote needs_action`, URLs **5,506**, proxy **~30.5 / 42 GB** (~11.5 GB left). Monitor still shows leftover 503s in logs (not a current outage).
- **`/admin/blocked-sellers` shipped** (`927c3c1` + Worker `8d56e2a1`). Groups url+name keys; Facebook + Marketplace links; remove from list.
- **Nobody in `tav.users` was admin** — every row was `closer`, so the page redirected to Opportunities. Promoted **`rami@texasautovalue.com`** and **`automation@texasautovalue.com`** to `admin`. `twillio1@texasautovalue.com` is still `closer`.
- **Table cleanup** (`763e0e7`): sort (newest default, or click Seller / Listings / Blocked), filters for origin / one-vs-many listings / has-URL vs name-only, search also matches listing titles.
- **Soak auto-block review — done 2026-09-07** (human pass on `/admin/blocked-sellers`).
- **Block list is URL-only — shipped + deployed 2026-09-07.** Stopped writing `name:` keys. Auto persist was 2+ live cars, raised to **3+** on 2026-10-30 (Worker `7bce148f`). Buyer flag may persist one URL. Same profile with 3+ live cars is a dealer even if the copy is empty. Deleted **106** name-only rows; **19** URL rows remain. Worker `41c65562` + Fly redeployed. CI typecheck fix `574b6c4`. Secrets not touched.
- **§68 Worker deploy — `0453cc02` 2026-09-07.** `upsertSourceRun` treats `truncated` / `failed` as terminal. 17 stale rows marked `completed` so retries cannot reopen them. Secrets not touched.

### Where things stand

**§74 soak — closed 2026-09-07.** Needs-action enrich + sheet gate work when the GoLogin residential proxy has data. Facebook never checkpointed. Every stop was an empty proxy (Sep 2, T+23h on Sep 4, then Sep 6). Recovery after the 2026-09-07 refill is **confirmed**. Do **not** start action 6 (more Facebook logins); there was no ban. Soak auto-block review on `/admin/blocked-sellers` is **done**.

**§72 / §73 — Anthropic credits are in (2026-10-19).** The September reading still stands until a new one is taken: deduped hit **79.4%** last 7d / **77.7%** last 24h, `llm_hit` **0**, `llm_unavailable` the largest miss. That was the no-credit ceiling. Sample-only eval is done. The 200-row Claude run is no longer blocked.

**§68 — stuck `running` closed 2026-09-22.** 88 rows older than 30m marked `completed` (`error_message = stale_running_closed`). Oldest was Sep 7. One `running` row younger than 30m was left (live ingest). Worker `8f682640`: a webhook retry of a `running` row older than 30m closes it instead of reprocessing; daily cron `close_stale_source_runs` is the backstop. Secrets not touched. Also shipped the already-pushed Refresh MMR keep-on-screen commit (`66af8fc`), which was not on the previous Worker.

**§75 — RLS live 2026-09-21.** Migration `0075`. Git **`6f37651` pushed**. All 54 `tav` tables have RLS on, **no FORCE**, no anon policies. `anon`/`authenticated` SELECT + RPC execute revoked. Service role still reads (207k listings).

**§69 admin page 400 — 2026-09-09.** `/admin/blocked-sellers` showed `db_error` then `upstream_unavailable`. Cause: listing join was one giant PostgREST GET, then chunked sequential scans past the 12s proxy. **Fix:** RPC `listings_for_seller_urls` + seller_url index (migration `0073`). **Deployed** Worker `79606324`. Secrets not touched.

**§59 MaxBuy — ingest linkage shipped; identity write-back is §78.** Noted 2026-09-09 / 2026-09-21.

**§78 — ingest Cox identity — live Worker `6aeff6a4` 2026-09-21.** Buyer Refresh on a 2022 GLC 300 failed even though ingest already had MMR + MaxBuy. Listing stayed `glc 300` / trim empty while the snapshot priced AMG GLC 43 (`styles[0]`). Matcher now prefers leftover series numbers + SUV over `styles[0]`; ingest writes Cox make/model/style onto the listing. Existing queue rows stay wrong until re-ingest. **Git catch-up done.**

**§76 — live.** Worker `0543ff2e` + web `80fff9f`. Facebook without `seller_url` lands with **Seller unchecked**. Needs action sheet is **24h** (`ca0700d` / `b9cad046`); enrich stays **1h**.

**Disk — prune + VACUUM FULL done 2026-09-21.** `raw_listings` 2034 MB → 752 MB. DB 4962 MB → 3681 MB.

**§81 — live Worker `2a216392` 2026-10-19.** Gallery, numeric seller profile, miles, and a clean make/model are stored. The Claude skip on a clean make/model is **reverted** (`80a59d6`, live Worker `9c0a15bf` 2026-10-21) because it cost ~13 points of hit rate. A dealership name or dealer seller type drops the car. A name, a `pfbid`, or a blank seller still goes to GoLogin. Secrets not touched. Git catch-up is this commit.

### Do next (priority)

1. **Re-read the deduped hit rate after 24h** (from 2026-10-21 14:13Z). The §72 fix is live on `9c0a15bf`; target is back at ~90%.
2. **§73** — run the eval within ~3 days of sampling (photo links expire in ~5). Keys go in the shell session only, never a file. See §73. Then R2 capture + prod vision tier (ambiguous subset only).
3. **Confirm the halt text.** Worker fallback is on `afd97231`. Fly was not redeployed, so the richer log line is local only. The text fires only when 08, 09, 01, and 02 are all paused.
4. **Watch §72** — `ingest.mmr_rate_limit_retry_pass` / `llm_ymms.f_series_trim_axis_alias` in Workers Logs. `llm_ymms.skipped_clean_scraper_identity` is gone after the fix deploys. Do not soak last-resort again. Do not tighten the §71 0.85 gate until the gallery call is scored.
5. **§82 — second financing offer blacklists the profile URL.** Not started. Spec below. It does nothing until the scraper sends `details` again.

### Key commands

```bash
# Fly / proxy (503 = check GB first)
npm run monitor:fly-soak
node scripts/gologin-assign-residential.mjs --traffic-only
npm run gologin:enrich -- --queue-only --limit 10
fly logs -a tav-seller-enrich
fly status -a tav-seller-enrich
npm run gologin:enrich:deploy   # after enrich script changes

# §73 vision eval (credits are in)
npm run eval:ymms-vision -- --sample-only
npm run eval:ymms-vision -- --limit 200 --concurrency 2

# Worker — --keep-vars is required. Secrets stay on the Worker.
npx wrangler deploy --env production --keep-vars

# Verify
npm test
cd web && npm run lint && npm run typecheck && npm test
```

### Do not

- Run `npm run gologin:enrich:daemon` locally while Fly is up (same `fb_buyer_10` profile).
- Reset the §74 soak clock on a proxy top-up.
- Create more Facebook accounts (action 6) unless this login is checkpointed.
- Compare MMR hit rates using raw snapshot counts — use **deduped** latest snapshot per listing.
- Re-soak proven-aware last-resort. It is closed; F-series listing-word trims are a §73 problem.
- Write `name:` keys to `blocked_sellers`. URL only. A one-listing person name must not ban the name.
- Treat a Facebook **display name** as a checked seller. Chip stays until a profile URL exists.
- Render **Estimated YMMS**, **Estimated MMR**, or **Possible duplicate** on Opportunities. Dead chips.
- Couple the Needs action **sheet** window to the GoLogin enrich window. Sheet is 24h; enrich is 1h.

### Current MMR snapshot (2026-09-07, deduped)

| Window | Listings | Hit | `llm_unavailable` | `not_proven_bookable` | `cox_no_data` | `trim_missing` | `model_variant_missing` |
|--------|---------:|----:|------------------:|----------------------:|--------------:|---------------:|------------------------:|
| Last 7d | 19,893 | **79.4%** | 1,387 | 868 | 845 | 790 | **0** |
| Last 24h | 1,633 | **77.7%** | 132 | 69 | 53 | 80 | — |

With Claude (2026-08-15, ~21h): hit **90.0%**. Claude-offline soak closed 2026-09-03 at **79.0%**. `cox_proven_bookable` **14,461** rows (2012: **467**).

**Failure classes (September reading):** (1) abstention gone — `model_variant_missing` 0%. (2) listing-word F-series trims (`XLT`/`Lariat`/`Platinum`) still `not_proven_bookable`. (3) `llm_unavailable` was the largest miss while Claude was offline. Credits are back; re-read the hit rate after ingest is using them again.

---

## Corrections to earlier versions of this doc

Recorded so nobody re-derives them. Rows below 2011/BMW updated 2026-08-14.

| Previous claim | Reality |
|----------------|---------|
| Scope is "Dallas FB" | Task is **`texas-nick-task`** — 9 Texas metros; a second task adds 4 Oklahoma metros. **13 metros.** Dallas is ~30% of volume. Every "Dallas FB" number in the history below is actually statewide + OK. |
| Alias retirement (prod `e779a844`, 14:40Z) caused the miss-mix shift | The shift happened at **09:00Z**, ~6h *before* that deploy. `model_variant_missing` went 1–2% → ~20% and `cox_no_data` 35% → 11% inside one hour and stayed. The retry deploy is not visible in the data. Cause still unconfirmed; migration `0070` (aliases 865 → 324) is the leading candidate. |
| `year_below_valuation_floor` logs 0 rows — "verify the gate fires" | **It fires.** First row at 15:00Z, right after deploy. The zeros were pre-deploy. Volume is now tiny because the scraper itself excludes `2008`/`2009`/`2010` by keyword. |
| Phase 0 catalog extended to 2011 | **2011 is in** (2,531 rows, cron 2026-08-14 06:09Z). **2012 synced 2026-08-15 06:00Z** (2,554 rows) — Cox 404 cleared. The proven-bookable-as-2012-candidate-list workaround is obsolete. |
| BMW ~4.9% hit | Was **2.5%**. After punctuation-insensitive make match + canonical Cox tokens: **83.8%**. |
| `cox_no_data` is the cab × engine × trim combination explosion | Mostly **wrong model token**, not wrong trim. Used to send listing words to Manheim (`ford / super duty / xl`, `bmw / x3 sdrive30i / sport`, `chevrolet / 2020 chevy / lt`). The proven-bookable gate now misses those as `not_proven_bookable` instead of calling Cox. Remaining `cox_no_data` (5.2%) is catalog-valid first-time styles. |
| Raw snapshot attempt counts for hit rate | **Understate hit** — re-pricing writes multiple rows per listing. Use **deduped** latest snapshot per `normalized_listing_id`. Sep 2026 soak: raw **77.3%** vs deduped **79.0%** on the same window. |
| Listing photos are unavailable | **The thumbnail is a rendering, not the file.** Strip `&ctp=s261x260` from the `primaryImage` URL and the same signed link returns **1536×1536**. Verified. See §73. |

---

## Assets

| Asset | Size | Why it matters |
|-------|-----:|----------------|
| **Proven-bookable combinations** | **14,461** rows in `tav.cox_proven_bookable` (2012: **467**) as of 2026-09-07 | Stronger than `cox_catalog_tree` — the tree says a row exists, this says Cox actually returned money. Last-resort + listing-text are gated on this set. Grew 10,939 → 14,161 → 14,461. |
| **Full-resolution listing photos** | gallery, typically 8–10 | `upgradeFacebookListingPhotoUrl` strips `&ctp=s261x260`. §73 eval harness shipped. Credits are in; the 200-row Claude run has not been started. |
| ~~**VINs sitting in description text**~~ | ~80/day | **Now read** — §72 action 4. Was 0% populated. |
| **GoLogin FB session** | 1 profile | `fb_buyer_10_Marcus Vance_MA`. Logged-in Marketplace sees seller profile URLs Apify does not. §74. **No checkpoint** through the soak. |
| **Fly seller enrich** | 1 machine, `ord` | `tav-seller-enrich` — always-on GoLogin Cloud daemon. `fly.seller-enrich.toml`. Do not run local `--loop` on the same profile. |
| **GoLogin residential traffic** | **funded 2026-10-19** | Floppydata geo. Empty proxy → Cloud **503**, not checkpoint. Not a current task. |

---

## Critical rules

### Never round MMR adjustment dollar values

Cox returns cents-precision values for odometer, build-options, grade, colour and region adjustments. Any rounding — even to the nearest dollar — diverges from Manheim's native tool and misleads buyers.

1. Forward Cox adjustment values (`adjustedBy.Odometer`, `adjustedBy.buildOptions`, `adjustedBy.Grade`) to the frontend as-is. No `Math.round`, no `toFixed`, no division by 1,000.
2. `nonZeroDelta` in `mmr-adjustment-display.ts` rounds to the nearest dollar. Acceptable only because Cox already returns whole-dollar integers — do not widen it.
3. Mileage cache keys must use the exact odometer value. **History:** a 5,000-mile bucket in `deriveVinCacheKey` / `deriveYmmCacheKey` returned `+$3,000` (cached 5,000-mile result) instead of `+$2,560` for 5,800 miles. Fixed 2026-06-20.

### Never invent odometer (item 54)

If miles are unknown, leave them unknown. No 15k/year estimator for MMR, Max buy or deal math. Omit the odometer from the Cox call, keep **Mileage unknown** on the deal, use mileage band `unknown`. Asking price is still required for Max buy. Y/M/M/S guessed from a title is fine; fake miles are not.

### Never mislead a buyer

No price is better than a wrong price. This is why blind sibling-variant retry was rejected (§72).

---

## Product principle — identity paths + always-fresh valuation

Both paths must work, and both must end in a current valuation:

1. **VIN-first** — valid VIN → Cox decode → fill Y/M/M/(S) → persist → fresh MMR + Max buy (item 48).
2. **Y/M/M/S-first** — pick catalog year/make/model/series → same fresh MMR + Max buy (item 46).

Rules:

1. After a VIN decode or Y/M/M/S save that changes valuation identity, auto-run (or clearly offer) live MMR + Max buy. A hidden "Refresh valuation" must not be the only path.
2. VIN decode must write Cox-catalog-compatible dropdown values (reuse `matchCatalogOption`). Orphan free text in a select is a failure.
3. Failed decode: keep user input, show an error, never clear YMM or wipe a prior good valuation (items 49, 50).
4. One shared identity → valuation pipeline for detail and MMR Lab.
5. Ingest identity must persist and display on detail end-to-end. Blank Cox dropdowns while the queue shows a wholesale number is a bug. **§78** writes Cox tokens onto `normalized_listings` after MMR.

---

## Context

**TAV-AIP** — internal buyer app for Texas Auto Value. Next.js in `web/`; API is a Cloudflare Worker in `src/` (proxied via `web/app/api/app/*`).

### Identity pipeline (where the hit rate is won or lost)

| Stage | Path |
|-------|------|
| Ingest loop | `src/ingest/runIngestItemLoop.ts`, `applyCoxIdentityFromMmr.ts` |
| Retry pass | `src/ingest/coxNoDataRetryPass.ts` |
| Identity ladder | `src/valuation/resolveListingWithLLM.ts`, `src/valuation/workerClient.ts` |
| Offline matcher | `src/valuation/matchListingToCoxCatalog.ts`, `resolveListingToCatalog.ts`, `selectCatalogStyle.ts`, `catalogStyleTokens.ts` |
| Alias lookup / learn | `src/persistence/mmrStyleAliases.ts`, `src/valuation/learnIngestStyleAlias.ts`, `catalogAliasValidation.ts` |
| Year floor | `src/valuation/valuationEligibility.ts` |
| FB parser | `src/sources/facebook.ts`, `listingParseHygiene.ts` |
| Ineligible filter | `src/ingest/listingVehicleEligibility.ts` (hook in `runIngestItemLoop.ts`) |
| Claude prompt | `src/llm/ymmsPrompt.ts`, `src/llm/anthropicClient.ts` |
| Miss audit | `src/persistence/valuationSnapshots.ts`, `src/persistence/llmYmmsDecisions.ts` |
| Catalog sync | `src/catalog/syncCoxCatalogTree.ts`, `scripts/sync-cox-catalog.mjs` |
| Proven-bookable gate | `src/valuation/provenBookable.ts`, `src/persistence/coxProvenBookable.ts`, `resolveLastResortCatalogPick` in `workerClient.ts` |
| Seller enrich (GoLogin) | `scripts/enrich-facebook-sellers.mjs` (Fly: `Dockerfile.enrich`, `fly.seller-enrich.toml`) |

### App surfaces

| Area | Path |
|------|------|
| Opportunities page | `web/app/(app)/opportunities/page.tsx` |
| Queue client / tabs / table | `_components/opportunities-client-new.tsx`, `-queue-tabs.tsx`, `-table-new.tsx` |
| Detail client | `_components/opportunity-detail-client-new.tsx` |
| Valuation block | `_components/opportunity-valuation-block.tsx` |
| Worker list + view rules | `src/persistence/opportunities.ts` |
| API routes | `src/app/routes.ts` |
| Web CI rule | `.cursor/rules/web-ci-react-effects.mdc` (lint + typecheck before push) |

### Verify after each item

```bash
cd web && npm run lint && npm run typecheck && npm test
cd .. && npm run lint && npm run typecheck && npm test
```

Suite is **1537+ tests** (1 known fail in `opportunityWorkflow.test.ts` as of 2026-09-03; enrich queue tests green).

---

## Open items

| # | Item | Priority | Status |
|---|------|----------|--------|
| **81** | **Scraper detail before Claude or GoLogin** — gallery + seller from build 0.0.6 | **High** | [x] **Live** Worker `2a216392` 2026-10-19. Mapper reads `details`, `primaryPhotoUrl`, `media.photos`, `customTitle`, and `subtitles`, and still accepts the old names. Clean make/model skips Claude. A dealership name or dealer seller type drops the car. GoLogin still runs for a name, a pfbid, or a blank seller. Secrets not touched. |
| **72** | **Y/M/M/S completeness = MMR hit rate** — the main goal | **Critical** | [~] **90–91%** Oct 11–14 with Claude; **77–79%** Oct 19–21 after §81 skipped Claude on clean make/model. Fix `80a59d6` **live** Worker `9c0a15bf` 2026-10-21. Actions 7–9 **shipped** `6bcd175b`. |
| **73** | **Vision identity (photos)** — eval first | **Critical** | [~] sample-only **green 2026-09-04**. The gallery now arrives (§81). Credits are in. 200-row Claude run **not started**. |
| **71** | **AI dealer detection (pre-ingest)** | **High** | [~] **Gallery live** Worker `afd97231` 2026-10-19. Cap 20, including a clean make/model plus a profile URL. Do not tighten 0.85 until that call is scored. With MMR first (ADR 0006, off) the photo check runs only on cars under MMR and never drops a car. |
| **76** | **Fail-open Facebook + Seller unchecked chip** — empty proxy must not blank the sheet | **High** | [x] **live** Worker `0543ff2e` + web `80fff9f`. Sheet 24h `ca0700d` / `b9cad046`. Enrich stays 1h. With MMR first (ADR 0006, off) an unchecked seller is kept as `unknown`. |
| **74** | **Seller identity via GoLogin / logged-in FB** — fallback after §81 | **High** | [~] **48h soak closed 2026-09-07**. GoLogin only when the scraper did not send a profile id or a dealership. Failover **live on Fly 2026-10-19**: **08 → 09 → 01 → 02**, one at a time. 03–07 and 11 are not targets. Running profile is **08**. With MMR first (ADR 0006, off) the Fly job must be redeployed first, so it stops marking known-dealer cars as bad leads. |
| **69** | **Dealer seller blacklist** | **High** | [~] **URL keys only**. §81 stores a numeric profile id as `seller_url` and drops a named dealership. A name or `pfbid` is not a block key. With MMR first (ADR 0006, off) this is a known-dealer list: cars are kept as Dealerships. |
| **68** | **Ingest throughput + fast validation playbook** | **High** | [x] stale `running` **done 2026-09-22** (88 closed). 30m close **live** Worker `8f682640`. Disk prune + VACUUM FULL **done**. |
| **59** | **Max buy / YMMS linkage at ingest** — ingest MaxBuy shipped. Listing identity write-back is §78 | **High** | [~] |
| **62** | **Listing mirror on detail** — 1536px photo + seller profile link | **Medium** | [~] seller URL + full-res photo in UI 2026-09-02. Gallery is no longer empty (§81); the mirror still shows one photo. |
| **51** | **Expand workflow statuses** — blocked on buyer checklist | **Medium** | [~] |
| **67** | **Craigslist scheduled ingest** — deprioritized | **Low** | [~] |
| **75** | **Supabase RLS** — lock `tav` from Data API anon/authenticated | **High** | [x] **live** migration `0075` 2026-09-21. Git `6f37651` pushed. No FORCE. Service role unchanged. |
| **77** | **Queue list speed** — cheap counts + hydrate only the page | **High** | [x] **live** Worker `2aef5476` + web `b037386` 2026-09-17. Secrets not touched. |
| **78** | **Ingest Cox identity write-back** — store the Y/M/M/S ingest priced; do not leave listing as parsed `glc 300` | **High** | [x] **live** Worker `6aeff6a4` 2026-09-21. Git catch-up **done**. Existing queue rows stay wrong until re-ingest. |
| **80** | **Dealer detection without GoLogin or Claude** — phone, link, or copied description on 3 different cars | **High** | [x] **Live** Worker `53767701`. Migrations `0078` and `0080`. Repeat contact, buyer-flag memory, and copied description are in. Drops stay rare until ads contain a phone or a long shared blurb. With MMR first (ADR 0006, off) these signals label the car as a dealer and never drop it. |

Shipped and closed items are archived at the bottom.

---

## 81 — Use the scraper's photos and seller before Claude or GoLogin

**Opened:** 2026-10-19 · **Status:** [x] **live** Worker `2a216392` 2026-10-19 · **Priority:** High

`raidr-api/custom-vehicle-scraper` build **0.0.6** is live. Deployed with `--keep-vars`. Secrets not touched. Git catch-up is this commit. Fly was not redeployed.

### Shipped

- [x] Read `details`, `primaryPhotoUrl`, `media.photos`, `customTitle`, and `subtitles`. Old names still work. New top-level keys are in `KNOWN_FACEBOOK_FIELDS`.
- [x] Store the gallery. Seller-classify Haiku sends that gallery (cap 20), including when make/model and a profile URL are already clean. **Live** Worker `afd97231`. See §71.
- [x] A numeric seller id is saved as `seller_url` and checked against `blocked_sellers`. A `pfbid` stays a name.
- [x] A dealership name, or a seller type that says dealership, drops the car before Haiku. `PRIVATE_SELLER` does not. GoLogin still runs for a name, a `pfbid`, or a blank seller.
- [x] ~~A clean scraper make and model skips the Claude Y/M/M/S call.~~ **Reverted 2026-10-21** (`80a59d6`, live Worker `9c0a15bf`): it dropped hit from ~90% to ~77%. A clean model is not a Cox style, and Claude picks the style. The clean make/model is still stored and still Claude's input. Year still comes from the title. A body style such as `Sport Utility 4D` is not stored as the Cox trim.
- [x] Mileage comes from `details.vehicle.odometer` when the unit is miles. The subtitle is not used once that odometer is present. MMR still runs.
- [ ] Fly queue skip for `source: scraper_dealership` is in the repo only. Fly was not redeployed.
- [x] Git catch-up.

Checked 30 new Texas listings from 2026-10-19, about 11:55–12:32 UTC:

| What arrived | What we saw |
|---|---|
| Photos | A gallery on every car. Typical **8–10**. Range **2–20**. **6** hit 20. Two also had a video. Before this, one thumbnail and an empty gallery. |
| Seller | A name on every car. About a third have a numeric profile id we can turn into a Marketplace profile link. The rest are a `pfbid` token we cannot match. |
| Dealership | Rare. **1 of 26** was marked a dealership and named. Obvious lots still arrive as `PRIVATE_SELLER` with a blank dealership name. |
| Vehicle | Make and model on every car. No separate year. Mileage in miles on every car. Trim is often a body style (`Sport Utility 4D`). VIN empty. Phone field empty. Model is sometimes the messy title (`tundra/d0wn pay`). |

**This is the photo input §73 was waiting on, and the seller input §74 was logging into Facebook to get.** Claude gets the gallery only when we still need a decision. GoLogin runs only when the scraper left the seller blank.

### Read these names

Accept the old names too. `url` did not change, and dedupe stays `(source, listing_url)`.

| Old | New |
|---|---|
| `extraListingData` | `details` — description, condition, seller, location, `vehicle` |
| `primaryImage` | `primaryPhotoUrl` |
| `extraListingMedia` | `media.photos` and `media.videos` |
| `custom_title` | `customTitle` |
| `custom_sub_titles_with_rendering_flags` | `subtitles` |
| `listingId` | gone. `id` is now the number in the Facebook link |

Add the new top-level keys to `KNOWN_FACEBOOK_FIELDS`. The last time new Facebook flags were unknown, `schema_drift_events` grew to 3.1M rows.

### Run a worker only for the hole — live on `2a216392`

1. **Photos.** Store `media.photos`. **Live.** The dealer check sends the stored gallery (cap 20), including when make/model is clean and a profile URL exists. **Live** Worker `afd97231`. Do not tighten 0.85 until that call is scored.
2. **Seller.** A numeric profile id is saved as `seller_url` and checked against `blocked_sellers`. A dealership name, or a seller type that says dealership, drops the car with no Haiku call and no GoLogin visit. A name alone, a `pfbid`, or a blank seller still goes to GoLogin / §71. `PRIVATE_SELLER` does not count — lots are still marked private. **Live.**
3. **Make and model.** A clean make and model skips the Claude Y/M/M/S call. A messy model does not. Year still comes from the title. Facebook trim is a hint, not a reason to skip Cox. **Live.** Logged as `llm_ymms.skipped_clean_scraper_identity`.
4. **Mileage.** Use `details.vehicle.odometer` when the unit is miles. Do not guess from the subtitle when that number is present. The MMR lookup still runs. **Live.**
5. **VIN and phone** stay on the description. Those fields were empty in the sample. **Unchanged.**

Do not turn GoLogin off. Do not run it on a listing that already has a profile URL or a positive dealership signal.

Files: `src/apify/payloadAdapter.ts`, `src/apify/listingMedia.ts`, `src/llm/listingTextContext.ts`, `src/sources/facebook.ts`, `src/ingest/runIngestItemLoop.ts`, seller classify, GoLogin enrich queue.

---

## 72 — Y/M/M/S completeness = MMR hit rate

**Status:** [~] Proven-bookable gate live. Hit **90.0%** post-gate with Claude (2026-08-15); **79.4%** Claude-offline last 7d (2026-09-07). Parser hygiene **soaked**. 2012 tree **in**. Proven-aware last-resort **live** and **soak closed**. **Actions 7–9 shipped** production `6bcd175b` 2026-09-03. **§81 live** on Worker `2a216392`: a clean scraper make/model skips Claude. **Open:** §73 vision. Anthropic credits are in as of 2026-10-19.

### Deploys

| Commit | What | Production |
|--------|------|------------|
| `1b75ab3` | Year floor + first (inline) retry | `c7a3341a` |
| `bea3556` | Workers Logs enabled | `e1242be2` |
| `31e1724` | Retry moved out of the batch | `e779a844` |
| _(uncommitted)_ | Punctuation-insensitive make match + VIN from listing text | `cada5ef3` (staging `bc5c386d`), 2026-08-13 18:08Z |
| _(uncommitted)_ | Canonicalize Claude's pick to catalog tokens | `cbdaab78` (staging `c1a331c5`), 2026-08-13 19:57Z |
| _(uncommitted)_ | Never abstain while the catalog is loaded | `d79ce76b` (staging `cd29f3d7`), 2026-08-13 20:20Z |
| _(uncommitted)_ | Alias key includes drivetrain / engine / cab | `b9ac8069` (staging `4b77113c`), 2026-08-14 13:33Z |
| _(uncommitted)_ | Dealer filter + listing photo to Haiku | `b0973f27` (staging `1bb8e1bb`), 2026-08-14 ~14:30Z |
| _(uncommitted)_ | Proven-bookable gate (last-resort + listing-text) | `a15e2588` (staging `30a668c1`), 2026-08-14 16:18Z |
| _(uncommitted)_ | Parser hygiene + ineligible filter (action 6) | `8f4f468f` (staging `e382e205`), 2026-08-19 ~16:00Z |
| _(uncommitted → prod 2026-09-03)_ | §74 view filter + §72 bundle + seller ingest lookup | `2b262630` |
| _(uncommitted → prod 2026-09-03)_ | §72 action 7 — alias retirement after successful retry hit (`retireAliasAfterSuccessfulNoDataRetry`) | `1f04dd9a` |
| _(uncommitted → prod 2026-09-03)_ | §72 action 8 — rate-limit retry pass (`mmrRateLimitRetryPass.ts`) | `6bcd175b` |
| _(uncommitted → prod 2026-09-03)_ | §72 action 9 — F-series trim+axis alias resolver (`fSeriesTrimAxisAliases.ts`) | `6bcd175b` |
| `31d861b` | Git catch-up — full §72/§71/§74 local diff + docs | `origin/main` 2026-09-04 |

**Note:** Rows marked _(uncommitted)_ through `78f79974` were deployed incrementally through Aug 2026; **`2b262630`** rolled the full local diff 2026-09-03; **`1f04dd9a`** added action 7; **`6bcd175b`** added actions 8–9 same day. **Git synced** commit `31d861b` pushed 2026-09-04.

**Pre-deploy baseline for `cada5ef3`** (2026-08-13 18:05Z): BMW **1.7%** hit / 463 attempts (24h) and **4.5%** / 110 (3h); overall **73.7%** (3h, 2,897 attempts); `normalized_listings.vin` populated on **0** listings.

> **Staging could not validate either change.** Apify webhooks point at production, so staging receives no listings, and signing a synthetic `POST /ingest` needs `WEBHOOK_HMAC_SECRET` — a Cloudflare secret that cannot be read back (`.dev.vars` holds `replace_me`). Same wall as the `--verify-mmr` decision. Staging proved the bundle builds, deploys and runs; correctness was verified at the data layer instead (live catalog query for the make pattern, 133 real VINs through the module).

### Ordered actions

**1. ~~Stop abstaining~~ — SHIPPED 2026-08-13 (`d79ce76b`), with part of action 2.**

Investigation found **three** separate places a usable answer was discarded, not one:

| Discarded | Why it was wrong |
|-----------|------------------|
| Offline matcher candidates scoring < 60, or tied | They are **real catalog rows**, already ranked. They were kept only to populate the detail-page suggestions UI and never used for the lookup. |
| `llm_needs_review` picks (~1,787/day, 14% of decisions) | These **already passed** the deterministic catalog gate — they are valid Cox rows. Only Claude's self-reported confidence was low, and we threw the pick away entirely. |
| Nothing resolved → `sendModel`/`sendTrim` fell back to **raw listing text** | This is how `ford / super duty / xl` and `bmw / 2 series / Performance` reached Manheim as if they were catalog tokens (action 2). |

`resolveLastResortCatalogPick` (in `workerClient.ts`) now supplies the best real catalog row when the ladder will not commit: a canonical `llm_needs_review` pick first, else the top offline suggestion. Action 2 then keeps only candidates that have already booked. Raw listing trim dropped from second choice to last, and is refused when it has never booked (`not_proven_bookable`). Ingest only abstains when the catalog offers **no** candidate at all (or none that have booked).

Every last-resort pick sets `lookupTrimEstimated`, which already drives `confidence: "low"` and `normalizationConfidence: "partial"` — so the queue badges it as an estimated style rather than presenting a guess as fact. Logged as `ingest.mmr_last_resort_catalog_pick` with `source`, so the two paths can be measured separately.

**Accepted trade-off:** on a genuine coin flip (CR-V AWD vs FWD with no drivetrain evidence) we now return a flagged estimate instead of nothing. Per §72 action 9 — a closer who spots a difference can correct it, and the detail-page Apply button already exists.

**Do not fall back to `styles[0]` when leftover tokens are absent.** 2022 Mercedes `GLC 300` Sport Utility was priced as `4D SEDAN AMG GLC 43 4MATIC` because that was first in the Cox list. Series numbers in leftover (`300`) and `Sport Utility` → `SUV` must constrain the style pool. After a hit, write Cox tokens onto the listing — **§78**.

**Measured:** last-resort drove `model_variant_missing` to 0% and hit to 88.1%. The gate then skipped unbookable last-resort guesses, so mvm is **1.6%** and hit **90.0%**. Partial of hits is still high (89.1%). `trim_missing` leftover is mostly 2012.

**Rollback:** redeploy `cbdaab78`.

**2. ~~Validate the model token before calling Manheim~~ — GATE SHIPPED 2026-08-14 (evening). 2012 tree synced 2026-08-15.**

Raw listing text can no longer pre-empt a catalog row. **2011 tree synced** (2,531 rows, 2026-08-14 06:09Z). **2012 tree synced** (2,554 rows, cron 2026-08-15 06:00Z) — Cox 404 cleared. Proven-bookable-as-2012-candidate-list workaround **not needed**.

**Proven-bookable gate (the remainder of this action).** `tav.cox_proven_bookable` is stronger than the catalog tree: a tree row means Cox lists the style, a row here means Manheim returned money. Seeded by migration `0071` from successful `valuation_snapshots` (10,939 combos at deploy, **11,599** as of 2026-08-15, including **314 for 2012**). Grows on every hit via `recordProvenBookableHit` in `writeValuationSnapshot`.

| Path | Gate |
|------|------|
| Last-resort (`llm_needs_review` canonical, then ranked suggestions) | Must squash-match a booked combo. Unbookable candidates are skipped, not sent. Cox's booked spelling wins. |
| Listing-text fallback (`x5 / Performance`, `🩷 gmc`, `Short Bed`) | Miss `not_proven_bookable` — no Manheim call. |
| Catalog-valid ladder hit (`alias_hit` / `offline_hit` / `llm_hit` / matcher style) | Still sent so the set can grow. A squash match rewrites to booked spelling (`bmw` → `B M W`). |
| Load failure or empty allowlist for that year+make | Fail open — last-resort unconstrained, same as before the gate. |

Punctuation-insensitive make load matches `loadCoxCatalogTreeForMake` (`bmw` → `B M W`). **Not** blind sibling retry: rank is preserved; only already-ranked candidates that have booked are kept.

Files: `src/valuation/provenBookable.ts`, `src/persistence/coxProvenBookable.ts`, `resolveLastResortCatalogPick` + send path in `workerClient.ts`, migration `0071_cox_proven_bookable.sql`. Logged as `ingest.mmr_not_proven_bookable` and `ingest.proven_bookable_load_failed` / `_record_failed`.

**Measured 2026-08-15 ~13:00Z (~21h, 12,190 attempts):** hit **90.0%**; `not_proven_bookable` **1.2%** (151 — `f-250 / Regular Cab`, `x3 sdrive30i / sport`, `i8 / Sport`, `bler 400`); `cox_no_data` **5.2%** (catalog-valid first-time styles, not listing words); `model_variant_missing` **1.6%** (last-resort skipped unbookable catalog guesses). No regression vs the 88% last-resort window.

**Proven-aware last-resort ranking — LIVE 2026-08-24** (`78f79974` / staging `7136a656`). `resolveLastResortCatalogPick` no longer walks the whole suggestion list. With the allowlist loaded it only considers suggestions within **10 score points** of the top one (`LAST_RESORT_CLOSE_SCORE_DELTA`). If the listing still names a trim (`XLT` / `Lariat` / `Platinum`), it picks the booked style in that window that contains those tokens — not a close sibling with a different trim. `LT` is not a hit inside `XLT` (token match, not substring). Far-behind booked siblings are skipped (the blind retry we rejected).

Send path: when the ladder did not commit and last-resort has no booked catalog row, leftover listing words are **not** sent to Cox — miss `not_proven_bookable` instead. Fail-open unchanged when the allowlist is empty. `AUTO_LOOKUP_MIN` stays **80**.

Files: `resolveLastResortCatalogPick` + send path in `workerClient.ts`, `catalogStyleContainsListingTrim` in `provenBookable.ts`. Tests in `resolveLastResortCatalogPick.test.ts`, `provenBookable.test.ts`, `valuation.workerClient.test.ts` (88 green on that slice).

**Soak — DONE 2026-09-03.** Window `fetched_at >= '2026-08-24 19:00:00+00'` (production `78f79974`), ~10 days, **28,042** deduped listings. Hit **79.0%** (stable ~79–80% daily; last 24h **79.8%**). `not_proven_bookable` **4.8%** — flat vs pre-deploy (**4.8%** over Aug 19–24 window). First 24h post-deploy **76.4%** hit / **5.6%** npb (no improvement vs action-6 **81.4%** / **5.4%**). F-series listing-word trims still top npb (`ford/f-150/xlt` 173, `lariat` 117, …). F-150 cohort improved **43.6% → 51.7%** hit but npb residue remains structural. **`llm_unavailable` 7.3%** — now the largest single drag; naive ceiling **~86%** if Claude returns. **Verdict:** deploy is working as designed (gates listing words, does not recover them). Do not keep soaking. Rollback only if regressions appear: `wrangler rollback --env production 8f4f468f-74c4-425c-bdd7-b6c7932fc4f9`; no schema change.

**Rollback:** undeploy the Worker change; the table can stay.

**3. ~~BMW vocabulary map~~ — SHIPPED 2026-08-13, measured 2026-08-14 (BMW 83.8%).**
Fixed generically rather than as a `bmw` special case, because the same gap affects `AM GENERAL`, `MV-1`, `ROLLS-ROYCE` and `MERCEDES-BENZ`: catalog matching is now **punctuation-insensitive** as a last tier.

- `squashCatalogToken` in `matchCatalogOption.ts` drops everything that is not a letter or digit; `matchCatalogOption` tries exact → whitespace-collapsed → squashed. Fixes the live catalog cascade, which previously could not match `bmw` to `B M W` at all (`pickCatalogOptionFuzzy`'s contains-tier fails in both directions on those strings).
- `loadCoxCatalogTreeForMake` retries with an interleaved `ilike` pattern (`b%m%w`) when the exact lookup returns nothing, then **verifies squashed equality in code** — the pattern only narrows the scan, so a loose pattern cannot yield a wrong make. Only runs on the miss path.
- **Verified safe:** no two makes in the catalog collapse to the same squashed value. Against production, `b%m%w` on 2018 returns `B M W` and nothing else.
- **No model folding needed.** Cox has no individual BMW nameplates (2018 is exactly `2/3/4/5/6/7 SERIES`, `I SERIES`, `M SERIES`, `X SERIES`), but once the subtree loads, the style strings carry the nameplate (`4D SUV X3 XDRIVE30I`), so Claude picks it as a style choice. Subtree is 113–210 rows/year — no pruning required.
- 13 new tests; suite 1,380 green; lint and typecheck clean.

**Watch:** whether the offline matcher starts auto-picking BMW styles too confidently — the nameplate token appears in many sibling styles (`X3 XDRIVE30I` vs `X3 SDRIVE30I`), exactly the near-miss `AUTO_LOOKUP_MIN` is supposed to catch.

**3b. The make fix exposed a second bug — SHIPPED same day (`cbdaab78`).**

Post-deploy, `lookup_make` was populated with `B M W` for the first time (it had been **100% null**), so the fix worked. But BMW only moved 1.7% → 6.7%, and the reason was visible immediately: BMW produced **zero** `llm_ymms_decisions` rows before the deploy and **12 after — all `llm_invalid_pick`**, against a correctly-loaded 182-row catalog.

Every proposal named `proposed_make: "bmw"`. Claude echoes the make it was asked about, not the catalog's spelling. `isValidCoxPick` compared makes with exact string equality, so a **0.97-confidence `X SERIES` / `X5 4D SUV M50I`** — correct model, correct style — was discarded on the make alone. And even had it passed, `resolveListingWithLLM` returned `proposal.make`, so `bmw` would have gone to Manheim and failed there instead.

`isValidCoxPick` is now `findCoxPickRow`, which returns the matched row so the resolver forwards **Cox's tokens, not Claude's**. Punctuation-insensitive matching is a fallback tier and only when it identifies exactly one row — an ambiguous squashed match must never choose between sibling styles.

**First 10 minutes after deploy:** BMW `llm_hit` 0 → 2, `llm_invalid_pick` 12-of-12 → 2, MMR **3 hits of 4 attempts**. Small sample; see the reading below.

**General lesson:** any catalog whose vocabulary differs from ours will fail this way silently. The pick was right and we threw it away.

**4. ~~Read the VIN we already have~~ — SHIPPED 2026-08-13, live; 97 of 2,402 new listings after 20:20Z had a VIN.**
~80 listings/day carry a full 17-character VIN in the description while `normalized_listings.vin` sat at **0% populated** — both adapters only read a structured `vin` field that neither Facebook nor Craigslist ever sends. A VIN is the only identity source that is never a guess: `workerClient` routes it to `/mmr/vin`, skipping normalization, the catalog cascade and Claude entirely, and it is already exempt from the year floor.

New `src/sources/extractVinFromText.ts`, wired into both adapters. Because a wrong VIN prices a **different car** — the one outcome worse than no price — a candidate must clear three gates:

| Gate | Effect |
|------|--------|
| ISO 3779 charset, 17 chars, not adjoined by other alphanumerics | Excludes I/O/Q; stops a stock number yielding a false 17-char window |
| **NHTSA check digit** (position 9) | Mandatory on all North American vehicles since 1981; rejects ~10 of every 11 random strings |
| **Model year agreement** (position 10 vs listing year, ±1) | Catches a VIN quoted for a different vehicle |

Text containing **two different** valid VINs is discarded rather than guessed at — that is a multi-vehicle post, and picking one is a coin flip.

**Measured against 133 real production VINs:** all 133 passed the check digit (which also confirms the transliteration table), 131 were accepted, and both rejections were genuine mismatches — including `JTDJTUD39DD550142`, which appears on both a 2013 Yaris listing and a "2016" one. **98.5% acceptance, and the 1.5% lost were the ambiguous cases.**

Structured fields still win when a source provides one, since those were not inferred. 19 new tests using real VINs as fixtures.

**Watch:** `normalized_listings.vin` populated (97 of 2,402 new listings after 20:20Z). VIN-path hits in `valuation_snapshots`.

**5. ~~Feed drivetrain/engine/cab evidence into identity~~ — SHIPPED 2026-08-14 (`b9ac8069`).**
Alias key is no longer `make|model|trim` alone. `listingAxisEvidence.ts` extracts drivetrain / engine / cab from title+trim+description (canonical tokens, diesel wins, 4wd+2wd omitted). Lookup uses **only** axis-qualified keys when axes are present — no fallback to the short key. Learn and `cox_no_data` alias retirement use the same key list. Example: `FORD F150 XLT 2017 4x4 V6` → `ford|f-150|xlt|4wd|v6`.

**6. ~~Parser hygiene + ineligible filter~~ — SHIPPED 2026-08-19 (`8f4f468f` / staging `e382e205`). Soak.**

Stops feeding listing garbage into Claude offline mode (alias → matcher → last-resort).

| Fix | Effect |
|-----|--------|
| Skip year + repeated make in model | `2018 mazda` / `2020 chevy` no longer become `lookup_model` |
| Cab/bed is axis evidence, not Cox trim | `F-150 SuperCrew XLT` → model `f-150`, trim `xlt`. `extractTitleTrim` no longer returns SuperCrew / Crew Cab / Short Bed |
| Split glued trim / displacement | `cruze lt`, `altima 2.5` |
| Collapse duplicate tokens | `tauro tauro` → `tauro`; emoji-duplicated make → `missing_ymm` |
| Ineligible filter (model-level) | Motorcycles/scooters (K1600, SCL500, PCX, …) and commercial chassis (F-550/650/750, Ram 5500) → `writeFilteredOut(reason_code: "ineligible_vehicle")` before dealer classify / Y/M/M/S. F-150 and F-450 stay in. |

Files: `src/sources/listingParseHygiene.ts`, `src/ingest/listingVehicleEligibility.ts`, hook in `runIngestItemLoop.ts` (after salvage, before blocked seller). Prefetch skip in `llmYmmsPrefetchInputs.ts`. Log `ingest.ineligible_vehicle_blocked`.

**Watch / soak (action 6).** Window: `fetched_at >= '2026-08-19 15:56:00+00'` (production `8f4f468f`). Do not compare to the 90% Claude-on number.

**T0 (~16:01Z, n tiny):** 30 snapshots, **73.3%** hit (22). `ineligible_vehicle` 1 (`f550`).

**T+1h (17:25Z, 797 snapshots):** hit **80.6%**. Year-in-model **0**, cab-only trim **0**. `ineligible_vehicle` 8.

**T+24h (2026-08-20 15:56Z, 9,241 snapshots):** hit **81.4%** (7,525). `not_proven_bookable` 501 (**5.4%** of attempts, was 7.2% pre-deploy). Year-in-model **0**, cab-only trim **0**, ineligible tokens in snapshots **0**. `ineligible_vehicle` **51**. `cox_no_data` 428, `llm_unavailable` 333, `trim_missing` 290. Source runs: 485 completed, 11 truncated, 6 running. VIN on 138 of 3,254 new listings. **Hygiene soak passed.** Remaining npb is listing-word trims (`f-150 / Platinum` 70, `xlt` 43, `Lariat` 40). Proven-aware last-resort **soaked** `78f79974` 2026-08-24 → **closed 2026-09-03** (see top-of-doc reading).

**7. ~~Alias retirement ordering~~ — SHIPPED 2026-09-03 (production `1f04dd9a`).**
`retryMmrAfterCoxNoData` in `workerClient.ts` previously deleted the alias *before* Claude re-asked. **`retireAliasAfterSuccessfulNoDataRetry`** now runs only after `getMmrLookupOutcome` returns a **hit** on the corrected pick. Same pick, Claude unavailable, or second `cox_no_data` → alias kept. Tests: `test/valuation.mmrNoDataRetry.test.ts` (9 green).

**8. ~~Rate-limit retry queue~~ — SHIPPED 2026-09-03 (production `6bcd175b`).**
`src/ingest/mmrRateLimitRetryPass.ts`. On `cox_rate_limited`, ingest queues the listing with its precomputed `llmResolution`; post-loop `waitUntil` re-calls `getMmrLookupOutcome` only (no Claude re-ask). **2s stagger** between retries, cap **10**/slice. Logs: `ingest.mmr_rate_limit_retry_pass`, `valuation.recovered_after_rate_limit`, `ingest.mmr_rate_limit_retry_skipped`. Tests: `test/mmrRateLimitRetryPass.test.ts`.

**9. ~~F-series trim/axis aliases~~ — SHIPPED 2026-09-03 (production `6bcd175b`).**
`src/valuation/fSeriesTrimAxisAliases.ts` + `resolveListingWithLLM.ts`. When axis-qualified alias keys miss (§72 action 5 — no fallback to short `make|model|trim`), resolves a **booked** Cox model+style for Ford F-150/F-250/F-350/F-450 from catalog + `cox_proven_bookable` using listing trim token + axis evidence (4wd/v6/crew, etc.). Returns `alias_hit`. Log: `llm_ymms.f_series_trim_axis_alias`. Tests: `test/fSeriesTrimAxisAliases.test.ts`. **Remaining ambiguity** (no axis evidence, flex-fuel splits) still §73 vision or detail Apply button — see decision 2026-08-13 below.

### What shipped

**Phase 0 — year floor (commit `1b75ab3`).** `VALUATION_MIN_YEAR = 2011` in `src/valuation/valuationEligibility.ts` mirrors `SCRAPER_REVIEW_MIN_YEAR`, so we value exactly what Unprocessed Leads shows. No-VIN listings below it short-circuit before the catalog cascade and the Manheim call with miss reason `year_below_valuation_floor`; VIN listings are exempt. A drift test asserts the two floors stay equal. **Confirmed firing in production from 15:00Z.**

> **Catalog years:** `cox_catalog_tree` has **2011** (2,531 rows) and **2012** (2,554 rows, cron 2026-08-15 06:00Z). Floor is `COX_CATALOG_MIN_YEAR = 2011`.

**Phase 1 — `cox_no_data` retry (commit `31e1724`).** On a `cox_no_data` miss from the Y/M/M path, ingest retires the alias behind the pick (when the resolution was `alias_hit`), re-asks Claude with `skipShortcuts` and the rejected model/style named in the prompt, and re-prices once. Recovered picks are marked `confidence: "low"` / `normalizationConfidence: "partial"` and are deliberately **not** fed back into alias learning.

> ### ⚠ The retry must not run inside the ingest item loop
>
> The first cut ran inline and **never fired in production.** It required 10s of remaining batch budget, but ingest already spends its full `BATCH_TIMEOUT_MS` (23.5s effective) on 7 listings and truncates. Every candidate was rejected with `reason: batch_deadline` — including a 2012 Charger being priced as a police interceptor, exactly the failure the retry exists to fix. **Anything added to the per-item path competes with a budget that is already exhausted.** It now runs post-loop via `execCtx.waitUntil`.

| Guard | Behaviour |
|-------|-----------|
| Placement | Post-loop `waitUntil` — no batch-deadline competition |
| Cap | `MAX_RETRIES_PER_SLICE = 10` per slice |
| Claude repeats the pick | No Manheim call (`reason: same_pick`) |
| Claude unavailable | No Manheim call |
| Retry also has no book | Original miss stands |
| Alias learning | Suppressed via `skipAliasLearning` |
| Prompt caching | Rejected pick goes in the per-listing evidence block, never the cached catalog prefix (item 66 still hits) |

Recovered listings append a hit snapshot; `buildListingDiagnostics` keeps the newest `fetched_at` per listing, so the hit supersedes the miss with both kept for audit. Max buy is scheduled for recovered listings (item 59 parity).

Logs: `ingest.mmr_no_data_retry`, `valuation.recovered_after_no_data`, `ingest.cox_no_data_retry_pass`, `ingest.mmr_alias_retired_after_no_data`, `ingest.mmr_no_data_retry_skipped`.

**Result:** the retry works — 22 listings recovered in 2h, 14 on a genuinely different Cox pick, worth ~+1.4 pts. `lookup_model` is now populated on 100% of `cox_no_data` misses (verified 111/111 and 108/108 in consecutive hours), so all are retry-eligible. But it only addresses the ~10% bucket, and only where the model token was right to begin with — which is 18% of the time.

**Rejected: blind sibling-variant retry.** Walking the catalog for models sharing a style is cheap and needs no Claude call, but siblings include genuinely different vehicles (`YUKON` vs `YUKON XL`, `2500HD SIERRA` vs `3500 SIERRA`) and different powertrains. "First variant Manheim books" can return a **wrong price** — worse than no price. Data supports the rejection: only 20% of failing listings have a bookable sibling style under the same model.

**Observability.** `[observability]` was not enabled on this Worker — every structured `log()` was written to nowhere. Added to top level **and both envs** in `wrangler.toml` (`bea3556`). **Environments do not inherit it**, same as `[vars]`.

### Known audit gap

`llm_ymms_decisions.normalized_listing_id` is **null on historical rows**. **Fixed 2026-08-28:** ingest passes `normResult.id` into `getMmrLookupOutcome` / retry (`MmrLookupOutcomeOpts.normalizedListingId`). `insertLlmYmmsDecision` already had the column; callers were omitting it. MMR Lab / VIN-only lookups still write null. Lives on the next Worker deploy.

### Exit criteria

- [x] Year floor aligned to `SCRAPER_REVIEW_MIN_YEAR`; confirmed firing in production
- [x] `alias_hit` + `cox_no_data` triggers retry; `lookup_*` persisted on all miss snapshots
- [x] `cox_catalog_tree` synced for **2011** and **2012** (2,554 rows, 2026-08-15)
- [x] Ladder never abstains when a catalog tree is loaded — **measured: `model_variant_missing` 0%, hit 88.1%** after `d79ce76b`; post-gate mvm is 1.6% (unbookable last-resort skipped)
- [x] Proven-bookable gate — last-resort + listing-text must match `tav.cox_proven_bookable` (**12,517** rows as of 2026-08-19, migration `0071`); catalog-valid first-time combos still sent so the set grows. **Live** production `a15e2588` / staging `30a668c1` (2026-08-14 16:18Z). **Measured ~21h: hit 90.0%, `not_proven_bookable` 1.2%, `cox_no_data` 5.2%.**
- [x] Punctuation-insensitive make matching (BMW **83.8%** with Claude; **42.2%** while credits are out)
- [x] VIN recovered from listing text, check-digit and model-year gated
- [x] Alias key includes drivetrain / engine / cab (`b9ac8069`)
- [x] Parser hygiene + ineligible filter (action 6) — production `8f4f468f` / staging `e382e205` (2026-08-19). **Soaked ~24h 2026-08-20:** year-in-model 0, cab-only trim 0, `ineligible_vehicle` 51.
- [x] Proven-aware last-resort ranking — close-score booked pick; leftover listing words not sent. **Live** production `78f79974` / staging `7136a656` (2026-08-24 19:00Z). `AUTO_LOOKUP_MIN` still 80. **Soaked ~10d 2026-09-03:** npb flat **4.8%**, hit **79.0%** deduped — deploy correct, F-series npb not materially reduced.
- [x] `llm_ymms_decisions` links to `normalized_listing_id` — callers pass listing id (2026-08-28). Historical rows stay null.
- [~] MMR hit **≥ 85%** on eligible inventory — **90.0%** post-gate with Claude (2026-08-15). Claude-offline: **79.4%** last 7d (2026-09-07). Credits are in. §73 vision is the path to exit, not more last-resort soak.
- [x] **§78** — Cox Y/M/M/S from ingest lands on `normalized_listings` so Refresh uses the same identity. **Live** Worker `6aeff6a4` 2026-09-21. Git catch-up **done**. Existing queue rows stay wrong until re-ingest.

---

## 73 — Vision identity from listing photos

**Opened:** 2026-08-13 · **Status:** [~] photo URL upgrade shipped with §71; **eval harness shipped** 2026-08-28; **sample-only green 2026-09-04**; credits are in; 200-row Claude run **not started**

**Why:** some listings genuinely do not state drivetrain, engine or cab configuration. No amount of text engineering extracts information that isn't there. A person looking at the photo can tell. The model should too.

### The unblock — full-resolution photos are already available

`primaryImage` URLs end with `&ctp=s261x260`, which is the **crop instruction, not the image**. Remove it and the same signed URL returns the same photo at **1536×1536 (~265 KB)**. No auth, no extra request to Facebook, signature stays valid. Verified 2026-08-13 against a live listing — sharp enough to read badges, count doors and judge wheels and trim.

`ctp=s1536x1536` also works. Removing `stp=` as well **breaks** the signature (HTTP 400). Links expire roughly 5 days out (`oe=` parameter), so photos must be captured, not referenced.

### The remaining vendor blocker — gallery is null (**closed 2026-09-04**)

The actor has a dedicated option, `fetchListingMedia` ("Fetch Listing Photos & Videos"), documented to populate `extraListingMedia` with `listing_photos` — every image URI with dimensions and alt text.

**It is enabled on the task, and the field is `null` on every item.** Verified in Apify's own dataset (run `qH8uOovx7wNvJXBGh`), not our stored copy, so this is not our ingest dropping it. We pay for the extra proxy request per listing and get nothing.

**Vendor response 2026-09-04:** they **cannot provide multi pictures**. Do not wait on gallery / `extraListingMedia`. §73 and §71 use the **single upgraded `primaryImage`** (1536×1536). §62 multi-photo gallery is **out of scope** for this actor.

That is now the **third** instance of the same pattern from this vendor:

| Field | State | Impact |
|-------|-------|--------|
| `extraListingData.seller` | `{}` on 13,652 / 13,678 payloads | §69 dead — still worth asking separately |
| `extraListingData.images` | `[]` on all payloads | — |
| `extraListingMedia` | `null` on all payloads, **flag enabled** | **Closed** — vendor won't fill; 1 photo only |

### Design principle

**Do not ask "what car is this."** Give the model the legal Cox styles for that `(year, make, model)` plus the photo and ask it to **eliminate**. That constrains it to answers Cox actually sells, turns identification into a much easier elimination task, and plugs straight into the §72 candidate-ranking posture.

**Sequencing matters:** vision on top of a broken candidate list produces a better-informed wrong answer. §72 actions 1–2 come first.

### Bonus — dealer detection (shipped separately as §71)

The sample photo is unmistakably a dealer lot. §71 now sends that photo to Haiku at ingest (not folded into the YMMS vision call). §73 eval can still add seller type as a free field later.

### Eval (do this before building anything)

**Question:** can a full-res photo + the legal style list pick the correct style, and how much of that is the photo versus text we already have?

**Sample — 200 listings.** From the last ~3 days so image links are still live. Only listings that already produced a confirmed MMR hit, so ground truth exists in the stored `lookup_make/model/trim`. Stratified: roughly half random, half from the hard cohort (F-150, Silverado, Sierra, Ram, Tacoma, Yukon — where Cox splits by cab and engine).

**Method.** Strip `&ctp=` for the 1536px image. Give Claude the year, make, every Cox style for that model, the listing title and description, and the photo. It picks exactly one style. Score exact match. Run the identical prompt **without** the photo as the control arm.

**Output.** Text-only vs photo accuracy, overall and on the hard slice. Which axis vision fails on when it fails (engine / drivetrain / cab / trim). Token cost per listing, priced at real ingest volume.

**Guardrails.** Standalone script following the `scripts/eval-llm-ymms.mjs` pattern. No production writes, no Cox calls, no live pipeline changes. 400 Claude calls total.

**Caveat.** Ground truth only exists for listings that already succeeded, so the result flatters slightly. The hard-cohort slice offsets that.

**Open choices.** 1536px (~3k tokens/call) vs 768px (~800) — run 1536 first to find the ceiling, retest at 768 if it works. Whether the same call also returns dealer vs private party.

### Eval harness — SHIPPED 2026-08-28 (run still blocked)

`scripts/eval-ymms-vision.mjs` · `npm run eval:ymms-vision`

| Flag | What |
|------|------|
| `--sample-only` | Build the 200-row sample, no Claude |
| `--limit 200` | Default. 100 hard / 100 random. Text-only + photo arms |
| `--resume <file>` | Continue after a crash |
| `--model` | Override `LLM_YMMS_MODEL` (default `claude-sonnet-5`) |

Prompt is elimination-only: year + Cox make + legal styles for that model (nameplate family when the gold model has fewer than 2 styles). Photo arm sends the downloaded 1536px image as base64 (ctp stripped). Control arm is the identical text. Scores exact `lookup_model` + `lookup_trim`. Fail axes: engine / drivetrain / cab / trim. Incremental JSON under `scripts/_eval-results/` (gitignored).

**Sample-only 2026-08-28:** 635 recent hits with photo URLs (last 3d, pool 2,500 snapshots) → **100 hard / 100 random**. Photos download (smoke: 258 KB).

**Sample-only 2026-09-04:** **575** hits with photo URLs (last 3d, pool 2,500 snapshots) → **200-row sample** (91 hard / 109 random). Written to `scripts/_eval-results/ymms-vision-sample-2026-09-04T13-03-07-026Z.json`.

**200-row Claude run:** not started. Credits are in as of 2026-10-19. The September **401** no longer applies. The Sept 4 sample is useless now: its photo links expired.

**Upgraded 2026-10-21** (`dc4c945`):

- Photo arm sends up to `--max-photos` (default **4**) gallery images. The gallery averages ~12 photos per listing since §81.
- **VIN slice** (`--vin-limit`, default **100**): VIN hits whose Cox decode named exactly one style. That is real ground truth. The Y/M/M slices are graded against the pipeline's own text pick, which favours the text arm. Read `vin_slice` first. VINs are stripped from the evidence for both arms. On 2026-10-21 there were 221 such listings in 3 days; 216 are in the catalog tree, and 201 have sibling styles to choose between.
- A default run is 100 VIN / 50 hard / 50 random.
- Keys come from env before `.dev.vars`. Set them for the shell session only; do not write them to a file:

```powershell
$env:SUPABASE_URL = "<project url>"; $env:SUPABASE_SERVICE_ROLE_KEY = "<service role key>"; $env:ANTHROPIC_API_KEY = "<workspace key>"
npm run eval:ymms-vision -- --limit 200 --concurrency 2
```

Rough cost: 400 Sonnet calls, about 1.5M input tokens with 4 photos each, roughly $5.

Do not wire a production vision tier until this file has a real summary (text-only vs photo, overall + hard slice).

### Then

- Persist images (R2) before the ~5-day expiry
- Run vision only on the ambiguous subset, **outside the ingest batch** via the `waitUntil` pass §72 already established
- See [`LLM-YMMS-Normalization.md`](LLM-YMMS-Normalization.md) vision tier backlog

### Exit criteria

- [x] Eval script (`scripts/eval-ymms-vision.mjs`, `npm run eval:ymms-vision`) — sample-only green 2026-08-28 and **2026-09-04**
- [ ] 200-row result documented (text-only vs photo, overall + hard slice) — credits are in; run not started
- [x] Photo URL upgrade shipped in the adapter (`upgradeFacebookListingPhotoUrl`, ingest stores 1536px)
- [ ] Image capture to R2 before expiry
- [ ] Vision tier wired behind a flag, outside the batch, on the ambiguous subset only
- [~] Vendor — **gallery closed** (no multi-photo, 2026-09-04); `extraListingData.seller` still `{}`

---

## 82 — Second financing offer blacklists the seller

**MMR first (ADR 0006):** when this is built, it should label the seller a dealer, not drop the car.

**Opened:** 2026-10-27 · **Status:** [ ] not started · **Priority:** High · **Do not start until `details` is populated again.**

A financing offer already drops that one car (§71, Worker `252c2d38`). It does not flag the seller. The next car from the same person still lands.

**Rule.** Drop the first financing offer and remember the Facebook profile URL. When a second listing from that same URL also offers financing, write the URL to `blocked_sellers`. Later cars from that URL drop even if the copy is empty.

**Key.** Profile URL only (`/marketplace/profile/{id}`). Do not write a `name:` key. A display name is not the seller.

**Counts as financing.** The strong phrases already in `dealerHeuristics.ts`: "we finance", "financing available", "easy financing", "financing options", "financiamento", "financiado", "financiamos". **Does not count:** the bare word "financing", or "no financing" / "no financiamos".

**Not this.** Do not blacklist on the first hit. Do not treat two ordinary live cars as this signal. The existing 2-car auto-block stays as it is. This counter is financing offers only.

**Blocked now.** Since 2026-10-26 `details` is null on new Facebook payloads, so there is no description and no profile URL to attach the flag to.

---

## 71 — AI dealer listing detection (pre-ingest)

**Status:** [~] **live**. `SELLER_CLASSIFY_ENABLED=true`. **2026-10-19:** gallery call **live** Worker `afd97231`. Do not tighten 0.85. Text gate on real buyer labels catches 2 of 65 dealers and 0 of 6 non-dealer dismisses. The 24 stored photos are all older than 14 days; Facebook image links expire in about 5 days, so a photo re-score of this set cannot run.

**Goal:** detect dealership listings from listing text and photos **before** Y/M/M/S and MMR run, so first-time dealer inventory is filtered without waiting for a buyer dismiss (§69) or vendor seller fields.

**Problem:** §69 only blocks **known** sellers. Payloads lack seller fields (`extraListingData.seller` is `{}`), so the blacklist is empty. Buyers flag `dealer` on dismiss (item 47) but that is reactive.

**What shipped**

- Phase 0 heuristics on title + description + seller name. Auto-reject only `seller_type=dealer` **and** confidence ≥ 0.85. CARFAX alone is weak.
- Phase 1 Haiku when text is inconclusive **or a listing photo exists**. The stored gallery, cap **20**, goes as base64. A clean make/model plus a profile URL does not skip the call. Slam-dunk text dealers skip Haiku. Fail open on timeout/error. **Live** Worker `afd97231` 2026-10-19. `--keep-vars`. Secrets not touched. Git catch-up is this commit.
- Prompt: lot / rows of cars / windshield banners = dealer; driveway / one car on a street = private-party.
- Ingest hook after `isBlockedSeller`, before normalized upsert: `writeFilteredOut(reason_code: "dealer_listing")`, log `ingest.dealer_listing_blocked`.
- Text-only eval (`scripts/eval-seller-classification.mjs`) was **not** a go: TP=2 FP=5 FN=48 on 100 rows — labelled dealers were mostly empty text, and the "control" set included real dealer ads. Do not treat that eval as a reason to turn the flag off; vision was the missing input.
- `extraListingData.seller.name` is mapped when the vendor ever fills it.

**2026-10-19 label read.** Latest dismiss reason is the label. Dealers: **65** (22 with a stored photo). Other dismiss reasons, the private-party controls: **6** (2 with a photo). Strong text at the 0.85 gate: **2** dealers, **0** controls. None of those labels are from the last 14 days. Last 14 days of `dealer_listing` drops: heuristic **17,691**, Haiku **7,211**, repeat seller **6,888**, scraper dealership **14**, contact repeat **4**. The gate is already dropping a lot. Tightening 0.85 is not supported.

**2026-10-19 — gallery sent. Live** Worker `afd97231`. `SELLER_CLASSIFY_MAX_IMAGES` is **20**. A clean make/model plus a profile URL no longer skips the call. The prompt judges the whole set: a driveway in frame one does not override a lot in a later frame. Do not tighten 0.85 until that call is scored. Git catch-up is this commit.

**Still open:** a photo re-score once a buyer labels a listing whose photo link is still alive (about 5 days). `blocked_sellers` stays URL-only. No-login text keys are **§80**, live on Worker `53767701`.

**Principle:** keep this separate from the item 57 Y/M/M/S prompt. Own prompt, tool schema, eval harness and flag. §73 can still add seller type as a free field on the identity-vision call later.

### Locked decisions

| Decision | Choice |
|----------|--------|
| Filter point | After adapter, before Y/M/M/S — same hook as `isBlockedSeller` in `runIngestItemLoop.ts` |
| Auto-reject gate | `seller_type=dealer` **and** `confidence >= 0.85`, tuned on the eval |
| Lower confidence | Ingest continues unchanged (no private-party regressions) |
| On reject | `writeFilteredOut(reason_code: "dealer_listing")` + log `ingest.dealer_listing_blocked`. Persist `blocked_sellers` **URL only**, and only if **3+ live cars** (raised from 2 on 2026-10-30) or a buyer flag. |
| Repeat seller | Same Marketplace profile with **3+** live listings (last 30d) is a dealer even if the copy is empty (`repeat_seller`) |
| Flag | `SELLER_CLASSIFY_ENABLED="true"` production + staging as of 2026-08-14 |
| Model tier | Haiku or cheapest sufficient |

### Original plan (implemented)

Phase 0 heuristics + Phase 1 Haiku as above. Files: `src/ingest/dealerHeuristics.ts`, `src/llm/sellerClassifyPrompt.ts`, `src/llm/sellerClassifyClient.ts`, `src/valuation/classifyListingSeller.ts`, `scripts/eval-seller-classification.mjs`; hook in `runIngestItemLoop.ts`.

Text-only eval on the old random-listing controls was contaminated. The 2026-10-19 read uses buyer dismiss reasons only. Re-run the photo arm only on labels from the last 5 days. Do not tighten 0.85 on this set.

---

## 80 — Dealer detection without GoLogin or Claude

**Opened:** 2026-10-14 · **Status:** [x] **Live** Worker `53767701` 2026-10-19. Migrations `0078` and `0080` applied. Repeat contact, buyer-flag memory, and copied-description matching are in. Drops stay rare until an ad contains a phone, site, email, or a long shared blurb.

**Why.** The Worker already drops a dealer when it can see the same seller advertising several different cars. Today that only works with a Facebook profile URL (§71 repeat-seller, §69 blocklist), and most ads never get one. The text rules miss empty dealer ads. Reading the lot photo needs Claude. This item uses the words already on the listing.

**Plan**

1. **Treat a repeated phone number like a seller profile.** **In repo and on the database.** Pull phones out of the title and description and treat `(214) 555-1212`, `214.555.1212`, and `2145551212` as the same number. A WhatsApp `wa.me` link uses that same number. A website host and an email are their own keys. Facebook links are ignored. **3 different live cars in 30 days** sharing that key → drop the new car (`dealer_listing` / `contact_repeat`) and hide the earlier cars that are already on the sheet. Two cars stay. Two posts of the same VIN are one car. Migration `0078` is applied.
2. **Remember that key when a buyer marks a lead as a dealer.** Write the phone, link, or email even if there is still no profile URL. The next car with that number is blocked at ingest. A dealer flag today only sticks when a profile URL already exists.
3. **Catch copied listing text.** Lowercase the description, strip year, price, miles, VIN, and phone, and hash what is left. Same long blurb on 3 different cars is a dealer template. Short lines like "clean title" do not count.

**Actions 1–3 are live** on Worker `53767701`. Migrations `0078` and `0080` are applied. A wrong hide still removes a private-party car, so watch `ingest.dealer_listing_blocked` with `source: contact_repeat` or `buyer_contact`. Drops stay rare until an ad contains a phone, site, email, or a long shared blurb.

**Still missed.** An ad with no text and only a lot photo. That still needs a person or a model to look at the picture (§71 / §73).

**Leave alone.** The 0.85 text gate. A name, a city, a posting burst, or CARFAX by itself. §74 profile URLs stay the blocklist key when we have them.

### Exit criteria

- [x] Phone, website, WhatsApp number, and email keys. 3 different cars in 30 days drops the listing. Worker `53767701`. Migrations `0078` and `0080`.
- [x] Buyer `dealer` dismiss stores those keys with no `seller_url`. The next car drops.
- [x] Long copied descriptions use the same 3-car bar. Short copy does not cluster.

---

## 74 — Seller identity via GoLogin / logged-in Facebook

**Status:** [~] Needs-action-only enrich **live**. View filter **live** `2b262630`. **48h soak closed 2026-09-07**. Writes after refill **confirmed**. Auto-block review **done**. URL-only block list **live** Worker `41c65562` + Fly 2026-09-07. Action 6 only if this login is checkpointed. **Unblocks:** §69 · **Does not replace:** §71

**Goal:** get a stable seller key (`seller_url`, else `seller_name`) onto Facebook listings we already ingest, using the GoLogin profile + Facebook account we already have, so the shipped blacklist can start matching.

**Now:** Fly **`tav-seller-enrich`** (`--write --loop --cloud`, `ord`). Default queue **`needs_action`** only — no Unprocessed / dealer queues unless `--queue` override. Worker hides Facebook on default views until `seller_url`, then `blocked_sellers`. Do **not** run local `gologin:enrich:daemon` on `fb_buyer_10`.

### Shipped 2026-08-31 / 2026-09-01 — do not re-derive

| Slice | State |
|-------|--------|
| Opportunities hide Facebook until `seller_url`, then hide if blocked | **Was live** `2b262630`. **§76 reverses the empty-URL hide** — show + **Seller unchecked**. Blocked URLs still hidden. |
| Excellent-lead email waits on Facebook seller URL | **Live** (`runIngestItemLoop.ts`) |
| Enrich caps / Chicago hours / 30–90s jitter | **Off by default** (`0` = unlimited). `--hours` / `--max-per-day` restore the old 25/h 40/d window. |
| Daemon queue | Default **`needs_action`** (`enrich-queues.mjs`, `matchesWouldBeNeedsAction`). Legacy `--queue unprocessed|dealer_*`. Fly **v6** 2026-09-03. |
| Always-on host | Fly app **`tav-seller-enrich`**, machine `2870647c500408`, volume `vol_4y8xoy6gdkwkk83r`. Secrets on Fly (not git). Dashboard: https://fly.io/apps/tav-seller-enrich/monitoring · health: https://tav-seller-enrich.fly.dev/ |
| Local daemon | **Stopped** so it does not share `fb_buyer_10` with Fly. |
| Proxy savings | Abort **image / media / font** on Cloud (`stripHeavyProxyAssets`). Deployed Fly 2026-09-02. |

### 2026-09-01 / 2026-09-02 — Cloud 503 was traffic, not Fly — do not re-derive

| Fact | Detail |
|------|--------|
| Symptom | Daemon picked 40 Unprocessed rows on a loop but **`seller_url` stuck at 708**. Fly machine stayed `started`. |
| Fix 1 (zombie CDP) | Cloud tab died; `page.goto` threw; extract errors were swallowed; `page.isClosed()` stayed false. Daemon re-picked the same 40 every ~2s. **Shipped:** log extract errors; abort batch on dead browser; `sessionAlive()`; 30min listing-miss cooldown; pre-launch `DELETE /browser/{id}/web`. Last real visits before this: **2026-08-31 hour 12 Chicago**. |
| Fix 1 was not enough | After relaunch, `puppeteer.connect` to `cloudbrowser.gologin.com/connect` returned **503** every ~45s. REST `DELETE /browser/{id}/web` still **204** (token + profile valid). |
| Real 503 cause (2026-09-02) | Rami **residential credit exhausted** (`trafficUsedBytes` **over** `trafficLimitBytes`, 2.03 / 2.00 GB). Profile proxy is `mode: geolocation` `geo.floppydata.com:10080` — Cloud will not start if that proxy cannot come up. Probe: connect **without** a profile → **200** `{"status":"ok"}`; connect **with** `fb_buyer_10` → **502** `X-Error-Reason: Invalid response from browser service: missing ws_url` (Puppeteer reports that as 503). Token is a **dev** JWT. Business plan was paid. |
| Top-up | **+10 GB residential** 2026-09-02. Pool **0.03 / 12 GB** at resume, unused **~11.97 GB**. Connect with profile → **200**. Fly `warmup facebook.com` then `ok wrote unprocessed …` from **12:59Z**. `seller_url` climbed (708 → 700s+ immediately). |
| GB burn | Uncapped + full listing assets ≈ **2–3 MB/listing** (~10–16h to empty 12 GB; 5-day Unprocessed ~15k would not fit). **Do not restore hourly caps** for this test. |
| Fix 2 (bytes) | Abort **image / media / font** on the Cloud page (`stripHeavyProxyAssets` in `facebook-seller-extract.mjs`). Seller extract only needs document/script/XHR. Deployed Fly **2026-09-02** (`proxy savings: aborting image/media/font`; writes still `ok`). Expect ~3–5× fewer bytes so 12 GB can cover the 5-day backlog. |
| Soak clock | **Reset 2026-09-02 ~12:59Z.** The 2026-08-31 17:13Z start is void (zombie, then 503). |
| Do not | Local Orbita on `fb_buyer_10` while Fly is up. Swap Floppydata. Treat Cloud 503 as proxy traffic exhaustion until `/users-proxies/geolocation/traffic` checked. |

### 2026-09-04 — second residential exhaustion during soak — do not re-derive

| Fact | Detail |
|------|--------|
| Soak clock | **Unchanged** — still **2026-09-03 ~13:56Z** start (needs-action redeploy). Do **not** reset on proxy top-up alone. |
| T+23h metrics | **~2,037** listings got `seller_url` since soak start; **2,623** Facebook rows with URL total; **3** new `blocked_sellers` (all `dealer`). |
| Symptom | **`npm run monitor:fly-soak` unhealthy** — 503 in logs, no recent `ok wrote`. Last DB write **~10:39Z**. Fly machine still `started`, health 200. |
| Cause | Residential **12.039 / 12 GB** (`node scripts/gologin-assign-residential.mjs --traffic-only`). Same failure mode as 2026-09-02 — GoLogin Cloud **503** retry loop, **not** checkpoint. |
| Fix | **+10 GB top-up** → pool **22 GB** (**~10.04 used, ~12 GB left** after reset accounting). Fly **self-healed ~12:56Z** — `warmup facebook.com`, `ok wrote needs_action` resumed. No `fly machine restart` needed. |
| Watch | Check residential GB daily. 12 GB lasted ~23h with `stripHeavyProxyAssets`. Empty proxy → Cloud 503. |

### 2026-09-07 — 48h soak closed — do not re-derive

Clock **2026-09-03 ~13:56Z** → **2026-09-05 13:56Z**. Reading taken 2026-09-07 after a third proxy refill.

| Fact | Detail |
|------|--------|
| Verdict | **Product path passed. Always-on did not.** When the proxy had data, Fly wrote seller URLs and the Facebook session stayed logged in. Every stop was an empty proxy (same 503 / `missing ws_url` as Sep 2 and Sep 4). |
| Attach while healthy | New Facebook listings **~38%** with `seller_url` on Sep 3 / 4 / 5. **0%** on Sep 6 after the proxy died. |
| Totals 2026-09-07 | **5,441** Facebook rows with URL · **3,358** distinct profiles · **76** `blocked_dealer` filters since soak start. |
| Account | **No checkpoint.** Do not start action 6 for a ban that did not happen. |
| Backlog at reading | Last 24h: **1,235** would-be Needs action Facebook rows with **no** `seller_url` — the sheet stays empty of new Facebook until Fly catches up after the refill. |
| Auto-blocks | **11** new during soak. Human review **done**. Then **URL-only lock**: deleted **106** `name:` rows; **19** URL rows remain. |
| Proxy | Refilled **2026-09-07**. Same-day confirm: Fly health ok, `ok wrote needs_action`, URLs **5,506**, pool **~30.5 / 42 GB**. Do **not** reset the soak clock. Treat 503 as empty GB until traffic is checked. |
| Admin UI | `/admin/blocked-sellers` live (`927c3c1` API + `763e0e7` table). `rami@` and `automation@` set to `admin` 2026-09-07. |

### Product lock 2026-08-31 — seller identity before the card lands — **REVERSED by §76 (2026-09-17)**

Buyer: when listings come in, **identify the seller, check `blocked_sellers`, and do not put that listing on the website** if they are already blocked. That part stays. The **no fail-open** half is what emptied Needs action whenever the GoLogin proxy hit zero.

**2026-09-17:** empty proxy → ~0 Facebook attach → **0 leads on the sheet**. Fail-open Facebook with no `seller_url`, chip **Seller unchecked**. Hide only when the URL is already in `blocked_sellers`. Name-only is still not a check.

**Was live production `2b262630`** (Worker + Fly enrich, not GoLogin in ingest):

1. Resolve seller **payload name/url → stored identity on that listing URL** (payload fills gaps per field; a name-only payload keeps a stored profile URL).
2. `isBlockedSeller` matches **URL keys only**. Name-only keys are not written or matched (2026-09-07).
3. `upsertBlockedSeller` writes the **URL key only**. Auto persist needs **3+ live cars** (2026-10-30; was 2+). Buyer dismiss may persist a single URL. **3+ live cars** on one profile is a dealer even if the copy is empty.
4. Ingest `writeFilteredOut(blocked_dealer)` **before** `upsertNormalizedListing` / MMR / lead. If that listing URL already exists, stamp seller + suppress workflow to `bad_lead`.
5. Default Opportunities views (`needs_action`, `mine`, `worth_a_look`, `all`, scraper review) **hide** Facebook rows whose seller **URL is in the table**. `flagged_leads` keeps them for audit. **§76:** Facebook with **no seller URL** is shown, with **Seller unchecked**. Name-only is not enough to drop the chip.
6. Numeric `marketplace_listing_seller.id` maps to `sellerUrl` when the vendor sends it (still usually hollow).
7. Excellent-lead email: still suppressed until a Facebook seller URL exists **until §76 is implemented** — then re-decide. If the card is on the sheet, pinging is no longer lying. If Fly later attaches a blocked URL the card drops; SMS already sent is the cost of fail-open.

Still true:

- Worker cannot open Facebook. Ingest still upserts the listing (GoLogin needs `listing_url`).
- Name-only keys are weaker than `/marketplace/profile/{id}`. A blocked dealer can change the display name — do not treat a name as checked.
- Known dealers **without** a stored URL on this listing can land on Needs action until Fly attaches the URL and `isBlockedSeller` fires. That is the accepted trade for a non-empty sheet.

**Proxy (2026-08-28 evening):** Rami US residential **attached** to `fb_buyer_10_Marcus Vance_MA`. `proxy.mode=geolocation`, host `geo.floppydata.com`. Freeze this IP.

### Product path — GoLogin is the sheet gate (uncapped test)

Worker still does not launch a browser. **§76:** Facebook cards **do** appear without a seller URL, chipped **Seller unchecked**; they hide once a URL is attached and that URL is blocked. Enrich on this one account is **uncapped** so we can test instant attach: no 40/day, no 25/hour, no Chicago window, no 30–90s delay. Account burn is accepted. Halt on checkpoint / login wall still stops the run.

| Layer | Job |
|-------|-----|
| **§71 at ingest** | Drops slam-dunk dealer lots (photo + text) before MMR. |
| **Needs action** | Facebook lands **after** a seller URL is attached and that key is not in `blocked_sellers`. |
| **GoLogin daemon** | **`needs_action` only** (default). Legacy `--queue unprocessed|dealer_*` for debug. Fly v6 2026-09-03. |
| **Re-scrape** | Stored `seller_url` → Worker `isBlockedSeller` with no browser. |

`--hours` restores Chicago 07–21. `--max-per-day N` / `--max-per-hour N` restore caps.

~~**Queue order today (in the script):**~~ **Obsolete 2026-09-03** — was Unprocessed → dealer dismiss → `dealer_listing`. Default is now **`needs_action`** only (`loadNeedsActionQueue`).

### Needs-action-only — **SHIPPED + DEPLOYED 2026-09-03**

Fly exists to keep **known dealers off Needs action**. Buyers work that tab. All / Worth a look / Mine / Unprocessed / dealer-dismiss / `dealer_listing` are not the product. Do not spend GB or the Facebook account on those queues.

**Needs action no longer waits on Fly (§76).** Ingest still upserts the listing (Worker cannot open Facebook). The card lands with **Seller unchecked**. Blocked URL → never shown. Fly still only visits `seller_url IS NULL` rows so the chip can clear (or the card can drop) when GB remains.

**Queue — only this (live):**

Facebook listings that **would** be Needs action: active lead / near_miss with MMR / manual submission, last **1h** (enrich only — sheet is **24h**), unassigned or expiring claim, `seller_url` IS NULL. Implemented in `loadNeedsActionQueue` + `matchesWouldBeNeedsAction` (`scripts/lib/enrich-queues.mjs`). `ENRICH_NEEDS_ACTION_MAX_AGE_MS` is **not** the Opportunities tab window (`NEEDS_ACTION_MAX_AGE_MS` = 24h, live `ca0700d` / `b9cad046`). Same skips: VIN-priced, >5 days old, Craigslist.

**Do not also visit:** Unprocessed ocean, dealer dismiss, `dealer_listing` (unless `--queue` override).

**View filter:** **§76** — empty-seller Facebook **on** default views with **Seller unchecked**. Blocked URLs still hidden. Was `2b262630`.

Pre-deploy snapshot 2026-09-02 ~15:40Z: Facebook `seller_url` **1,284**; Needs action ≈ 342 Facebook / 42 with URL (stale — expect different counts after filter + needs-action queue).

**Uncapped test (2026-08-31).** Burn on `fb_buyer_10` is accepted. If Facebook checkpoints, `--clear-halt` after a human confirms the session — or move to a backup profile. Action 6 (more Facebook logins) is how we survive a ban, not how we pace this test.

**Open — create Facebook accounts via GoLogin.** We already have ~10 empty/backup profiles. We do **not** have a repeatable way to stand up new Facebook logins inside those profiles (signup, phone/email, Marketplace access, warm the session). Need a path: GoLogin profile → US residential → Facebook account created in that browser → Marketplace buyer that survives long enough to run the enrich queue. Do not paste cookies. Do not run ten Mac fingerprints from this one Windows box in parallel. Do not build this until the current `--write` / dealer-signal path is proven; then this is how volume actually moves.

**Script vs this lock:** `loadQueue` default **`needs_action`**. Fly v6 + Worker `2b262630` both live 2026-09-03.

**10 profiles:** use **one at a time** (`fb_buyer_10_Marcus Vance_MA`). The rest are backups. Do not run them in parallel on this Windows box (ten “Mac” fingerprints from one host). Add a second profile only after ~48h with no checkpoint, different fingerprint + sticky proxy, **not** overlapping the first.

**No like/scroll bot.** Automated likes are an inauthentic-behavior tripwire. Extra Puppeteer scrolling is more bot traffic.

### Anti-ban procedures (locked)

What gets accounts flagged here is **volume + mechanical Marketplace clicks + IP/fingerprint mismatch**, not “looking at a listing.” Keep the session looking like one buyer on one computer.

**Do**

1. **One GoLogin profile, one tab.** `fb_buyer_10_Marcus Vance_MA` only. Proxy stays the one already on that profile — never rotate it under this login **except** the one-time replacement below (Bright Data is dead). Do not run the other ~10 Facebook accounts in parallel; that burns the whole pool.
2. **GoLogin Cloud for batch** (2026-08-31). Local Orbita still works; cloud probe **2/2** + dismiss `--write` (Passat) with Floppydata on the profile. Do not `GL.exit()` after cloud — `DELETE /browser/{id}/web`. Do not run local Orbita and cloud on the same profile at once.
3. **Warm up on facebook.com** before the first listing. If that page is a login wall or checkpoint, **stop the run**. Do not keep opening Marketplace URLs.
4. **Hard halt.** Checkpoint or login wall latches `scripts/.enrich-run-state.json`. Later runs refuse until a human confirms the session in GoLogin and passes `--clear-halt`.
5. **Caps.** **Off for this test.** 0/hour 0/day. `--max-per-day` / `--max-per-hour` restore. `--hours` restores Chicago 07:00–21:00. Delay between listings is 0.
6. **Click less.** If the listing already has `/marketplace/profile/{id}`, do not click Seller details. Never `goto` the seller profile. Never message, friend, or follow.
7. **Mouse click, not `element.click()`.** JS clicks are `isTrusted: false`. Dwell 3.5–8s after the listing loads.

**Do not**

- Paste cookies into Apify or any logged-out scraper.
- Swap stealth stacks (undetected-chromedriver, random Chrome).
- Intercept GraphQL from a logged-out session. If we ever read a payload, it is only inside this same logged-in Orbita tab after a real navigation.
- Keep going after a checkpoint “to finish the queue.”
- Run the other Facebook accounts in parallel, or add a feed-scroll / like bot.
- Treat a Facebook card as checked because it has a display name. Chip stays until `/marketplace/profile/{id}`. Blocked URLs still stay off the sheet.

**Known risk:** this profile is a **Mac** fingerprint on a **Windows** box. It worked for n=2. If Facebook checkpoints, move the job to a Mac or a Windows-fingerprint profile — do not keep hammering.

### Why this, and why not the ingest loop

Marketplace shows seller name + profile link to a **logged-in** session. The Apify actor is not that session — `extraListingData.seller` is `{}`. We already store `listing_url` on every row. Opening that URL in the existing GoLogin Facebook session is enough to read the seller.

This is **enrichment**, not ingest:

| Constraint | Why |
|------------|-----|
| Not inside `runIngestItemLoop` | Same wall as the first `cox_no_data` retry. The batch already spends `BATCH_TIMEOUT_MS`. A headed browser cannot run on the Cloudflare Worker anyway (GoLogin Orbita is a local/cloud browser; the Worker has no Chrome). |
| Not every listing | ~3–4k new listings/day. Driving all of them through one Facebook account burns it. §71 already drops obvious dealer *listings* without a seller key (~3.3k `dealer_listing` / 24h). |
| Do not auto-blacklist every enriched seller | Private-party sellers must stay off `blocked_sellers`. Enrichment writes identity onto the listing. The blacklist write still requires a dealer signal (§71 auto-reject, or buyer dismiss `dealer`). |

**Honest limit:** a *new* listing from a known dealer still arrives with empty seller fields. Pre-ingest `isBlockedSeller` can only fire when (a) this listing_url was enriched on a prior scrape, or (b) the payload carries a seller key. First-time cars from a known dealer stay **off the sheet** until GoLogin attaches the URL (then drop if blocked). §71 still drops obvious dealer *listings* with no seller key. Scale of private-party cards on Opportunities is Fly + this one Facebook login until action 6 (more accounts), not a 40/day cap.

### What we proved — 2026-08-22 (do not re-derive)

Account `automation@texasautovalue.com`. Profile **`fb_buyer_10_Marcus Vance_MA`** (`GOLOGIN_PROFILE_ID=6a395e9dbd022c01732d2024`), Mac fingerprint, HTTP proxy (`brd.superproxy.io` in resolver rules). Rami token lives in `.dev.vars` as `GOLOGIN_API_TOKEN` (2026-08-28); this n=2 probe used the automation guest. Never commit tokens.

`npm run gologin:ping` listed 15 profiles and resolved the selected one.

Two live `normalized_listings` from the same day, opened in that session. **No DB writes.**

| Listing | Result |
|---------|--------|
| `…/item/1555379669961807/` 2024 Chevrolet 2500 (Dallas, minutes old) | **URL only.** `https://www.facebook.com/marketplace/profile/1000526149`. No login wall. Visible link text was the chrome label **Seller details** — not the person. |
| `…/item/959752267150487/` 2023 Dodge Charger RT (Dallas, minutes old) | **URL + name.** Clicked Seller details. `https://www.facebook.com/marketplace/profile/100008618685090` · display name **Dakota Herrel**. ~18s including Orbita start. |

Href shape to lock: `https://www.facebook.com/marketplace/profile/{numeric_id}`. `normalizeSellerUrl` already handles it. Fallback `profile.php?id=` / `/people/` not seen on these two.

**Extractor rules (from the miss, then the hit):**

1. Do not treat link innerText as the name when it matches chrome (`Seller details`, `Seller information`, `View profile`, …).
2. Prefer `aria-label`, then click the seller control, then read the name on the panel / profile link.
3. Never invent. Login wall, checkpoint, dead listing, or no `/marketplace/profile/` href → skip.

**Runtime (from the same afternoon):**

| Path | Result |
|------|--------|
| GoLogin **cloud** (`cloudbrowser.gologin.com/connect`) | Worked once (Chevy, 2026-08-22). Later connects **503** that day — do not treat as dead. **Cloud is the Fly batch path** as of 2026-08-31 (dismiss `--write` green + always-on `tav-seller-enrich`). |
| GoLogin **local Orbita** (`gologin` SDK `launch({ profileId })`) | Worked on this Windows box with a **Mac** profile (Charger). This is the batch path. |
| `gologin` + **Node 25** | SDK calls `fs.promises.rmdir({ recursive: true })`, which Node 25 rejects. Local start dies in `BrowserChecker.deleteDir` unless that call is `fs.rm(..., { recursive: true, force: true })`. Patch or wrap before anyone else runs the probe. |
| `GL.exit()` after a cloud session | Throws `Invalid profile folder path` under `%TEMP%\gologin_profile_{id}`. Close the browser; DELETE `https://api.gologin.com/browser/{id}/web` to free the cloud slot. Do not `stopLocal` on a cloud run. |

Files: `scripts/gologin-ping.mjs`, `scripts/gologin-seller-probe.mjs`, `scripts/enrich-facebook-sellers.mjs`, `scripts/lib/facebook-seller-extract.mjs`, `scripts/lib/gologin-fs-patch.mjs`, `scripts/lib/gologin-antiban.mjs`, `scripts/lib/enrich-queues.mjs`, `Dockerfile.enrich`, `fly.seller-enrich.toml`. `npm run gologin:ping` / `gologin:probe` / `gologin:enrich` / `gologin:enrich:daemon`. Same extract; `--write` gated (default off on one-shot; Fly runs `--write --loop --cloud`). Halt latch: local `scripts/.enrich-run-state.json` (gitignored); Fly volume `/data`. `--queue-only` ran 2026-08-24 (8 live `dealer_listing` URLs, no browser).

### What we already have

| Asset | State |
|-------|--------|
| GoLogin + Facebook session | **Pinned** — `fb_buyer_10_Marcus Vance_MA`. Do not create a second FB account unless this one is checkpointed. |
| `normalized_listings.listing_url` | Populated. Facebook item URLs, typically `https://www.facebook.com/marketplace/item/{id}/`. |
| `normalizeSellerUrl` / `buildBlockedSellerKey` | Shipped in `src/persistence/blockedSellers.ts`. Prefer URL (`url:https://www.facebook.com/marketplace/profile/{id}`), fallback `name:…`. |
| Sticky upsert | `COALESCE` on seller columns — enrichment survives the next empty Apify payload. |
| Mirror UI | Detail already renders `listingSellerName` when present (`opportunity-listing-mirror-block.tsx`). |

### Locked decisions

| Decision | Choice |
|----------|--------|
| Runtime | Standalone Node process via the `gologin` SDK + `puppeteer-core`. **Always-on path is GoLogin Cloud on Fly** (`tav-seller-enrich`, `--loop --cloud`). Local Orbita is for debug on this PC only — never at the same time as Fly on `fb_buyer_10`. **Not** the ingest Worker. Worker must not launch a browser. |
| Profile | `fb_buyer_10_Marcus Vance_MA` only. Proxy stays whatever GoLogin already uses — do not rotate under the same FB login. |
| Extract | Seller **profile URL** (`/marketplace/profile/{id}`) + display name. Click through **Seller details**. Drop chrome labels. Never invent. Login wall / checkpoint / dead listing / missing href → skip + log. |
| Persist | Write `seller_url` / `seller_name` onto `normalized_listings` (and onto `filtered_out.details` when the row never became a listing). Then, **only if** a dealer signal exists, `upsertBlockedSeller`. |
| Dealer signal | Existing only: `reason_code = dealer_listing` (§71) or buyer dismiss `dealer` (item 47). Do not infer dealer from the seller name string in v1. |
| Scope | Facebook, **all metros** — lift the `dallas_tx` CHECK. Match `isBlockedSeller` on `(source, seller_key)` regardless of region (same dealer posts Dallas and Houston). Keep `region` on the row as first-seen audit. |
| Rate | **Uncapped (test).** `--hours` + `--max-per-day` restore the old 25/hour 40/day Chicago window. Halt on checkpoint / login wall until `--clear-halt`. |
| Queue | Unprocessed Facebook (no `seller_url`) first, then dealer dismiss, then `dealer_listing`. Default Opportunities views wait on seller URL. |
| Humanizer | **None.** No feed-scroll / like bot. |
| Secrets | `GOLOGIN_API_TOKEN` (rami, **in `.dev.vars` 2026-08-28**) + `GOLOGIN_PROFILE_ID`. Old automation guest kept as `Nick_GOLOGIN_API_TOKEN` until rami is proven. Optional `GOLOGIN_WORKSPACE_ID=6a3439c37b918d79b8ed7d3a`. Never commit. Facebook password stays in GoLogin. |
| Flag | `SELLER_ENRICH_ENABLED` / `--write` on the enrich script (default off). Ingest stored-seller lookup is **live** `78f79974`. `blocked_sellers` is **not** empty (**123** rows as of 2026-09-07). |

### Ordered actions

**0. ~~Prove the page~~ — DONE 2026-08-22 (n=2 live listings, see table above).**

Href is `/marketplace/profile/{id}`. Name is not the listing-page innerText. Apify payloads remaining empty is the logged-out/vendor gap; no need to re-open those two URLs. Do not sit on more manual probes — apply via actions 1–3.

**1. ~~Make the shipped blacklist able to use a seller key~~ — SHIPPED 2026-08-24 (migration `0072` applied; Worker `78f79974`).**

Without this, enrichment writes into a Dallas-only table and ingest ignores stored sellers on re-scrape.

| Change | File |
|--------|------|
| Drop `region = 'dallas_tx'` CHECK; unique on `(source, seller_key)` | new migration `0072_blocked_sellers_all_metros.sql` |
| `isBlockedSellerScope` = Facebook, any region | `src/persistence/blockedSellers.ts` |
| Before `isBlockedSeller`, if payload seller is empty, load existing `normalized_listings` by URL and use stored `seller_url` / `seller_name` | `runIngestItemLoop.ts` |
| Same lookup in prefetch skip | `llmYmmsPrefetchInputs.ts` |
| On §71 auto-reject, if we now have a stored or payload seller key, `upsertBlockedSeller` | already in the loop |

Tests: re-scrape of a URL that already has `seller_url` matching `blocked_sellers` → `reason_code: blocked_dealer`, no MMR. Houston region must insert. Empty payload must not wipe stored seller (already true via COALESCE — assert it).

**2. ~~Extractor as a script, not a service~~ — SHIPPED 2026-08-24.** `scripts/enrich-facebook-sellers.mjs` + shared extract. Local Orbita. No writes until `--write`.

Promote `scripts/gologin-seller-probe.mjs` → `scripts/enrich-facebook-sellers.mjs` (same shape as `scripts/eval-seller-classification.mjs`): no production writes until `--write`.

- Local Orbita: `GologinApi({ token }).launch({ profileId })`. Cloud **is** the Fly batch path (2026-08-31). Do not run local Orbita and Fly/cloud on the same profile at once.
- `page.goto(listing_url)`. Wait for `a[href*="/marketplace/profile/"]`. Click Seller details. Read href + usable name (reject chrome labels).
- Map through `normalizeSellerUrl` / `normalizeSellerName`. Reject non-facebook hosts.
- Dry-run on a handful of current `listing_url`s. `--write` updates `normalized_listings` (or `filtered_out.details` json) and, when a dealer signal is on that row, calls the same `upsertBlockedSeller` path.
- Node 25: do not call `rmdir({ recursive: true })` — use `fs.rm`.

Do not use a second stealth stack (undetected-chromedriver, random Chrome). The point of GoLogin is that this Facebook account already lives in that fingerprint.

**3. Queue — Needs-action-only (default).** Shipped in repo 2026-09-03. `--queue-only` to inspect. Legacy `--queue unprocessed|dealer_*` for debug. Do not drain Unprocessed / dealer queues on Fly anymore.

Priority, all `source = facebook`, seller_url IS NULL, under ~5 days:

1. Unprocessed Facebook (cards waiting to enter the sheet). Prefer §71-inconclusive. **Do not auto-blacklist** these (`dealerSignal` off) — identity only; drop only if the key is already blocked. After `--write`, a non-blocked URL is what admits the card.
2. Buyer `dealer` dismisses in the last 14 days (identity → `upsertBlockedSeller`).
3. `filtered_out` `dealer_listing` in the last 48h (grow the table off-queue).

Skip: VIN-priced, dead Marketplace links, already has seller, Craigslist. No daily cap on this test.

**4. ~~Post-enrich drop~~ — SHIPPED in `--write` path (2026-08-24).** Suppresses `opportunity_workflow` to `bad_lead` when the seller_key is already blocked.

When `--write` attaches a seller_key that is already in `blocked_sellers`, hide that opportunity from default views the same way dismiss does (or `writeFilteredOut` + suppress). If the key is not blocked, the card may now appear — seller URL is the admission ticket.

**5. Soak — dry-run first, then `--write`, then Fly always-on.** Caps/halt/warmup are in the script. Caps **off** for this test.

**Dry-run done 2026-08-28** (~10:50 Chicago): `npm run gologin:enrich -- --limit 5` (no `--write`). Warmup stayed logged in. **5/5** Needs action listings yielded `/marketplace/profile/{id}` + a real name. No login wall, no checkpoint. `write: false`. Cap used 5/40 that day (old cap; now uncapped).

**Write done 2026-08-28** (~11:00 Chicago): `npm run gologin:enrich -- --write --limit 5`. **5/5** `wrote: true`, `blocked: false`, `suppressed: false`. Confirmed in `normalized_listings` (`seller_url_all` 0 → 5). `blocked_sellers` still **0**. Cap **10/40**.

**Dealer-signal `--write` done.** Orbita 2026-08-29 (4 flags). Cloud 2026-08-31 (Passat / Claudia Gonzalez profile URL). `blocked_sellers` is no longer empty.

**Always-on Fly live 2026-08-31.** `fly deploy -c fly.seller-enrich.toml`. Trial killed the machine after 5 minutes until a card was on the Fly account; then `fly machine start 2870647c500408` (~17:13Z). That start did **not** produce a valid 48h soak (see 2026-09-02 table). **Soak clock used for the closed reading is 2026-09-03 ~13:56Z** (needs-action redeploy). **Soak closed 2026-09-07** — see table above.

**6. Scale — create Facebook accounts via GoLogin (still open, not next).**

Uncapped on one login still dies if Facebook checkpoints. **The soak did not checkpoint.** Do not build signup. **`fb_buyer_01` through `fb_buyer_10` already have Facebook accounts** (Nick, 2026-09-28). **`fb_buyer_11` does not.** Do not run a second profile in parallel with the one Fly is using.

**7. Profile failover — LIVE on Fly 2026-10-19.**

`fb_buyer_10` (Marcus) checkpointed repeatedly (2026-09-25 20:26 UTC, 2026-09-27 14:23 UTC, **2026-09-29 00:34 UTC**) and stays paused. On checkpoint or login wall, Fly pauses that profile and opens the next ready one. One at a time. Order: **08 → 09 → 01 → 02**. Each has a geolocation proxy and was opened after June 2026. **03–07** still have a proxy but were last opened in June, so they are not targets. **11** has no Facebook account and no proxy. Do not open two profiles at once.

The running profile after the 2026-10-19 deploy is **08**. It warmed up and wrote seller URLs. `--clear-halt` still wipes the paused list and returns to `GOLOGIN_PROFILE_ID`.

Text alert (2026-09-28): Fly calls `POST /internal/seller-enrich-halt` on `tav-aip-production`. It was returning **502**. Worker `afd97231` (2026-10-19) falls back to the deal-alert number when the halt number is unset and returns Twilio's error code. Fly was not redeployed, so the log line that prints that code is local only. A text has not been confirmed. With failover, the text fires only when 08, 09, 01, and 02 are all paused. Do not put the phone number in this file.

### Rami token / residential (2026-08-28) — do not re-derive

**Token arrived 2026-08-28 evening.** In `.dev.vars` as `GOLOGIN_API_TOKEN`. It is a GoLogin **dev** JWT (not the automation guest). Traffic/workspace calls use `GOLOGIN_WORKSPACE_ID` rami `6a3439c37b918d79b8ed7d3a`. Old automation token kept as `Nick_GOLOGIN_API_TOKEN` until rami is proven. **Never put the token in git, chat logs, or this file.**

**Proxy/token path is done.** Dry-run, `--write`, dealer-signal Cloud write, Fly always-on, and the 48h soak all landed. Sheet filter is live. Keep the residential pool from hitting zero. Action 6 only on checkpoint.

| Fact | Detail |
|------|--------|
| Workspaces | **rami** `6a3439c37b918d79b8ed7d3a` (Business; residential **12 GB** as of 2026-09-02) · **automation** `6a8726226994b1d9b86e681f` (Unpaid) |
| Token in `.dev.vars` | **rami owner/admin** as `GOLOGIN_API_TOKEN` (2026-08-28). Prior `automation@` guest kept as `Nick_GOLOGIN_API_TOKEN`. |
| Bright Data | Saved proxy `fb_buyer_10`, `brd.superproxy.io:33335`. TCP up, **CONNECT 401**. GoLogin SDK timezone check → `Proxy Error` before Orbita starts (2026-08-24) |
| Automation residential | Traffic API showed **0.49 GB** on the guest token. `addGologinProxyToProfile('us', 'resident')` → **403** `You have reached the maximum number of proxies`. Not spendable from that token |
| Proxies page empty | Expected. `GET /proxy/v2` is saved custom rows. Residential GB is **traffic credit**, not a list. Attach via `POST /users-proxies/mobile-proxy` |
| Profile proxy now | `mode: geolocation`, host `geo.floppydata.com:10080` (2026-08-28). Check proxy **US**. Not Bright Data. **Freeze — do not swap.** |

**One-time proxy exception:** replacing dead Bright Data with **one** rami GoLogin US residential on this profile, then freeze. Do not keep swapping IPs under the same Facebook login.

~~Ask Rami~~ — **done.** Token is local. Do not ask again.

**Attached 2026-08-28** (`scripts/gologin-assign-residential.mjs` / `npm run gologin:assign-residential`):

1. `gologin:ping` resolved `fb_buyer_10_Marcus Vance_MA`.
2. Traffic on `currentWorkspace=rami`: residential **2 GB / 0 used**.
3. `POST /users-proxies/mobile-proxy` → 201. `customName=fb_buyer_10_gologin_us`. `isDc=false`, `isMobile=false`, `countryCode=us`.
4. `GET /browser/{profileId}` — `proxy.mode=geolocation`, host `geo.floppydata.com:10080` (not `brd.superproxy.io`).
5. Check proxy through it: **US**.

**Now:** proxy **frozen** (do not swap host). Keep the residential pool from hitting zero. Dealer-signal `--write` **done**. Fly attaches sellers when GB remains. Do not create a second Facebook account unless this login is checkpointed — and never in parallel with Fly on this login.

**Do not**

- Use `Nick_GOLOGIN_API_TOKEN` (automation guest) against rami traffic again and expect it to work.
- `PATCH` `mode: gologin` / `geolocation` without `POST /users-proxies/mobile-proxy` — it cleared the profile once.
- Put Rami's token in git, chat logs, or `NEXT_STEPS.md`.

### What this is not

- Not a replacement scraper. Apify stays the ingest source.
- Not a Facebook crawl of search results. We only open URLs we already paid the vendor for.
- Not vendor escalation for gallery — **closed 2026-09-04**, they cannot provide multi pictures. Still worth asking about `extraListingData.seller` (`{}`). If they ever fill seller, keep this script but stop spending the account on new rows.
- Not a like/scroll “humanizer.”
- Not widening §71's 0.85 gate.
- Not blocking **ingest** on Orbita (Worker still upserts). Default Opportunities views **do** wait on seller URL.
- Not raising this one account past 40/day ~~was~~ the old lock. **This test is uncapped.** Scale after a ban is still more Facebook logins (§74 action 6).

### Exit criteria

- [x] Logged-in listing yields `/marketplace/profile/{id}` (2026-08-22, n=2; name after Seller-details click)
- [x] `blocked_sellers` accepts every Facebook metro; unique on `(source, seller_key)`
- [x] Re-scrape of an enriched + blocked URL logs `ingest.dealer_blocked` and skips MMR (unit test; Worker **live** `78f79974`)
- [x] Dry-run enrich queue (`npm run gologin:enrich -- --queue-only`, 2026-08-24; Needs action first)
- [x] Rami owner/admin API token in `.dev.vars` as `GOLOGIN_API_TOKEN` (2026-08-28). Residential was **2 GB**; **+10 GB 2026-09-02** (pool **12 GB**). Exhausting it 503s Cloud (`missing ws_url`).
- [x] US GoLogin residential attached to `fb_buyer_10_Marcus Vance_MA`; Check proxy green; `proxy.mode` not `none` (2026-08-28, `geo.floppydata.com`). **Freeze.**
- [x] Live Orbita dry-run (no `--write`) on a handful of current URLs — **5/5** seller URL+name, 2026-08-28, no checkpoint
- [x] `--write` identity on Needs action — **5/5** persisted 2026-08-28; private-party keys not in `blocked_sellers`
- [x] `--write` dealer dismiss so `blocked_sellers` > 0 — Orbita 2026-08-29 (4 flags); Cloud 2026-08-31 (Passat / Claudia Gonzalez profile URL)
- [x] **Sheet waits on seller URL (lock 2026-08-31, tightened same day):** Facebook with no `seller_url` stays off default Opportunities views **in code**. Known seller in `blocked_sellers` → ingest does not upsert; views hide the card. Worker still cannot open Facebook.
- [x] **Needs-action-only enrich queue** (2026-09-03): default `needs_action`. Fly redeployed.
- [x] **Needs action waits on seller URL + blocked check** — view filter live production `2b262630` (2026-09-03)
- [x] Host `--loop --cloud` on Fly (`tav-seller-enrich`, `fly.seller-enrich.toml`, machine `2870647c500408`, 2026-08-31). Worker is the wrong runtime. Do not also run the local daemon on the same profile. Trial 5-minute stop cleared after a card was added.
- [x] **48h soak closed 2026-09-07.** Account alive (no checkpoint). `seller_url` climbed on needs-action rows whenever proxy GB remained (~38% of new Facebook on Sep 3–5; **5,441** with URL, **5,506** after refill confirm). Always-on failed only when the proxy hit zero. Admin page + sort/filter **shipped**. Soak auto-block review **done 2026-09-07**.
- [x] **URL-only block list (2026-09-07):** no `name:` keys. Auto persist after 2+ live cars, raised to **3+** on 2026-10-30. Buyer flag may persist one URL. 3+ live cars on one profile = dealer. Worker `41c65562` + Fly redeployed. 106 name rows deleted.
- [x] Mirror on detail shows seller name/URL when enriched (UI 2026-09-02, commit `75d69f3`)
- [ ] **Create Facebook accounts via GoLogin** — not next. Soak did not checkpoint. Build signup only after this login is banned.

### Rollback

Stop the script (`SELLER_ENRICH_ENABLED` off). Enriched columns can stay. To undo scope: restore the Dallas CHECK only if we have to — prefer leaving all-metros in.

---

## 76 — Fail-open Facebook + Seller unchecked chip

**Opened:** 2026-09-17 · **Status:** [x] **live** Worker `0543ff2e` + web `80fff9f`. Sheet window **24h** (`ca0700d` / `b9cad046`); enrich stays **1h**.

**Why.** The 2026-08-31 lock (`isPendingFacebookSellerIdentity` → hide) made GoLogin the admission ticket for every Facebook card. When residential GB hits zero, Fly stops writing `seller_url`, and Needs action goes to **0** even though ingest is still creating leads. 2026-09-17: ~2 / 3,587 new Facebook rows in 24h had a seller URL.

**Product**

1. **Show** Facebook Opportunities rows that have no `seller_url`. Do not wait on Fly.
2. Chip **`Seller unchecked`** — same family as **First seen** / **Mileage unknown** (real pill, not a muted meta dot). Red / `error` tone. Facebook only. Drop the chip when a profile URL exists.
3. **Still hide** rows whose profile URL is in `blocked_sellers`. `flagged_leads` unchanged.
4. A display name without a URL is **not** a check. Chip stays.
5. When Fly later writes a URL: chip goes away; if that URL is blocked, the card drops (existing `isBlockedSellerOpportunity` / ingest `blocked_dealer`).
6. Kill these badges **forever** — do not render, do not ship them again:
   - `Estimated YMMS` (`estimateFlags.style` / last-resort)
   - `Estimated MMR` (`estimateFlags.mmr`)
   - `Possible duplicate` (`candidateListingCount > 1`)
7. **Keep** First seen, Mileage unknown, Near miss / Almost a deal, Price changed, Seen again, Mileage changed, No MMR, Scraper review. **Estimated miles** stays.
8. **Excellent-lead SMS sends** even without a seller URL — the card is on the sheet.

**Shipped + deployed (2026-09-17)**

- `isHiddenBlockedSellerOpportunity` no longer hides pending identity. Blocked URLs still hidden.
- `buildOpportunityBadges` adds **Seller unchecked**; dropped the three dead chips.
- Web `visibleOpportunityBadges` strips those three even if an older Worker still sends them.
- Excellent-lead SMS no longer waits on `seller_url`.

**This is not**

- Turning Fly off. Enrich still attaches URLs when GB remains; that is still how we drop known dealers after the fact.
- Creating more Facebook accounts (§74 action 6).
- Admitting on `name:` keys.
- Rolling back URL-only persist.

### Exit criteria

- [x] Facebook with no `seller_url` appears on Needs action / default views (code)
- [x] Those rows show **Seller unchecked**; rows with a URL do not (code)
- [x] Blocked URLs still hidden (code)
- [x] Estimated YMMS / Estimated MMR / Possible duplicate never appear on list or detail (code)
- [x] Worker + web deployed — Worker `0543ff2e` + web `80fff9f` 2026-09-17. Secrets not touched.

---

## 75 — Supabase RLS

**Opened:** 2026-09-08 · **Status:** [x] **live** migration `0075` 2026-09-21 · Git `6f37651` pushed · **Priority:** High

`tav` is an exposed Data API schema. Migration 0002 had granted `SELECT` on every table to `anon`/`authenticated`. RLS was off, so the publishable key could read listings, users, valuations, MaxBuy.

**Shipped (no FORCE, no anon policies)**

- RLS enabled on all **54** ordinary `tav` tables. `FORCE ROW LEVEL SECURITY` stays off so service role still bypasses.
- `REVOKE SELECT` (and other DML) on all tables/views/MVs from `anon` and `authenticated`.
- `REVOKE EXECUTE` on all `tav` functions from `PUBLIC` / `anon` / `authenticated`; `GRANT EXECUTE` kept for `service_role`.
- Default privileges no longer re-grant table SELECT to Data API roles, or function EXECUTE to PUBLIC.

**Verified 2026-09-21:** `service_role` reads `normalized_listings` (207,280 rows), `opportunity_workflow`, `v_source_health`, `listings_for_seller_urls`. `anon` `SELECT` on `normalized_listings` → permission denied. `authenticated` on `users` → denied. `anon` `purge_expired_activity()` → denied. 0 RLS policies. 0 tables FORCE.

**Do not**

- Put the service role key in the browser, AppSheet, or Vercel `NEXT_PUBLIC_*`.
- Flip `FORCE ROW LEVEL SECURITY` on Worker-facing tables without a staging soak.
- Add `USING (true)` policies for `anon`.
- Treat “the dashboard exists” as “client-side Supabase is fine.” The browser still goes through `/api/app/*`.

---

## 77 — Queue list speed

**Opened:** 2026-09-17 · **Status:** [x] live · **Priority:** High

Refresh on Opportunities showed a blank table for ~10s. In-session Home ↔ Opportunities was already fixed (§58). A reload kills the React Query cache; the remaining cost is Worker SQL.

**Cause.** Tab badges and “new today” each called `GET /app/opportunities` with `limit=1` or `limit=100`. Pagination is applied **after** hydrating up to 1,500 listings + MaxBuy, so six of those calls stacked the same slow assembler. Default page size is 500.

**In repo (2026-09-17)**

1. `GET /app/opportunities/counts` — one pass, all view totals + `new_today` (America/Chicago). Home + queue tabs use this. No MaxBuy, no list rows.
2. List still assembles identity/valuation/workflow for view matching, then **filters/sorts**, then hydrates MaxBuy **only for the page slice**. Queue listing select drops `images`/`description`.

**Deployed** 2026-09-17 Worker `2aef5476` + web `b037386`. Secrets not touched.

**Not this item:** persist last rows in `sessionStorage` (refresh paint). Do that after this ships if the remaining wait is still too long.

---

## 78 — Ingest Cox identity write-back

**Opened:** 2026-09-17 · **Status:** [x] **live** Worker `6aeff6a4` 2026-09-21 · **Priority:** High

Buyer opened a 2022 Mercedes-Benz GLC 300 SUV. Ingest already had MMR **$34,900** and MaxBuy **$33,179**. Refresh valuation then showed MMR not available and killed the saved MaxBuy card.

**Cause.** Ingest priced Cox `GLC` + `4D SEDAN AMG GLC 43 4MATIC` (first catalog style) and left the listing as parsed `glc 300` / trim empty. Detail fills Series from `lookup_trim` when listing trim is empty, so Refresh sent Cox `glc 300` + AMG 43 — a pair that is not in the catalog. Live MMR failed; MaxBuy never ran.

The buyer should not pick Y/M/M/S again. Ingest already did the lookup.

**Live Worker `6aeff6a4` (2026-09-21)**

1. Catalog matcher: leftover model numbers (`300`) and `Sport Utility` → `SUV`. Do not fall back to `styles[0]` when that style lacks the leftover tokens. GLC 300 Sport Utility → `GLC` + a **GLC 300 SUV** style, not AMG 43.
2. After a successful YMM MMR hit (including cox-no-data and rate-limit retries), write Cox `lookup_make` / `lookup_model` / `lookup_trim` onto `normalized_listings.make/model/trim`. Refresh then uses the same identity ingest priced.

Secrets not touched. Rows already in the queue keep the old identity until ingest runs them again. Git includes these files (catch-up 2026-09-21) so HEAD matches Worker `6aeff6a4`.

Files: `src/valuation/selectCatalogStyle.ts`, `resolveCatalogStyleFromEvidence.ts`, `resolveListingToCatalog.ts`, `matchListingToCoxCatalog.ts`, `catalogStyleTokens.ts`, `src/ingest/applyCoxIdentityFromMmr.ts`, `runIngestItemLoop.ts`, `coxNoDataRetryPass.ts`, `mmrRateLimitRetryPass.ts`, `src/persistence/normalizedListings.ts`.

---

## 69 — Dealer seller blacklist (pre-ingest)

**Status:** [~] **URL keys only**. Ingest + default views hide blocked URLs. **§76:** empty-seller Facebook is shown with Seller unchecked. **§81:** a numeric `details.seller.id` is stored as `seller_url`. A dealership name or dealer seller type drops the car. A name or `pfbid` is not a block key. Phone, link, and copied-description keys are **§80**.

When a buyer dismisses with reason `dealer` **and** a Facebook profile URL exists, that URL is added to `blocked_sellers`. Auto-blocks need the URL **and** 3+ live cars (2026-10-30). Name-only keys are not written or matched. Ingest skips matching URLs before LLM and MMR.

**The seller slot is often hollow on the Apify payload** (`extraListingData.seller` `{}`). Detailed Fetch *is* enabled — we get `description`, `condition`, `location`, `creation_time` from the same object. Escalate alongside the §73 gallery finding. §71 still filters first-time dealer *listings* without a seller key. **§74** fills `seller_url` so this table can match. **Buyer 2026-08-31:** matching is not enough if the card already showed — block before Opportunities.

Two landmines from v1 — **fixed and live** `78f79974` (2026-08-24):

1. ~~Dallas-only CHECK~~ — unique is now `(source, seller_key)`; scope is Facebook, any metro (`0072`).
2. ~~Payload-only lookup~~ — if the Apify seller is empty, ingest loads stored `seller_url` / `seller_name` by listing URL before `isBlockedSeller`. Upsert still `COALESCE`s so an empty payload cannot wipe an enriched value.

---

## 68 — Ingest throughput + fast validation playbook

**Status:** [x] stuck `running` closed 2026-09-22 (88 rows, Worker `8f682640`). Playbook below stays the validation rule.

**Rule:** validate changes in **hours** — single Apify run + `source_runs` row + queue spot-check — not 1–3 day soaks.

### Scope (corrected 2026-08-13)

| Resource | Value |
|----------|-------|
| Task | `texas-nick-task` (`ZQEsd3nHcLAs5kLwL`), actor `raidr-api/custom-vehicle-scraper` |
| Locations | Dallas, Houston, San Antonio, Austin, El Paso, Lubbock, Amarillo, Midland, Corpus Christi |
| Plus | A second task covers Oklahoma City, Tulsa, Ardmore, Ponca City |
| Config | radius 100mi, maxResults 100/location, minYear 2010, price $3,500–250,000, maxMileage 175,000, `fetchDetailedItems: true`, `fetchListingMedia: true` |
| Exclude keywords | Dealer, Buy Here, Finance, Stock#, Salvage title, Rebuilt Title, …, **`2008`, `2009`, `2010`** |
| Adapter | `src/sources/facebook.ts` |
| Webhook | production `/apify-webhook`; chunked when batch > 7 |

The `2008`/`2009`/`2010` exclusions are why pre-2011 volume collapsed and the new year floor rarely fires.

### Playbook — after each deploy, within 1–2 hours

| Check | Where | Bar |
|-------|-------|-----|
| Run completed | `tav.source_runs` latest `run_id` | `status=completed`, not stuck `running` |
| Process rate | `processed / item_count` | ≥ 90% on a 20-item sample |
| Truncation | `error_message` | No `batch_truncated`, skips ≤ 2 |
| MMR funnel | `valuation_snapshots` | Hit % not regressed vs prior 24h |
| Token signal | `llm_ymms.anthropic_cache_usage` | No spike in uncached tokens |

**Always clock-match cohorts.** Hit rate swings ~15 points by time of day — an earlier "75.3%" reading was a time-of-day artifact. Never compare a short window to a 24h average.

### Open ops

- [x] Stuck `running` `source_runs` — cleared 2026-09-22 (**88** → `completed`, `stale_running_closed`). **Live** Worker `8f682640`. `upsertSourceRun` closes a `running` row older than 30m instead of reprocessing it. Daily cron `close_stale_source_runs` is the backstop. Worker can still die mid-chunk before `completeSourceRunSafe`; the close stops the retry from reopening that row.
- [x] **§75 Supabase RLS** — migration `0075` 2026-09-21. Git `6f37651` pushed. RLS on, no FORCE, anon SELECT/EXECUTE revoked.
- [x] **§77 Queue list speed** — cheap counts + page-only MaxBuy hydrate. **Deployed** Worker `2aef5476` + web `b037386` 2026-09-17. Secrets not touched.
- [x] **§78 Ingest Cox identity** — matcher + listing write-back. **Live** Worker `6aeff6a4` 2026-09-21. Git catch-up **done**. Existing queue rows stay wrong until re-ingest.
- [x] **Disk leak + prune (2026-09-21)** — `schema_drift_events` truncated (3.1M expected FB flags); `raw_listings` kept last 14d (~281k). Migration `0074` + daily `prune_ingest_payloads`. Worker `6aeff6a4`.
- [x] **VACUUM FULL** — `tav.raw_listings` 2034 MB → 752 MB; `schema_drift_events` 264 kB → 96 kB. DB 4962 MB → 3681 MB (2026-09-21).
- [ ] List/detail flag UI cache lag (~60s)
- [x] **Home ↔ Opportunities ~10s** (buyer 2026-08-31) — thin RSC + client cache; see §58

---

## 59 — Max buy / Y/M/M/S linkage at ingest

**Status:** [~] shipped `c49c49f`, production `c244a655`; soak ongoing. **§78 identity write-back is live** Worker `6aeff6a4` 2026-09-21 (listing make/model/trim used to stay parsed while Cox tokens lived only on `valuation_snapshots.lookup_*`). Existing queue rows stay wrong until re-ingest.

**Was:** Y/M/M/S → MMR worked (~68% hit, Cox `lookup_trim` stored on every hit) but was **not linked to Max buy**. Ingest never called Max buy; detail auto-run required `opportunity.style` from `listing.trim` (null on 66% of MMR hits) even though `valuation_snapshots.lookup_trim` had the Cox style; Max buy re-ran MMR with parsed fields or `"base"` instead of the resolved tokens. **0 of 3,537** new listings got a `maxbuy_recommendations` row.

**Now:** ingest-time Max buy evaluation plus an identity bridge from the Cox tokens. `buildIngestMaxbuyEvaluateBody` / `scheduleIngestMaxbuyEvaluate` run on every hit, including retry-recovered listings. **§78** also writes those Cox tokens onto the listing row so Refresh does not rebuild a fake YMM from parsed model + ingest trim.

---

## 62 — Listing mirror on opportunity detail

**Status:** [~] v1 shipped. **2026-09-02:** detail mirror shows the **1536px** photo (strips `&ctp=s261x260` even on old stored URLs) and links **seller name → `seller_url`** when Fly/enrich attached a profile. Multi-photo stays vendor-blocked (`extraListingMedia` null).

Closers can read seller identity without opening Facebook. Production Worker already returns `listingImages` / `listingSellerUrl`; the UI was not using the URL or upgrading the crop. Worker `mapToOpportunityDetail` also upgrades images on read (rides the next `wrangler deploy` — do **not** deploy that just for this, it would ship the view filter).

---

## 51 — Expand workflow statuses

**Status:** [~] minimum shipped (`bad_lead`, `purchased`); fuller enum blocked on the buyer checklist.

Buyer's off-the-cuff pipeline: `Found → Working → Bad Lead → Contacted → Appraised → Not Negotiable/Overpriced → Purchased → In Scheduling → Delivered → At Auction → Sold`.

**Do not invent statuses beyond the minimum.** For each proposed status the buyer must confirm: keep? · exact label · active in queue vs drops out · reason required? Also confirm whether to rename UI **Bought → Purchased** everywhere.

Design direction: happy-path stepper for the linear flow plus a status dropdown for branches and terminals — a linear stepper cannot represent Bad Lead / Overpriced. Single status registry (Worker enum + Zod + labels + terminal/suppressed sets) in `src/persistence/opportunityWorkflow.ts`.

---

## 58 — UI/UX polish

**Status:** [x] **done 2026-08-31.** Home ↔ Opportunities nav shipped. Leftover polish (badges/KPI cards, detail two-column, claim banner/stepper, MMR Lab skeleton) is in Deferred.

**Home ↔ Opportunities was ~10 seconds.** Recorded 2026-08-31. Switching between those two app surfaces was unusably slow. Item 43 (`e55015b`) already did optimistic tab state, 60s `staleTime`, `placeholderData`, hover prefetch, and stopped unmounting the opportunities client when `query.data` went undefined. That did **not** make this switch fast — it only helped tabs *inside* Opportunities.

**Cause:** both `/dashboard` and `/opportunities` awaited Worker SQL in the RSC (`listOpportunitiesPage`, 500-row default page size on Opportunities). Next.js holds the previous page until that RSC finishes, so React Query cache on the client never got a chance to paint.

**Fix (2026-08-31):** pages are thin shells. Queue + Home counts load on the client from the shared QueryClient. Sidebar / Home-tile hover prefetches the destination query. Visiting Home idle-prefetches the default queue; visiting Opportunities idle-prefetches Home counts. First visit can still wait on SQL *after* paint (skeleton); a return trip should be a cache hit. `web/lib/opportunities/queue-prefetch.ts`. E2e: `web/e2e/nav-switch.spec.ts`.

---

## 67 — Craigslist scheduled ingest

**Status:** [~] deprioritized. Adapter (`parseCraigslistItem`, `bc09841`) and chunked ingest (production `467021c6`) both shipped; verification run `FuPxo5UyEbqDA6jtt` processed 19/20 (was 7/20). Schedule `HIb0Pg9Gg3Pn7RNfD` remains **disabled**. Resume only after the Facebook hit rate is where it needs to be.

---

## The LLM identity stack (items 57, 60, 61, 64, 65, 66, 70)

All shipped. Recorded here as constraints on future work rather than open tasks.

### Ladder as built

```
alias fast-path → offline confident gate → pruned catalog (Ford/Chevy) →
single Claude call → deterministic exact-match gate → fallback
```

`src/valuation/resolveListingWithLLM.ts`. **~81% of listings skip Claude** via `alias_hit` or `offline_hit`. Over 24h: 9,464 `alias_hit`, 1,576 `llm_hit`, 1,787 `llm_needs_review`, 62 `llm_invalid_pick`, 19 `offline_hit`.

**This is the tension §72 exists to resolve** — §70 optimised for token cost and skip rate, not pick accuracy. Accuracy wins.

| Item | What shipped | Constraint it imposes |
|------|--------------|----------------------|
| **57** | Claude Y/M/M/S normalization, `LLM_YMMS_ENABLED=true` both envs since 2026-07-22 | Full design in [`LLM-YMMS-Normalization.md`](LLM-YMMS-Normalization.md) — read before changing the prompt |
| **60** | Description / condition / miles / location reach Claude on every ingest path | Evidence is capped at 1,000 chars; location dropped from the prompt |
| **61** | Auto-accept above 0.50 confidence, ignoring `needsReview` | ~50% of Claude calls become `llm_hit` |
| **64** | Catalog floor to 2013 (44,675 rows), description into the offline matcher | Modest pre-2016 lift (54% → 58%); overall flat |
| **65** | Alias learning from `llm_hit` / `offline_hit` + MMR hit | **Never learn from** `llm_invalid_pick`, sub-0.5 confidence, MMR misses, empty-trim keys, or retry-recovered picks. Migration `0070` purged 865 → 324 rows after bad aliases caused `cox_no_data` |
| **66** | Anthropic prompt caching on system + tool + `(year, make)` catalog prefix | **Per-listing evidence must stay the uncached tail** — anything listing-specific in the prefix destroys the cache |
| **70** | Offline-first gate, Ford/Chevy subtree pruning, prefetch sorted by `(year, make)`, evidence trim, token columns (migration `0069`) | Rejected: `max_tokens` 1024→256, and "fix `needs_review` waste" |

**Cost context:** ~$200 Anthropic spend over ~4 days at ingest volume before caching. Research in [`LLM-Token-Efficiency.md`](LLM-Token-Efficiency.md).

### Scraper review mode

`SCRAPER_REVIEW_MODE = "true"` is a **permanent product decision** (2026-07-16), not a soak flag. The Unprocessed Leads tab is a permanent queue surface. Window `SCRAPER_REVIEW_WINDOW_HOURS`; `SCRAPER_REVIEW_MIN_YEAR = 2011` hides 2010 and older.

Suggestions on detail (`catalog_match_suggestions` + Apply button) already exist from item 55 Phase C-b — reuse them for §72 action 9 rather than building new UI.

---

## Archive — shipped

| # | Item | Commit(s) |
|---|------|-----------|
| **40–41** | Queue tab count/list parity (Needs action / Mine) | `6486776` |
| **42** | **Received** timestamp column + `received_desc` sort | `6486776` |
| **43 + 52** | Tab latency + double-click — optimistic tab state, 60s `staleTime`, `placeholderData`, hover prefetch. Root cause: unmounting the whole client when `query.data` went undefined | `e55015b` |
| **58** | Home ↔ Opportunities ~10s — thin RSC pages, client React Query, hover/idle prefetch | — |
| **44** | **Listed** date from seller post time (`listing_date_ms` → `posted_at`); relative + tooltip; does not need `fetchDetailedItems` | `65d3b93` |
| **45 + 47** | Dismiss / flag bad lead with required reason; excluded from default views for everyone; audited in `opportunity_actions` | `3ed1c8f`, migration `0062` |
| **46** | Cox Y/M/M autofill — `resolveListingToCatalog`, **Use listing identity**, MMR Lab prefill | — |
| **48** | VIN → Y/M/M/S + fresh MMR / Max buy on blur/save | `3dfd38a` |
| **49** | VIN cleared on save — detail client keeps local state from PATCH, not stale SSR props | `fe50370` |
| **50** | Refresh valuation wipe — keep prior cards, restore on failure | `fe50370` |
| **53** | Salesperson / Appraiser directory + admin CRUD (`tav.staff_directory`, `role = both`) | `24db7a7`, `d557463` |
| **54** | No guessed miles; persist YMM; miles optional for MMR + Max buy. Historical invented-miles snapshots left as-is | `af362d7`, `9bc8bd3`, `43e921b` |
| **55** | Scraper review mode + ingest Y/M/M/S; Phases A–E incl. offline matcher, catalog tree, suggestions UI, alias quality | `f2328da`, `b2064dd`, `569b4885`, `c9e40f47`, `414ce2f` |
| **56** | Apify `unmapped_task` outage backfill (~5k listings, original Received times). Root cause: production `APIFY_TASK_REGION_MAP` lacked the custom task IDs | `347ca3c` |
| **63** | Craigslist source adapter | `bc09841` |
| **15–35** | MMR Lab polish + opportunity detail redesign (grade conversion, exact Cox deltas, blur-save, compact valuation cards, state dropdowns, stepper rename) | — |

**Buyer email 2026-07-09 → item map:** #1→47 (+45) · #2→48 (+46) · #3→49 · #4→50 · #5→51 · #6→52 (+43) · #7→53

---

## Deferred

- UX backlog §4–7 (role nav, shell polish)
- Item 58 leftover polish: queue badges/KPI cards; detail two-column layout, claim banner and stepper; MMR Lab skeleton
- Item 52: global pending style on async buttons
- `handoff.md` production deploy dates are stale
