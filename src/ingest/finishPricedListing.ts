/**
 * MMR-first ingest, after the MMR lookup (ADR 0006). The main loop and both retry
 * passes end here, so a car priced on a retry gets its seller check and its lead
 * like any other. The scraper sends each car once: there is no second chance.
 *
 *   No MMR          -> save the seller type from the free checks. No lead.
 *   At or over MMR  -> same. No paid check.
 *   Under MMR       -> photo check if the seller is still unknown, then a lead.
 */
import type { Env } from "../types/env";
import type { BuyBoxRule, NormalizedListingInput } from "../types/domain";
import type { SupabaseClient } from "../persistence/supabase";
import type { MmrResult } from "../valuation/mmr";
import { withRetry } from "../persistence/retry";
import {
  countLiveFacebookListingsForSellerUrl,
  isRepeatSellerDealer,
  upsertBlockedSeller,
} from "../persistence/blockedSellers";
import { saveSellerClassifyCache } from "../persistence/sellerClassifyCache";
import { saveListingSellerType, type SellerDecision } from "../persistence/sellerTypes";
import { classifyListingSeller, shouldAutoRejectDealer } from "../valuation/classifyListingSeller";
import { SELLER_CLASSIFY_TIMEOUT_MS } from "../llm/sellerClassifyClient";
import type { SellerClassification } from "./dealerHeuristics";
import { buildIngestMaxbuyEvaluateBody, scheduleIngestMaxbuyEvaluate } from "./ingestMaxbuyEvaluate";
import { scoreAndCreateLead, type LeadResult } from "./scoreAndCreateLead";
import { log, logError, type LogContext } from "../logging/logger";

export type FinishPricedListingInput = {
  db: SupabaseClient;
  env: Env;
  execCtx: ExecutionContext;
  region: string;
  normalizedListingId: string;
  vehicleCandidateId?: string;
  listing: NormalizedListingInput;
  mmrResult: MmrResult | null;
  /** What the free checks said. Null when they did not settle it. */
  freeSeller: SellerDecision | null;
  cachedClassification: SellerClassification | null;
  /** No photo check starts unless it can end before this time. The lead is saved either way. */
  photoDeadline: number;
  loadRules: () => Promise<BuyBoxRule[]>;
  ctx: LogContext;
};

/** Called by a retry pass for each car it prices. Without it, the pass only saves the MMR. */
export type OnRetryPriced = (
  candidate: {
    normalizedListingId: string;
    vehicleCandidateId?: string;
    listing: NormalizedListingInput;
  },
  mmrResult: MmrResult,
) => Promise<void>;

const NO_LEAD: LeadResult = { created: false, excellentLead: null };
const UNKNOWN: SellerDecision = { sellerType: "unknown", source: null, confidence: null };

export function isUnderMmr(price: number | undefined, mmrValue: number | undefined): boolean {
  return price !== undefined && price > 0 && mmrValue !== undefined && price < mmrValue;
}

export async function finishPricedListing(input: FinishPricedListingInput): Promise<LeadResult> {
  const { db, env, execCtx, listing, mmrResult, normalizedListingId, ctx } = input;
  const underMmr = isUnderMmr(listing.price, mmrResult?.mmrValue);

  let seller = input.freeSeller;
  if (!seller && (underMmr || !mmrResult)) seller = await checkRepeatSeller(input);
  if (!seller && underMmr) seller = await checkPhotos(input);
  const decided = seller ?? UNKNOWN;
  const isDealer = decided.sellerType === "dealer";

  try {
    await withRetry(() => saveListingSellerType(db, normalizedListingId, decided));
  } catch (err) {
    logError("persistence", "ingest.seller_type_save_failed", err, ctx);
  }
  log(
    "ingest.seller_type",
    {
      seller_type: decided.sellerType,
      source: decided.source,
      confidence: decided.confidence,
      has_mmr: mmrResult !== null,
      under_mmr: underMmr,
      kpi: true,
    },
    ctx,
  );

  if (mmrResult && (underMmr || !isDealer)) {
    const body = buildIngestMaxbuyEvaluateBody({ normalizedListingId, listing, mmrResult });
    if (body) scheduleIngestMaxbuyEvaluate(execCtx, env, body);
  }
  if (!underMmr) return NO_LEAD;

  const lead = await scoreAndCreateLead({
    db,
    env,
    region: input.region,
    normalizedListingId,
    ...(input.vehicleCandidateId && { vehicleCandidateId: input.vehicleCandidateId }),
    listing,
    mmrResult,
    rules: await input.loadRules(),
    // The price made it a lead. The grade is only a label here.
    leadRule: "always",
    ctx,
  });
  // Alerts stay Individuals only.
  return isDealer ? { ...lead, excellentLead: null } : lead;
}

async function checkRepeatSeller(input: FinishPricedListingInput): Promise<SellerDecision | null> {
  const { db, listing, region, ctx } = input;
  if (!listing.sellerUrl) return null;

  let listingCount = 0;
  try {
    listingCount = await countLiveFacebookListingsForSellerUrl(db, listing.sellerUrl, listing.url);
  } catch (err) {
    logError("persistence", "ingest.seller_listing_count_failed", err, ctx);
  }
  if (!isRepeatSellerDealer(listingCount)) return null;

  try {
    await upsertBlockedSeller(db, {
      source: listing.source,
      region,
      sellerUrl: listing.sellerUrl,
      sellerName: listing.sellerName,
      reason: "dealer",
      listingCount,
    });
  } catch (err) {
    logError("persistence", "ingest.known_dealer_save_failed", err, ctx);
  }
  return { sellerType: "dealer", source: "repeat_seller", confidence: null };
}

async function checkPhotos(input: FinishPricedListingInput): Promise<SellerDecision | null> {
  const { db, env, listing, ctx } = input;
  if (env.SELLER_CLASSIFY_ENABLED !== "true") return null;

  let result: SellerClassification;
  try {
    result = await classifyListingSeller(listing, env, {
      allowLlm: Date.now() + SELLER_CLASSIFY_TIMEOUT_MS < input.photoDeadline,
      cached: input.cachedClassification,
    });
  } catch (err) {
    logError("valuation", "ingest.seller_photo_check_failed", err, ctx);
    return null;
  }
  // Wording alone was already judged by the free checks.
  if (result.source === "heuristic") return null;

  if (result.source === "llm") {
    try {
      await saveSellerClassifyCache(db, {
        source: listing.source,
        listingUrl: listing.url,
        classification: result,
      });
    } catch (err) {
      logError("persistence", "ingest.seller_classify_cache_write_failed", err, ctx);
    }
  }
  const unsureDealer = result.sellerType === "dealer" && !shouldAutoRejectDealer(result);
  return {
    sellerType: unsureDealer ? "unknown" : result.sellerType,
    source: "photo",
    confidence: result.confidence,
  };
}
