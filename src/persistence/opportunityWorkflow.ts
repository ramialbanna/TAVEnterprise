import type { AppUser, UserRole } from "./users";
import { getActiveUserById } from "./users";
import type { SupabaseClient } from "./supabase";
import { getOpportunityDetail, type OpportunityDetail } from "./opportunities";
import { blockSellerFromDealerDismiss } from "./blockedSellers";
import { rememberBuyerContactKeys } from "./listingContactKeys";
import { log } from "../logging/logger";

/** Active claim window after POST /app/opportunities/:id/claim. */
export const CLAIM_WINDOW_MS = 24 * 60 * 60 * 1000;

export type OpportunityActionType =
  | "submitted"
  | "assigned"
  | "unassigned"
  | "reassigned"
  | "claimed"
  | "evaluated"
  | "status_changed"
  | "note_added"
  | "fields_updated";

/** Status values callers may set via POST /app/opportunities/:id/status. */
export type MutatableWorkflowStatus =
  | "reviewed"
  | "contacted"
  | "negotiating"
  | "purchased"
  | "passed"
  | "bad_lead";

export const MUTATABLE_WORKFLOW_STATUSES: readonly MutatableWorkflowStatus[] = [
  "reviewed",
  "contacted",
  "negotiating",
  "purchased",
  "passed",
  "bad_lead",
] as const;

/** Reason codes for POST /app/opportunities/:id/dismiss (items 45/47). */
export const DISMISS_REASON_CODES = [
  "not_a_good_lead",
  "title_issues",
  "dealer",
  "wrong_vehicle",
  "bad_price",
  "bad_condition",
  "damaged",
  "too_far",
  "duplicate",
  "other",
] as const;

export type DismissReasonCode = (typeof DISMISS_REASON_CODES)[number];

export const DISMISS_REASON_LABELS: Record<DismissReasonCode, string> = {
  not_a_good_lead: "Not a good lead",
  title_issues: "Title Issues",
  dealer: "Dealer",
  wrong_vehicle: "Wrong vehicle type",
  bad_price: "Price out of range",
  bad_condition: "Condition concerns",
  damaged: "Damaged car",
  too_far: "Too far / wrong market",
  duplicate: "Duplicate",
  other: "Other",
};

const TERMINAL_WORKFLOW_STATUSES = new Set([
  "passed",
  "purchased",
  "duplicate",
  "stale",
  "sold",
  "archived",
  "bad_lead",
]);

/** Statuses excluded from default Opportunities queue views (Needs action / Mine / Worth a look / All). */
export const SUPPRESSED_QUEUE_STATUSES = new Set([
  "bad_lead",
  "passed",
  "purchased",
  "duplicate",
  "stale",
  "sold",
  "archived",
]);

export function isSuppressedFromActiveQueue(status: string | null | undefined): boolean {
  if (!status) return false;
  return SUPPRESSED_QUEUE_STATUSES.has(status);
}

export function isDismissReasonCode(raw: string): raw is DismissReasonCode {
  return (DISMISS_REASON_CODES as readonly string[]).includes(raw);
}
export interface OpportunityActionRecord {
  id: string;
  normalizedListingId: string;
  actorUserId: string;
  actorName: string | null;
  action: OpportunityActionType;
  notes: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface OpportunityWorkflowRow {
  normalizedListingId: string;
  status: string;
  assignedToUserId: string | null;
  assignedAt: string | null;
  assignedByUserId: string | null;
  claimedByUserId: string | null;
  claimedAt: string | null;
  claimExpiresAt: string | null;
  lastEvaluatedByUserId: string | null;
  lastEvaluatedAt: string | null;
}

export interface WorkflowUserNames {
  assignedCloserName: string | null;
  claimedByName: string | null;
  lastEvaluatedByName: string | null;
}

export interface WorkflowDisplayContext extends OpportunityWorkflowRow, WorkflowUserNames {}

export class OpportunityWorkflowError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "OpportunityWorkflowError";
    this.code = code;
    this.details = details;
  }
}

function mapWorkflowRow(row: Record<string, unknown>): OpportunityWorkflowRow {
  return {
    normalizedListingId: row.normalized_listing_id as string,
    status: row.status as string,
    assignedToUserId: (row.assigned_to_user_id as string | null) ?? null,
    assignedAt: (row.assigned_at as string | null) ?? null,
    assignedByUserId: (row.assigned_by_user_id as string | null) ?? null,
    claimedByUserId: (row.claimed_by_user_id as string | null) ?? null,
    claimedAt: (row.claimed_at as string | null) ?? null,
    claimExpiresAt: (row.claim_expires_at as string | null) ?? null,
    lastEvaluatedByUserId: (row.last_evaluated_by_user_id as string | null) ?? null,
    lastEvaluatedAt: (row.last_evaluated_at as string | null) ?? null,
  };
}

/** Row from `tav.opportunity_queue_rows`: a workflow row with its display names joined in. */
export function toWorkflowDisplayContext(row: Record<string, unknown>): WorkflowDisplayContext {
  const workflow = mapWorkflowRow(row);
  return {
    ...workflow,
    assignedCloserName: (row.assigned_to_name as string | null) ?? workflow.assignedToUserId,
    claimedByName: (row.claimed_by_name as string | null) ?? workflow.claimedByUserId,
    lastEvaluatedByName:
      (row.last_evaluated_by_name as string | null) ?? workflow.lastEvaluatedByUserId,
  };
}

export function isActiveClaim(workflow: Pick<OpportunityWorkflowRow, "claimedByUserId" | "claimExpiresAt">): boolean {
  if (!workflow.claimedByUserId || !workflow.claimExpiresAt) return false;
  return new Date(workflow.claimExpiresAt).getTime() > Date.now();
}

function canMutateWorkflow(role: UserRole): boolean {
  return role === "admin" || role === "closer";
}

/** Accept API alias `bought` and normalize to persisted `purchased`. */
export function normalizeMutatableWorkflowStatus(raw: string): MutatableWorkflowStatus | null {
  const normalized = raw === "bought" ? "purchased" : raw;
  return (MUTATABLE_WORKFLOW_STATUSES as readonly string[]).includes(normalized)
    ? (normalized as MutatableWorkflowStatus)
    : null;
}

function assertCanMutateWorkflowState(
  actor: AppUser,
  workflow: OpportunityWorkflowRow | null,
): void {
  if (!canMutateWorkflow(actor.role)) {
    throw new OpportunityWorkflowError("forbidden", "Viewers cannot change opportunity workflow");
  }

  if (actor.role === "admin") return;

  const activeClaim = workflow ? isActiveClaim(workflow) : false;
  const isClaimOwner = activeClaim && workflow!.claimedByUserId === actor.id;
  const isAssignee = workflow?.assignedToUserId === actor.id;

  if (!isClaimOwner && !isAssignee) {
    throw new OpportunityWorkflowError(
      "forbidden",
      "Only the active claim owner, assignee, or an admin can update this opportunity",
    );
  }
}

function assertStatusTransitionAllowed(
  actor: AppUser,
  currentStatus: string,
  nextStatus: MutatableWorkflowStatus,
): void {
  if (currentStatus === nextStatus) return;

  if (TERMINAL_WORKFLOW_STATUSES.has(currentStatus) && actor.role !== "admin") {
    throw new OpportunityWorkflowError(
      "invalid_status_transition",
      "Closed opportunities can only be updated by an admin",
      { currentStatus, nextStatus },
    );
  }
}

async function assertListingExists(db: SupabaseClient, normalizedListingId: string): Promise<void> {
  const { data, error } = await db
    .from("normalized_listings")
    .select("id")
    .eq("id", normalizedListingId)
    .maybeSingle();
  if (error) throw error;
  if (!data) {
    throw new OpportunityWorkflowError("opportunity_not_found", "Opportunity listing not found");
  }
}

async function assertReviewableOpportunity(
  db: SupabaseClient,
  normalizedListingId: string,
): Promise<OpportunityDetail> {
  // scraperReviewMode: allow mutations on soak rows once the listing id is known
  // (queue visibility remains gated by SCRAPER_REVIEW_MODE on the list path).
  const opportunity = await getOpportunityDetail(db, normalizedListingId, {
    scraperReviewMode: true,
  });
  if (!opportunity) {
    throw new OpportunityWorkflowError("opportunity_not_found", "Opportunity is not reviewable");
  }
  return opportunity;
}

async function loadLeadId(db: SupabaseClient, normalizedListingId: string): Promise<string | null> {
  const { data, error } = await db
    .from("leads")
    .select("id")
    .eq("normalized_listing_id", normalizedListingId)
    .maybeSingle();
  if (error) throw error;
  return data ? (data.id as string) : null;
}

async function syncLeadFromWorkflow(
  db: SupabaseClient,
  normalizedListingId: string,
  workflow: OpportunityWorkflowRow,
): Promise<void> {
  const leadId = await loadLeadId(db, normalizedListingId);
  if (!leadId) return;

  const ownerId = workflow.claimedByUserId ?? workflow.assignedToUserId;
  const ownerAt = workflow.claimedAt ?? workflow.assignedAt;

  const { error } = await db
    .from("leads")
    .update({
      assigned_to: ownerId,
      assigned_at: ownerAt,
      lock_expires_at: workflow.claimExpiresAt,
      status: workflow.status,
      last_action_at: new Date().toISOString(),
    })
    .eq("id", leadId);
  if (error) throw error;
}

export async function writeOpportunityAction(
  db: SupabaseClient,
  input: {
    normalizedListingId: string;
    actorUserId: string;
    action: OpportunityActionType;
    notes?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  const { error } = await db.from("opportunity_actions").insert({
    normalized_listing_id: input.normalizedListingId,
    actor_user_id: input.actorUserId,
    action: input.action,
    notes: input.notes ?? null,
    metadata: input.metadata ?? {},
  });
  if (error) throw error;
}

async function getWorkflowRow(
  db: SupabaseClient,
  normalizedListingId: string,
): Promise<OpportunityWorkflowRow | null> {
  const { data, error } = await db
    .from("opportunity_workflow")
    .select("*")
    .eq("normalized_listing_id", normalizedListingId)
    .maybeSingle();
  if (error) throw error;
  return data ? mapWorkflowRow(data as Record<string, unknown>) : null;
}

async function upsertWorkflowRow(
  db: SupabaseClient,
  normalizedListingId: string,
  patch: Record<string, unknown>,
): Promise<OpportunityWorkflowRow> {
  const now = new Date().toISOString();
  const existing = await getWorkflowRow(db, normalizedListingId);

  if (existing) {
    const { data, error } = await db
      .from("opportunity_workflow")
      .update({ ...patch, updated_at: now })
      .eq("normalized_listing_id", normalizedListingId)
      .select("*")
      .single();
    if (error) throw error;
    if (!data) throw new Error("upsertWorkflowRow: update returned no row");
    return mapWorkflowRow(data as Record<string, unknown>);
  }

  const { data, error } = await db
    .from("opportunity_workflow")
    .insert({
      normalized_listing_id: normalizedListingId,
      status: "new",
      ...patch,
      created_at: now,
      updated_at: now,
    })
    .select("*")
    .single();
  if (error) throw error;
  if (!data) throw new Error("upsertWorkflowRow: insert returned no row");
  return mapWorkflowRow(data as Record<string, unknown>);
}

/**
 * Item 74 lock 2026-08-31 — hide a listing that is already on the queue once
 * we know the seller is blocked. Does not invent a listing row.
 */
export async function suppressOpportunityForBlockedSeller(
  db: SupabaseClient,
  normalizedListingId: string,
): Promise<boolean> {
  const existing = await getWorkflowRow(db, normalizedListingId);
  if (existing && isSuppressedFromActiveQueue(existing.status)) return false;
  const workflow = await upsertWorkflowRow(db, normalizedListingId, { status: "bad_lead" });
  await syncLeadFromWorkflow(db, normalizedListingId, workflow);
  return true;
}

export async function fetchWorkflowMap(
  db: SupabaseClient,
  listingIds: string[],
): Promise<Map<string, WorkflowDisplayContext>> {
  const out = new Map<string, WorkflowDisplayContext>();
  if (listingIds.length === 0) return out;

  const { data, error } = await db
    .from("opportunity_workflow")
    .select("*")
    .in("normalized_listing_id", listingIds);
  if (error) throw error;

  const rows = (data ?? []) as Array<Record<string, unknown>>;
  if (rows.length === 0) return out;

  const userIds = new Set<string>();
  for (const row of rows) {
    for (const key of [
      "assigned_to_user_id",
      "claimed_by_user_id",
      "last_evaluated_by_user_id",
    ] as const) {
      const id = row[key] as string | null;
      if (id) userIds.add(id);
    }
  }

  const userNames = new Map<string, string>();
  if (userIds.size > 0) {
    const { data: userRows, error: userErr } = await db
      .from("users")
      .select("id, display_name")
      .in("id", [...userIds]);
    if (userErr) throw userErr;
    for (const row of (userRows ?? []) as Array<Record<string, unknown>>) {
      userNames.set(row.id as string, row.display_name as string);
    }
  }

  for (const row of rows) {
    const workflow = mapWorkflowRow(row);
    const assignedId = workflow.assignedToUserId;
    const claimedId = workflow.claimedByUserId;
    const evaluatedId = workflow.lastEvaluatedByUserId;
    out.set(workflow.normalizedListingId, {
      ...workflow,
      assignedCloserName: assignedId ? (userNames.get(assignedId) ?? assignedId) : null,
      claimedByName: claimedId ? (userNames.get(claimedId) ?? claimedId) : null,
      lastEvaluatedByName: evaluatedId ? (userNames.get(evaluatedId) ?? evaluatedId) : null,
    });
  }

  return out;
}

/**
 * Seed workflow assignment after manual submit (optional closer at submission).
 */
export async function initializeWorkflowAssignment(
  db: SupabaseClient,
  normalizedListingId: string,
  actor: AppUser,
  assignedToUserId: string | null,
): Promise<void> {
  if (!assignedToUserId) return;

  const now = new Date().toISOString();
  const workflow = await upsertWorkflowRow(db, normalizedListingId, {
    status: "assigned",
    assigned_to_user_id: assignedToUserId,
    assigned_at: now,
    assigned_by_user_id: actor.id,
  });

  await syncLeadFromWorkflow(db, normalizedListingId, workflow);
  await writeOpportunityAction(db, {
    normalizedListingId,
    actorUserId: actor.id,
    action: "assigned",
    metadata: { assignedToUserId },
  });
}

export async function assignOpportunity(
  db: SupabaseClient,
  normalizedListingId: string,
  actor: AppUser,
  assignedToUserId: string | null,
): Promise<OpportunityDetail> {
  if (actor.role !== "admin") {
    throw new OpportunityWorkflowError("forbidden", "Only admins can assign opportunities");
  }

  await assertListingExists(db, normalizedListingId);
  await assertReviewableOpportunity(db, normalizedListingId);

  const existing = await getWorkflowRow(db, normalizedListingId);
  const previousAssignee = existing?.assignedToUserId ?? null;

  if (assignedToUserId) {
    const assignee = await getActiveUserById(db, assignedToUserId);
    if (!assignee) {
      throw new OpportunityWorkflowError("invalid_assignee", "assignedToUserId is not an active user");
    }
  }

  const now = new Date().toISOString();
  const patch =
    assignedToUserId === null
      ? {
          status: isActiveClaim(existing ?? { claimedByUserId: null, claimExpiresAt: null })
            ? "claimed"
            : "new",
          assigned_to_user_id: null,
          assigned_at: null,
          assigned_by_user_id: null,
        }
      : {
          status: "assigned",
          assigned_to_user_id: assignedToUserId,
          assigned_at: now,
          assigned_by_user_id: actor.id,
        };

  const workflow = await upsertWorkflowRow(db, normalizedListingId, patch);
  await syncLeadFromWorkflow(db, normalizedListingId, workflow);

  const action: OpportunityActionType =
    assignedToUserId === null
      ? "unassigned"
      : previousAssignee && previousAssignee !== assignedToUserId
        ? "reassigned"
        : "assigned";

  await writeOpportunityAction(db, {
    normalizedListingId,
    actorUserId: actor.id,
    action,
    metadata: {
      previousAssignee,
      assignedToUserId,
    },
  });

  const opportunity = await getOpportunityDetail(db, normalizedListingId, { scraperReviewMode: true });
  if (!opportunity) {
    throw new OpportunityWorkflowError("opportunity_not_found", "Opportunity is not reviewable");
  }
  return opportunity;
}

export async function claimOpportunity(
  db: SupabaseClient,
  normalizedListingId: string,
  actor: AppUser,
): Promise<OpportunityDetail> {
  if (!canMutateWorkflow(actor.role)) {
    throw new OpportunityWorkflowError("forbidden", "Viewers cannot claim opportunities");
  }

  await assertListingExists(db, normalizedListingId);
  await assertReviewableOpportunity(db, normalizedListingId);

  const existing = await getWorkflowRow(db, normalizedListingId);
  const activeClaim = existing ? isActiveClaim(existing) : false;

  if (activeClaim && existing!.claimedByUserId !== actor.id) {
    throw new OpportunityWorkflowError("claim_conflict", "Another user has an active claim", {
      claimedBy: existing!.claimedByUserId,
      claimedAt: existing!.claimedAt,
      claimExpiresAt: existing!.claimExpiresAt,
    });
  }

  if (
    existing?.assignedToUserId &&
    existing.assignedToUserId !== actor.id &&
    actor.role !== "admin"
  ) {
    throw new OpportunityWorkflowError(
      "forbidden",
      "This opportunity is assigned to another closer",
    );
  }

  const now = new Date();
  const claimExpiresAt = new Date(now.getTime() + CLAIM_WINDOW_MS).toISOString();
  const claimedAt = now.toISOString();

  const workflow = await upsertWorkflowRow(db, normalizedListingId, {
    status: "claimed",
    claimed_by_user_id: actor.id,
    claimed_at: claimedAt,
    claim_expires_at: claimExpiresAt,
    assigned_to_user_id: existing?.assignedToUserId ?? actor.id,
    assigned_at: existing?.assignedAt ?? claimedAt,
    assigned_by_user_id: existing?.assignedByUserId ?? actor.id,
  });

  await syncLeadFromWorkflow(db, normalizedListingId, workflow);
  await writeOpportunityAction(db, {
    normalizedListingId,
    actorUserId: actor.id,
    action: "claimed",
    metadata: { claimExpiresAt },
  });

  const opportunity = await getOpportunityDetail(db, normalizedListingId, { scraperReviewMode: true });
  if (!opportunity) {
    throw new OpportunityWorkflowError("opportunity_not_found", "Opportunity is not reviewable");
  }
  return opportunity;
}

export async function recordOpportunityEvaluation(
  db: SupabaseClient,
  normalizedListingId: string,
  actor: AppUser,
): Promise<OpportunityDetail> {
  await assertListingExists(db, normalizedListingId);
  await assertReviewableOpportunity(db, normalizedListingId);

  const now = new Date().toISOString();
  await upsertWorkflowRow(db, normalizedListingId, {
    last_evaluated_by_user_id: actor.id,
    last_evaluated_at: now,
  });

  await writeOpportunityAction(db, {
    normalizedListingId,
    actorUserId: actor.id,
    action: "evaluated",
  });

  const opportunity = await getOpportunityDetail(db, normalizedListingId, { scraperReviewMode: true });
  if (!opportunity) {
    throw new OpportunityWorkflowError("opportunity_not_found", "Opportunity is not reviewable");
  }
  return opportunity;
}

export async function recordManualSubmissionAction(
  db: SupabaseClient,
  normalizedListingId: string,
  actorUserId: string,
  metadata?: Record<string, unknown>,
): Promise<void> {
  await writeOpportunityAction(db, {
    normalizedListingId,
    actorUserId,
    action: "submitted",
    metadata,
  });
}

function mapActionRow(row: Record<string, unknown>): OpportunityActionRecord {
  return {
    id: row.id as string,
    normalizedListingId: row.normalized_listing_id as string,
    actorUserId: row.actor_user_id as string,
    actorName: null,
    action: row.action as OpportunityActionType,
    notes: (row.notes as string | null) ?? null,
    metadata: (row.metadata as Record<string, unknown>) ?? {},
    createdAt: row.created_at as string,
  };
}

export async function listOpportunityActions(
  db: SupabaseClient,
  normalizedListingId: string,
): Promise<OpportunityActionRecord[]> {
  const { data, error } = await db
    .from("opportunity_actions")
    .select("id, normalized_listing_id, actor_user_id, action, notes, metadata, created_at")
    .eq("normalized_listing_id", normalizedListingId)
    .order("created_at", { ascending: false });
  if (error) throw error;

  const rows = (data ?? []) as Array<Record<string, unknown>>;
  if (rows.length === 0) return [];

  const actorIds = [...new Set(rows.map((row) => row.actor_user_id as string))];
  const actorNames = new Map<string, string>();
  if (actorIds.length > 0) {
    const { data: userRows, error: userErr } = await db
      .from("users")
      .select("id, display_name")
      .in("id", actorIds);
    if (userErr) throw userErr;
    for (const row of (userRows ?? []) as Array<Record<string, unknown>>) {
      actorNames.set(row.id as string, row.display_name as string);
    }
  }

  return rows.map((row) => {
    const mapped = mapActionRow(row);
    return {
      ...mapped,
      actorName: actorNames.get(mapped.actorUserId) ?? null,
    };
  });
}

export async function updateOpportunityStatus(
  db: SupabaseClient,
  normalizedListingId: string,
  actor: AppUser,
  nextStatus: MutatableWorkflowStatus,
  options?: { reason?: DismissReasonCode; notes?: string | null },
): Promise<OpportunityDetail> {
  await assertListingExists(db, normalizedListingId);
  await assertReviewableOpportunity(db, normalizedListingId);

  const existing = await getWorkflowRow(db, normalizedListingId);
  assertCanMutateWorkflowState(actor, existing);

  const currentStatus = existing?.status ?? "new";
  assertStatusTransitionAllowed(actor, currentStatus, nextStatus);

  if (currentStatus === nextStatus) {
    const opportunity = await getOpportunityDetail(db, normalizedListingId, { scraperReviewMode: true });
    if (!opportunity) {
      throw new OpportunityWorkflowError("opportunity_not_found", "Opportunity is not reviewable");
    }
    return opportunity;
  }

  const workflow = await upsertWorkflowRow(db, normalizedListingId, { status: nextStatus });
  await syncLeadFromWorkflow(db, normalizedListingId, workflow);

  const metadata: Record<string, unknown> = {
    previousStatus: currentStatus,
    newStatus: nextStatus,
  };
  if (options?.reason) metadata.reason = options.reason;
  const notes = options?.notes?.trim() || null;

  await writeOpportunityAction(db, {
    normalizedListingId,
    actorUserId: actor.id,
    action: "status_changed",
    notes,
    metadata,
  });

  const opportunity = await getOpportunityDetail(db, normalizedListingId, { scraperReviewMode: true });
  if (!opportunity) {
    throw new OpportunityWorkflowError("opportunity_not_found", "Opportunity is not reviewable");
  }
  return opportunity;
}

/**
 * Flag/dismiss a lead as `bad_lead` with a required reason (items 45/47).
 * Any closer or admin may dismiss — claim/assignment is not required so the
 * shared Needs action queue can be cleaned without an extra claim click.
 */
export async function dismissOpportunity(
  db: SupabaseClient,
  normalizedListingId: string,
  actor: AppUser,
  input: { reason: DismissReasonCode; notes?: string | null },
): Promise<OpportunityDetail> {
  if (!canMutateWorkflow(actor.role)) {
    throw new OpportunityWorkflowError("forbidden", "Viewers cannot dismiss opportunities");
  }

  if (!isDismissReasonCode(input.reason)) {
    throw new OpportunityWorkflowError("validation_error", "A valid dismiss reason is required");
  }

  const notes = input.notes?.trim() || null;
  if (input.reason === "other" && (!notes || notes.length < 3)) {
    throw new OpportunityWorkflowError(
      "validation_error",
      "Notes are required when reason is Other (min 3 characters)",
    );
  }

  await assertListingExists(db, normalizedListingId);
  await assertReviewableOpportunity(db, normalizedListingId);

  const existing = await getWorkflowRow(db, normalizedListingId);
  const currentStatus = existing?.status ?? "new";
  assertStatusTransitionAllowed(actor, currentStatus, "bad_lead");

  if (currentStatus === "bad_lead") {
    const opportunity = await getOpportunityDetail(db, normalizedListingId, { scraperReviewMode: true });
    if (!opportunity) {
      throw new OpportunityWorkflowError("opportunity_not_found", "Opportunity is not reviewable");
    }
    return opportunity;
  }

  const workflow = await upsertWorkflowRow(db, normalizedListingId, { status: "bad_lead" });
  await syncLeadFromWorkflow(db, normalizedListingId, workflow);
  await writeOpportunityAction(db, {
    normalizedListingId,
    actorUserId: actor.id,
    action: "status_changed",
    notes,
    metadata: {
      previousStatus: currentStatus,
      newStatus: "bad_lead",
      reason: input.reason,
      reasonLabel: DISMISS_REASON_LABELS[input.reason],
    },
  });

  if (input.reason === "dealer") {
    try {
      const blocked = await blockSellerFromDealerDismiss(db, normalizedListingId, actor.id);
      const contactKeys = await rememberBuyerContactKeys(db, normalizedListingId, actor.id);
      if (blocked) {
        log("ingest.dealer_blacklist.added", {
          normalizedListingId,
          sellerKey: blocked.sellerKey,
          inserted: blocked.inserted,
          contactKeys,
          kpi: true,
        });
      } else if (contactKeys.length > 0) {
        log("ingest.dealer_blacklist.contact_keys", {
          normalizedListingId,
          contactKeys,
          kpi: true,
        });
      } else {
        log("ingest.dealer_blacklist.awaiting_seller_enrich", {
          normalizedListingId,
          kpi: true,
        });
      }
    } catch (err) {
      log("ingest.dealer_blacklist.failed", {
        normalizedListingId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const opportunity = await getOpportunityDetail(db, normalizedListingId, { scraperReviewMode: true });
  if (!opportunity) {
    throw new OpportunityWorkflowError("opportunity_not_found", "Opportunity is not reviewable");
  }
  return opportunity;
}
export async function addOpportunityNote(
  db: SupabaseClient,
  normalizedListingId: string,
  actor: AppUser,
  note: string,
  metadata?: Record<string, unknown>,
): Promise<OpportunityDetail> {
  await assertListingExists(db, normalizedListingId);
  await assertReviewableOpportunity(db, normalizedListingId);

  const existing = await getWorkflowRow(db, normalizedListingId);
  assertCanMutateWorkflowState(actor, existing);

  const trimmed = note.trim();
  if (!trimmed) {
    throw new OpportunityWorkflowError("validation_error", "Note cannot be empty");
  }

  const actionMetadata: Record<string, unknown> = { ...(metadata ?? {}) };
  if (metadata?.maxbuy_recommendation_id) {
    actionMetadata.source = "maxbuy";
  }

  await writeOpportunityAction(db, {
    normalizedListingId,
    actorUserId: actor.id,
    action: "note_added",
    notes: trimmed,
    metadata: actionMetadata,
  });

  const opportunity = await getOpportunityDetail(db, normalizedListingId, { scraperReviewMode: true });
  if (!opportunity) {
    throw new OpportunityWorkflowError("opportunity_not_found", "Opportunity is not reviewable");
  }
  return opportunity;
}
