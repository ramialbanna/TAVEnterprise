# ADR 0006 — Price every car first, and keep dealer cars

**Date:** 2026-12-10
**Status:** Accepted. Built behind `MMR_FIRST_REGIONS`, which is empty.

## Context

Ingest worked out who was selling a car first and dropped dealer cars before looking up
their MMR. TAV wants those cars when they are under MMR. It was also paying for a photo check
on thousands of cars a day that were never going to be leads.

Plan: [`2026-12-mmr-first-dealership-leads.md`](../../05-process/plans/2026-12-mmr-first-dealership-leads.md).

## Decision

1. **Price decides.** Every real car gets an MMR. Any car under it becomes a lead, and the grade
   is only a label. A car at or over MMR, or with no MMR, keeps its record and makes no lead.
2. **The seller is a fact about the ad, not a reason to drop it.** It is stored on
   `normalized_listings` (migration 0088). There is still one kind of lead, so Raw Listing,
   Normalized Listing, Vehicle Candidate and Lead stay separate.
3. **Free checks run on every car. The paid photo check runs only under MMR**, and only when
   nothing else settled it. If it fails or time is short, the lead is kept as `unknown`.
4. **A person's choice wins.** `seller_type_source = 'buyer'` is never overwritten.
5. **The blocked seller list is a known-dealer list** for cars that have a seller type: they show
   under Dealerships. Cars without one, from before launch, stay hidden.
6. **One ending.** `finishPricedListing` is used by the main loop and both retry passes, because
   the TAV scraper sends each car once.

## Consequences

- Dealer rejections (`dealer_listing`, `blocked_dealer`) stop in enabled regions.
- The API returns Individuals unless asked for `side=dealer`, so dealer leads are saved but not
  shown until the Dealerships page exists (phase 4). Home page totals and alerts leave them out.
- Dealers that only the photo check can spot stay `unknown` at or over MMR, so they show under
  Individuals, Unprocessed. On 2026-12-08 that check alone caught 3,041 of 4,918 dealer cars from
  the TAV scraper.
- More listings are stored, and more Manheim lookups are made. The lookup limit must be settled
  before going past the first region.
