/**
 * The seller checks every car gets in MMR-first ingest. They cost nothing beyond
 * a small database read, and they never drop a car.
 */
import type { NormalizedListingInput } from "../types/domain";
import type { SupabaseClient } from "../persistence/supabase";
import { isBlockedSeller, type BlockedSellerLookup } from "../persistence/blockedSellers";
import { matchRepeatedListingContact } from "../persistence/listingContactKeys";
import { loadStoredSellersByListingUrls } from "../persistence/normalizedListings";
import { moveListingsToDealer, type SellerDecision } from "../persistence/sellerTypes";
import { readScraperVehicle } from "../apify/scraperVehicle";
import { classifyListingSellerHeuristic, shouldAutoRejectDealer } from "./dealerHeuristics";
import { logError, type LogContext } from "../logging/logger";

function dealer(
  source: SellerDecision["source"],
  extra: Pick<SellerDecision, "dealershipName"> & { confidence?: number } = {},
): SellerDecision {
  return { sellerType: "dealer", source, confidence: null, ...extra };
}

/** Null when none of them settled it. */
export async function runFreeSellerChecks(params: {
  db: SupabaseClient;
  item: unknown;
  listing: NormalizedListingInput;
  knownDealers: BlockedSellerLookup | null;
  checkWording: boolean;
  ctx: LogContext;
}): Promise<SellerDecision | null> {
  const { db, item, listing, knownDealers, checkWording, ctx } = params;
  const isFacebook = listing.source === "facebook";

  // Always runs, even when the seller is already known: it records this car's own
  // phone and text, which later cars are compared with.
  const contact = isFacebook ? await checkRepeatedContact(db, listing, ctx) : null;

  const scraped = isFacebook ? readScraperVehicle(item) : null;
  const dealershipName = scraped?.dealershipName ?? null;

  if (knownDealers && isBlockedSeller(knownDealers, listing.sellerUrl)) {
    return dealer("known_dealer", { dealershipName });
  }
  if (scraped?.dealership) return dealer("scraper_dealership", { dealershipName });
  if (checkWording) {
    const wording = classifyListingSellerHeuristic(listing);
    if (shouldAutoRejectDealer(wording)) return dealer("heuristic", { confidence: wording.confidence });
  }
  return contact;
}

async function checkRepeatedContact(
  db: SupabaseClient,
  listing: NormalizedListingInput,
  ctx: LogContext,
): Promise<SellerDecision | null> {
  try {
    const hit = await matchRepeatedListingContact(db, {
      listingUrl: listing.url,
      vin: listing.vin,
      title: listing.title,
      description: listing.description,
    });
    if (!hit) return null;
    try {
      const others = await loadStoredSellersByListingUrls(db, listing.source, hit.otherListingUrls);
      await moveListingsToDealer(db, [...others.values()].map((row) => row.listingId), hit.source);
    } catch (err) {
      logError("persistence", "ingest.contact_repeat_move_failed", err, ctx);
    }
    return dealer(hit.source);
  } catch (err) {
    logError("persistence", "ingest.contact_key_match_failed", err, ctx);
    return null;
  }
}
