import type { Env } from "../types/env";
import type { BuyBoxRule, NormalizedListingInput } from "../types/domain";
import type { SupabaseClient } from "../persistence/supabase";
import { withRetry } from "../persistence/retry";
import type { SourceRunRecord } from "../persistence/sourceRuns";
import { insertRawListing } from "../persistence/rawListings";
import { writeDeadLetter } from "../persistence/deadLetter";
import { writeFilteredOut } from "../persistence/filteredOut";
import {
  loadStoredSellersByListingUrls,
  setNormalizedListingEntryMethod,
  stampNormalizedListingSeller,
  upsertNormalizedListing,
} from "../persistence/normalizedListings";
import { applyCoxIdentityFromMmr } from "./applyCoxIdentityFromMmr";
import { suppressOpportunityForBlockedSeller } from "../persistence/opportunityWorkflow";
import {
  applyResolvedSeller,
  collectFacebookListingUrls,
  collectFacebookSellerUrls,
  storedSellerForListing,
  type StoredSeller,
} from "./listingSellerIdentity";
import { upsertVehicleCandidate } from "../persistence/vehicleCandidates";
import { linkNormalizedListingToCandidate } from "../persistence/duplicateGroups";
import { fetchActiveBuyBoxRules } from "../persistence/buyBoxRules";
import { writeValuationMissSnapshot } from "../persistence/valuationSnapshots";
import { parseFacebookItem, detectFacebookDrift } from "../sources/facebook";
import { parseCraigslistItem, detectCraigslistDrift } from "../sources/craigslist";
import type { AdapterContext } from "../sources/facebook";
import { takeUnseenDriftEvents, writeSchemaDrift } from "../persistence/schemaDrift";
import { computeIdentityKey } from "../dedupe/fingerprint";
import { getMmrValue } from "../valuation/mmr";
import type { MmrResult } from "../valuation/mmr";
import { getMmrLookupOutcome, createLlmYmmsPrefetch } from "../valuation/workerClient";
import type { MmrMissReason, LlmYmmsPrefetch } from "../valuation/workerClient";
import {
  attachPriorYmmsDecisions,
  buildLlmYmmsPrefetchInputs,
  buildLlmYmmsResolutionInput,
} from "./llmYmmsPrefetchInputs";
import {
  loadSellerClassifyCache,
  saveSellerClassifyCache,
} from "../persistence/sellerClassifyCache";
import {
  countLiveFacebookListingsForSellerUrl,
  isBlockedSeller,
  isRepeatSellerDealer,
  loadBlockedSellerLookup,
  loadKnownDealerLookup,
  shouldPersistBlockedSeller,
  upsertBlockedSeller,
  type BlockedSellerLookup,
} from "../persistence/blockedSellers";
import { matchRepeatedListingContact } from "../persistence/listingContactKeys";
import {
  classifyListingSeller,
  shouldAutoRejectDealer,
  type SellerClassification,
} from "../valuation/classifyListingSeller";
import { SELLER_CLASSIFY_TIMEOUT_MS } from "../llm/sellerClassifyClient";
import { listingHasSalvageOrRebuiltTitle } from "./listingTitleStatus";
import { listingIsIneligibleVehicle } from "./listingVehicleEligibility";
import { confirmSpanishListing } from "./confirmSpanishListing";
import { SPANISH_LISTING_TIMEOUT_MS } from "../llm/spanishListingClient";
import { readScraperVehicle } from "../apify/scraperVehicle";
import type { CatalogMatchSuggestion } from "../valuation/resolveListingToCatalog";
import { upsertCatalogMatchSuggestions } from "../persistence/catalogMatchSuggestions";
import type { ValuationMethod, NormalizationConfidence } from "../types/domain";
import { getValuationLookupMode } from "../valuation/lookupMode";
import { VALUATION_MIN_YEAR, isYearBelowValuationFloor } from "../valuation/valuationEligibility";
import { fromMmrResult } from "../valuation/valuationResult";
import { writeValuationSnapshot } from "../persistence/valuationSnapshots";
import { writeVehicleEnrichment } from "../persistence/vehicleEnrichments";
import { log, logError } from "../logging/logger";
import type { LogContext } from "../logging/logger";
import type { ExcellentLeadSummary } from "../alerts/alerts";
import {
  buildIngestMaxbuyEvaluateBody,
  scheduleIngestMaxbuyEvaluate,
} from "./ingestMaxbuyEvaluate";
import {
  runCoxNoDataRetryPass,
  type CoxNoDataRetryCandidate,
} from "./coxNoDataRetryPass";
import {
  runMmrRateLimitRetryPass,
  type MmrRateLimitRetryCandidate,
} from "./mmrRateLimitRetryPass";
import type { LlmYmmsResolution } from "../valuation/resolveListingWithLLM";
import type { IngestRequest } from "../validate";
import type { SellerDecision } from "../persistence/sellerTypes";
import { runFreeSellerChecks } from "./freeSellerChecks";
import {
  finishPricedListing,
  type FinishPricedListingInput,
  type OnRetryPriced,
} from "./finishPricedListing";
import { isMmrFirstRegion } from "./mmrFirst";
import { scoreAndCreateLead } from "./scoreAndCreateLead";

/** Wall-clock budget per ingest slice (single /ingest call or one Apify chunk). */
export const BATCH_TIMEOUT_MS = 25_000;

/** Reserved time for source_run completion after the item loop. */
export const COMPLETION_RESERVE_MS = 1_500;

/**
 * Max items per Apify webhook slice. Sized so LLM+MMR per listing (~3s each)
 * fits inside BATCH_TIMEOUT_MS with headroom. Applies to all Apify sources.
 */
export const INGEST_CHUNK_SIZE = 7;

export type IngestLoopResult = {
  processed: number;
  rejected: number;
  created_leads: number;
  truncated: boolean;
  items_skipped: number;
  excellentLeads: ExcellentLeadSummary[];
  cachedRules?: BuyBoxRule[];
};

export type RunIngestItemLoopParams = {
  db: SupabaseClient;
  run: SourceRunRecord;
  payload: IngestRequest;
  env: Env;
  execCtx: ExecutionContext;
  /** Global item index of the first item in `payload.items` (chunk mode). */
  itemIndexOffset?: number;
  /** Reuse buy-box rules fetched by a prior chunk in the same run. */
  cachedRules?: BuyBoxRule[];
  /** Override deadline; defaults to BATCH_TIMEOUT_MS from now. */
  loopDeadline?: number;
};

/**
 * Retry passes run in `waitUntil`, which Cloudflare stops about 30 s after the
 * response. Past this point they save the lead without a photo check.
 */
const RETRY_PHOTO_BUDGET_MS = 20_000;

export function computeIngestLoopDeadline(nowMs: number = Date.now()): number {
  return nowMs + BATCH_TIMEOUT_MS - COMPLETION_RESERVE_MS;
}

/**
 * Raw → normalized → candidate → valuation → scoring → lead loop for one batch
 * of items. Does not upsert or complete the source_run — callers own lifecycle.
 */
export async function runIngestItemLoop(
  params: RunIngestItemLoopParams,
): Promise<IngestLoopResult> {
  const {
    db,
    run,
    payload,
    env,
    execCtx,
    itemIndexOffset = 0,
    cachedRules: initialCachedRules,
    loopDeadline = computeIngestLoopDeadline(),
  } = params;

  const { source, run_id, region, scraped_at, items } = payload;
  const ctx: LogContext = { runId: run_id, source, region };

  const adapterCtx: AdapterContext = { region, scrapedAt: scraped_at, sourceRunId: run.id };

  const mmrFirst = isMmrFirstRegion(env.MMR_FIRST_REGIONS, region);

  let blockedSellerLookup: BlockedSellerLookup | null = null;
  if (!mmrFirst) {
    try {
      blockedSellerLookup = await loadBlockedSellerLookup(db, source, region);
    } catch (err) {
      logError("persistence", "ingest.blocked_sellers_load_failed", err, ctx);
    }
  }

  let storedSellersByUrl = new Map<string, StoredSeller>();
  if (source === "facebook") {
    try {
      storedSellersByUrl = await loadStoredSellersByListingUrls(
        db,
        source,
        collectFacebookListingUrls(items, adapterCtx),
      );
    } catch (err) {
      logError("persistence", "ingest.stored_sellers_load_failed", err, ctx);
    }
  }

  if (mmrFirst) {
    try {
      const sellerUrls = collectFacebookSellerUrls(items, adapterCtx, storedSellersByUrl);
      blockedSellerLookup = await loadKnownDealerLookup(db, source, sellerUrls);
    } catch (err) {
      logError("persistence", "ingest.blocked_sellers_load_failed", err, ctx);
    }
  }

  const llmInputs =
    getValuationLookupMode(env) === "worker"
      ? buildLlmYmmsPrefetchInputs(items, source, adapterCtx, blockedSellerLookup, {
          skipHeuristicDealers: env.SELLER_CLASSIFY_ENABLED === "true",
          storedSellersByUrl,
          keepDealers: mmrFirst,
        })
      : null;
  if (llmInputs) {
    await attachPriorYmmsDecisions(db, source, llmInputs);
  }
  const llmPrefetch: LlmYmmsPrefetch | null = llmInputs
    ? createLlmYmmsPrefetch(llmInputs, env)
    : null;

  let sellerCacheByUrl = new Map<string, SellerClassification>();
  if (env.SELLER_CLASSIFY_ENABLED === "true" && source === "facebook") {
    try {
      sellerCacheByUrl = await loadSellerClassifyCache(
        db,
        source,
        collectFacebookListingUrls(items, adapterCtx),
      );
    } catch (err) {
      logError("persistence", "ingest.seller_classify_cache_load_failed", err, ctx);
    }
  }

  let cachedRules = initialCachedRules;
  const loadRules = async (): Promise<BuyBoxRule[]> => {
    if (!cachedRules) {
      try {
        cachedRules = await fetchActiveBuyBoxRules(db);
      } catch {
        cachedRules = [];
      }
    }
    return cachedRules;
  };

  const finishInput = (
    normalizedListingId: string,
    vehicleCandidateId: string | undefined,
    listing: NormalizedListingInput,
    freeSeller: SellerDecision | null,
    mmrResult: MmrResult | null,
    photoDeadline: number,
  ): FinishPricedListingInput => ({
    db,
    env,
    execCtx,
    region,
    normalizedListingId,
    ...(vehicleCandidateId && { vehicleCandidateId }),
    listing,
    mmrResult,
    freeSeller,
    cachedClassification: sellerCacheByUrl.get(listing.url) ?? null,
    photoDeadline,
    loadRules,
    ctx: { ...ctx, listingUrl: listing.url },
  });
  /** MMR-first: what a retry pass needs to finish a car once it has a price. */
  const freeSellerByListing = new Map<string, SellerDecision | null>();

  let rawInserted = 0;
  let rejected = 0;
  let createdLeads = 0;
  let localIndex = 0;
  let truncated = false;
  let itemsSkipped = 0;
  const excellentLeads: ExcellentLeadSummary[] = [];
  const retryCandidates: CoxNoDataRetryCandidate[] = [];
  const rateLimitRetryCandidates: MmrRateLimitRetryCandidate[] = [];
  const seenDriftFields = new Set<string>();

  for (const item of items) {
    const i = itemIndexOffset + localIndex++;
    const itemCtx: LogContext = { ...ctx, itemIndex: i };

    if (Date.now() >= loopDeadline) {
      truncated = true;
      itemsSkipped = items.length - (localIndex - 1);
      log(
        "ingest.batch_deadline_hit",
        {
          remaining: itemsSkipped,
          processed_so_far: rawInserted,
          rejected_so_far: rejected,
          item_index_offset: itemIndexOffset,
          kpi: true,
        },
        ctx,
      );
      break;
    }

    let rawId: string | undefined;
    try {
      const raw = await withRetry(() =>
        insertRawListing(db, {
          source,
          source_run_id: run.id,
          raw_item: item,
          received_at: new Date().toISOString(),
        }),
      );
      rawId = raw.id;
    } catch (err) {
      logError("persistence", "ingest.raw_insert_failed", err, itemCtx);
      try {
        await writeDeadLetter(db, env, {
          source,
          region,
          run_id,
          item_index: i,
          reason_code: "raw_insert_failed",
          payload: item,
          error_message: err instanceof Error ? err.message : String(err),
        });
      } catch {
        /* never throws */
      }
      rejected++;
      continue;
    }

    const adapterResult =
      source === "facebook"
        ? parseFacebookItem(item, adapterCtx)
        : source === "craigslist"
          ? parseCraigslistItem(item, adapterCtx)
          : { ok: false as const, reason: "unsupported_source", details: { source } };

    if (typeof item === "object" && item !== null && !Array.isArray(item)) {
      const itemRec = item as Record<string, unknown>;
      const driftEvents = takeUnseenDriftEvents(
        source === "facebook"
          ? detectFacebookDrift(itemRec)
          : source === "craigslist"
            ? detectCraigslistDrift(itemRec)
            : [],
        seenDriftFields,
      );
      if (driftEvents.length > 0) {
        try {
          await Promise.all(
            driftEvents.map((e) => writeSchemaDrift(db, { source, source_run_id: run.id, ...e })),
          );
        } catch {
          /* best-effort */
        }
      }
    }

    if (!adapterResult.ok) {
      await writeFilteredOut(db, env, {
        source,
        source_run_id: run_id,
        reason_code: adapterResult.reason,
        details: { reason: adapterResult.reason, detail: adapterResult.details, item },
        raw_listing_id: rawId,
      });
      rejected++;
      continue;
    }

    const { listing } = adapterResult;
    applyResolvedSeller(listing, storedSellerForListing(listing, storedSellersByUrl));
    const listingCtx: LogContext = { ...itemCtx, listingUrl: listing.url };

    const badTitle = listingHasSalvageOrRebuiltTitle({
      title: listing.title,
      description: listing.description,
    });
    if (badTitle) {
      log(
        "ingest.salvage_or_rebuilt_title_blocked",
        { kind: badTitle.kind, matched: badTitle.matched, kpi: true },
        listingCtx,
      );
      await writeFilteredOut(db, env, {
        source,
        source_run_id: run_id,
        listing_url: listing.url,
        reason_code: "salvage_or_rebuilt_title",
        details: { kind: badTitle.kind, matched: badTitle.matched },
        raw_listing_id: rawId,
      });
      rejected++;
      continue;
    }

    const ineligible = listingIsIneligibleVehicle({
      make: listing.make,
      model: listing.model,
      title: listing.title,
      description: listing.description,
    });
    if (ineligible) {
      log(
        "ingest.ineligible_vehicle_blocked",
        { kind: ineligible.kind, matched: ineligible.matched, kpi: true },
        listingCtx,
      );
      await writeFilteredOut(db, env, {
        source,
        source_run_id: run_id,
        listing_url: listing.url,
        reason_code: "ineligible_vehicle",
        details: { kind: ineligible.kind, matched: ineligible.matched },
        raw_listing_id: rawId,
      });
      rejected++;
      continue;
    }

    const spanish = await confirmSpanishListing(
      { title: listing.title, description: listing.description },
      env,
      { allowLlm: Date.now() + SPANISH_LISTING_TIMEOUT_MS < loopDeadline },
    );
    if (spanish.refuse) {
      log(
        "ingest.spanish_listing_blocked",
        {
          matched: spanish.nominated?.matched ?? [],
          language: spanish.language ?? null,
          confidence: spanish.confidence ?? null,
          kpi: true,
        },
        listingCtx,
      );
      await writeFilteredOut(db, env, {
        source,
        source_run_id: run_id,
        listing_url: listing.url,
        reason_code: "spanish_listing",
        details: {
          source: spanish.source ?? "wordlist",
          matched: spanish.nominated?.matched ?? [],
          language: spanish.language ?? null,
          confidence: spanish.confidence ?? null,
          reasoning: spanish.reasoning ?? null,
        },
        raw_listing_id: rawId,
      });
      const existingListingId = storedSellerForListing(listing, storedSellersByUrl)?.listingId;
      if (existingListingId) {
        try {
          await suppressOpportunityForBlockedSeller(db, existingListingId);
        } catch (err) {
          logError("persistence", "ingest.spanish_listing_suppress_failed", err, listingCtx);
        }
      }
      rejected++;
      continue;
    }

    // MMR-first keeps dealer cars, so none of the five dealer checks below run.
    if (
      !mmrFirst &&
      blockedSellerLookup &&
      isBlockedSeller(blockedSellerLookup, listing.sellerUrl, listing.sellerName)
    ) {
      log(
        "ingest.dealer_blocked",
        {
          seller_url: listing.sellerUrl ?? null,
          seller_name: listing.sellerName ?? null,
          kpi: true,
        },
        listingCtx,
      );
      await writeFilteredOut(db, env, {
        source,
        source_run_id: run_id,
        listing_url: listing.url,
        reason_code: "blocked_dealer",
        details: {
          seller_url: listing.sellerUrl ?? null,
          seller_name: listing.sellerName ?? null,
        },
        raw_listing_id: rawId,
      });
      const existingListingId = storedSellerForListing(listing, storedSellersByUrl)?.listingId;
      if (existingListingId) {
        try {
          await stampNormalizedListingSeller(db, existingListingId, {
            sellerUrl: listing.sellerUrl,
            sellerName: listing.sellerName,
          });
          await suppressOpportunityForBlockedSeller(db, existingListingId);
        } catch (err) {
          logError("persistence", "ingest.blocked_dealer_suppress_failed", err, listingCtx);
        }
      }
      rejected++;
      continue;
    }

    let listingCount = 0;
    if (!mmrFirst && listing.sellerUrl) {
      try {
        listingCount = await countLiveFacebookListingsForSellerUrl(db, listing.sellerUrl, listing.url);
      } catch (err) {
        logError("persistence", "ingest.seller_listing_count_failed", err, listingCtx);
      }
    }

    if (isRepeatSellerDealer(listingCount)) {
      log(
        "ingest.dealer_listing_blocked",
        {
          seller_type: "dealer",
          source: "repeat_seller",
          listing_count: listingCount,
          seller_url: listing.sellerUrl ?? null,
          seller_name: listing.sellerName ?? null,
          kpi: true,
        },
        listingCtx,
      );
      await writeFilteredOut(db, env, {
        source,
        source_run_id: run_id,
        listing_url: listing.url,
        reason_code: "dealer_listing",
        details: {
          seller_type: "dealer",
          source: "repeat_seller",
          listing_count: listingCount,
          seller_url: listing.sellerUrl ?? null,
          seller_name: listing.sellerName ?? null,
        },
        raw_listing_id: rawId,
      });
      try {
        if (
          shouldPersistBlockedSeller({
            sellerUrl: listing.sellerUrl,
            listingCount,
            dealerEvidence: true,
          })
        ) {
          await upsertBlockedSeller(db, {
            source,
            region,
            sellerUrl: listing.sellerUrl,
            sellerName: listing.sellerName,
            reason: "dealer",
            listingCount,
          });
        }
      } catch (err) {
        logError("persistence", "ingest.dealer_listing_blocklist_failed", err, listingCtx);
      }
      rejected++;
      continue;
    }

    const scrapedVehicle = source === "facebook" ? readScraperVehicle(item) : null;
    if (!mmrFirst && scrapedVehicle?.dealership) {
      log(
        "ingest.dealer_listing_blocked",
        {
          seller_type: "dealer",
          source: "scraper_dealership",
          seller_url: listing.sellerUrl ?? null,
          seller_name: listing.sellerName ?? scrapedVehicle.dealershipName ?? null,
          kpi: true,
        },
        listingCtx,
      );
      await writeFilteredOut(db, env, {
        source,
        source_run_id: run_id,
        listing_url: listing.url,
        reason_code: "dealer_listing",
        details: {
          seller_type: "dealer",
          source: "scraper_dealership",
          dealership_name: scrapedVehicle.dealershipName ?? null,
          scraper_seller_type: scrapedVehicle.sellerType ?? null,
          seller_url: listing.sellerUrl ?? null,
          seller_name: listing.sellerName ?? null,
        },
        raw_listing_id: rawId,
      });
      rejected++;
      continue;
    }

    if (!mmrFirst && source === "facebook") {
      try {
        const contactHit = await matchRepeatedListingContact(db, {
          listingUrl: listing.url,
          vin: listing.vin,
          title: listing.title,
          description: listing.description,
        });
        if (contactHit) {
          log(
            "ingest.dealer_listing_blocked",
            {
              seller_type: "dealer",
              source: contactHit.source,
              contact_key: contactHit.contactKey,
              listing_count: contactHit.vehicleCount,
              seller_url: listing.sellerUrl ?? null,
              seller_name: listing.sellerName ?? null,
              kpi: true,
            },
            listingCtx,
          );
          await writeFilteredOut(db, env, {
            source,
            source_run_id: run_id,
            listing_url: listing.url,
            reason_code: "dealer_listing",
            details: {
              seller_type: "dealer",
              source: contactHit.source,
              contact_key: contactHit.contactKey,
              listing_count: contactHit.vehicleCount,
              seller_url: listing.sellerUrl ?? null,
              seller_name: listing.sellerName ?? null,
            },
            raw_listing_id: rawId,
          });
          const listingIds = new Set<string>();
          const currentStored = storedSellerForListing(listing, storedSellersByUrl);
          if (currentStored?.listingId) listingIds.add(currentStored.listingId);
          if (contactHit.otherListingUrls.length > 0) {
            try {
              const others = await loadStoredSellersByListingUrls(db, source, contactHit.otherListingUrls);
              for (const row of others.values()) listingIds.add(row.listingId);
            } catch (err) {
              logError("persistence", "ingest.contact_repeat_lookup_failed", err, listingCtx);
            }
          }
          for (const listingId of listingIds) {
            try {
              await suppressOpportunityForBlockedSeller(db, listingId);
            } catch (err) {
              logError("persistence", "ingest.contact_repeat_suppress_failed", err, listingCtx);
            }
          }
          rejected++;
          continue;
        }
      } catch (err) {
        logError("persistence", "ingest.contact_key_match_failed", err, listingCtx);
      }
    }

    if (!mmrFirst && env.SELLER_CLASSIFY_ENABLED === "true") {
      // A clean make/model and a profile URL still need the gallery. Frame one
      // can be a driveway while a later photo is the lot.
      const allowLlm = Date.now() + SELLER_CLASSIFY_TIMEOUT_MS < loopDeadline;
      const classification = await classifyListingSeller(
        {
          title: listing.title,
          description: listing.description,
          sellerName: listing.sellerName,
          images: listing.images,
        },
        env,
        { allowLlm, cached: sellerCacheByUrl.get(listing.url) ?? null },
      );
      if (classification.source === "llm" && listing.url) {
        try {
          await saveSellerClassifyCache(db, {
            source,
            listingUrl: listing.url,
            classification,
          });
        } catch (err) {
          logError("persistence", "ingest.seller_classify_cache_write_failed", err, listingCtx);
        }
      }
      if (shouldAutoRejectDealer(classification)) {
        log(
          "ingest.dealer_listing_blocked",
          {
            seller_type: classification.sellerType,
            confidence: classification.confidence,
            source: classification.source,
            signals: classification.signals,
            listing_count: listingCount,
            seller_url: listing.sellerUrl ?? null,
            seller_name: listing.sellerName ?? null,
            kpi: true,
          },
          listingCtx,
        );
        await writeFilteredOut(db, env, {
          source,
          source_run_id: run_id,
          listing_url: listing.url,
          reason_code: "dealer_listing",
          details: {
            seller_type: classification.sellerType,
            confidence: classification.confidence,
            source: classification.source,
            signals: classification.signals,
            reasoning: classification.reasoning,
            listing_count: listingCount,
            seller_url: listing.sellerUrl ?? null,
            seller_name: listing.sellerName ?? null,
          },
          raw_listing_id: rawId,
        });
        try {
          if (
            shouldPersistBlockedSeller({
              sellerUrl: listing.sellerUrl,
              listingCount,
              dealerEvidence: true,
            })
          ) {
            await upsertBlockedSeller(db, {
              source,
              region,
              sellerUrl: listing.sellerUrl,
              sellerName: listing.sellerName,
              reason: "dealer",
              listingCount,
            });
          }
        } catch (err) {
          logError("persistence", "ingest.dealer_listing_blocklist_failed", err, listingCtx);
        }
        rejected++;
        continue;
      }
    }

    const freeSeller = mmrFirst
      ? await runFreeSellerChecks({
          db,
          item,
          listing,
          knownDealers: blockedSellerLookup,
          checkWording: env.SELLER_CLASSIFY_ENABLED === "true",
          ctx: listingCtx,
        })
      : null;

    let normResult: { id: string; isNew: boolean; priceChanged: boolean; mileageChanged: boolean };
    try {
      normResult = await withRetry(() => upsertNormalizedListing(db, listing, run.id, rawId));
    } catch (err) {
      logError("persistence", "ingest.normalized_upsert_failed", err, listingCtx);
      await writeFilteredOut(db, env, {
        source,
        source_run_id: run_id,
        listing_url: listing.url,
        reason_code: "normalized_upsert_failed",
        details: { error: err instanceof Error ? err.message : String(err) },
        raw_listing_id: rawId,
      });
      rejected++;
      continue;
    }

    if (normResult.isNew) {
      try {
        await withRetry(() => setNormalizedListingEntryMethod(db, normResult.id, "scraper"));
      } catch (err) {
        logError("persistence", "ingest.entry_method_failed", err, listingCtx);
      }
    }

    if (mmrFirst) freeSellerByListing.set(normResult.id, freeSeller);

    let vcId: string | undefined;
    try {
      const identityKey = computeIdentityKey(listing);
      const vc = await withRetry(() => upsertVehicleCandidate(db, identityKey, listing));
      vcId = vc.id;
      await withRetry(() =>
        linkNormalizedListingToCandidate(db, vc.id, normResult.id, "exact", 1.0, vc.isNew),
      );
      log("dedupe.linked", { identity_key: identityKey, is_new: vc.isNew, kpi: true }, listingCtx);
    } catch (err) {
      logError("dedupe", "ingest.dedupe_failed", err, listingCtx);
    }

    let mmrResult: MmrResult | null = null;
    let catalogMatchSuggestions: CatalogMatchSuggestion[] | undefined;
    let workerMiss: {
      reason: MmrMissReason;
      method: ValuationMethod | null;
      normalizationConfidence?: NormalizationConfidence;
      mileageUsed?: number | null;
      isInferredMileage?: boolean;
      lookupMake?: string | null;
      lookupModel?: string | null;
      lookupTrim?: string | null;
    } | null = null;
    let llmTextForRetry: ReturnType<typeof buildLlmYmmsResolutionInput> | null = null;
    let resolvedAliasMake: string | null = null;
    let llmResolutionForRetry: LlmYmmsResolution | null = null;

    const prefetchIndex = localIndex - 1;

    if (getValuationLookupMode(env) === "direct") {
      try {
        mmrResult = await getMmrValue(
          {
            vin: listing.vin,
            year: listing.year,
            make: listing.make,
            model: listing.model,
            mileage: listing.mileage,
          },
          env,
          env.TAV_KV,
        );
      } catch (err) {
        logError("valuation", "ingest.mmr_failed", err, listingCtx);
      }
    } else if (!listing.vin && isYearBelowValuationFloor(listing.year)) {
      workerMiss = { reason: "year_below_valuation_floor", method: null };
      log(
        "valuation.skipped_below_year_floor",
        { year: listing.year ?? null, min_year: VALUATION_MIN_YEAR, kpi: true },
        listingCtx,
      );
    } else {
      try {
        const llmResolution = await llmPrefetch!.consume(prefetchIndex);
        const llmText = buildLlmYmmsResolutionInput(item, listing);
        llmTextForRetry = llmText;
        llmResolutionForRetry = llmResolution ?? null;
        resolvedAliasMake = llmResolution?.kind === "alias_hit" ? llmResolution.make : null;
        const outcome = await getMmrLookupOutcome(
          {
            vin: listing.vin,
            year: listing.year,
            make: listing.make,
            model: listing.model,
            trim: listing.trim,
            mileage: listing.mileage,
            title: listing.title,
            price: listing.price,
            description: llmText.description ?? undefined,
            condition: llmText.condition ?? undefined,
            location: llmText.location ?? undefined,
            listingMileage: llmText.listingMileage ?? undefined,
          },
          env,
          { llmResolution, normalizedListingId: normResult.id },
        );
        if (outcome.kind === "hit") {
          mmrResult = outcome.result;
          catalogMatchSuggestions = outcome.catalogMatchSuggestions;
        } else {
          workerMiss = {
            reason: outcome.reason,
            method: outcome.method,
            ...(outcome.normalizationConfidence && {
              normalizationConfidence: outcome.normalizationConfidence,
            }),
            ...(outcome.mileageUsed !== undefined && { mileageUsed: outcome.mileageUsed }),
            ...(outcome.isInferredMileage !== undefined && {
              isInferredMileage: outcome.isInferredMileage,
            }),
            ...(outcome.lookupMake !== undefined && { lookupMake: outcome.lookupMake }),
            ...(outcome.lookupModel !== undefined && { lookupModel: outcome.lookupModel }),
            ...(outcome.lookupTrim !== undefined && { lookupTrim: outcome.lookupTrim }),
          };
          catalogMatchSuggestions = outcome.catalogMatchSuggestions;
        }
      } catch (err) {
        logError("valuation", "ingest.mmr_worker_failed", err, listingCtx);
      }
    }

    if (catalogMatchSuggestions?.length) {
      try {
        await upsertCatalogMatchSuggestions(db, normResult.id, catalogMatchSuggestions);
      } catch (err) {
        logError("valuation", "ingest.catalog_match_suggestions_failed", err, listingCtx);
      }
    }

    if (!mmrResult && workerMiss) {
      try {
        await writeValuationMissSnapshot(db, {
          normalizedListingId: normResult.id,
          vehicleCandidateId: vcId,
          listing,
          missingReason: workerMiss.reason,
          method: workerMiss.method,
          ...(workerMiss.normalizationConfidence && {
            normalizationConfidence: workerMiss.normalizationConfidence,
          }),
          ...(workerMiss.mileageUsed !== undefined && { mileageUsed: workerMiss.mileageUsed }),
          ...(workerMiss.isInferredMileage !== undefined && {
            isInferredMileage: workerMiss.isInferredMileage,
          }),
          // Item 72 — the Cox tokens we actually sent, so a miss can be triaged
          // without re-deriving them from logs.
          ...(workerMiss.lookupMake !== undefined && { lookupMake: workerMiss.lookupMake }),
          ...(workerMiss.lookupModel !== undefined && { lookupModel: workerMiss.lookupModel }),
          ...(workerMiss.lookupTrim !== undefined && { lookupTrim: workerMiss.lookupTrim }),
        });
        log(
          "valuation.miss",
          { missing_reason: workerMiss.reason, method: workerMiss.method, kpi: true },
          listingCtx,
        );

        // Item 72 — queue a second identity attempt outside the batch deadline.
        if (
          workerMiss.reason === "cox_no_data" &&
          !listing.vin &&
          workerMiss.lookupModel &&
          workerMiss.lookupTrim &&
          !llmResolutionForRetry?.reusedPriorDecision
        ) {
          retryCandidates.push({
            normalizedListingId: normResult.id,
            ...(vcId && { vehicleCandidateId: vcId }),
            listing,
            llmText: {
              description: llmTextForRetry?.description ?? undefined,
              condition: llmTextForRetry?.condition ?? undefined,
              location: llmTextForRetry?.location ?? undefined,
              listingMileage: llmTextForRetry?.listingMileage ?? undefined,
            },
            rejectedModel: workerMiss.lookupModel,
            rejectedStyle: workerMiss.lookupTrim,
            rejectedAliasMake: resolvedAliasMake,
          });
        }

        // Item 72 action 8 — re-price after Manheim 429; identity already resolved.
        if (
          workerMiss.reason === "cox_rate_limited" &&
          !listing.vin &&
          llmResolutionForRetry
        ) {
          rateLimitRetryCandidates.push({
            normalizedListingId: normResult.id,
            ...(vcId && { vehicleCandidateId: vcId }),
            listing,
            llmResolution: llmResolutionForRetry,
            llmText: {
              description: llmTextForRetry?.description ?? undefined,
              condition: llmTextForRetry?.condition ?? undefined,
              location: llmTextForRetry?.location ?? undefined,
              listingMileage: llmTextForRetry?.listingMileage ?? undefined,
            },
          });
        }
      } catch (err) {
        logError("valuation", "ingest.miss_snapshot_failed", err, listingCtx);
      }
    }

    if (mmrResult) {
      try {
        await withRetry(() =>
          writeValuationSnapshot(db, {
            normalizedListingId: normResult.id,
            vehicleCandidateId: vcId,
            listing,
            valuation: fromMmrResult(mmrResult!),
          }),
        );
        log(
          "valuation.fetched",
          { mmr_value: mmrResult.mmrValue, confidence: mmrResult.confidence, kpi: true },
          listingCtx,
        );
        await applyCoxIdentityFromMmr(db, normResult.id, mmrResult, listingCtx);
      } catch (err) {
        logError("valuation", "ingest.snapshot_failed", err, listingCtx);
        try {
          await writeDeadLetter(db, env, {
            source,
            region,
            run_id,
            item_index: i,
            reason_code: "valuation_snapshot_failed",
            payload: { normalizedListingId: normResult.id, mmrValue: mmrResult.mmrValue },
            error_message: err instanceof Error ? err.message : String(err),
          });
        } catch {
          /* never throws */
        }
      }

      if (
        getValuationLookupMode(env) === "worker" &&
        mmrResult.method === "year_make_model" &&
        mmrResult.normalizationConfidence !== undefined &&
        vcId
      ) {
        try {
          await writeVehicleEnrichment(db, {
            vehicleCandidateId: vcId,
            enrichmentSource: "mmr_normalization",
            enrichmentType: "normalization",
            payload: {
              raw_make: listing.make ?? null,
              raw_model: listing.model ?? null,
              raw_trim: listing.trim ?? null,
              lookup_make: mmrResult.lookupMake ?? null,
              lookup_model: mmrResult.lookupModel ?? null,
              lookup_trim: mmrResult.lookupTrim ?? null,
              normalization_confidence: mmrResult.normalizationConfidence,
              trim_sent_to_worker: false,
            },
          });
        } catch (err) {
          logError("valuation", "ingest.normalization_enrichment_failed", err, listingCtx);
        }
      }

      // finishPricedListing does this once it knows the seller.
      const maxbuyBody = mmrFirst
        ? null
        : buildIngestMaxbuyEvaluateBody({ normalizedListingId: normResult.id, listing, mmrResult });
      if (maxbuyBody) {
        scheduleIngestMaxbuyEvaluate(execCtx, env, maxbuyBody);
      }
    }

    const lead = mmrFirst
      ? await finishPricedListing(finishInput(normResult.id, vcId, listing, freeSeller, mmrResult, loopDeadline))
      : await scoreAndCreateLead({
          db,
          env,
          region,
          normalizedListingId: normResult.id,
          ...(vcId && { vehicleCandidateId: vcId }),
          listing,
          mmrResult,
          rules: await loadRules(),
          leadRule: "grade",
          ctx: listingCtx,
        });
    if (lead.created) createdLeads++;
    if (lead.excellentLead) excellentLeads.push(lead.excellentLead);

    rawInserted++;
  }

  const retryPhotoDeadline = Date.now() + RETRY_PHOTO_BUDGET_MS;
  const onPriced: OnRetryPriced | undefined = mmrFirst
    ? async ({ normalizedListingId, vehicleCandidateId, listing }, mmrResult) => {
        const freeSeller = freeSellerByListing.get(normalizedListingId) ?? null;
        await finishPricedListing(
          finishInput(normalizedListingId, vehicleCandidateId, listing, freeSeller, mmrResult, retryPhotoDeadline),
        );
      }
    : undefined;

  // Item 72 — the second identity attempt runs after the loop, outside the
  // batch deadline. Inline it never fired: ingest already uses its full budget
  // and truncates, so the headroom check rejected every candidate.
  if (retryCandidates.length > 0) {
    execCtx.waitUntil(
      runCoxNoDataRetryPass({
        db,
        env,
        execCtx,
        candidates: retryCandidates,
        ctx,
        ...(onPriced && { onPriced }),
      }).catch((err) => {
        logError("valuation", "ingest.cox_no_data_retry_pass_failed", err, ctx);
      }),
    );
  }

  if (rateLimitRetryCandidates.length > 0) {
    execCtx.waitUntil(
      runMmrRateLimitRetryPass({
        db,
        env,
        execCtx,
        candidates: rateLimitRetryCandidates,
        ctx,
        ...(onPriced && { onPriced }),
      }).catch((err) => {
        logError("valuation", "ingest.mmr_rate_limit_retry_pass_failed", err, ctx);
      }),
    );
  }

  return {
    processed: rawInserted,
    rejected,
    created_leads: createdLeads,
    truncated,
    items_skipped: itemsSkipped,
    excellentLeads,
    cachedRules,
  };
}

export function chunkIngestItems<T>(items: T[], chunkSize: number = INGEST_CHUNK_SIZE): T[][] {
  if (chunkSize < 1) throw new Error("chunkSize must be >= 1");
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}
