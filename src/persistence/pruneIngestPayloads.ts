import type { SupabaseClient } from "./supabase";
import { log, logError } from "../logging/logger";

/** Keep this many days of raw Apify payloads and schema-drift samples. */
export const INGEST_PAYLOAD_RETENTION_DAYS = 14;

/** Row cap per database call. The function also stops itself after ~4 seconds. */
export const PRUNE_MAX_RAW_DELETES_PER_CALL = 25000;

/**
 * Each call is its own short transaction (the Data API cancels a statement
 * after 8 seconds), so one slow call cannot undo the rest. A run keeps calling
 * until nothing old is left, the time budget is spent, or the call cap is hit.
 * The first live call removed only 1,500 rows in 4 seconds, so the budget is
 * time, not a small call count: 8 minutes leaves room inside the 15-minute
 * cron limit for the other daily jobs.
 */
export const PRUNE_MAX_RUN_MS = 8 * 60 * 1000;
export const PRUNE_MAX_CALLS = 300;

export type PruneIngestPayloadsOptions = {
  maxCalls?: number;
  maxRunMs?: number;
  /** Clock, for tests. */
  now?: () => number;
};

export type PruneIngestPayloadsResult = {
  driftDeleted: number;
  rawDeleted: number;
  /** Database calls made this run. */
  calls: number;
  /** True when old rows were still left after the last call. */
  hasMore: boolean;
};

export async function pruneIngestPayloads(
  db: SupabaseClient,
  retentionDays: number = INGEST_PAYLOAD_RETENTION_DAYS,
  options: PruneIngestPayloadsOptions = {},
): Promise<PruneIngestPayloadsResult> {
  const maxCalls = options.maxCalls ?? PRUNE_MAX_CALLS;
  const maxRunMs = options.maxRunMs ?? PRUNE_MAX_RUN_MS;
  const now = options.now ?? Date.now;
  const startedAt = now();
  const result: PruneIngestPayloadsResult = {
    driftDeleted: 0,
    rawDeleted: 0,
    calls: 0,
    hasMore: false,
  };

  while (result.calls < maxCalls && now() - startedAt < maxRunMs) {
    const { data, error } = await db.rpc("prune_ingest_payloads", {
      retention_days: retentionDays,
      max_raw_deletes: PRUNE_MAX_RAW_DELETES_PER_CALL,
    });
    if (error) {
      // Earlier calls already committed; say how far this run got.
      logError("persistence", "prune_ingest_payloads.failed", error);
      log("prune_ingest_payloads.stopped_early", { ...result });
      throw error;
    }
    const row = (data ?? {}) as {
      drift_deleted?: number;
      raw_deleted?: number;
      has_more?: boolean;
    };
    const rawDeleted = Number(row.raw_deleted ?? 0);
    result.calls += 1;
    result.driftDeleted += Number(row.drift_deleted ?? 0);
    result.rawDeleted += rawDeleted;
    result.hasMore = row.has_more === true;
    // Done, or a call that removed nothing: do not spin.
    if (!result.hasMore || rawDeleted === 0) break;
  }

  log("prune_ingest_payloads.complete", { ...result, kpi: true });
  return result;
}
