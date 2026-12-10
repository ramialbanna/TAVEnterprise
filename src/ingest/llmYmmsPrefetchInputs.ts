import {
  extractLlmListingTextFromIngestItem,
  mergeLlmListingTextContext,
} from "../llm/listingTextContext";
import { parseFacebookItem, type AdapterContext } from "../sources/facebook";
import { parseCraigslistItem } from "../sources/craigslist";
import { isYearBelowValuationFloor } from "../valuation/valuationEligibility";
import type { NormalizedListingInput } from "../types/domain";
import type { LlmYmmsResolutionInput } from "../valuation/resolveListingWithLLM";
import {
  isBlockedSeller,
  type BlockedSellerLookup,
} from "../persistence/blockedSellers";
import {
  applyResolvedSeller,
  storedSellerForListing,
  type StoredSeller,
} from "./listingSellerIdentity";
import {
  classifyListingSellerHeuristic,
  shouldAutoRejectDealer,
} from "./dealerHeuristics";
import { listingHasSalvageOrRebuiltTitle } from "./listingTitleStatus";
import { listingIsIneligibleVehicle } from "./listingVehicleEligibility";
import { matchSpanishListing } from "./spanishListing";
import { readScraperVehicle } from "../apify/scraperVehicle";
import {
  loadLatestPaidLlmDecisions,
  loadListingIdsByUrls,
} from "../persistence/llmYmmsDecisions";
import type { SupabaseClient } from "../persistence/supabase";
import { logError } from "../logging/logger";

/**
 * Item 60 — build Claude Y/M/M/S input from raw ingest item + parsed listing.
 *
 * A clean scraper make/model (§81) still goes to Claude. It names the model,
 * not the Cox style, and skipping Claude on it took the hit rate from ~90% to
 * ~77% (§72, 2026-10-21).
 */
export function buildLlmYmmsResolutionInput(
  item: unknown,
  listing: NormalizedListingInput,
): LlmYmmsResolutionInput {
  const textContext = mergeLlmListingTextContext(
    extractLlmListingTextFromIngestItem(item),
    listing,
  );

  return {
    year: listing.year!,
    make: listing.make!,
    model: listing.model!,
    trim: listing.trim,
    title: listing.title,
    price: listing.price,
    listingUrl: listing.url,
    ...textContext,
  };
}

/**
 * Stamp the latest paid decision onto each prefetch input. A failure leaves
 * the inputs alone, so ingest still calls Claude instead of dropping the car.
 */
export async function attachPriorYmmsDecisions(
  db: SupabaseClient,
  source: string,
  inputs: Map<number, LlmYmmsResolutionInput>,
): Promise<void> {
  const urls = [...inputs.values()].map((input) => input.listingUrl?.trim() || "").filter(Boolean);
  if (urls.length === 0) return;
  try {
    const idsByUrl = await loadListingIdsByUrls(db, source, urls);
    const decisions = await loadLatestPaidLlmDecisions(db, [...idsByUrl.values()]);
    for (const input of inputs.values()) {
      const listingId = input.listingUrl ? idsByUrl.get(input.listingUrl) : undefined;
      const prior = listingId ? decisions.get(listingId) : undefined;
      if (prior) input.priorDecision = prior;
    }
  } catch (err) {
    logError("persistence", "ingest.prior_ymms_decision_load_failed", err);
  }
}

/**
 * Item 57 §6 / item 60 / item 67 — pure pre-pass: which batch indices need a
 * prefetched Claude Y/M/M/S call (Facebook or Craigslist, no VIN, Y/M/M present).
 */
export function buildLlmYmmsPrefetchInputs(
  items: readonly unknown[],
  source: string,
  adapterCtx: AdapterContext,
  blockedSellerLookup?: BlockedSellerLookup | null,
  opts?: {
    skipHeuristicDealers?: boolean;
    /** MMR-first ingest prices dealer cars too, so they need a name like any other. */
    keepDealers?: boolean;
    storedSellersByUrl?: ReadonlyMap<string, StoredSeller> | null;
  },
): Map<number, LlmYmmsResolutionInput> {
  const inputs = new Map<number, LlmYmmsResolutionInput>();
  if (source !== "facebook" && source !== "craigslist") return inputs;

  items.forEach((item, i) => {
    const parsed =
      source === "craigslist"
        ? parseCraigslistItem(item, adapterCtx)
        : parseFacebookItem(item, adapterCtx);
    if (!parsed.ok) return;
    const { listing } = parsed;
    applyResolvedSeller(listing, storedSellerForListing(listing, opts?.storedSellersByUrl));
    if (listingHasSalvageOrRebuiltTitle({ title: listing.title, description: listing.description })) {
      return;
    }
    if (
      listingIsIneligibleVehicle({
        make: listing.make,
        model: listing.model,
        title: listing.title,
        description: listing.description,
      })
    ) {
      return;
    }
    // Nominated ads wait for the language call in the item loop. A Spanish ad
    // should not pay for a style lookup first. An English confirmation still
    // gets that lookup when the item is processed.
    if (matchSpanishListing({ title: listing.title, description: listing.description })) {
      return;
    }
    if (
      !opts?.keepDealers &&
      blockedSellerLookup &&
      isBlockedSeller(blockedSellerLookup, listing.sellerUrl, listing.sellerName)
    ) {
      return;
    }
    if (
      !opts?.keepDealers &&
      opts?.skipHeuristicDealers &&
      shouldAutoRejectDealer(
        classifyListingSellerHeuristic({
          title: listing.title,
          description: listing.description,
          sellerName: listing.sellerName,
        }),
      )
    ) {
      return;
    }
    if (listing.vin) return;
    if (!opts?.keepDealers && readScraperVehicle(item).dealership) return;
    if (listing.year === undefined || !listing.make || !listing.model) return;
    if (isYearBelowValuationFloor(listing.year)) return;

    inputs.set(i, buildLlmYmmsResolutionInput(item, listing));
  });

  return inputs;
}
