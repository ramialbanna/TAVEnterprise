# Plan — Ingest MMR uses the matching trim

**Date:** 2026-12-04
**Status:** Approved 2026-12-04 with option B. Implemented in `fix/ingest-mmr-trim-match`.
**Follows:** PR #80 (deal page sends listing mileage on its first MMR lookup).

## In one paragraph

When we look up MMR by year/make/model/trim, Cox often returns several similar trims in
`items[]`. Example: "4D HATCHBACK SPORT" returns both *Sport Touring* and *Sport*. The
intelligence worker always uses the **first** item, so a 2021 Civic **Sport** was valued
as a **Sport Touring**: $24,300 instead of $18,250 at 32,110 mi. That made it a lead
("Lead · Fair") even though it is listed about $5,000 over its real MMR. The deal page
already picks the item whose trim matches, which is why the two pages disagreed. Fix:
the intelligence worker picks the item whose trim **exactly** matches the trim we asked
for, for fresh lookups and for cached ones. Nothing else in the pipeline changes.

## What we measured (production)

| Thing | Value |
|---|---|
| Live YMM lookups, last 24 h | 6,091 (plus 35,391 cache hits) |
| Live lookups where Cox returned more than one trim | 1,133 |
| … where the first item was the exact trim | 679 |
| … where the exact trim was in the list but **not first** (wrong value used) | **454 (7.5% of all live YMM lookups)** |
| … where no item matched exactly | **0** |
| Wrong-trim values that were too high / too low | 321 / 113 |
| Median / mean error | $2,275 / $5,700 |
| Off by $2,000 or more | 245 |
| Leads created in the last 7 days | 2,194 |
| … valued with the wrong trim (via `mmr_cache` payloads) | **~322 (15%)** |

Values that are too high create leads that are not deals. Values that are too low hide
real deals. Leads skew towards the wrong-trim error (15% vs 7.5%) because an overvalued
MMR is what turns a listing into a lead.

## Root cause

- Production ingest uses `MANHEIM_LOOKUP_MODE = "worker"`. The main Worker asks
  `tav-intelligence-worker`, which calls Cox and returns an envelope with `mmr_value`
  and the raw `mmr_payload`.
- `workers/tav-intelligence-worker/src/clients/manheimHttp.ts` sets `mmr_value` with
  `extractMmrAdjustedValue(payload)` → `selectMmrPayloadItem` in
  [src/valuation/manheimPayloadItem.ts](../../../src/valuation/manheimPayloadItem.ts).
  That function picks the item flagged `bestMatch: true`, else `items[0]`. Only VIN
  lookups carry `bestMatch`, so YMM lookups always get `items[0]`.
- The main Worker stores `mmr_value` in `valuation_snapshots`, and reads retail/clean/rough
  from the same payload (`extractManheimDistribution`), also from `items[0]`.
- The web deal page (`POST /app/mmr/ymm`) re-selects from the payload with
  `selectMmrPayloadItemByStyle`, which matches the trim. That is the only path that is
  right today.
- The cache key already includes the trim (`ymm:{year}:{make}:{model}:{trim}:{miles}`),
  and the cache keeps the full payload. So the right item is available for cached
  entries too.

## Fix

### 1. One pure helper (shared, `src/valuation/manheimPayloadItem.ts`)

`preferExactTrimItem(payload, trim): payload`

- If `items[]` has more than one entry and exactly one item's `description.trim` equals
  the requested trim (case-insensitive, whitespace collapsed), return a copy of the
  payload with that item moved to index 0. The other items stay, in their original order.
  Add a root marker `tav_item_selection: { by: "exact_trim", requested_trim, original_index }`
  for audit.
- Otherwise return the payload unchanged (same object). That covers no `items[]`, a single
  item, the first item already exact, or no exact match. Today's behaviour stays the
  fallback.
- **Exact match only.** We do not reuse the fuzzy scoring in
  `selectMmrPayloadItemByStyle`. Production never had a multi-trim response without an
  exact match, and fuzzy matching would change values in cases we have not measured.

Moving the item to index 0 (rather than adding a trim argument everywhere) means every
downstream parser keeps working unchanged, in both workers and the web:
`extractMmrAdjustedValue`, `extractManheimDistribution`, the adjustment breakdown,
build options and vehicle identity.

### 2. Apply it in the intelligence worker, YMM lookups only

- **Fresh lookups:** in `services/mmrLookup.ts`, apply it to the Cox result before
  the envelope is cached or logged, so `mmr_value`, the `mmr_cache` row (clean/rough/sample
  count) and the `mmr_queries` log all come from the right item.
- **Cache hits:** in `services/mmrLookup.ts`, every path that returns a cached envelope
  (initial read, lock recheck, after-wait read) passes it through
  `normalizeYmmEnvelope(envelope, trim)`. That helper applies the reorder and recomputes
  `mmr_value` when the payload changed. Old cache entries (24 h TTL) then give the right
  value from the moment of deploy, with **no cache flush and no extra Cox calls** (35k cache
  hits/day would otherwise turn into live calls, and Cox is already rate-limiting).
- VIN lookups are untouched. They already use Cox's `bestMatch`.

### What does not change

- Main Worker code and the ingest pipeline (it reads `mmr_value` and the payload it is
  given).
- Web code. The deal page still re-selects by style and lands on the same item.
- Lead scoring rules, thresholds, the database schema and migrations.
- Cache keys and TTLs.

## Existing leads

Valuations already stored keep the wrong value. Each car is sent once by the TAV scraper,
so most of the ~322 affected leads would **not** be re-valued on their own. Two options:

- **A. Leave them.** They age out of Needs action within 24 h and out of the queue's
  7-day window within a week.
- **B. One-off correction (recommended).** A script reads the stored `mmr_cache` payload
  for each lead from the last 7 days with a YMM valuation. No Cox calls. It applies the
  same helper and writes a new `valuation_snapshots` row with the corrected value (old
  rows are kept, append-only). It reports how many leads would no longer qualify. We
  decide what to do about those after seeing the numbers (do not flag or delete in the
  first pass).

## Rollout

1. Code + tests (below), PR, CI green, reviewer no BLOCKERS, merge.
2. `deploy-staging.yml` deploys the staging intelligence worker on merge. Smoke on staging:
   a YMM lookup for `2021 / HONDA / CIVIC / 4D HATCHBACK SPORT`, 32,110 mi returns
   ~$18,250, not $24,300.
3. Production intelligence worker only:
   `npx wrangler deploy --config workers/tav-intelligence-worker/wrangler.toml --env production --keep-vars`.
   Dry run first, record the current version, check health after. No secret is read,
   listed or changed. Rollback: `npx wrangler rollback` with the recorded version. The
   main Worker `tav-aip-production` is **not** redeployed (no change in it).
4. Verify in production:
   - The same Civic lookup returns ~$18,250 (fresh and cached).
   - New `mmr_queries` rows from after the deploy: the count of "exact trim in list but
     `mmr_value` ≠ exact item's value" is **0**.
   - The day's lead count drops roughly in line with the overvalued share. Watch it for
     24 h; a drop is expected, not a bug.
5. If option B is approved: run the correction script in dry-run mode, share the report,
   then write.

## Tests

- `src/valuation/manheimPayloadItem` unit tests:
  - exact match not first → moved to 0, marker set, others kept in order;
  - first already exact → same object;
  - no match → same object;
  - single item / no `items` → same object;
  - case and whitespace differences still match;
  - two items with the same trim → unchanged (ambiguous, keep today's behaviour).
- `manheimHttp.test.ts`: a YMM response with Sport Touring first and Sport second, asked
  for "4D HATCHBACK SPORT", gives `mmr_value` 24,300 → 18,250 (fixture from the real
  payload above).
- `mmrLookup.test.ts`: a cache hit holding an old wrong-first payload returns the
  corrected `mmr_value`; VIN cache hits unchanged.
- Existing suites unchanged. §5 verification loop: lint, typecheck, `npm test`,
  `npm run test:int` (valuation code is touched).

## Out of scope / later

- VIN lookups (they use `bestMatch` already).
- The legacy direct client `src/valuation/mmr.ts` (deprecated, not used in production).
- Fuzzy trim matching when no exact match exists (never seen in production; revisit if the
  post-deploy check shows it).
- Deciding what to do with leads that stop qualifying after option B.

## Decisions

1. **Existing leads:** B (decided 2026-12-04). One-off correction from cached payloads,
   dry-run report first, then write.
2. **Where it is applied:** in `services/mmrLookup.ts` (`preferRequestedTrim`) for both the
   fresh result and every cache-hit path, instead of inside `manheimHttp.ts`. One place
   covers both, and the `mmr_queries` log, KV cache and `mmr_cache` mirror all get the
   corrected envelope.
