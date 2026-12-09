import { describe, it, expect, vi } from "vitest";
import {
  pruneIngestPayloads,
  PRUNE_MAX_RAW_DELETES_PER_CALL,
} from "../src/persistence/pruneIngestPayloads";
import type { SupabaseClient } from "../src/persistence/supabase";

type RpcReply = { data: unknown; error: unknown };

function makeDb(replies: RpcReply[]) {
  const rpc = vi.fn();
  for (const reply of replies) rpc.mockResolvedValueOnce(reply);
  return { db: { rpc } as unknown as SupabaseClient, rpc };
}

const more = (raw: number, drift = 0): RpcReply => ({
  data: { raw_deleted: raw, drift_deleted: drift, has_more: true },
  error: null,
});
const done = (raw: number, drift = 0): RpcReply => ({
  data: { raw_deleted: raw, drift_deleted: drift, has_more: false },
  error: null,
});

describe("pruneIngestPayloads", () => {
  it("keeps calling until the database reports nothing is left", async () => {
    const { db, rpc } = makeDb([more(15000, 7), more(14000), done(300)]);

    const result = await pruneIngestPayloads(db);

    expect(rpc).toHaveBeenCalledTimes(3);
    expect(rpc).toHaveBeenCalledWith("prune_ingest_payloads", {
      retention_days: 14,
      max_raw_deletes: PRUNE_MAX_RAW_DELETES_PER_CALL,
    });
    expect(result).toEqual({ driftDeleted: 7, rawDeleted: 29300, calls: 3, hasMore: false });
  });

  it("stops at the call cap and reports rows are still left", async () => {
    const { db, rpc } = makeDb([more(10), more(10), more(10), more(10)]);

    const result = await pruneIngestPayloads(db, 14, { maxCalls: 3 });

    expect(rpc).toHaveBeenCalledTimes(3);
    expect(result).toEqual({ driftDeleted: 0, rawDeleted: 30, calls: 3, hasMore: true });
  });

  it("stops when the time budget is spent and reports rows are still left", async () => {
    const { db, rpc } = makeDb([more(10), more(10), more(10), more(10)]);
    let clock = 0;
    const now = () => {
      const t = clock;
      clock += 4000;
      return t;
    };

    // Reads: start 0, then 4000 and 8000 before calls one and two, 12000 stops.
    const result = await pruneIngestPayloads(db, 14, { maxRunMs: 10000, now });

    expect(rpc).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ driftDeleted: 0, rawDeleted: 20, calls: 2, hasMore: true });
  });

  it("does not spin when a call deletes nothing but rows remain", async () => {
    const { db, rpc } = makeDb([more(500), more(0), more(500)]);

    const result = await pruneIngestPayloads(db);

    expect(rpc).toHaveBeenCalledTimes(2);
    expect(result.hasMore).toBe(true);
    expect(result.rawDeleted).toBe(500);
  });

  it("makes one call against the older function that has no has_more", async () => {
    const { db, rpc } = makeDb([{ data: { raw_deleted: 25000, drift_deleted: 1 }, error: null }]);

    const result = await pruneIngestPayloads(db);

    expect(rpc).toHaveBeenCalledOnce();
    expect(result).toEqual({ driftDeleted: 1, rawDeleted: 25000, calls: 1, hasMore: false });
  });

  it("throws when a call fails, after earlier calls ran", async () => {
    const boom = { code: "57014", message: "canceling statement due to statement timeout" };
    const { db, rpc } = makeDb([more(15000), { data: null, error: boom }]);

    await expect(pruneIngestPayloads(db)).rejects.toBe(boom);
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
