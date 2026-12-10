import { z } from "zod";
import type { BlockedSellerLookup } from "./blockedSellers";
import { toWorkflowDisplayContext, type WorkflowDisplayContext } from "./opportunityWorkflow";
import type { SupabaseClient } from "./supabase";

/**
 * Candidate cars for the Opportunities queue, read in one call
 * (`tav.opportunity_queue_rows`, migration 0088).
 *
 * It returns a single JSON value on purpose: the Data API cuts row results at
 * 1,000, which used to hide older leads and most blocked sellers.
 */

const RowSchema = z.record(z.unknown());

const QueueResultSchema = z.object({
  rows: z.array(
    z.object({
      listing: RowSchema.and(z.object({ id: z.string() })),
      // The function drops empty fields, so a missing part means there is none.
      valuation: RowSchema.optional(),
      lead: RowSchema.optional(),
      workflow: RowSchema.optional(),
      manual: RowSchema.optional(),
      maxbuy: RowSchema.optional(),
    }),
  ),
  blocked_seller_keys: z.array(z.string()),
});

export interface ManualSubmissionContext {
  submittedByUserId: string;
  submittedByName: string;
  submittedAt: string;
  assignedToUserId: string | null;
  assignedCloserName: string | null;
}

export interface OpportunityQueueRows {
  listings: Array<Record<string, unknown>>;
  valuations: Array<Record<string, unknown>>;
  leads: Array<Record<string, unknown>>;
  manualByListing: Map<string, ManualSubmissionContext>;
  workflowByListing: Map<string, WorkflowDisplayContext>;
  maxbuyRows: Array<Record<string, unknown>>;
  blockedSellerLookup: BlockedSellerLookup;
}

/** The two halves of Opportunities. Each has the same tabs. */
export type OpportunitySide = "individual" | "dealer";

export interface OpportunityQueueQuery {
  side?: OpportunitySide | undefined;
  /** Flagged leads only. They are read apart so they never take room from active ones. */
  flagged?: boolean;
  source?: string | undefined;
  region?: string | undefined;
}

function toManualContext(row: Record<string, unknown>): ManualSubmissionContext {
  const submitterId = row.submitted_by_user_id as string;
  const assigneeId = (row.assigned_to_user_id as string | null) ?? null;
  return {
    submittedByUserId: submitterId,
    submittedByName: (row.submitted_by_name as string | null) ?? submitterId,
    submittedAt: row.created_at as string,
    assignedToUserId: assigneeId,
    assignedCloserName: (row.assigned_to_name as string | null) ?? assigneeId,
  };
}

/** Split the joined rows into the inputs the queue mapper already takes. */
export function parseOpportunityQueueRows(data: unknown): OpportunityQueueRows {
  const parsed = QueueResultSchema.parse(data);
  const out: OpportunityQueueRows = {
    listings: [],
    valuations: [],
    leads: [],
    maxbuyRows: [],
    manualByListing: new Map(),
    workflowByListing: new Map(),
    blockedSellerLookup: { keys: new Set(parsed.blocked_seller_keys) },
  };
  for (const { listing, valuation, lead, workflow, manual, maxbuy } of parsed.rows) {
    out.listings.push(listing);
    if (valuation) out.valuations.push(valuation);
    if (lead) out.leads.push(lead);
    if (maxbuy) out.maxbuyRows.push({ ...maxbuy, normalized_listing_id: listing.id });
    if (workflow) out.workflowByListing.set(listing.id, toWorkflowDisplayContext(workflow));
    if (manual) out.manualByListing.set(listing.id, toManualContext(manual));
  }
  return out;
}

export async function fetchOpportunityQueueRows(
  db: SupabaseClient,
  query: OpportunityQueueQuery = {},
): Promise<OpportunityQueueRows> {
  const { data, error } = await db.rpc("opportunity_queue_rows", {
    p_side: query.side ?? "individual",
    p_flagged: query.flagged === true,
    p_source: query.source ?? null,
    p_region: query.region ?? null,
  });
  if (error) throw error;
  return parseOpportunityQueueRows(data);
}
