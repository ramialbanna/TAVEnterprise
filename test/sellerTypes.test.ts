import { describe, expect, it } from "vitest";
import { loadKnownDealerLookup } from "../src/persistence/blockedSellers";
import { moveListingsToDealer, saveListingSellerType } from "../src/persistence/sellerTypes";
import type { SupabaseClient } from "../src/persistence/supabase";

type Call = { table: string; steps: Array<[string, ...unknown[]]> };

/** Records every chained call and answers each table with fixed rows. */
function fakeDb(rows: Record<string, unknown[]> = {}) {
  const calls: Call[] = [];
  const db = {
    from(table: string) {
      const call: Call = { table, steps: [] };
      calls.push(call);
      const chain: Record<string, unknown> = {};
      for (const step of ["select", "update", "eq", "in", "is", "or", "not"]) {
        chain[step] = (...args: unknown[]) => {
          call.steps.push([step, ...args]);
          return chain;
        };
      }
      chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: rows[table] ?? [], error: null });
      return chain;
    },
  };
  const step = (call: Call | undefined, name: string) => call?.steps.find(([n]) => n === name)?.slice(1);
  return { db: db as unknown as SupabaseClient, calls, step };
}

const NOT_A_PERSON = "seller_type_source.is.null,seller_type_source.neq.buyer";

describe("saveListingSellerType", () => {
  it("never replaces a person's choice", async () => {
    const { db, calls, step } = fakeDb();
    await saveListingSellerType(db, "nl-1", { sellerType: "dealer", source: "photo", confidence: 0.9 });
    expect(step(calls[0], "update")![0]).toMatchObject({
      seller_type: "dealer", seller_type_source: "photo", seller_type_confidence: 0.9,
    });
    expect(step(calls[0], "or")).toEqual([NOT_A_PERSON]);
  });

  it("only writes `unknown` where there is no answer yet", async () => {
    const { db, calls, step } = fakeDb();
    await saveListingSellerType(db, "nl-1", { sellerType: "unknown", source: null, confidence: null });
    expect(step(calls[0], "is")).toEqual(["seller_type", null]);
  });
});

describe("moveListingsToDealer", () => {
  it("leaves cars someone has claimed or been assigned, and a person's choice", async () => {
    const { db, calls, step } = fakeDb({
      opportunity_workflow: [{ normalized_listing_id: "claimed" }],
      leads: [{ normalized_listing_id: "assigned" }],
    });
    await moveListingsToDealer(db, ["free", "claimed", "assigned", "free"], "contact_repeat");
    const update = calls.find((call) => call.table === "normalized_listings");
    expect(step(update, "in")).toEqual(["id", ["free"]]);
    expect(step(update, "or")).toEqual([NOT_A_PERSON]);
  });

  it("does nothing without cars", async () => {
    const { db, calls } = fakeDb();
    await moveListingsToDealer(db, [], "contact_repeat");
    expect(calls).toEqual([]);
  });
});

describe("loadKnownDealerLookup", () => {
  it("asks for each seller in the batch, so a long list is never cut short", async () => {
    const key = "url:https://www.facebook.com/marketplace/profile/1";
    const { db, calls, step } = fakeDb({ blocked_sellers: [{ seller_key: key }] });
    const urls = Array.from({ length: 120 }, (_, i) => `https://www.facebook.com/marketplace/profile/${i}/?ref=x`);
    const lookup = await loadKnownDealerLookup(db, "facebook", [...urls, urls[0]!]);
    expect(lookup?.keys.has(key)).toBe(true);
    const asked = calls.flatMap((call) => step(call, "in")![1] as string[]);
    expect(asked).toHaveLength(120);
    expect(asked).toContain(key);
  });

  it("is Facebook only, and makes no call when no car has a seller", async () => {
    const { db, calls } = fakeDb();
    expect(await loadKnownDealerLookup(db, "craigslist", ["https://x.test/1"])).toBeNull();
    expect((await loadKnownDealerLookup(db, "facebook", []))?.keys.size).toBe(0);
    expect(calls).toEqual([]);
  });
});
