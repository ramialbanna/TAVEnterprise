# Plan: MMR first, and keep dealership leads

**Date:** 2026-12-10
**Status:** Phases 1 to 3 are live (PRs #85, #86 and #87, 2026-12-10). Phase 3 runs in `dallas_tx`
only, as a two-day trial from 2026-12-11. Phase 4 is not started.
**Builds on:** the queue speed plan (PR #79), which becomes phase 2 here.

## In one paragraph

Today we work out who is selling a car first, and throw dealer cars away before we ever look up
their MMR. This plan turns that around. Every real car gets an MMR. If the asking price is under
MMR, we then work out whether the seller is a dealership or an individual, and keep the lead
either way. Opportunities gets an **Individuals / Dealerships** switch, and each side has the same
tabs. Based on one day of data, this should add roughly **500 dealership leads a day** on top of
the roughly 340 a day the TAV scraper brings in now, and cut paid photo checks by about 90%.

## What buyers will see

- A switch at the top of Opportunities: **Individuals** (opens by default) and **Dealerships**.
- The same six tabs on each side, with that side's own counts: Needs action, Mine, Worth a look,
  Unprocessed Leads, Flagged Leads, All.
- The deal page shows the seller type, and the dealership's name when we have it.
- A button to move a car to the other side when we got the seller wrong.

## The rules

| Situation | What happens |
|---|---|
| Salvage title, Spanish ad, ineligible vehicle | Dropped, same as today, with a reason code |
| Asking price **under** MMR, by any amount | Becomes a lead. Seller is checked. Kept on the matching side |
| Asking price **at or over** MMR | Record and MMR are kept. No lead, no paid seller check |
| No MMR found | Unprocessed Leads. Side chosen by the free checks only, no AI |
| Seller unclear, or the check fails or times out | Individuals, with the existing **Seller unchecked** badge |
| Worth a look | Still needs at least $1,000 under MMR |
| Dealer cars we dropped before launch | Not brought back. We start fresh |

## What we measured

Production, read-only. December 8 is the sample day. It includes cars from Raidr, which is now off.

| Thing | Value |
|---|---|
| Cars that got an MMR | 6,769 |
| Of those, under MMR | 419 (335 of them by $1,000 or more); 338 of the 419 came from the TAV scraper |
| Under MMR but **no lead was made** | 38 |
| Lead made although the car is at or over MMR | 17 |
| Dealer cars dropped, TAV scraper only | 4,909 |
| Dealer cars we could compare with recent MMRs | 3,149, of which 342 (11%) were under |
| Paid photo checks on sellers | about 11,500 |
| Live Manheim lookups | about 7,400, with 189 separate minutes above 10 |
| Sellers on the blocked list | 5,881 (11 flagged by a person, the rest automatic) |

The 500 a day figure is an estimate: 11% of 4,909 is about 530. It compares dealer cars with MMRs
of similar cars, not with their own. Phase 3 starts in one region so we get the real number before
going wide.

## How ingest works today, and what changes

All of this is in the main Worker, in
[`runIngestItemLoop.ts`](../../../src/ingest/runIngestItemLoop.ts). The intelligence worker only
looks up MMRs. Its one change is the lookup limit (see "Manheim lookups").

**Today:** junk checks → five dealer checks, each of which drops the car → save the listing →
MMR → score → lead if the grade is good enough.

**New order:**

1. Save the raw listing and run the junk checks. No change.
2. Run the **free** seller checks marked "every car" below and remember the answer. Nothing is
   dropped here.
3. Save the listing, match it to a vehicle, get the MMR.
4. No MMR: run the remaining free check and stop. The car goes to Unprocessed on that side.
5. At or over MMR: stop. The record stays.
6. Under MMR: if the free checks didn't settle it, run the photo check. Save the seller type.
7. Score it and create the lead.

### Seller checks

| Check | Cost | When it runs |
|---|---|---|
| Seller is on the known-dealer list | Free | Every car |
| Scraper says it's a dealership, or gives a dealership name | Free | Every car |
| Dealer wording in the ad (0.85 confidence, unchanged) | Free | Every car |
| Same profile has 4 or more live cars | One database read | Under MMR, or no MMR |
| Same phone, website, email or long description on 3 or more cars, or one a buyer flagged | Small database read and write | Every car. This check also records the car's own phone and text, so skipping cars would weaken it |
| Claude looks at the photos (0.85 confidence, unchanged) | Paid | Under MMR only, and only if nothing above settled it |

A person's choice always wins over every automatic check.

### Details that are easy to miss

- **The AI naming step skips dealer cars today.**
  [`llmYmmsPrefetchInputs.ts`](../../../src/ingest/llmYmmsPrefetchInputs.ts) leaves out blocked
  sellers, dealer wording and scraper dealerships. Those skips have to go, or dealer cars will get
  worse MMR matches.
- **Cars priced on a retry never become leads.** The two retry passes (`coxNoDataRetryPass.ts`,
  `mmrRateLimitRetryPass.ts`) save the MMR and stop. The TAV scraper sends each car once, so there
  is no second chance. Steps 4 to 7 move into one shared function, `finishPricedListing`, used by
  the main loop and both retries.
- **Leads follow the price, not the grade.** Any car under MMR becomes a lead and the grade is
  only a label on it. On December 8 that would have added the 38 missed cars and removed the 17
  that were at or over MMR.
- **One dealer signal currently hides other cars.** A repeated phone number marks the seller's
  earlier cars as bad leads. It will move them to Dealerships instead. Cars someone has claimed or
  been assigned stay where they are.
- **Running out of time must not lose the lead.** If the 25-second limit is close, save the lead as
  seller unknown and skip the photo check.

## Where the seller type is stored

On `normalized_listings`, because it describes who posted that ad. There is still one kind of
lead, so raw listing, listing, vehicle and lead stay separate. ADR 0006 will record this.

Migration `0088_listing_seller_type.sql` adds these columns, all optional:

| Column | Meaning |
|---|---|
| `seller_type` | `dealer`, `private_party`, `curbstoner_suspected` or `unknown` |
| `seller_type_source` | Which check decided, or `buyer` when a person did |
| `seller_type_confidence` | 0 to 1 |
| `dealership_name` | From the scraper, when given |
| `seller_type_at` | When it was decided |

Empty means the listing is from before launch. Only `dealer` goes to Dealerships. Everything else
goes to Individuals.

## The blocked seller list becomes a known-dealer list

Today a seller on this list is dropped at ingest **and** hidden on the page. If we only change
ingest, the new dealer leads would be saved and never shown.

- Listings with a seller type are no longer hidden. If their seller is on the list, they show on
  the Dealerships side.
- Listings without one (from before launch) stay hidden, exactly as today. Otherwise thousands of
  old dealer cars would appear under Individuals.
- The seller job on Fly often finds the profile a few minutes after the lead is made. The page also
  checks the list, so the car moves to Dealerships. That job does need one change: it used to mark
  a known dealer's car as a bad lead, which would hide it. It now leaves cars with a seller type alone.
- Dismissing a lead as "Dealer" becomes **Move to Dealerships**. It still remembers the seller.
- The admin page is renamed to Known dealers. "Unblock" becomes "Not a dealer".
- Backlog item 82 (block a seller after a second financing offer) becomes one more dealer signal
  instead of a block.

## Manheim lookups

Ingest shares one limit of 10 live lookups a minute
([`constants.ts`](../../../workers/tav-intelligence-worker/src/cache/constants.ts)). With Raidr off
we use about 400 an hour. Adding dealers could take that to about 800, or 13 a minute on average,
with higher peaks. That is over the limit, and cars over the limit can end up with no MMR.

So before dealers go past the first region:

1. Confirm what our Cox contract allows. I could not find a number in the repo.
2. Raise the ingest limit to 30 a minute if the contract allows it. The overall limit of 60 and the
   separate limit for the Refresh button stay as they are.

## Cost

- **Photo checks:** from about 11,500 on the sample day to 900 or fewer, since only cars under MMR
  need one. Turning Raidr off already lowers the starting number somewhat.
- **Vehicle naming calls:** these go up, because dealer cars now need them too. Known names are
  reused for free, so it will be less than one call per car. Phase 3 measures it.
- **Max buy:** for dealer cars, run it only when the car is under MMR.
- **Database:** about 4,900 more listings a day, each with its valuations. The raw copy is already
  saved today. Check growth weekly during rollout.

## Build order

### Phase 1: stop pricing cars as the wrong model

This comes first because a wrong model creates fake deals, and dealer volume would multiply them.

The example is [this A5](https://tav-enterprise.vercel.app/opportunities/9196459f-075f-4ada-b53d-c0706302411f),
priced as an RS 5. Claude picked the A5 with low confidence. The backup matcher then picked RS 5
from a trim the seller typed, and the backup won automatically.

**Status (2026-12-10): built on `fix/wrong-model-fallback`, not deployed.**

In the last 7 days the backup's model replaced Claude's on 2,334 priced cars (137 of them leads).
In 1,720 of those only the engine, drivetrain or body differed; the rest were different vehicles.
The replay also found a second, bigger cause: when the backup finds nothing, Claude's unsure pick
was priced with no check. That priced 117 gas F-150s as Lightnings, and 56 became leads.

Rules, in `src/valuation/chooseCatalogModel.ts` and `workerClient.ts`, when Claude is unsure:

- Both name the same vehicle: use Claude's engine and drivetrain, unless Manheim has never priced
  that version. Then keep the backup's.
- They name different vehicles: use the one the ad's title or model field supports.
- The ad supports neither, or contradicts the only pick: don't guess. Send the car to Unprocessed
  with the reason `model_conflict`.

Keep the duplicate "RS 5" alias. Its two entries are for different years, and the tie stops the
matcher from pricing this A5 as an RS 5.

**Replay of those 7 days:** the A5 prices as an A5 and no gas F-150 prices as a Lightning. 720 cars
lose their price (133 of them leads). That is about 1.5 points of the 48,825 cars tried, over the
1-point limit set below. Up to about 150 more could lose it, because Manheim may have no data for
the corrected model.

**Not covered:** confident Claude picks, invalid picks and saved aliases, which priced another 25
gas F-150s as Lightnings (11 leads). Leads already created with a wrong price are not corrected.

**Done when:** the A5 prices as an A5, no gas F-150 prices as a Lightning in the replay, and the share
of cars that get an MMR drops by less than 1 point.

### Phase 2: make the queue fast enough

Build PR #79, with two changes:

- The database function also returns the seller type, and takes its "500 most recent cars" **per
  side**. Otherwise dealer cars would push individual cars out of Unprocessed.
- Its migration becomes `0087`, because 0086 is taken.

**Done when:** PR #79's own targets are met: under 800 ms, and the same rows as today.

**Built 2026-12-10 (PR #86).** Changes from the plan above:

- The seller type and the per-side 500 moved to phase 3. The column does not exist until 0088.
- No 10-second cache. Cloudflare's Cache API has no effect on workers.dev, where this Worker runs.

Old and new were compared on live data, every tab. The Worker takes about 0.6 to 0.7 s instead of
2.6 to 4.3 s. In the browser, a page takes about 1.0 to 1.3 s, because sign-in and the web proxy
add to it. The rows are not all the same as before, because the old queue had a fault: the Data API
cuts every result at 1,000 rows. What changed:

- Worth a look went from 797 to 1,554 cars. It now covers 7 days instead of about 3.5.
- 30 cars from sellers who were already blocked no longer show.
- 11 leads that showed no MMR in All now show it.
- The Unprocessed count now matches its list (it said 17 or 18, with about 460 cars listed).

Rollback: set `DEFAULT_QUEUE_ENGINE` back to `legacy` and deploy. Remove the old loader after one
release.

### Phase 3: the new ingest order

1. Apply migration 0088. It only adds columns, so it is safe to apply before the code.
2. Ship the code behind a setting, `MMR_FIRST_REGIONS`. Empty means today's behaviour. It takes a
   list of regions, or `all`. It is an ordinary setting, not a secret.
3. The API returns Individuals unless asked for the other side, so dealer leads stay off the page
   until phase 4.
4. Turn on `dallas_tx` for two days. Check the numbers below.
5. Raise the Manheim limit, then turn on `all`.

**Built 2026-12-10, every region off.** What differs from the plan above:

- The Fly seller job needed a change (see "The blocked seller list"). Deploy it before step 4.
- The known-dealer list is checked per batch, by the sellers in it, instead of loading the whole
  list. The Data API cuts a full read at 1,000 rows, and there are about 5,900 sellers.
- The queue function has a new version that takes the side. The 0087 version stays for one release,
  so the Worker that is live during the change keeps working.
- Alerts and home page totals already leave dealers out, because dealer leads are saved as soon as a
  region is on.
- The daily count per seller type is a query in the runbook, not a log line.
- A car typed in by a buyer stays under Individuals, whoever sells it.

**Decided 2026-12-11: unchecked cars at or over MMR show in Unprocessed.** Dealers that only the
photo check can spot stay "unknown" when the car is at or over MMR, so they show under Individuals,
Unprocessed. On December 8 that check alone caught 3,041 of 4,918 dealer cars (62%). Hiding unchecked
cars at or over MMR would fix it, but most individual cars at or over MMR would leave that tab too,
so they stay. In Dallas that is up to about 130 more cars a day.

**Done when:** in the enabled regions no car is dropped for being a dealer, and every car under MMR
is a lead with a seller type.

### Phase 4: the Dealerships section

- `GET /app/opportunities` accepts `side=individual` or `side=dealer`. Counts return both sides in
  one response, added next to today's fields so the current page keeps working.
- The address is `/opportunities?side=dealer&view=mine`, so a tab can be bookmarked.
- The main files are `queue-views.ts`, `opportunities-client-new.tsx`,
  `opportunities-queue-tabs.tsx`, `client.ts`, `server.ts` and `schemas.ts`.
- Home page numbers stay Individuals only, so they don't jump on launch day.
- Individual cars at or over MMR also show under Unprocessed today, and that stays. Dealer cars at
  or over MMR do not show there, because there would be thousands a day. Only dealer cars with no
  MMR do.
- Alert messages for excellent leads stay Individuals only at launch.

**Done when:** each tab's count matches its rows on both sides, and moving a car updates both.

## Tests

- **Ingest order:** under, exactly at and over MMR; no MMR; each seller check; photo check timing
  out; out of time; both retries creating a lead.
- **No paid check** when the car is at or over MMR, or has no MMR.
- **A person's choice** survives every later automatic check.
- **Blocked list:** a listing from before launch stays hidden; a new one shows under Dealerships.
- **Setting off:** existing ingest tests pass unchanged.
- **Page:** switch, per-side counts, address, move button, and Individuals showing the same rows as
  before, apart from the lead rule above.
- Full loop on each phase: lint, typecheck, unit and integration tests.

## What we watch, and how to undo it

| Watch | Act if |
|---|---|
| Cars with no MMR because of the lookup limit | Above 2% of cars |
| Share of cars that get an MMR | Drops more than 3 points |
| Ingest batches that run out of time | More than today |
| Dealership leads per day | Far from 500, either way |
| Cars buyers move between sides | More than 5% of the leads they open |

To undo phase 3, empty `MMR_FIRST_REGIONS`. New dealer cars are dropped again, and leads already
saved stay. To undo phase 4, roll back the web deploy. The new columns can stay in both cases.

Two things that will look odd but are expected: `dealer_listing` and `blocked_dealer` rejections
fall to zero in enabled regions, and total lead counts roughly double. A daily log line with cars
kept per seller type replaces the old dealer-rejection numbers.

## Not in this plan

- Bringing back dealer cars we already dropped.
- Different scoring, buy-box rules or assignment for dealerships.
- Sending dealer leads to different buyers.
- Listings from sites other than Facebook. The design works for them, but nothing is added here.

## Decisions needed

1. **Cox limit:** what does our contract allow per minute and per day? This blocks going past the
   first region.
2. **Migrations:** do you run them in the Supabase SQL editor, or do I apply them?
3. **The 11 sellers a person flagged as dealers:** I recommend treating them like the other known
   dealers, since "dealer" is the only reason they were flagged. Leads already dismissed stay
   dismissed.
4. **Alerts:** I recommend Individuals only at launch, then deciding once we see dealer quality.

## Documents to update when built

ADR 0006 (new), the runbook (the setting and how to undo it), and items 69, 71, 74, 76,
80 and 82 in `NEXT_STEPS.md`.
