import type { SellerType } from "../ingest/dealerHeuristics";
import type { SupabaseClient } from "./supabase";

/** Which check decided. `buyer` is a person, and no automatic check may change it. */
export type SellerTypeSource =
  | "known_dealer"
  | "scraper_dealership"
  | "heuristic"
  | "contact_repeat"
  | "buyer_contact"
  | "repeat_seller"
  | "photo"
  | "buyer";

export type SellerDecision = {
  sellerType: SellerType;
  /** Null when no check settled it. */
  source: SellerTypeSource | null;
  confidence: number | null;
  dealershipName?: string | null;
};

const NOT_SET_BY_A_PERSON = "seller_type_source.is.null,seller_type_source.neq.buyer";

/**
 * Save who is selling a car (columns from migration 0088). A person's choice is
 * never changed, and `unknown` never replaces an earlier answer.
 */
export async function saveListingSellerType(
  db: SupabaseClient,
  listingId: string,
  decision: SellerDecision,
): Promise<void> {
  const update = db
    .from("normalized_listings")
    .update({
      seller_type: decision.sellerType,
      seller_type_source: decision.source,
      seller_type_confidence: decision.confidence,
      ...(decision.dealershipName && { dealership_name: decision.dealershipName }),
      seller_type_at: new Date().toISOString(),
    })
    .eq("id", listingId);
  const { error } =
    decision.sellerType === "unknown"
      ? await update.is("seller_type", null)
      : await update.or(NOT_SET_BY_A_PERSON);
  if (error) throw error;
}

/**
 * A repeated phone or ad text showed these earlier cars are a dealer's too. They
 * move to Dealerships, except cars someone has claimed or been assigned.
 */
export async function moveListingsToDealer(
  db: SupabaseClient,
  listingIds: readonly string[],
  source: SellerTypeSource,
): Promise<void> {
  const ids = [...new Set(listingIds)];
  if (ids.length === 0) return;

  const [workflows, leads] = await Promise.all([
    db
      .from("opportunity_workflow")
      .select("normalized_listing_id")
      .in("normalized_listing_id", ids)
      .or("assigned_to_user_id.not.is.null,claimed_by_user_id.not.is.null"),
    db
      .from("leads")
      .select("normalized_listing_id")
      .in("normalized_listing_id", ids)
      .not("assigned_to", "is", null),
  ]);
  if (workflows.error) throw workflows.error;
  if (leads.error) throw leads.error;

  const taken = new Set(
    [...(workflows.data ?? []), ...(leads.data ?? [])].map(
      (row) => (row as { normalized_listing_id: string }).normalized_listing_id,
    ),
  );
  const free = ids.filter((id) => !taken.has(id));
  if (free.length === 0) return;

  const { error } = await db
    .from("normalized_listings")
    .update({
      seller_type: "dealer",
      seller_type_source: source,
      seller_type_confidence: null,
      seller_type_at: new Date().toISOString(),
    })
    .in("id", free)
    .or(NOT_SET_BY_A_PERSON);
  if (error) throw error;
}
