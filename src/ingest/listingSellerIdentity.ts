import type { NormalizedListingInput } from "../types/domain";
import { parseFacebookItem, type AdapterContext } from "../sources/facebook";

export type StoredSeller = {
  listingId?: string | null;
  sellerUrl: string | null;
  sellerName: string | null;
};

/**
 * Item 74 — payload seller wins per field; empty Facebook slots reuse the
 * row we already enriched. A name-only payload must not drop a stored profile
 * URL. Facebook cards with no seller URL still land on the sheet (§76) with
 * Seller unchecked; blocked profile URLs stay hidden.
 */
export function resolveListingSeller(
  payload: { sellerUrl?: string | null; sellerName?: string | null },
  stored?: StoredSeller | null,
): StoredSeller {
  const payloadUrl = payload.sellerUrl?.trim() || null;
  const payloadName = payload.sellerName?.trim() || null;
  const storedUrl = stored?.sellerUrl?.trim() || null;
  const storedName = stored?.sellerName?.trim() || null;
  return {
    sellerUrl: payloadUrl || storedUrl,
    sellerName: payloadName || storedName,
  };
}

/** Mutate listing seller fields so blocked-seller + §71 + upsert all see the same identity. */
export function applyResolvedSeller<T extends { sellerUrl?: string; sellerName?: string }>(
  listing: T,
  stored?: StoredSeller | null,
): T {
  const resolved = resolveListingSeller(listing, stored);
  if (resolved.sellerUrl) listing.sellerUrl = resolved.sellerUrl;
  else delete listing.sellerUrl;
  if (resolved.sellerName) listing.sellerName = resolved.sellerName;
  else delete listing.sellerName;
  return listing;
}

export function collectFacebookListingUrls(
  items: readonly unknown[],
  adapterCtx: AdapterContext,
): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const parsed = parseFacebookItem(item, adapterCtx);
    if (!parsed.ok) continue;
    const url = parsed.listing.url;
    if (!url || seen.has(url)) continue;
    seen.add(url);
    urls.push(url);
  }
  return urls;
}

/** Every seller profile URL in the batch, after stored sellers fill the blanks. */
export function collectFacebookSellerUrls(
  items: readonly unknown[],
  adapterCtx: AdapterContext,
  storedSellersByUrl?: ReadonlyMap<string, StoredSeller> | null,
): string[] {
  const urls = new Set<string>();
  for (const item of items) {
    const parsed = parseFacebookItem(item, adapterCtx);
    if (!parsed.ok) continue;
    const stored = storedSellerForListing(parsed.listing, storedSellersByUrl);
    const { sellerUrl } = resolveListingSeller(parsed.listing, stored);
    if (sellerUrl) urls.add(sellerUrl);
  }
  return [...urls];
}

export function storedSellerForListing(
  listing: Pick<NormalizedListingInput, "url">,
  storedSellersByUrl?: ReadonlyMap<string, StoredSeller> | null,
): StoredSeller | null {
  if (!storedSellersByUrl) return null;
  return storedSellersByUrl.get(listing.url) ?? null;
}
