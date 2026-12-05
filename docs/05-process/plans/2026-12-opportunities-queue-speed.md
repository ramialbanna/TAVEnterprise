# Plan — Opportunities queue speed (step 2)

**Date:** 2026-12-03
**Status:** Proposed. Needs approval before any code (touches `src/persistence/` and `supabase/migrations/`).
**Follows:** PR #78 (step 1, web only: Listed sort, live refresh cues, 100 rows per page).

## In one paragraph

Every time the Opportunities page refreshes (every 15 seconds per open tab), the Worker
rebuilds the whole queue from scratch: about 60 small database calls in four rounds,
including every past valuation for ~1,500 cars (~10,500 rows) when only the latest one is
used. Then it throws most of it away. The tab counts do the same work a second time. That
is why each call takes about 4 seconds. The fix is to fetch the queue in **one database
query that only returns what the page uses**, reuse it for the counts, and cache it for a
few seconds so many buyers share one build. Measured on production: the core query runs
in **~150 ms** for a full 7-day window. The 4-second call should drop to well under a
second.

## What we measured (2026-12-03, production)

| Thing | Value |
|---|---|
| `GET /app/opportunities` (list) | 4–7 s, 684 KB before #78, 164 KB after |
| `GET /app/opportunities/counts` | ~3.6 s |
| Calls per open tab | list + counts every 15 s (60 s when hidden) |
| Valuation rows read per call | ~10,500 (≈7 per car; only the newest is used) |
| Blocked-seller keys read per call | 5,262 |
| Active leads, last 7 days | 1,853 (~400/day) |
| Hydrate cap `MAX_HYDRATE` | 1,500 cars → oldest active lead in the queue is from **2026-11-28** |
| Prototype single query (7-day leads + claims + manual + 500 recent, latest valuation via index) | **~150 ms**, 2,350 rows |
| Same query plus latest Max buy per car | ~1.9 s (Max buy index has no `created_at`; 644k rows) |

### A correctness bug the caps cause

`Needs action` only looks back 24 h, so it is fine. But **Worth a look** is meant to cover
7 days and **All** has no time limit, and both only see leads back to Nov 28 because of the
1,500-car cap. As lead volume grows (24 new regions on Nov 30) that window keeps shrinking,
and nothing tells the buyer. Counts for those tabs are wrong for the same reason.

## Where the time goes today

`listOpportunities` / `listOpportunityCounts` → `loadAssembledQueue`
([src/persistence/opportunities.ts](../../../src/persistence/opportunities.ts)):

1. Round 1 (parallel): 500 recent listings (47 columns), 2,000 lead ids, 2,000 manual ids,
   workflow ids for Mine, all 5,262 blocked-seller keys.
2. Round 2: listings not in round 1, in chunks of 120 ids (~9 calls).
3. Round 3: `valuation_snapshots` (all history) and `leads` for 1,500 cars (~26 calls).
4. Round 4: manual submissions + workflow (+ a `users` lookup each) (~26 calls).
5. Map rows in TypeScript, filter by view, sort, slice the page, then fetch Max buy for the page.

Counts repeat rounds 1–4. Nothing is shared between the two endpoints, between users, or
between polls.

## Proposed design

Keep **all business rules in TypeScript** (near-miss ladder, badges, view matchers, claim
logic, blocked sellers). They are unit-tested and the web tier mirrors some of them. Only
change **how the rows are fetched**. A full SQL port of the view rules would duplicate that
logic in two languages and drift.

### 2a. One query for the candidate rows (biggest win)

New Postgres function `tav.opportunity_queue_rows(p_lead_days int, p_recent_limit int)`,
`SECURITY INVOKER`, `EXECUTE` granted to `service_role` only (tav schema stays locked down
per 0075). It returns one row per car with exactly the columns the queue maps today:

- **Which cars** (same identity rules as `mergeQueueListingIds`, but time-based, not capped):
  - leads created in the last `p_lead_days` (default 7) whose status is not suppressed;
  - every `opportunity_workflow` row with an assignee or an unexpired claim (Mine,
    claim-expiring Needs action);
  - manual submissions in the last 30 days;
  - the `p_recent_limit` (default 500) most recently seen listings (near miss / scraper review).
- **Joined data:** listing (`QUEUE_LISTING_COLUMNS`), the **latest** valuation only
  (`LATERAL … ORDER BY fetched_at DESC LIMIT 1` on `vs_normalized_listing_fetched_at_idx`),
  the lead, the workflow row, the latest manual submission, and assignee / claimer /
  evaluator / submitter display names from `users`.

The Worker calls it once via `db.rpc(...)`, then runs the existing `assembleRows` →
`applyViewFilter` → sort → paginate. The mapping functions take the same inputs, so
`mapToOpportunityRow` and the view matchers do not change.

`flagged_leads` keeps its own small path (296 bad leads today): a second call to the same
function with a `p_flagged_only` switch, so it never competes with active leads for room.

Effect: ~60 calls → 1, ~10,500 valuation rows → ~2,350, and the 1,500-car cap goes away,
which fixes Worth a look and All.

### 2b. Max buy only for the page, with the right index

Keep `attachMaxbuySummaries` on the 100 page rows (not the whole queue), and add
`CREATE INDEX CONCURRENTLY … ON tav.maxbuy_recommendations (normalized_listing_id, created_at DESC)`
so "latest per car" is one index probe instead of a sort over every row for that car.

### 2c. Share one build between list, counts and users

- Cache the assembled rows (pre-view-filter) for **10 s** using the Workers Cache API, keyed by
  `scraperReviewMode`. Viewer-specific work (Mine, claim flags) runs after the cache, so one
  build serves every buyer in that data center. The cache holds no secrets.
- List and counts read the same cached build, so a page refresh costs one build, not two.
- Claim / assign / dismiss / status / notes endpoints purge the cache key, so a buyer's own
  action shows on the next poll, not 10 s later.
- Cache the blocked-seller key set in isolate memory for 60 s (it changes rarely; flagging a
  seller already purges via the dismiss path).

### 2d. Smaller payload

Drop contact, title and lien columns from the **list** response. They are detail-page-only
and are read again by `GET /app/opportunities/:id`. The web schema already treats them as
optional. Confirm with a grep of the table components before removing.

## Rollout

0. **Prerequisite (done 2026-12-03, PR #75 merged): get production's code into `main`.** The live Worker runs the 24-region
   change from an uncommitted local tree (migration `0084_all_fb_scraper_regions` applied
   2026-11-30). Open PR #75 carries the same code but as migration `0085` with
   `NOT VALID` constraints. Deploying anything from `main` today would **drop those 24
   regions and /ingest would reject ~⅓ of leads again.** Reconcile and merge #75 first
   (keep the applied migration as the source of truth), then build step 2 on top.
1. Migration `0086_opportunity_queue_rows.sql`: the function and the Max buy index.
   Read-only function; no data changes. Apply through the Supabase SQL editor (as with
   0084) or `apply_migration`, whichever the user prefers.
2. Worker change behind a query switch: `GET /app/opportunities?engine=sql` (and counts).
   Default stays the old path.
3. **Shadow check in production:** a script calls both engines for every view and compares
   ids, order and counts. Differences expected only where the old cap hid rows (older than
   Nov 28 in Worth a look / All). Every other difference is a bug.
4. Flip the default to `sql`; keep the old path one release for rollback.
5. Remove the old path, chunked fetchers and caps.

Deploy: `npx wrangler deploy --env production --keep-vars`, dry run first, record the
current version, check `/health` after. No secret is read, listed or changed. Rollback:
`npx wrangler rollback --env production <prior version>`.

## Tests

- Unit: RPC row → `ListingRow` / valuation / lead / workflow adapters; existing
  `opportunities` tests run unchanged against adapted rows.
- Unit: cache key, purge on each mutation route, viewer filters applied after cache.
- Integration (`npm run test:int`, required since `src/persistence/` and migrations change):
  the function returns the latest valuation per car, honors suppressed statuses and the
  7-day window, and includes claimed rows older than the window.
- Shadow comparison (rollout step 3) as the acceptance gate.

## Success criteria

- List and counts p95 under **800 ms** at the Worker (from 4–7 s / 3.6 s).
- Worth a look and All include every active lead from the last 7 days; tab counts match
  the rows shown.
- Database reads per poll drop by >90% (one function call vs ~60 requests).
- No change to which rows Needs action / Mine / Flagged show today (shadow diff empty for those).

## Out of scope / later

- Moving view rules into SQL or a maintained queue table. Worth it at 100+ concurrent
  buyers. Revisit if 2c's cache hit rate is low.
- Push updates (Supabase Realtime) instead of polling. Polling a sub-second endpoint every
  15 s is fine for now.
- Pruning `maxbuy_recommendations` (644k rows, 735 MB) and `raw_listings` (12 GB).

## Decisions

1. **All tab:** buyers don't use it, so no extra work goes into it. It shows whatever the
   7-day candidate query returns. The priority is **Needs action** (last 24 h, unchanged)
   and Mine. (Decided 2026-12-03.)
2. **PR #75 first:** done. Reconciled and merged 2026-12-03 (`ef8994a`); `main` now matches
   the production Worker's region code.
3. **Migration route:** still open. Supabase SQL editor (you run it) or the MCP
   `apply_migration` (I run it)?
