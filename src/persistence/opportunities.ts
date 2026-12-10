import { listingMirrorPhotoUrls } from "../apify/listingMedia";
import type { CatalogMatchSuggestion } from "../valuation/resolveListingToCatalog";
import type { SupabaseClient } from "./supabase";
import { getCatalogMatchSuggestions } from "./catalogMatchSuggestions";
import {
  buildListingStyleAliasKey,
  upsertMmrStyleAlias,
} from "./mmrStyleAliases";
import { buildListingDiagnostics } from "./ingestRuns";
import { resolveOpportunityStyle } from "./opportunityStyle";
import { computeDealScore } from "../scoring/deal";
import type { AppUser } from "./users";
import {
  fetchOpportunityQueueRows,
  type ManualSubmissionContext,
  type OpportunitySide,
} from "./opportunityQueueRows";
import {
  isBlockedSellerOpportunity,
  loadBlockedSellerLookup,
  type BlockedSellerLookup,
} from "./blockedSellers";
import {
  fetchWorkflowMap,
  isActiveClaim,
  isSuppressedFromActiveQueue,
  listOpportunityActions,
  writeOpportunityAction,
  OpportunityWorkflowError,
  SUPPRESSED_QUEUE_STATUSES,
  type OpportunityActionRecord,
  type WorkflowDisplayContext,
} from "./opportunityWorkflow";

/**
 * Read-only persistence for v2 Opportunities (`GET /app/opportunities[/:id]`).
 * Assembles a buyer-facing read model from leads, normalized listings, valuations,
 * and vehicle candidates — no writes, no workflow mutations.
 */

export type OpportunityType = "lead" | "near_miss" | "manual_submission" | "scraper_review";

/** Compact summary of the latest MaxBuy recommendation for a listing (P8 — queue badge). */
export interface MaxbuySummary {
  recommendationId: string;
  verdict: "STRONG_BUY" | "BUY" | "REVIEW" | "PASS";
  recommendedMaxBuy: number;
  dataStrength: "low" | "medium" | "high";
  evaluatedAt: string;
}

export interface OpportunityEstimateFlags {
  mileage: boolean;
  style: boolean;
  mmr: boolean;
}

export interface OpportunityRow {
  id: string;
  type: OpportunityType;
  badges: string[];
  source: string;
  region: string | null;
  sourceRunId: string | null;
  /** True once the TAV-owned Facebook scraper has sent this listing (migration 0084). Sticky. */
  fromTavScraper: boolean;
  normalizedListingId: string;
  vehicleCandidateId: string | null;
  leadId: string | null;
  title: string;
  year: number | null;
  make: string | null;
  model: string | null;
  style: string | null;
  vin: string | null;
  price: number | null;
  mmrValue: number | null;
  spread: number | null;
  finalScore: number | null;
  grade: string | null;
  status: string | null;
  submittedBy: string | null;
  assignedTo: string | null;
  assignedCloserName: string | null;
  claimedBy: string | null;
  claimedAt: string | null;
  claimExpiresAt: string | null;
  lastEvaluatedBy: string | null;
  lastEvaluatedAt: string | null;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  /** When the lead/submission became an opportunity (lead.created_at or manual submit). */
  receivedAt: string | null;
  /** Seller marketplace post time (`normalized_listings.posted_at` ← Apify `listing_date_ms`). */
  postedAt: string | null;
  seenCount: number | null;
  listingUrl: string | null;
  entryMethod: string | null;
  /** Item 74 — used to hold Facebook cards until seller URL is known, then hide blocked keys. */
  listingSellerName?: string | null;
  listingSellerUrl?: string | null;
  /** Who is selling it (ADR 0006). Null means it arrived before MMR-first ingest. */
  sellerType?: string | null;
  /** `buyer` means a person decided. */
  sellerTypeSource?: string | null;
  dealershipName?: string | null;
  estimateFlags: OpportunityEstimateFlags;
  maxbuySummary: MaxbuySummary | null;
  bodyType: string | null;
  engine: string | null;
  transmission: string | null;
  color: string | null;
  // Contact info (hero right column)
  contactFirstName: string | null;
  contactLastName: string | null;
  contactHomePhone: string | null;
  contactEmail: string | null;
  contactAddress: string | null;
  contactPostalCode: string | null;
  // Salesperson / Appraisal Information (left column of renamed block)
  salesperson: string | null;
  appraiser: string | null;
  // Title Information (right column of renamed block)
  titleOwner: string | null;
  titleStateRegion: string | null;
  lienHolder: string | null;
  lienAccountNumber: string | null;
  lienPayoff: number | null;
  tagOrPlate: string | null;
  tagStateRegion: string | null;
  tagExpiration: string | null;
  certified: boolean;
  extendedWarranty: boolean;
}

export interface OpportunityDetail extends OpportunityRow {
  reasonCodes: string[];
  valuationMissingReason: string | null;
  scoreComponents: unknown | null;
  candidateListingCount: number | null;
  mileage: number | null;
  actions: OpportunityActionRecord[];
  /** Top Cox catalog paths from ingest matcher (item 55 Phase C-b). */
  catalogMatchSuggestions?: CatalogMatchSuggestion[];
  /** Item 62 — marketplace listing mirror (from normalized_listings). */
  listingImages?: string[];
  listingDescription?: string | null;
  listingSellerName?: string | null;
  listingSellerUrl?: string | null;
  listingCity?: string | null;
  listingState?: string | null;
}

export type OpportunitySort =
  | "spread_desc"
  | "score_desc"
  | "last_seen_desc"
  | "received_desc"
  | "posted_desc";

export type OpportunityView =
  | "needs_action"
  | "mine"
  | "worth_a_look"
  | "all"
  | "scraper_review"
  | "flagged_leads";

/** `sql` reads the queue in one call. `legacy` is kept for one release to compare and roll back. */
export type QueueEngine = "sql" | "legacy";

export const DEFAULT_QUEUE_ENGINE: QueueEngine = "sql";

export interface OpportunityListFilter {
  engine?: QueueEngine;
  /** Individuals when not given. */
  side?: OpportunitySide;
  limit: number;
  offset?: number;
  sort?: OpportunitySort;
  view?: OpportunityView;
  /** Required for `view=mine`; used for assignee / active-claim matching. */
  viewerUserId?: string;
  source?: string;
  region?: string;
  type?: OpportunityType;
  grade?: string;
  status?: string;
  /**
   * When true (Worker `SCRAPER_REVIEW_MODE=true`), include recent no-MMR scrapes
   * and soft near-miss economics fails as review-only rows. Lead upsert unchanged.
   */
  scraperReviewMode?: boolean;
}

export interface OpportunityListPage {
  items: OpportunityRow[];
  total: number;
  offset: number;
}

/** Tab badges + "new today" — one Worker pass, no 1,500-row MaxBuy hydrate. */
export interface OpportunityViewCounts {
  needs_action: number;
  mine: number;
  worth_a_look: number;
  scraper_review: number;
  flagged_leads: number;
  all: number;
  new_today: number;
}

/** Closers sit in Texas — "new today" is the America/Chicago calendar day. */
export const QUEUE_COUNT_TIME_ZONE = "America/Chicago";

/** Minimum spread ($) for `view=worth_a_look`. */
export const WORTH_A_LOOK_MIN_SPREAD = 1_000;

/** Max age (days since last seen) for `view=worth_a_look`. */
export const WORTH_A_LOOK_MAX_STALE_DAYS = 7;

/** Claim window ending within this many ms counts as needs-action. */
export const CLAIM_EXPIRING_SOON_MS = 4 * 60 * 60 * 1000;

/** Unworked Needs action rows stay on the sheet for this age. Enrich is a separate 1h window. */
export const NEEDS_ACTION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Max age of `first_seen_at` for scraper-review inclusion (item 55).
 * Temporarily 120h (was 48) so item-56 Apify outage backfill (2026-07-11→13)
 * with original Received timestamps still appears in Scraper review.
 */
export const SCRAPER_REVIEW_WINDOW_HOURS = 120;

export const SCRAPER_REVIEW_WINDOW_MS = SCRAPER_REVIEW_WINDOW_HOURS * 60 * 60 * 1000;

/** Unprocessed Leads tab — hide pre-2011 inventory (weak catalog + no MMR path). */
export const SCRAPER_REVIEW_MIN_YEAR = 2011;

export function isScraperReviewYearEligible(year: number | null): boolean {
  return year !== null && year >= SCRAPER_REVIEW_MIN_YEAR;
}

/** Badge applied to review-only rows so production views can exclude them. */
export const SCRAPER_REVIEW_BADGE = "Scraper review";

export const NO_MMR_BADGE = "No MMR";

export interface ScraperReviewMapOptions {
  enabled: boolean;
  windowMs?: number;
  now?: Date;
}

const LISTING_COLUMNS =
  "id, source, source_run_id, region, title, year, make, model, trim, vin, price, mileage, listing_url, entry_method, first_seen_at, last_seen_at, posted_at, scrape_count, price_changed, mileage_changed, freshness_status, body_type, engine, transmission, exterior_color, contact_first_name, contact_last_name, contact_home_phone, contact_email, contact_address, contact_postal_code, salesperson, appraiser, title_owner, title_state_region, lien_holder, lien_account_number, lien_payoff, tag_or_plate, tag_state_region, tag_expiration, certified, extended_warranty, images, description, seller_type, seller_type_source, dealership_name, seller_name, seller_url, city, state, tav_scraper_seen_at";

/** Queue list/count — skip listing images + description (detail-only, huge over 1,500 rows). */
const QUEUE_LISTING_COLUMNS =
  "id, source, source_run_id, region, title, year, make, model, trim, vin, price, mileage, listing_url, entry_method, first_seen_at, last_seen_at, posted_at, scrape_count, price_changed, mileage_changed, freshness_status, body_type, engine, transmission, exterior_color, contact_first_name, contact_last_name, contact_home_phone, contact_email, contact_address, contact_postal_code, salesperson, appraiser, title_owner, title_state_region, lien_holder, lien_account_number, lien_payoff, tag_or_plate, tag_state_region, tag_expiration, certified, extended_warranty, seller_type, seller_type_source, dealership_name, seller_name, seller_url, city, state, tav_scraper_seen_at";

/** Freshness values that must not appear in the buyer queue (OQ-002). */
const SUPPRESSED_FRESHNESS = new Set(["stale_confirmed", "removed"]);

/**
 * First-pass near-miss gate: MMR-hit listings that did not become leads (pass grade)
 * only surface when a buyer could plausibly act — not stale/removed, incomplete YMM,
 * or clearly overpriced vs MMR.
 */
export function isReviewableNearMiss(input: {
  freshnessStatus: string | null;
  price: number | null;
  mmrValue: number | null;
  year: number | null;
  make: string | null;
  model: string | null;
}): boolean {
  if (!isSoftReviewableNearMiss(input)) return false;
  // Same deal ladder as ingest: pass-grade junk is typically asking above MMR (deal score < 25).
  return computeDealScore(input.price!, input.mmrValue!) >= 25;
}

/**
 * Near-miss structural gates without the deal-score ≥ 25 economics floor.
 * Used only when scraper review mode is on to surface overpriced MMR hits for soak.
 */
export function isSoftReviewableNearMiss(input: {
  freshnessStatus: string | null;
  price: number | null;
  mmrValue: number | null;
  year: number | null;
  make: string | null;
  model: string | null;
}): boolean {
  const freshness = input.freshnessStatus ?? "new";
  if (SUPPRESSED_FRESHNESS.has(freshness)) return false;
  if (input.year === null || !input.make?.trim() || !input.model?.trim()) return false;
  if (input.price === null || input.mmrValue === null || input.mmrValue <= 0) return false;
  return true;
}

/** True when `first_seen_at` is within the scraper-review lookback window. */
export function isWithinScraperReviewWindow(
  firstSeenAt: string | null,
  now: Date = new Date(),
  windowMs: number = SCRAPER_REVIEW_WINDOW_MS,
): boolean {
  if (!firstSeenAt) return false;
  const seenMs = new Date(firstSeenAt).getTime();
  if (!Number.isFinite(seenMs)) return false;
  const age = now.getTime() - seenMs;
  return age >= 0 && age <= windowMs;
}

/**
 * No-MMR scrape eligible for the temporary scraper-review surface (item 55).
 * Requires identity + non-suppressed freshness; window checked separately.
 */
export function isScraperReviewNoMmrEligible(input: {
  freshnessStatus: string | null;
  year: number | null;
  make: string | null;
  model: string | null;
}): boolean {
  const freshness = input.freshnessStatus ?? "new";
  if (SUPPRESSED_FRESHNESS.has(freshness)) return false;
  if (input.year === null || !input.make?.trim() || !input.model?.trim()) return false;
  if (!isScraperReviewYearEligible(input.year)) return false;
  return true;
}

/** Review-only rows must not appear in Needs action / Mine / Worth a look / All. */
export function isScraperReviewOnly(row: Pick<OpportunityRow, "type" | "badges">): boolean {
  return row.type === "scraper_review" || row.badges.includes(SCRAPER_REVIEW_BADGE);
}

export function matchesScraperReview(
  row: Pick<OpportunityRow, "type" | "badges" | "year">,
): boolean {
  return isScraperReviewOnly(row) && isScraperReviewYearEligible(row.year);
}

const VALUATION_COLUMNS =
  "normalized_listing_id, mmr_value, mileage, missing_reason, vehicle_candidate_id, lookup_trim, normalization_confidence, fetched_at";

const LEAD_COLUMNS =
  "id, normalized_listing_id, vehicle_candidate_id, status, grade, final_score, reason_codes, score_components, mmr_value, assigned_to, assigned_at, lock_expires_at, created_at";

type ListingRow = Record<string, unknown>;
type ValuationRow = Record<string, unknown>;
type LeadRow = Record<string, unknown>;

function asString(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function asNumber(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  return null;
}

function asBoolean(v: unknown): boolean {
  return v === true;
}

function asDate(v: unknown): string | null {
  if (typeof v !== "string") return null;
  // Postgres returns `date` columns as `YYYY-MM-DD` strings.
  return /^\d{4}-\d{2}-\d{2}/.test(v) ? v : null;
}

function computeEstimateFlags(
  listingMileage: number | null,
  valuationMileage: number | null,
  styleEstimated: boolean,
): OpportunityEstimateFlags {
  const mileage = listingMileage === null && valuationMileage !== null;
  const style = styleEstimated;
  const mmr = mileage || style;
  return { mileage, style, mmr };
}

/** Build event badges from listing signals, valuation estimates, and lead context. */
export function buildOpportunityBadges(input: {
  scrapeCount: number;
  priceChanged: boolean;
  mileageChanged: boolean;
  mileageUnknown: boolean;
  hasLead: boolean;
  hasMmr: boolean;
  isManualSubmission: boolean;
  estimateFlags: OpportunityEstimateFlags;
  candidateListingCount: number | null;
  scraperReview?: boolean;
  noMmr?: boolean;
}): string[] {
  const badges: string[] = [];
  if (input.isManualSubmission) badges.push("Manual submission");
  if (input.scraperReview) badges.push(SCRAPER_REVIEW_BADGE);
  if (input.noMmr) badges.push(NO_MMR_BADGE);
  if (input.scrapeCount <= 1) badges.push("First seen");
  else badges.push(`Seen again #${input.scrapeCount - 1}`);
  if (input.priceChanged) badges.push("Price changed");
  if (input.mileageChanged) badges.push("Mileage changed");
  if (input.mileageUnknown) badges.push("Mileage unknown");
  if (input.estimateFlags.mileage) badges.push("Estimated miles");
  if (!input.hasLead && input.hasMmr) badges.push("Near miss");
  return badges;
}

function resolveOpportunityType(
  hasLead: boolean,
  hasMmr: boolean,
  isManualSubmission: boolean,
): OpportunityType | null {
  if (hasLead) return "lead";
  if (isManualSubmission) return "manual_submission";
  if (hasMmr) return "near_miss";
  return null;
}

function resolveReceivedAt(
  lead: LeadRow | null,
  manual: ManualSubmissionContext | null,
  listing: ListingRow,
): string | null {
  const leadCreated = lead ? asString(lead.created_at) : null;
  if (leadCreated) return leadCreated;
  if (manual?.submittedAt) return manual.submittedAt;
  return asString(listing.first_seen_at);
}

function mapToOpportunityRow(
  listing: ListingRow,
  diagnostic: ReturnType<typeof buildListingDiagnostics>[number],
  lead: LeadRow | null,
  candidateListingCount: number | null,
  manual: ManualSubmissionContext | null,
  workflow: WorkflowDisplayContext | null,
  maxbuySummary: MaxbuySummary | null,
  review: ScraperReviewMapOptions = { enabled: false },
): OpportunityRow | null {
  const hasLead = lead !== null;
  const hasMmr = diagnostic.mmr_value !== null;
  const isManualSubmission = manual !== null;
  let type = resolveOpportunityType(hasLead, hasMmr, isManualSubmission);
  let scraperReview = false;
  let noMmr = false;

  const freshnessStatus = asString(listing.freshness_status);
  const year = asNumber(listing.year);
  const make = asString(listing.make);
  const model = asString(listing.model);
  const price = asNumber(listing.price);
  const now = review.now ?? new Date();
  const windowMs = review.windowMs ?? SCRAPER_REVIEW_WINDOW_MS;
  const withinWindow = isWithinScraperReviewWindow(
    asString(listing.first_seen_at),
    now,
    windowMs,
  );

  if (type === "near_miss") {
    const nearMissInput = {
      freshnessStatus,
      price,
      mmrValue: diagnostic.mmr_value,
      year,
      make,
      model,
    };
    if (!isReviewableNearMiss(nearMissInput)) {
      if (
        review.enabled &&
        withinWindow &&
        isScraperReviewYearEligible(year) &&
        isSoftReviewableNearMiss(nearMissInput)
      ) {
        scraperReview = true;
      } else {
        return null;
      }
    }
  } else if (type === null) {
    if (
      review.enabled &&
      withinWindow &&
      isScraperReviewNoMmrEligible({ freshnessStatus, year, make, model })
    ) {
      type = "scraper_review";
      scraperReview = true;
      noMmr = true;
    } else {
      return null;
    }
  }

  const listingMileage = asNumber(listing.mileage);
  const estimateFlags = computeEstimateFlags(
    listingMileage,
    diagnostic.valuation_mileage,
    diagnostic.valuation_style_is_estimated,
  );
  const scrapeCount = asNumber(listing.scrape_count) ?? 1;
  const mmrValue = diagnostic.mmr_value;
  const spread =
    mmrValue !== null && price !== null ? mmrValue - price : null;

  const badges = buildOpportunityBadges({
    scrapeCount,
    priceChanged: listing.price_changed === true,
    mileageChanged: listing.mileage_changed === true,
    mileageUnknown: listingMileage === null,
    hasLead,
    hasMmr,
    isManualSubmission,
    estimateFlags,
    candidateListingCount,
    scraperReview,
    noMmr,
  });

  const assignedTo =
    workflow?.assignedToUserId ?? manual?.assignedToUserId ?? (lead ? asString(lead.assigned_to) : null);
  const assignedCloserName =
    workflow?.assignedCloserName ?? manual?.assignedCloserName ?? null;

  const claimedBy =
    workflow && isActiveClaim(workflow)
      ? workflow.claimedByUserId
      : workflow?.claimedByUserId ??
        (workflow === null && lead ? asString(lead.assigned_to) : null);
  const claimedByName =
    workflow && isActiveClaim(workflow) ? workflow.claimedByName : null;
  const claimedAt =
    workflow && isActiveClaim(workflow)
      ? workflow.claimedAt
      : workflow?.claimedAt ?? (workflow === null && lead ? asString(lead.assigned_at) : null);
  const claimExpiresAt =
    workflow && isActiveClaim(workflow)
      ? workflow.claimExpiresAt
      : workflow?.claimExpiresAt ??
        (workflow === null && lead ? asString(lead.lock_expires_at) : null);

  const workflowStatus = workflow?.status ?? null;
  const leadStatus = lead ? asString(lead.status) : null;
  const status = workflowStatus ?? leadStatus ?? (manual ? "new" : null);

  return {
    id: listing.id as string,
    type,
    badges,
    source: listing.source as string,
    region: asString(listing.region),
    sourceRunId: asString(listing.source_run_id),
    fromTavScraper: asString(listing.tav_scraper_seen_at) !== null,
    normalizedListingId: listing.id as string,
    vehicleCandidateId: diagnostic.vehicle_candidate_id,
    leadId: lead ? (lead.id as string) : null,
    title: (listing.title as string) ?? "",
    year: asNumber(listing.year),
    make: asString(listing.make),
    model: asString(listing.model),
    style: resolveOpportunityStyle(asString(listing.trim), diagnostic.valuation_style),
    vin: asString(listing.vin),
    price,
    mmrValue,
    spread,
    finalScore: lead ? asNumber(lead.final_score) : diagnostic.lead_final_score,
    grade: lead ? asString(lead.grade) : diagnostic.lead_grade,
    status,
    submittedBy: manual?.submittedByName ?? null,
    assignedTo,
    assignedCloserName,
    claimedBy: claimedByName ?? claimedBy,
    claimedAt,
    claimExpiresAt,
    lastEvaluatedBy: workflow?.lastEvaluatedByName ?? workflow?.lastEvaluatedByUserId ?? null,
    lastEvaluatedAt: workflow?.lastEvaluatedAt ?? null,
    firstSeenAt: asString(listing.first_seen_at),
    lastSeenAt: asString(listing.last_seen_at),
    receivedAt: resolveReceivedAt(lead, manual, listing),
    postedAt: asString(listing.posted_at),
    seenCount: scrapeCount,
    listingUrl: asString(listing.listing_url),
    entryMethod: asString(listing.entry_method),
    listingSellerName: asString(listing.seller_name),
    listingSellerUrl: asString(listing.seller_url),
    sellerType: asString(listing.seller_type),
    sellerTypeSource: asString(listing.seller_type_source),
    dealershipName: asString(listing.dealership_name),
    estimateFlags,
    maxbuySummary: maxbuySummary ?? null,
    bodyType: asString(listing.body_type),
    engine: asString(listing.engine),
    transmission: asString(listing.transmission),
    color: asString(listing.exterior_color),
    contactFirstName: asString(listing.contact_first_name),
    contactLastName: asString(listing.contact_last_name),
    contactHomePhone: asString(listing.contact_home_phone),
    contactEmail: asString(listing.contact_email),
    contactAddress: asString(listing.contact_address),
    contactPostalCode: asString(listing.contact_postal_code),
    salesperson: asString(listing.salesperson),
    appraiser: asString(listing.appraiser),
    titleOwner: asString(listing.title_owner),
    titleStateRegion: asString(listing.title_state_region),
    lienHolder: asString(listing.lien_holder),
    lienAccountNumber: asString(listing.lien_account_number),
    lienPayoff: asNumber(listing.lien_payoff),
    tagOrPlate: asString(listing.tag_or_plate),
    tagStateRegion: asString(listing.tag_state_region),
    tagExpiration: asDate(listing.tag_expiration),
    certified: asBoolean(listing.certified),
    extendedWarranty: asBoolean(listing.extended_warranty),
  };
}

function mapToOpportunityDetail(
  row: OpportunityRow,
  listing: ListingRow,
  diagnostic: ReturnType<typeof buildListingDiagnostics>[number],
  lead: LeadRow | null,
  candidateListingCount: number | null,
  actions: OpportunityActionRecord[],
  catalogMatchSuggestions: CatalogMatchSuggestion[] = [],
): OpportunityDetail {
  const reasonCodes = lead?.reason_codes;
  const listingImages = listingMirrorPhotoUrls(
    Array.isArray(listing.images)
      ? (listing.images as unknown[]).filter((u): u is string => typeof u === "string" && u.length > 0)
      : [],
  );
  return {
    ...row,
    reasonCodes: Array.isArray(reasonCodes) ? (reasonCodes as string[]) : [],
    valuationMissingReason: diagnostic.valuation_missing_reason,
    scoreComponents: lead?.score_components ?? diagnostic.lead_score_components ?? null,
    candidateListingCount,
    mileage: asNumber(listing.mileage),
    actions,
    catalogMatchSuggestions,
    listingImages,
    listingDescription: asString(listing.description),
    listingSellerName: asString(listing.seller_name),
    listingSellerUrl: asString(listing.seller_url),
    listingCity: asString(listing.city),
    listingState: asString(listing.state),
  };
}

function applyListFilter(rows: OpportunityRow[], filter: OpportunityListFilter): OpportunityRow[] {
  let out = rows;
  if (filter.type) out = out.filter((r) => r.type === filter.type);
  if (filter.grade) out = out.filter((r) => r.grade === filter.grade);
  if (filter.status) out = out.filter((r) => r.status === filter.status);
  return out;
}

/**
 * Which half of Opportunities a car is on (ADR 0006). Null means neither: a car
 * from before launch whose seller is on the known-dealer list stays hidden.
 */
export function opportunitySide(
  row: Pick<
    OpportunityRow,
    | "source"
    | "sellerType"
    | "sellerTypeSource"
    | "submittedBy"
    | "assignedTo"
    | "claimedBy"
    | "listingSellerUrl"
    | "listingSellerName"
  >,
  lookup: BlockedSellerLookup | null | undefined,
): OpportunitySide | null {
  const sellerType = row.sellerType ?? null;
  // A person's choice wins.
  if (row.sellerTypeSource === "buyer") {
    return sellerType === "dealer" ? "dealer" : "individual";
  }
  // Someone typed this car in, so it must not vanish from their list.
  if (sellerType !== null && row.submittedBy !== null) return "individual";
  if (sellerType === "dealer") return "dealer";

  const knownDealer = isBlockedSellerOpportunity(lookup, {
    source: row.source,
    sellerUrl: row.listingSellerUrl ?? null,
    sellerName: row.listingSellerName ?? null,
  });
  if (!knownDealer) return "individual";
  if (sellerType === null) return null;
  // The seller was recognised after the lead was made. A car in someone's hands stays put.
  return row.assignedTo || row.claimedBy ? "individual" : "dealer";
}

/** Thousands a day, and no one can act on them, so they are kept but not shown. */
function isDealerAtOrOverMmr(row: Pick<OpportunityRow, "leadId" | "submittedBy" | "mmrValue">): boolean {
  return row.leadId === null && row.submittedBy === null && row.mmrValue !== null;
}

function needsActionReceivedAt(
  row: Pick<OpportunityRow, "receivedAt" | "firstSeenAt" | "lastSeenAt">,
): string | null {
  return row.receivedAt ?? row.firstSeenAt ?? row.lastSeenAt;
}

/** True when the opportunity is still within the 24h Needs action sheet window. */
export function isWithinNeedsActionAge(
  row: Pick<OpportunityRow, "receivedAt" | "firstSeenAt" | "lastSeenAt">,
  now: Date = new Date(),
): boolean {
  const raw = needsActionReceivedAt(row);
  if (!raw) return true;
  const received = new Date(raw).getTime();
  if (Number.isNaN(received)) return true;
  return now.getTime() - received <= NEEDS_ACTION_MAX_AGE_MS;
}

export function matchesNeedsAction(
  row: OpportunityRow,
  workflow: WorkflowDisplayContext | null,
  now: Date = new Date(),
): boolean {
  if (isScraperReviewOnly(row)) return false;
  if (isSuppressedFromActiveQueue(row.status)) return false;
  if (workflow && isActiveClaim(workflow) && workflow.claimExpiresAt) {
    const msLeft = new Date(workflow.claimExpiresAt).getTime() - now.getTime();
    if (msLeft > 0 && msLeft <= CLAIM_EXPIRING_SOON_MS) return true;
  }
  if (!isWithinNeedsActionAge(row, now)) return false;
  if (!row.assignedTo) return true;
  if (row.type === "manual_submission" && (row.status === "new" || row.status === null)) {
    return true;
  }
  return false;
}

export function matchesMine(
  row: OpportunityRow,
  workflow: WorkflowDisplayContext | null,
  viewerUserId: string,
): boolean {
  if (isScraperReviewOnly(row)) return false;
  if (isSuppressedFromActiveQueue(row.status)) return false;
  if (row.assignedTo === viewerUserId) return true;
  if (workflow && isActiveClaim(workflow) && workflow.claimedByUserId === viewerUserId) {
    return true;
  }
  return false;
}

export function matchesWorthALook(row: OpportunityRow, now: Date = new Date()): boolean {
  if (isScraperReviewOnly(row)) return false;
  if (isSuppressedFromActiveQueue(row.status)) return false;
  if (row.spread === null || row.spread < WORTH_A_LOOK_MIN_SPREAD) return false;
  if (row.mmrValue === null || row.mmrValue <= 0) return false;
  if (row.lastSeenAt) {
    const ageDays = (now.getTime() - new Date(row.lastSeenAt).getTime()) / (24 * 60 * 60 * 1000);
    if (ageDays > WORTH_A_LOOK_MAX_STALE_DAYS) return false;
  }
  return true;
}

export function matchesFlaggedLeads(row: Pick<OpportunityRow, "status">): boolean {
  return row.status === "bad_lead";
}

function compareOpportunityRows(a: OpportunityRow, b: OpportunityRow, sort: OpportunitySort): number {
  switch (sort) {
    case "spread_desc": {
      const diff = (b.spread ?? Number.NEGATIVE_INFINITY) - (a.spread ?? Number.NEGATIVE_INFINITY);
      return diff !== 0 ? diff : (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? "");
    }
    case "score_desc": {
      const diff =
        (b.finalScore ?? Number.NEGATIVE_INFINITY) - (a.finalScore ?? Number.NEGATIVE_INFINITY);
      return diff !== 0 ? diff : (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? "");
    }
    case "last_seen_desc":
      return (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? "");
    case "received_desc":
      return (b.receivedAt ?? "").localeCompare(a.receivedAt ?? "");
    case "posted_desc":
      return (b.postedAt ?? "").localeCompare(a.postedAt ?? "");
    default:
      return (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? "");
  }
}

/** Ties break on id. Pages load separately, so a loose order could repeat or skip cars. */
export function sortOpportunityRows(
  rows: OpportunityRow[],
  sort: OpportunitySort = "last_seen_desc",
): void {
  rows.sort((a, b) => compareOpportunityRows(a, b, sort) || a.id.localeCompare(b.id));
}

function applyViewFilter(
  rows: OpportunityRow[],
  filter: OpportunityListFilter,
  workflowByListing: Map<string, WorkflowDisplayContext>,
  blockedSellerLookup?: BlockedSellerLookup | null,
  now: Date = new Date(),
): OpportunityRow[] {
  const view = filter.view ?? "all";
  const side = filter.side ?? "individual";

  if (view === "flagged_leads") {
    return rows.filter(
      (row) =>
        matchesFlaggedLeads(row) &&
        (opportunitySide(row, blockedSellerLookup) ?? "individual") === side,
    );
  }

  // Default queue views exclude dismissed / terminal statuses (items 45/47), and
  // pre-launch Facebook whose seller is in `blocked_sellers` (§76): those have no side.
  const active = rows.filter(
    (row) =>
      !isSuppressedFromActiveQueue(row.status) &&
      opportunitySide(row, blockedSellerLookup) === side &&
      !(side === "dealer" && isDealerAtOrOverMmr(row)),
  );

  if (view === "scraper_review") {
    if (!filter.scraperReviewMode) return [];
    return active.filter((row) => matchesScraperReview(row));
  }

  // Production views never include review-only soak rows (item 55).
  const production = active.filter((row) => !isScraperReviewOnly(row));
  if (view === "all") return production;

  return production.filter((row) => {
    const workflow = workflowByListing.get(row.id) ?? null;
    switch (view) {
      case "needs_action":
        return matchesNeedsAction(row, workflow, now);
      case "mine":
        return filter.viewerUserId
          ? matchesMine(row, workflow, filter.viewerUserId)
          : false;
      case "worth_a_look":
        return matchesWorthALook(row, now);
      default:
        return true;
    }
  });
}

const QUEUE_COUNT_DAY_FORMAT = new Intl.DateTimeFormat("en-CA", {
  timeZone: QUEUE_COUNT_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** True when `firstSeenAt` falls on today's America/Chicago calendar date. */
export function isFirstSeenTodayInQueueTz(
  firstSeenAt: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!firstSeenAt) return false;
  const seen = new Date(firstSeenAt);
  if (Number.isNaN(seen.getTime())) return false;
  return QUEUE_COUNT_DAY_FORMAT.format(seen) === QUEUE_COUNT_DAY_FORMAT.format(now);
}

const QUEUE_COUNT_VIEWS: OpportunityView[] = [
  "needs_action",
  "mine",
  "worth_a_look",
  "scraper_review",
  "flagged_leads",
  "all",
];

/** Apply each queue view to already-assembled rows — used by GET /app/opportunities/counts. */
export function countOpportunityViews(
  rows: OpportunityRow[],
  filter: Pick<OpportunityListFilter, "viewerUserId" | "scraperReviewMode" | "side">,
  workflowByListing: Map<string, WorkflowDisplayContext>,
  blockedSellerLookup: BlockedSellerLookup | null | undefined,
  now: Date = new Date(),
): OpportunityViewCounts {
  const counts: OpportunityViewCounts = {
    needs_action: 0,
    mine: 0,
    worth_a_look: 0,
    scraper_review: 0,
    flagged_leads: 0,
    all: 0,
    new_today: 0,
  };
  const base: OpportunityListFilter = {
    limit: 0,
    viewerUserId: filter.viewerUserId,
    scraperReviewMode: filter.scraperReviewMode,
    ...(filter.side && { side: filter.side }),
  };
  for (const view of QUEUE_COUNT_VIEWS) {
    const viewed = applyViewFilter(
      rows,
      { ...base, view },
      workflowByListing,
      blockedSellerLookup,
      now,
    );
    counts[view] = viewed.length;
    if (view === "all") {
      counts.new_today = viewed.filter((row) => isFirstSeenTodayInQueueTz(row.firstSeenAt, now)).length;
    }
  }
  return counts;
}

export function paginateOpportunityRows(
  rows: OpportunityRow[],
  offset: number,
  limit: number,
): OpportunityListPage {
  const safeOffset = Math.max(offset, 0);
  return {
    items: rows.slice(safeOffset, safeOffset + limit),
    total: rows.length,
    offset: safeOffset,
  };
}

/** PostgREST `.in()` URL length — keep UUID batches small. */
const POSTGREST_IN_CHUNK = 120;
/** Active/flagged leads to seed the queue (not a last-seen recency window). */
const QUEUE_LEAD_FETCH = 2000;
/** Recent scrapes for near-miss / scraper-review rows that have no lead yet. */
const RECENT_LISTING_FETCH = 500;
/** Hard cap on listings hydrated per list request. Leads are merged first. */
const MAX_HYDRATE = 1500;

function chunkIds(ids: string[], size = POSTGREST_IN_CHUNK): string[][] {
  if (ids.length === 0) return [];
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

/**
 * Queue identity: keep every lead/workflow/manual id, then fill remaining slots
 * with recently seen listings. A lead you were looking at must not fall off
 * because Facebook stopped refreshing `last_seen_at`.
 */
export function mergeQueueListingIds(
  priorityIds: string[],
  restIds: string[],
  max: number,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of [...priorityIds, ...restIds]) {
    if (typeof id !== "string" || id.length === 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= max) break;
  }
  return out;
}

async function fetchCandidateCounts(
  db: SupabaseClient,
  candidateIds: string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (candidateIds.length === 0) return out;

  const rows = (
    await Promise.all(
      chunkIds(candidateIds).map(async (chunk) => {
        const { data, error } = await db
          .from("vehicle_candidates")
          .select("id, listing_count")
          .in("id", chunk);
        if (error) throw error;
        return (data ?? []) as Array<Record<string, unknown>>;
      }),
    )
  ).flat();

  for (const row of rows) {
    const id = row.id as string;
    out.set(id, asNumber(row.listing_count) ?? 1);
  }
  return out;
}

async function loadOpportunityContext(
  db: SupabaseClient,
  listingIds: string[],
): Promise<{
  valuations: ValuationRow[];
  leads: LeadRow[];
}> {
  if (listingIds.length === 0) {
    return { valuations: [], leads: [] };
  }

  const chunks = chunkIds(listingIds);
  const parts = await Promise.all(
    chunks.map(async (chunk) => {
      const [{ data: valData, error: valErr }, { data: leadData, error: leadErr }] =
        await Promise.all([
          db.from("valuation_snapshots").select(VALUATION_COLUMNS).in("normalized_listing_id", chunk),
          db.from("leads").select(LEAD_COLUMNS).in("normalized_listing_id", chunk),
        ]);
      if (valErr) throw valErr;
      if (leadErr) throw leadErr;
      return {
        valuations: (valData ?? []) as ValuationRow[],
        leads: (leadData ?? []) as LeadRow[],
      };
    }),
  );

  return {
    valuations: parts.flatMap((part) => part.valuations),
    leads: parts.flatMap((part) => part.leads),
  };
}

async function fetchManualSubmissionContext(
  db: SupabaseClient,
  listingIds: string[],
): Promise<Map<string, ManualSubmissionContext>> {
  const out = new Map<string, ManualSubmissionContext>();
  if (listingIds.length === 0) return out;

  const submissionRows = (
    await Promise.all(
      chunkIds(listingIds).map(async (chunk) => {
        const { data, error } = await db
          .from("manual_opportunity_submissions")
          .select("normalized_listing_id, submitted_by_user_id, assigned_to_user_id, created_at")
          .in("normalized_listing_id", chunk)
          .order("created_at", { ascending: false });
        if (error) throw error;
        return (data ?? []) as Array<Record<string, unknown>>;
      }),
    )
  ).flat();

  const latestByListing = new Map<string, Record<string, unknown>>();
  for (const row of (submissionRows ?? []) as Array<Record<string, unknown>>) {
    const listingId = row.normalized_listing_id as string;
    if (!latestByListing.has(listingId)) latestByListing.set(listingId, row);
  }

  if (latestByListing.size === 0) return out;

  const userIds = new Set<string>();
  for (const row of latestByListing.values()) {
    userIds.add(row.submitted_by_user_id as string);
    const assigneeId = row.assigned_to_user_id as string | null;
    if (assigneeId) userIds.add(assigneeId);
  }

  const { data: userRows, error: userErr } = await db
    .from("users")
    .select("id, display_name")
    .in("id", [...userIds]);
  if (userErr) throw userErr;

  const userNames = new Map<string, string>();
  for (const row of (userRows ?? []) as Array<Record<string, unknown>>) {
    userNames.set(row.id as string, row.display_name as string);
  }

  for (const [listingId, row] of latestByListing) {
    const submitterId = row.submitted_by_user_id as string;
    const assigneeId = row.assigned_to_user_id as string | null;
    out.set(listingId, {
      submittedByUserId: submitterId,
      submittedByName: userNames.get(submitterId) ?? submitterId,
      submittedAt: row.created_at as string,
      assignedToUserId: assigneeId,
      assignedCloserName: assigneeId ? (userNames.get(assigneeId) ?? assigneeId) : null,
    });
  }

  return out;
}

async function fetchRecentManualListingIds(
  db: SupabaseClient,
  _filter: OpportunityListFilter,
  limit: number,
): Promise<string[]> {
  const { data, error } = await db
    .from("manual_opportunity_submissions")
    .select("normalized_listing_id, created_at")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) throw error;
  return (data ?? []).map((row) => (row as Record<string, unknown>).normalized_listing_id as string);
}

function listingIdFromRow(row: Record<string, unknown>): string | null {
  const id = row.normalized_listing_id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

async function fetchLeadQueueListingIds(
  db: SupabaseClient,
  filter: OpportunityListFilter,
  limit: number,
): Promise<string[]> {
  const suppressed = [...SUPPRESSED_QUEUE_STATUSES].join(",");
  let q = db
    .from("leads")
    .select("normalized_listing_id")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (filter.view === "flagged_leads") {
    q = q.eq("status", "bad_lead");
  } else {
    q = q.or(`status.is.null,status.not.in.(${suppressed})`);
  }

  const { data, error } = await q;
  if (error) throw error;
  return (data ?? [])
    .map((row) => listingIdFromRow(row as Record<string, unknown>))
    .filter((id): id is string => id !== null);
}

async function fetchMineWorkflowListingIds(
  db: SupabaseClient,
  viewerUserId: string,
  limit: number,
): Promise<string[]> {
  const { data, error } = await db
    .from("opportunity_workflow")
    .select("normalized_listing_id")
    .or(`assigned_to_user_id.eq.${viewerUserId},claimed_by_user_id.eq.${viewerUserId}`)
    .limit(limit);
  if (error) throw error;
  return (data ?? [])
    .map((row) => listingIdFromRow(row as Record<string, unknown>))
    .filter((id): id is string => id !== null);
}

async function fetchRecentListings(
  db: SupabaseClient,
  filter: OpportunityListFilter,
  limit: number,
): Promise<ListingRow[]> {
  let q = db
    .from("normalized_listings")
    .select(QUEUE_LISTING_COLUMNS)
    .order("last_seen_at", { ascending: false })
    .limit(limit);
  if (filter.source) q = q.eq("source", filter.source);
  if (filter.region) q = q.eq("region", filter.region);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as ListingRow[];
}

async function fetchWorkflowMapChunked(
  db: SupabaseClient,
  listingIds: string[],
): Promise<Map<string, WorkflowDisplayContext>> {
  const out = new Map<string, WorkflowDisplayContext>();
  if (listingIds.length === 0) return out;
  const parts = await Promise.all(chunkIds(listingIds).map((chunk) => fetchWorkflowMap(db, chunk)));
  for (const part of parts) {
    for (const [id, workflow] of part) out.set(id, workflow);
  }
  return out;
}

async function fetchListingsByIds(
  db: SupabaseClient,
  listingIds: string[],
  filter: OpportunityListFilter,
): Promise<ListingRow[]> {
  if (listingIds.length === 0) return [];

  const parts = await Promise.all(
    chunkIds(listingIds).map(async (chunk) => {
      let q = db.from("normalized_listings").select(QUEUE_LISTING_COLUMNS).in("id", chunk);
      if (filter.source) q = q.eq("source", filter.source);
      if (filter.region) q = q.eq("region", filter.region);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as ListingRow[];
    }),
  );
  return parts.flat();
}

async function fetchMaxbuySummaries(
  db: SupabaseClient,
  listingIds: string[],
): Promise<Map<string, MaxbuySummary>> {
  if (listingIds.length === 0) return new Map();

  const rows = (
    await Promise.all(
      chunkIds(listingIds).map(async (chunk) => {
        const { data, error } = await db
          .from("maxbuy_recommendations")
          .select("id, normalized_listing_id, verdict, recommended_max_buy, data_strength, created_at")
          .in("normalized_listing_id", chunk)
          .order("created_at", { ascending: false });
        if (error) throw error;
        return (data ?? []) as Array<Record<string, unknown>>;
      }),
    )
  ).flat();
  return toMaxbuySummaries(rows);
}

/** Rows must be newest first per listing. Only the first one is kept. */
function toMaxbuySummaries(rows: Array<Record<string, unknown>>): Map<string, MaxbuySummary> {
  const out = new Map<string, MaxbuySummary>();
  for (const row of rows) {
    const listingId = row.normalized_listing_id as string;
    if (!out.has(listingId)) {
      out.set(listingId, {
        recommendationId: row.id as string,
        verdict: row.verdict as MaxbuySummary["verdict"],
        recommendedMaxBuy: asNumber(row.recommended_max_buy) ?? 0,
        dataStrength: row.data_strength as MaxbuySummary["dataStrength"],
        evaluatedAt: row.created_at as string,
      });
    }
  }
  return out;
}

function assembleRows(
  listings: ListingRow[],
  valuations: ValuationRow[],
  leads: LeadRow[],
  candidateCounts: Map<string, number>,
  manualByListing: Map<string, ManualSubmissionContext>,
  workflowByListing: Map<string, WorkflowDisplayContext>,
  maxbuySummaryByListing: Map<string, MaxbuySummary>,
  review: ScraperReviewMapOptions = { enabled: false },
): OpportunityRow[] {
  const diagnostics = buildListingDiagnostics(listings, valuations, leads);
  const leadByListing = new Map<string, LeadRow>();
  for (const l of leads) {
    const nlId = l.normalized_listing_id as string;
    leadByListing.set(nlId, l);
  }

  const rows: OpportunityRow[] = [];
  for (let i = 0; i < listings.length; i++) {
    const listing = listings[i]!;
    const nlId = listing.id as string;
    const lead = leadByListing.get(nlId) ?? null;
    const diagnostic = diagnostics[i]!;
    const candidateId = diagnostic.vehicle_candidate_id;
    const candidateListingCount =
      candidateId !== null ? (candidateCounts.get(candidateId) ?? null) : null;
    const manual = manualByListing.get(nlId) ?? null;
    const workflow = workflowByListing.get(nlId) ?? null;
    const maxbuySummary = maxbuySummaryByListing.get(nlId) ?? null;
    const row = mapToOpportunityRow(
      listing,
      diagnostic,
      lead,
      candidateListingCount,
      manual,
      workflow,
      maxbuySummary,
      review,
    );
    if (row) rows.push(row);
  }

  return rows;
}

async function attachMaxbuySummaries(
  db: SupabaseClient,
  items: OpportunityRow[],
): Promise<OpportunityRow[]> {
  if (items.length === 0) return items;
  const summaries = await fetchMaxbuySummaries(
    db,
    items.map((item) => item.id),
  );
  if (summaries.size === 0) return items;
  return items.map((item) => {
    const summary = summaries.get(item.id);
    return summary ? { ...item, maxbuySummary: summary } : item;
  });
}

async function loadAssembledQueue(
  db: SupabaseClient,
  filter: OpportunityListFilter,
  opts: { seedForCounts?: boolean } = {},
): Promise<AssembledQueue> {
  const seedForCounts = opts.seedForCounts === true;
  const includeRecent =
    seedForCounts || (filter.view !== "mine" && filter.view !== "flagged_leads");
  const leadFilter = seedForCounts ? { ...filter, view: undefined } : filter;

  const [recentListings, leadIds, flaggedLeadIds, manualIds, mineIds, blockedSellerLookup] =
    await Promise.all([
      includeRecent
        ? fetchRecentListings(db, filter, RECENT_LISTING_FETCH)
        : Promise.resolve([] as ListingRow[]),
      fetchLeadQueueListingIds(db, leadFilter, QUEUE_LEAD_FETCH),
      seedForCounts
        ? fetchLeadQueueListingIds(db, { ...filter, view: "flagged_leads" }, QUEUE_LEAD_FETCH)
        : Promise.resolve([] as string[]),
      fetchRecentManualListingIds(db, filter, QUEUE_LEAD_FETCH),
      (seedForCounts || filter.view === "mine") && filter.viewerUserId
        ? fetchMineWorkflowListingIds(db, filter.viewerUserId, QUEUE_LEAD_FETCH)
        : Promise.resolve([] as string[]),
      loadBlockedSellerLookup(db, "facebook").catch(() => null),
    ]);

  const listingIds = mergeQueueListingIds(
    [...leadIds, ...flaggedLeadIds, ...mineIds, ...manualIds],
    recentListings.map((listing) => listing.id as string),
    MAX_HYDRATE,
  );

  const recentById = new Map(
    recentListings.map((listing) => [listing.id as string, listing] as const),
  );
  const missingIds = listingIds.filter((id) => !recentById.has(id));
  const extraListings = await fetchListingsByIds(db, missingIds, filter);
  const listingById = new Map<string, ListingRow>(recentById);
  for (const listing of extraListings) {
    listingById.set(listing.id as string, listing);
  }
  const allListings = listingIds
    .map((id) => listingById.get(id))
    .filter((listing): listing is ListingRow => listing !== undefined);
  const allListingIds = allListings.map((listing) => listing.id as string);

  const { valuations, leads } = await loadOpportunityContext(db, allListingIds);
  const [manualByListing, workflowByListing] = await Promise.all([
    fetchManualSubmissionContext(db, allListingIds),
    fetchWorkflowMapChunked(db, allListingIds),
  ]);

  const rows = assembleRows(
    allListings,
    valuations,
    leads,
    new Map(),
    manualByListing,
    workflowByListing,
    new Map(),
    { enabled: filter.scraperReviewMode === true },
  );
  return { rows, workflowByListing, blockedSellerLookup };
}

interface AssembledQueue {
  rows: OpportunityRow[];
  workflowByListing: Map<string, WorkflowDisplayContext>;
  blockedSellerLookup: BlockedSellerLookup | null;
}

/** Same rows as `loadAssembledQueue`, from one database call instead of about 60. */
async function loadQueueInOneCall(
  db: SupabaseClient,
  filter: Pick<OpportunityListFilter, "source" | "region" | "scraperReviewMode" | "side">,
  flagged: boolean,
): Promise<AssembledQueue> {
  const queue = await fetchOpportunityQueueRows(db, {
    flagged,
    side: filter.side,
    source: filter.source,
    region: filter.region,
  });
  const rows = assembleRows(
    queue.listings,
    queue.valuations,
    queue.leads,
    new Map(),
    queue.manualByListing,
    queue.workflowByListing,
    toMaxbuySummaries(queue.maxbuyRows),
    { enabled: filter.scraperReviewMode === true },
  );
  return {
    rows,
    workflowByListing: queue.workflowByListing,
    blockedSellerLookup: queue.blockedSellerLookup,
  };
}

async function countQueueInOneCall(
  db: SupabaseClient,
  filter: OpportunityListFilter,
): Promise<OpportunityViewCounts> {
  const [active, flagged] = await Promise.all([
    loadQueueInOneCall(db, filter, false),
    loadQueueInOneCall(db, filter, true),
  ]);
  const counts = countOpportunityViews(
    active.rows,
    filter,
    active.workflowByListing,
    active.blockedSellerLookup,
  );
  const flaggedRows = applyViewFilter(
    flagged.rows,
    { ...filter, view: "flagged_leads" },
    flagged.workflowByListing,
    flagged.blockedSellerLookup,
  );
  return { ...counts, flagged_leads: flaggedRows.length };
}

export async function listOpportunityCounts(
  db: SupabaseClient,
  opts: {
    viewerUserId?: string;
    scraperReviewMode?: boolean;
    engine?: QueueEngine;
    side?: OpportunitySide;
  } = {},
): Promise<OpportunityViewCounts> {
  const filter: OpportunityListFilter = {
    limit: 0,
    viewerUserId: opts.viewerUserId,
    scraperReviewMode: opts.scraperReviewMode,
    ...(opts.side && { side: opts.side }),
  };
  if (opts.engine === "sql") return countQueueInOneCall(db, filter);
  const { rows, workflowByListing, blockedSellerLookup } = await loadAssembledQueue(db, filter, {
    seedForCounts: true,
  });
  return countOpportunityViews(rows, filter, workflowByListing, blockedSellerLookup);
}

export async function listOpportunities(
  db: SupabaseClient,
  filter: OpportunityListFilter,
): Promise<OpportunityListPage> {
  const offset = filter.offset ?? 0;
  const { rows, workflowByListing, blockedSellerLookup } =
    filter.engine === "sql"
      ? await loadQueueInOneCall(db, filter, filter.view === "flagged_leads")
      : await loadAssembledQueue(db, filter);
  const filtered = applyListFilter(rows, filter);
  const viewed = applyViewFilter(filtered, filter, workflowByListing, blockedSellerLookup);
  sortOpportunityRows(viewed, filter.sort ?? "last_seen_desc");
  const page = paginateOpportunityRows(viewed, offset, filter.limit);
  if (filter.engine !== "sql") page.items = await attachMaxbuySummaries(db, page.items);
  return page;
}

export async function getOpportunityDetail(
  db: SupabaseClient,
  id: string,
  options: { scraperReviewMode?: boolean } = {},
): Promise<OpportunityDetail | null> {
  const { data: listingRow, error: listingErr } = await db
    .from("normalized_listings")
    .select(LISTING_COLUMNS)
    .eq("id", id)
    .maybeSingle();
  if (listingErr) throw listingErr;
  if (!listingRow) return null;

  const listing = listingRow as ListingRow;
  const { valuations, leads } = await loadOpportunityContext(db, [id]);
  const [manualByListing, workflowByListing, maxbuySummaryByListing] = await Promise.all([
    fetchManualSubmissionContext(db, [id]),
    fetchWorkflowMap(db, [id]),
    fetchMaxbuySummaries(db, [id]),
  ]);
  const lead = leads[0] ?? null;
  const diagnostics = buildListingDiagnostics([listing], valuations, leads);
  const diagnostic = diagnostics[0]!;

  const candidateId = diagnostic.vehicle_candidate_id;
  let candidateListingCount: number | null = null;
  if (candidateId) {
    const counts = await fetchCandidateCounts(db, [candidateId]);
    candidateListingCount = counts.get(candidateId) ?? null;
  }

  const row = mapToOpportunityRow(
    listing,
    diagnostic,
    lead,
    candidateListingCount,
    manualByListing.get(id) ?? null,
    workflowByListing.get(id) ?? null,
    maxbuySummaryByListing.get(id) ?? null,
    { enabled: options.scraperReviewMode === true },
  );
  if (!row) return null;

  const actions = await listOpportunityActions(db, id);
  const storedSuggestions = await getCatalogMatchSuggestions(db, id);
  return mapToOpportunityDetail(
    row,
    listing,
    diagnostic,
    lead,
    candidateListingCount,
    actions,
    storedSuggestions?.suggestions ?? [],
  );
}

/**
 * Patch input for vehicle-identity + contact / salesperson / title edits.
 * All fields optional; only provided fields are persisted and audited.
 * `style` maps to the DB `trim` column; `color` maps to `exterior_color`.
 */
export interface OpportunityFieldPatch {
  // Vehicle identity
  vin?: string | null;
  mileage?: number | null;
  year?: number | null;
  make?: string | null;
  model?: string | null;
  style?: string | null;
  bodyType?: string | null;
  engine?: string | null;
  transmission?: string | null;
  color?: string | null;
  // Contact info
  contactFirstName?: string | null;
  contactLastName?: string | null;
  contactHomePhone?: string | null;
  contactEmail?: string | null;
  contactAddress?: string | null;
  contactPostalCode?: string | null;
  // Salesperson / Appraisal
  salesperson?: string | null;
  appraiser?: string | null;
  // Title Information
  titleOwner?: string | null;
  titleStateRegion?: string | null;
  lienHolder?: string | null;
  lienAccountNumber?: string | null;
  lienPayoff?: number | null;
  tagOrPlate?: string | null;
  tagStateRegion?: string | null;
  tagExpiration?: string | null;
  certified?: boolean;
  extendedWarranty?: boolean;
}

/** camelCase patch field → DB column on normalized_listings. */
const FIELD_TO_COLUMN: Record<keyof OpportunityFieldPatch, string> = {
  vin: "vin",
  mileage: "mileage",
  year: "year",
  make: "make",
  model: "model",
  style: "trim",
  bodyType: "body_type",
  engine: "engine",
  transmission: "transmission",
  color: "exterior_color",
  contactFirstName: "contact_first_name",
  contactLastName: "contact_last_name",
  contactHomePhone: "contact_home_phone",
  contactEmail: "contact_email",
  contactAddress: "contact_address",
  contactPostalCode: "contact_postal_code",
  salesperson: "salesperson",
  appraiser: "appraiser",
  titleOwner: "title_owner",
  titleStateRegion: "title_state_region",
  lienHolder: "lien_holder",
  lienAccountNumber: "lien_account_number",
  lienPayoff: "lien_payoff",
  tagOrPlate: "tag_or_plate",
  tagStateRegion: "tag_state_region",
  tagExpiration: "tag_expiration",
  certified: "certified",
  extendedWarranty: "extended_warranty",
};

function normalizePatchValue(value: string | number | boolean | null | undefined): string | number | boolean | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * PATCH /app/opportunities/:id — persist vehicle-identity + contact /
 * salesperson / title edits.
 *
 * Loads the existing listing row, diffs each provided field, writes only
 * changed columns to `normalized_listings`, and records a single
 * `fields_updated` action with a `{ changes: { field: { from, to } } }`
 * metadata payload. Returns the refreshed `OpportunityDetail`.
 */
export async function patchOpportunityFields(
  db: SupabaseClient,
  normalizedListingId: string,
  actor: AppUser,
  patch: OpportunityFieldPatch,
): Promise<OpportunityDetail> {
  const { data: existingRow, error: loadErr } = await db
    .from("normalized_listings")
    .select(LISTING_COLUMNS)
    .eq("id", normalizedListingId)
    .maybeSingle();
  if (loadErr) throw loadErr;
  if (!existingRow) {
    throw new OpportunityWorkflowError("opportunity_not_found", "Opportunity listing not found");
  }

  const existing = existingRow as ListingRow;
  const update: Record<string, unknown> = {};
  const changes: Record<string, { from: unknown; to: unknown }> = {};

  for (const [field, column] of Object.entries(FIELD_TO_COLUMN)) {
    if (!(field in patch)) continue;
    const next = normalizePatchValue(patch[field as keyof OpportunityFieldPatch]);
    const prevRaw = existing[column];
    const prev = prevRaw === undefined || prevRaw === null ? null : prevRaw;
    const comparablePrev = typeof prev === "number" ? prev : prev === null ? null : String(prev);
    const comparableNext = typeof next === "number" ? next : next === null ? null : String(next);
    if (comparablePrev === comparableNext) continue;
    update[column] = next;
    changes[field] = { from: prev, to: next };
  }

  if (Object.keys(update).length > 0) {
    const { error: updateErr } = await db
      .from("normalized_listings")
      .update({ ...update, updated_at: new Date().toISOString() })
      .eq("id", normalizedListingId);
    if (updateErr) throw updateErr;

    await writeOpportunityAction(db, {
      normalizedListingId,
      actorUserId: actor.id,
      action: "fields_updated",
      metadata: { changes },
    });

    const identityChanged =
      "make" in patch || "model" in patch || "style" in patch;
    const nextMake = ("make" in patch ? patch.make : asString(existing.make)) ?? "";
    const nextModel = ("model" in patch ? patch.model : asString(existing.model)) ?? "";
    const nextStyle = ("style" in patch ? patch.style : asString(existing.trim)) ?? "";
    if (
      identityChanged &&
      nextMake.trim() &&
      nextModel.trim() &&
      nextStyle.trim()
    ) {
      const aliasKey = buildListingStyleAliasKey(
        asString(existing.make),
        asString(existing.model),
        asString(existing.trim),
      );
      await upsertMmrStyleAlias(db, {
        aliasKey,
        canonicalMake: nextMake.trim(),
        canonicalModel: nextModel.trim(),
        canonicalStyle: nextStyle.trim(),
        source: "ingest_learned",
      });
    }
  }

  const refreshed = await getOpportunityDetail(db, normalizedListingId, {
    scraperReviewMode: true,
  });
  if (!refreshed) {
    throw new OpportunityWorkflowError("opportunity_not_found", "Opportunity is not reviewable");
  }
  return refreshed;
}
