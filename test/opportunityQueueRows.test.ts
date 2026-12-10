import { describe, expect, it, vi } from "vitest";
import { listOpportunities, listOpportunityCounts } from "../src/persistence/opportunities";
import { parseOpportunityQueueRows } from "../src/persistence/opportunityQueueRows";
import type { SupabaseClient } from "../src/persistence/supabase";

const NOW = Date.now();
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const ahead = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();
const ME = "user-me";

type Row = Record<string, unknown>;

function listing(id: string, over: Row = {}): Row {
  return {
    id, source: "facebook", source_run_id: null, region: "dallas_tx", title: `2019 Ford ${id}`,
    year: 2019, make: "Ford", model: "F-150", trim: null, vin: null, price: 20_000, mileage: 80_000,
    listing_url: `https://example.com/${id}`, entry_method: "scraper", first_seen_at: ago(2),
    last_seen_at: ago(1), posted_at: null, scrape_count: 1, price_changed: false,
    mileage_changed: false, freshness_status: "new", body_type: null, engine: null,
    transmission: null, exterior_color: null, seller_name: null, seller_url: null, city: null,
    state: null, tav_scraper_seen_at: null, ...over,
  };
}
const valuation = (id: string, mmr: number | null): Row => ({
  normalized_listing_id: id, mmr_value: mmr, mileage: 80_000,
  missing_reason: mmr === null ? "model_conflict" : null, vehicle_candidate_id: null,
  lookup_trim: null, normalization_confidence: "exact", fetched_at: ago(1),
});
const lead = (id: string, over: Row = {}): Row => ({
  id: `lead-${id}`, normalized_listing_id: id, vehicle_candidate_id: null, status: "new",
  grade: "good", final_score: 80, reason_codes: [], mmr_value: 25_000, assigned_to: null,
  assigned_at: null, lock_expires_at: null, created_at: ago(2), ...over,
});
const workflow = (id: string, over: Row = {}): Row => ({
  normalized_listing_id: id, status: "assigned", assigned_to_user_id: null, assigned_at: null,
  assigned_by_user_id: null, claimed_by_user_id: null, claimed_at: null, claim_expires_at: null,
  last_evaluated_by_user_id: null, last_evaluated_at: null, assigned_to_name: null,
  claimed_by_name: null, last_evaluated_by_name: null, ...over,
});
/** Like the database function: empty fields are dropped. */
const car = (l: Row, v: Row | null = null, ld: Row | null = null, w: Row | null = null, m: Row | null = null, b: Row | null = null) =>
  JSON.parse(
    JSON.stringify({ listing: l, valuation: v, lead: ld, workflow: w, manual: m, maxbuy: b }, (_k, x) => x ?? undefined),
  ) as Row;

const DEALER_URL = "https://www.facebook.com/marketplace/profile/123";

const ACTIVE = {
  rows: [
    car(listing("fresh"), valuation("fresh", 25_000), lead("fresh"), null, null, {
      id: "rec-1", verdict: "buy", recommended_max_buy: 21_000, data_strength: "strong", created_at: ago(1),
    }),
    car(listing("old", { last_seen_at: ago(100) }), valuation("old", 25_000), lead("old", { created_at: ago(100) })),
    car(
      listing("mine"), valuation("mine", 25_000), lead("mine", { created_at: ago(400), assigned_to: ME }),
      workflow("mine", { claimed_by_user_id: ME, claim_expires_at: ahead(2), claimed_by_name: "Sam" }),
    ),
    car(listing("dealer", { seller_url: `${DEALER_URL}/?ref=x` }), valuation("dealer", 25_000), lead("dealer")),
    car(listing("no-mmr"), valuation("no-mmr", null)),
    car(listing("over"), valuation("over", 10_000)),
  ],
  blocked_seller_keys: [`url:${DEALER_URL}`],
};
const FLAGGED = {
  rows: [car(listing("bad"), valuation("bad", 25_000), lead("bad", { status: "bad_lead" }))],
  blocked_seller_keys: [],
};

function fakeDb() {
  const rpc = vi.fn(async (_name: string, args: Row) => ({
    data: args.p_flagged ? FLAGGED : ACTIVE,
    error: null,
  }));
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "in", "order"]) chain[m] = vi.fn(() => chain);
  chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null });
  const from = vi.fn((_table: string) => chain);
  return { db: { rpc, from } as unknown as SupabaseClient, rpc, from };
}

const ids = async (view: string) => {
  const { db } = fakeDb();
  const page = await listOpportunities(db, {
    engine: "sql", limit: 100, view: view as never, viewerUserId: ME, scraperReviewMode: true,
  });
  return page.items.map((item) => item.id).sort();
};

describe("one-call queue", () => {
  it("applies each tab's existing rules", async () => {
    expect(await ids("needs_action")).toEqual(["fresh", "mine"]);
    expect(await ids("mine")).toEqual(["mine"]);
    expect(await ids("worth_a_look")).toEqual(["fresh", "mine", "old"]);
    expect(await ids("scraper_review")).toEqual(["no-mmr", "over"]);
    expect(await ids("flagged_leads")).toEqual(["bad"]);
  });

  it("hides cars from blocked sellers", async () => {
    expect(await ids("all")).not.toContain("dealer");
  });

  it("gives every tab a count that matches its rows", async () => {
    const { db } = fakeDb();
    const counts = await listOpportunityCounts(db, { engine: "sql", viewerUserId: ME, scraperReviewMode: true });
    for (const view of ["needs_action", "mine", "worth_a_look", "scraper_review", "flagged_leads", "all"] as const) {
      expect([view, counts[view]]).toEqual([view, (await ids(view)).length]);
    }
  });

  it("reads the whole queue, Max buy included, in one call", async () => {
    const { db, rpc, from } = fakeDb();
    const page = await listOpportunities(db, { engine: "sql", limit: 100, view: "needs_action", region: "dallas_tx" });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("opportunity_queue_rows", {
      p_side: "individual", p_flagged: false, p_source: null, p_region: "dallas_tx",
    });
    expect(from).not.toHaveBeenCalled();
    expect(page.items.find((item) => item.id === "fresh")?.maxbuySummary).toMatchObject({
      recommendationId: "rec-1", recommendedMaxBuy: 21_000,
    });
    expect(page.items.find((item) => item.id === "mine")?.maxbuySummary).toBeNull();
  });

  it("throws the database error instead of showing an empty queue", async () => {
    const db = { rpc: async () => ({ data: null, error: new Error("timeout") }) } as unknown as SupabaseClient;
    await expect(listOpportunities(db, { engine: "sql", limit: 10 })).rejects.toThrow("timeout");
  });
});

describe("Individuals and Dealerships", () => {
  const typed = (id: string, seller_type: string, over: Row = {}) => listing(id, { seller_type, ...over });
  const ROWS = {
    rows: [
      car(listing("before-launch"), valuation("before-launch", 25_000), lead("before-launch")),
      car(listing("before-launch-known", { seller_url: DEALER_URL }), valuation("before-launch-known", 25_000), lead("before-launch-known")),
      car(typed("person", "private_party"), valuation("person", 25_000), lead("person")),
      car(typed("dealer-lead", "dealer"), valuation("dealer-lead", 25_000), lead("dealer-lead")),
      car(typed("found-later", "unknown", { seller_url: DEALER_URL }), valuation("found-later", 25_000), lead("found-later")),
      car(typed("dealer-no-mmr", "dealer"), valuation("dealer-no-mmr", null)),
      car(typed("dealer-over", "dealer"), valuation("dealer-over", 10_000)),
      car(typed("dealer-near", "dealer"), valuation("dealer-near", 21_000)),
    ],
    blocked_seller_keys: [`url:${DEALER_URL}`],
  };
  const flagged = { rows: [car(typed("bad-dealer", "dealer"), null, lead("bad-dealer", { status: "bad_lead" })), ...FLAGGED.rows], blocked_seller_keys: [] };
  const db = { rpc: async (_n: string, args: Row) => ({ data: args.p_flagged ? flagged : ROWS, error: null }) } as unknown as SupabaseClient;
  const on = async (side: "individual" | "dealer" | undefined, view: string) => {
    const page = await listOpportunities(db, {
      engine: "sql", limit: 100, view: view as never, scraperReviewMode: true, ...(side && { side }),
    });
    return page.items.map((item) => item.id).sort();
  };

  it("shows Individuals unless asked for the other side", async () => {
    expect(await on(undefined, "all")).toEqual(["before-launch", "person"]);
    expect(await on("individual", "scraper_review")).toEqual([]);
    expect(await on("individual", "flagged_leads")).toEqual(["bad"]);
  });

  it("shows dealer leads, and only no-MMR dealer cars under Unprocessed", async () => {
    expect(await on("dealer", "all")).toEqual(["dealer-lead", "found-later"]);
    expect(await on("dealer", "scraper_review")).toEqual(["dealer-no-mmr"]);
    expect(await on("dealer", "flagged_leads")).toEqual(["bad-dealer"]);
  });

  it("gives each side counts that match its rows", async () => {
    for (const side of ["individual", "dealer"] as const) {
      const counts = await listOpportunityCounts(db, { engine: "sql", scraperReviewMode: true, side });
      for (const view of ["needs_action", "worth_a_look", "scraper_review", "flagged_leads", "all"] as const) {
        expect([side, view, counts[view]]).toEqual([side, view, (await on(side, view)).length]);
      }
    }
  });
});

describe("parseOpportunityQueueRows", () => {
  it("uses names when present and the user id when not", () => {
    const parsed = parseOpportunityQueueRows({
      rows: [
        car(
          listing("a"), null, null,
          workflow("a", { assigned_to_user_id: "u1", claimed_by_user_id: "u2", claimed_by_name: "Sam" }),
          { submitted_by_user_id: "u3", submitted_by_name: "Lee", assigned_to_user_id: "u4", assigned_to_name: null, created_at: ago(1) },
        ),
      ],
      blocked_seller_keys: [],
    });
    expect(parsed.workflowByListing.get("a")).toMatchObject({ assignedCloserName: "u1", claimedByName: "Sam" });
    expect(parsed.manualByListing.get("a")).toMatchObject({ submittedByName: "Lee", assignedCloserName: "u4" });
  });

  it("rejects a result with the wrong shape", () => {
    expect(() => parseOpportunityQueueRows(null)).toThrow();
    expect(() => parseOpportunityQueueRows({ rows: [{ listing: {} }] })).toThrow();
  });
});
