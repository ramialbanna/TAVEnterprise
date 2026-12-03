# ADR 0005 — Add the 24 region keys the own Facebook scraper sends

**Date:** 2026-11-30  
**Status:** Accepted

## Context

TAV's own Facebook Marketplace scraper (repo `automation-TAV/tav-lead-scraper`) sends
results to `POST /ingest` with its own key (`TAV_INGEST_SECRET`, signer `fb_scraper`).
It searches 44 markets across the US and gives each car the nearest region key. 24 of
those keys were not in `REGION_KEYS`, so `/ingest` rejected those batches with
400 `invalid_payload`. From 2026-11-28 to 2026-11-30 that was about 1,800 cars a day,
more than the number accepted.

## Decision

Add these keys to `REGION_KEYS`:

`los_angeles_ca`, `philadelphia_pa`, `new_york_ny`, `columbus_oh`, `detroit_mi`,
`seattle_wa`, `boston_ma`, `charlotte_nc`, `richmond_va`, `little_rock_ar`,
`columbia_sc`, `new_orleans_la`, `milwaukee_wi`, `portland_or`, `boise_id`,
`las_vegas_nv`, `wichita_ks`, `cheyenne_wy`, `billings_mt`, `fargo_nd`,
`albuquerque_nm`, `sioux_falls_sd`, `charleston_wv`, `baltimore_md`.

- Migration `0085_all_fb_scraper_regions.sql` (applied to production 2026-11-30 as
  `0084_all_fb_scraper_regions`; 0084 was already taken in git) extends the region CHECK constraints and adds the keys to the two
  broad buy-box rules (not the Dallas/Houston luxury rule), same as `0082` and `0083`.
- Region score treats them as **secondary** markets (75), same as the other state tasks.
- No Apify task map entries: these regions only come from the own scraper.

## Consequences

- Cars from every scraped market reach the Opportunities queue.
- The web dashboard's region labels and pickers list the new keys (same change).
