import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Env } from "../src/types/env";

// scheduled() builds a Supabase client, runs the sweep, then records the run.
// Mock all three collaborators so this is a pure control-flow test (no timers,
// no DB, no real RPC).
vi.mock("../src/persistence/supabase", () => ({
  getSupabaseClient: vi.fn(() => ({ __fake: "db" })),
}));
vi.mock("../src/stale/engine", () => ({
  runStaleSweep: vi.fn(),
}));
vi.mock("../src/catalog/syncCoxCatalogTree", () => ({
  runCoxCatalogSync: vi.fn(),
}));
vi.mock("../src/persistence/pruneIngestPayloads", () => ({
  pruneIngestPayloads: vi.fn(),
}));
vi.mock("../src/persistence/sourceRuns", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/persistence/sourceRuns")>();
  return {
    ...actual,
    closeStaleSourceRuns: vi.fn(),
  };
});
vi.mock("../src/persistence/cronRuns", () => ({
  recordCronRunSafe: vi.fn().mockResolvedValue(undefined),
  recordCronRun: vi.fn(),
  getLastCronRun: vi.fn(),
}));

import worker from "../src/index";
import { runStaleSweep } from "../src/stale/engine";
import { runCoxCatalogSync } from "../src/catalog/syncCoxCatalogTree";
import { pruneIngestPayloads } from "../src/persistence/pruneIngestPayloads";
import { closeStaleSourceRuns } from "../src/persistence/sourceRuns";
import { recordCronRunSafe } from "../src/persistence/cronRuns";

const env = {} as unknown as Env;
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
const event = {} as ScheduledEvent;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(recordCronRunSafe).mockResolvedValue(undefined);
});

describe("scheduled() — daily cron jobs", () => {
  it("records ok cron runs for stale sweep and catalog sync on success", async () => {
    vi.mocked(runStaleSweep).mockResolvedValue({ updated: 9 });
    vi.mocked(runCoxCatalogSync).mockResolvedValue({
      runId: "run-1",
      status: "completed",
      yearsSynced: [2020],
      rowCount: 100,
    });
    vi.mocked(pruneIngestPayloads).mockResolvedValue({ driftDeleted: 10, rawDeleted: 20, calls: 1, hasMore: false });
    vi.mocked(closeStaleSourceRuns).mockResolvedValue({ closed: 4 });

    await worker.scheduled(event, env, ctx);

    expect(vi.mocked(runStaleSweep)).toHaveBeenCalledOnce();
    expect(vi.mocked(pruneIngestPayloads)).toHaveBeenCalledOnce();
    expect(vi.mocked(closeStaleSourceRuns)).toHaveBeenCalledOnce();
    expect(vi.mocked(runCoxCatalogSync)).toHaveBeenCalledWith(
      env,
      expect.anything(),
      { mode: "missing" },
    );
    expect(vi.mocked(recordCronRunSafe)).toHaveBeenCalledTimes(4);
    expect(vi.mocked(recordCronRunSafe)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        jobName: "stale_sweep",
        status: "ok",
        detail: { updated: 9 },
      }),
    );
    expect(vi.mocked(recordCronRunSafe)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        jobName: "cox_catalog_sync",
        status: "ok",
        detail: expect.objectContaining({ rowCount: 100 }),
      }),
    );
    expect(vi.mocked(recordCronRunSafe)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        jobName: "prune_ingest_payloads",
        status: "ok",
        detail: { driftDeleted: 10, rawDeleted: 20, calls: 1, hasMore: false },
      }),
    );
    expect(vi.mocked(recordCronRunSafe)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        jobName: "close_stale_source_runs",
        status: "ok",
        detail: { closed: 4 },
      }),
    );
  });

  it("records a failed stale sweep and rethrows without running catalog sync", async () => {
    const boom = new Error("run_stale_sweep rpc exploded");
    vi.mocked(runStaleSweep).mockRejectedValue(boom);

    await expect(worker.scheduled(event, env, ctx)).rejects.toBe(boom);

    expect(vi.mocked(runCoxCatalogSync)).not.toHaveBeenCalled();
    expect(vi.mocked(pruneIngestPayloads)).not.toHaveBeenCalled();
    expect(vi.mocked(closeStaleSourceRuns)).not.toHaveBeenCalled();
    expect(vi.mocked(recordCronRunSafe)).toHaveBeenCalledOnce();
    expect(vi.mocked(recordCronRunSafe)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        jobName: "stale_sweep",
        status: "failed",
        detail: expect.objectContaining({ error: expect.anything() }),
      }),
    );
  });

  it("records catalog sync failure without failing the stale sweep cron", async () => {
    vi.mocked(runStaleSweep).mockResolvedValue({ updated: 2 });
    vi.mocked(runCoxCatalogSync).mockRejectedValue(new Error("catalog timeout"));
    vi.mocked(pruneIngestPayloads).mockResolvedValue({ driftDeleted: 0, rawDeleted: 0, calls: 1, hasMore: false });
    vi.mocked(closeStaleSourceRuns).mockResolvedValue({ closed: 0 });

    await worker.scheduled(event, env, ctx);

    expect(vi.mocked(pruneIngestPayloads)).toHaveBeenCalledOnce();
    expect(vi.mocked(closeStaleSourceRuns)).toHaveBeenCalledOnce();
    expect(vi.mocked(recordCronRunSafe)).toHaveBeenCalledTimes(4);
    expect(vi.mocked(recordCronRunSafe)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        jobName: "cox_catalog_sync",
        status: "failed",
      }),
    );
  });
});
