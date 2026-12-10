import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types/env";
import type { SupabaseClient } from "../src/persistence/supabase";

vi.mock("../src/persistence/rawListings", () => ({ insertRawListing: vi.fn() }));
vi.mock("../src/persistence/deadLetter", () => ({ writeDeadLetter: vi.fn() }));
vi.mock("../src/persistence/filteredOut", () => ({ writeFilteredOut: vi.fn() }));
vi.mock("../src/persistence/schemaDrift", async (original) => ({
  ...(await original<object>()),
  writeSchemaDrift: vi.fn(),
}));
vi.mock("../src/persistence/blockedSellers", async (original) => ({
  ...(await original<object>()),
  loadBlockedSellerLookup: vi.fn(),
  loadKnownDealerLookup: vi.fn(),
  upsertBlockedSeller: vi.fn(),
  countLiveFacebookListingsForSellerUrl: vi.fn(),
}));
vi.mock("../src/persistence/listingContactKeys", () => ({ matchRepeatedListingContact: vi.fn() }));
vi.mock("../src/persistence/normalizedListings", () => ({
  upsertNormalizedListing: vi.fn(),
  setNormalizedListingEntryMethod: vi.fn(),
  loadStoredSellersByListingUrls: vi.fn(),
  stampNormalizedListingSeller: vi.fn(),
  updateNormalizedListingYmms: vi.fn(),
}));
vi.mock("../src/persistence/opportunityWorkflow", async (original) => ({
  ...(await original<object>()),
  suppressOpportunityForBlockedSeller: vi.fn(),
}));
vi.mock("../src/persistence/sellerTypes", () => ({
  saveListingSellerType: vi.fn(),
  moveListingsToDealer: vi.fn(),
}));
vi.mock("../src/persistence/sellerClassifyCache", () => ({
  loadSellerClassifyCache: vi.fn(),
  saveSellerClassifyCache: vi.fn(),
}));
vi.mock("../src/persistence/vehicleCandidates", () => ({ upsertVehicleCandidate: vi.fn() }));
vi.mock("../src/persistence/duplicateGroups", () => ({ linkNormalizedListingToCandidate: vi.fn() }));
vi.mock("../src/persistence/buyBoxRules", () => ({ fetchActiveBuyBoxRules: vi.fn() }));
vi.mock("../src/persistence/leads", () => ({ upsertLead: vi.fn() }));
vi.mock("../src/persistence/buyBoxScoreAttributions", () => ({ insertBuyBoxScoreAttribution: vi.fn() }));
vi.mock("../src/persistence/valuationSnapshots", () => ({
  writeValuationSnapshot: vi.fn(),
  writeValuationMissSnapshot: vi.fn(),
}));
vi.mock("../src/persistence/vehicleEnrichments", () => ({ writeVehicleEnrichment: vi.fn() }));
vi.mock("../src/ingest/ingestMaxbuyEvaluate", async (original) => ({
  ...(await original<object>()),
  scheduleIngestMaxbuyEvaluate: vi.fn(),
}));
vi.mock("../src/valuation/workerClient", async (original) => ({
  ...(await original<object>()),
  getMmrLookupOutcome: vi.fn(),
  retryMmrAfterCoxNoData: vi.fn(),
  createLlmYmmsPrefetch: vi.fn(),
}));
vi.mock("../src/llm/sellerClassifyClient", async (original) => ({
  ...(await original<object>()),
  callAnthropicForSellerClassify: vi.fn(),
}));

import { runIngestItemLoop } from "../src/ingest/runIngestItemLoop";
import { scheduleIngestMaxbuyEvaluate } from "../src/ingest/ingestMaxbuyEvaluate";
import { callAnthropicForSellerClassify } from "../src/llm/sellerClassifyClient";
import {
  countLiveFacebookListingsForSellerUrl,
  loadBlockedSellerLookup,
  loadKnownDealerLookup,
  upsertBlockedSeller,
} from "../src/persistence/blockedSellers";
import { fetchActiveBuyBoxRules } from "../src/persistence/buyBoxRules";
import { writeFilteredOut } from "../src/persistence/filteredOut";
import { upsertLead } from "../src/persistence/leads";
import { matchRepeatedListingContact } from "../src/persistence/listingContactKeys";
import {
  loadStoredSellersByListingUrls,
  upsertNormalizedListing,
} from "../src/persistence/normalizedListings";
import { suppressOpportunityForBlockedSeller } from "../src/persistence/opportunityWorkflow";
import { insertRawListing } from "../src/persistence/rawListings";
import { loadSellerClassifyCache } from "../src/persistence/sellerClassifyCache";
import { moveListingsToDealer, saveListingSellerType } from "../src/persistence/sellerTypes";
import { upsertVehicleCandidate } from "../src/persistence/vehicleCandidates";
import {
  createLlmYmmsPrefetch,
  getMmrLookupOutcome,
  retryMmrAfterCoxNoData,
} from "../src/valuation/workerClient";

const MMR = 20_000;
const PROFILE = "https://www.facebook.com/marketplace/profile/123";
const db = {} as SupabaseClient;
const BASE_ENV = {
  MMR_FIRST_REGIONS: "dallas_tx",
  MANHEIM_LOOKUP_MODE: "worker",
  SELLER_CLASSIFY_ENABLED: "true",
} as unknown as Env;

const hit = {
  kind: "hit",
  result: { mmrValue: MMR, confidence: "high", method: "year_make_model", rawResponse: {} },
} as never;
const miss = (reason: string, extra = {}) => ({ kind: "miss", reason, method: "year_make_model", ...extra }) as never;
const photo = (seller_type: string, confidence: number) =>
  ({
    kind: "ok",
    proposal: { seller_type, confidence, reasoning: "r", signals: [] },
    latencyMs: 1,
    model: "m",
  }) as never;

const car = (over: Record<string, unknown> = {}) => ({
  url: "https://www.facebook.com/marketplace/item/1",
  title: "2020 Toyota Camry SE",
  year: 2020,
  make: "Toyota",
  model: "Camry",
  mileage: 60_000,
  price: 15_000,
  images: ["https://img.example.com/1.jpg"],
  ...over,
});

async function ingest(item = car(), opts: { env?: Partial<Env>; loopDeadline?: number; region?: string } = {}) {
  const waiting: Promise<unknown>[] = [];
  const result = await runIngestItemLoop({
    db,
    run: { id: "run-1" } as never,
    payload: {
      source: "facebook",
      run_id: "tavscraper-dal-1",
      region: opts.region ?? "dallas_tx",
      scraped_at: new Date().toISOString(),
      items: [item],
    } as never,
    env: { ...BASE_ENV, ...opts.env },
    execCtx: { waitUntil: (p: Promise<unknown>) => void waiting.push(p) } as unknown as ExecutionContext,
    ...(opts.loopDeadline && { loopDeadline: opts.loopDeadline }),
  });
  await Promise.all(waiting);
  return result;
}

const savedSeller = () => vi.mocked(saveListingSellerType).mock.calls.at(-1)?.[2];
const photoChecks = () => vi.mocked(callAnthropicForSellerClassify).mock.calls.length;
const leads = () => vi.mocked(upsertLead).mock.calls.length;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(insertRawListing).mockResolvedValue({ id: "raw-1" });
  vi.mocked(upsertNormalizedListing).mockResolvedValue({ id: "nl-1", isNew: true, priceChanged: false, mileageChanged: false });
  vi.mocked(upsertVehicleCandidate).mockResolvedValue({ id: "vc-1", isNew: true });
  vi.mocked(upsertLead).mockResolvedValue({ id: "lead-1", created: true });
  vi.mocked(fetchActiveBuyBoxRules).mockResolvedValue([]);
  vi.mocked(loadStoredSellersByListingUrls).mockResolvedValue(new Map());
  vi.mocked(loadSellerClassifyCache).mockResolvedValue(new Map());
  vi.mocked(loadKnownDealerLookup).mockResolvedValue({ keys: new Set() });
  vi.mocked(countLiveFacebookListingsForSellerUrl).mockResolvedValue(1);
  vi.mocked(matchRepeatedListingContact).mockResolvedValue(null);
  vi.mocked(createLlmYmmsPrefetch).mockReturnValue({ consume: async () => ({ kind: "llm_hit" }) } as never);
  vi.mocked(getMmrLookupOutcome).mockResolvedValue(hit);
  vi.mocked(callAnthropicForSellerClassify).mockResolvedValue(photo("private_party", 0.9));
});

describe("MMR-first: price decides the lead", () => {
  it("under MMR by any amount: photo check, seller type and lead", async () => {
    const result = await ingest(car({ price: MMR - 1 }));
    expect(photoChecks()).toBe(1);
    expect(savedSeller()).toMatchObject({ sellerType: "private_party", source: "photo", confidence: 0.9 });
    expect(result.created_leads).toBe(1);
  });

  it.each([["exactly at", MMR], ["over", MMR + 1]])("%s MMR: saved, no lead, no paid check", async (_label, price) => {
    const result = await ingest(car({ price }));
    expect(photoChecks()).toBe(0);
    expect(leads()).toBe(0);
    expect(savedSeller()).toMatchObject({ sellerType: "unknown", source: null });
    expect(result).toMatchObject({ processed: 1, rejected: 0 });
  });

  it("no MMR: free checks only, no lead", async () => {
    vi.mocked(getMmrLookupOutcome).mockResolvedValue(miss("trim_missing"));
    vi.mocked(countLiveFacebookListingsForSellerUrl).mockResolvedValue(4);
    await ingest(car({ seller_url: PROFILE }));
    expect(photoChecks()).toBe(0);
    expect(leads()).toBe(0);
    expect(savedSeller()).toMatchObject({ sellerType: "dealer", source: "repeat_seller" });
  });

  it("no asking price: no lead", async () => {
    await ingest(car({ price: undefined }));
    expect(leads()).toBe(0);
  });
});

describe("MMR-first: dealers are kept", () => {
  const dealerCases: Array<[string, () => Record<string, unknown>]> = [
    ["known_dealer", () => {
      vi.mocked(loadKnownDealerLookup).mockResolvedValue({ keys: new Set([`url:${PROFILE}`]) });
      return { seller_url: PROFILE };
    }],
    ["scraper_dealership", () => ({ details: { vehicle: { dealershipName: "Big Lot Motors" } } })],
    ["heuristic", () => ({ description: "We finance! Visit our lot." })],
    ["contact_repeat", () => {
      vi.mocked(matchRepeatedListingContact).mockResolvedValue({
        contactKey: "phone:1", vehicleCount: 3, otherListingUrls: [], source: "contact_repeat",
      });
      return {};
    }],
    ["repeat_seller", () => {
      vi.mocked(countLiveFacebookListingsForSellerUrl).mockResolvedValue(4);
      return { seller_url: PROFILE };
    }],
  ];

  it.each(dealerCases)("%s: under MMR becomes a dealer lead with no paid check", async (source, setup) => {
    const result = await ingest(car(setup()));
    expect(savedSeller()).toMatchObject({ sellerType: "dealer", source });
    expect(photoChecks()).toBe(0);
    expect(result.created_leads).toBe(1);
    expect(writeFilteredOut).not.toHaveBeenCalled();
    expect(suppressOpportunityForBlockedSeller).not.toHaveBeenCalled();
  });

  it("the photo check can find a dealer too", async () => {
    vi.mocked(callAnthropicForSellerClassify).mockResolvedValue(photo("dealer", 0.9));
    const result = await ingest();
    expect(savedSeller()).toMatchObject({ sellerType: "dealer", source: "photo" });
    expect(result.created_leads).toBe(1);
  });

  it("a photo check under 0.85 is not enough to call it a dealer", async () => {
    vi.mocked(callAnthropicForSellerClassify).mockResolvedValue(photo("dealer", 0.8));
    await ingest();
    expect(savedSeller()).toMatchObject({ sellerType: "unknown", source: "photo", confidence: 0.8 });
  });

  it("saves the dealership's name", async () => {
    await ingest(car({ details: { vehicle: { dealershipName: "Big Lot Motors" } } }));
    expect(savedSeller()).toMatchObject({ dealershipName: "Big Lot Motors" });
  });

  it("remembers a repeat seller", async () => {
    vi.mocked(countLiveFacebookListingsForSellerUrl).mockResolvedValue(4);
    await ingest(car({ seller_url: PROFILE }));
    expect(upsertBlockedSeller).toHaveBeenCalledWith(db, expect.objectContaining({ sellerUrl: PROFILE, listingCount: 4 }));
  });

  it("a repeated phone moves the seller's earlier cars instead of hiding them", async () => {
    vi.mocked(matchRepeatedListingContact).mockResolvedValue({
      contactKey: "phone:1", vehicleCount: 3, otherListingUrls: ["https://fb.com/2"], source: "contact_repeat",
    });
    vi.mocked(loadStoredSellersByListingUrls).mockImplementation(async (_db, _source, urls) =>
      new Map(urls.includes("https://fb.com/2") ? [["https://fb.com/2", { listingId: "nl-2", sellerUrl: null, sellerName: null }]] : []),
    );
    await ingest();
    expect(moveListingsToDealer).toHaveBeenCalledWith(db, ["nl-2"], "contact_repeat");
    expect(suppressOpportunityForBlockedSeller).not.toHaveBeenCalled();
  });

  it("records the phone and text of a seller we already know", async () => {
    vi.mocked(loadKnownDealerLookup).mockResolvedValue({ keys: new Set([`url:${PROFILE}`]) });
    await ingest(car({ seller_url: PROFILE }));
    expect(matchRepeatedListingContact).toHaveBeenCalledTimes(1);
  });

  it("Max buy runs for a dealer only when the car is under MMR", async () => {
    const details = { vehicle: { dealershipName: "Big Lot Motors" } };
    await ingest(car({ details, price: MMR + 1 }));
    expect(scheduleIngestMaxbuyEvaluate).not.toHaveBeenCalled();
    await ingest(car({ details }));
    expect(scheduleIngestMaxbuyEvaluate).toHaveBeenCalledTimes(1);
  });

  it("asks Claude to name dealer cars", async () => {
    await ingest(car({ description: "We finance! Visit our lot." }));
    expect(vi.mocked(createLlmYmmsPrefetch).mock.calls[0]![0].size).toBe(1);
  });

  it("alerts stay Individuals only", async () => {
    const cheap = car({ price: 5_000 });
    vi.mocked(fetchActiveBuyBoxRules).mockResolvedValue([
      {
        id: "r", ruleId: "r", version: 1, make: null, model: null, yearMin: null, yearMax: null,
        maxMileage: null, minMileage: null, targetPricePctOfMmr: 100, regions: null, sources: null,
        priorityScore: 1, isActive: true,
      },
    ]);
    const individual = await ingest(cheap);
    const dealer = await ingest({ ...cheap, details: { vehicle: { dealershipName: "Big Lot" } } } as never);
    expect(dealer.created_leads).toBe(1);
    expect(dealer.excellentLeads).toEqual([]);
    expect(individual.excellentLeads).toHaveLength(1);
  });
});

describe("MMR-first: the lead survives a failed seller check", () => {
  it.each([["times out", { kind: "timeout" }], ["is not configured", { kind: "not_configured" }]])(
    "photo check %s: unknown seller, lead kept",
    async (_label, outcome) => {
      vi.mocked(callAnthropicForSellerClassify).mockResolvedValue(outcome as never);
      const result = await ingest();
      expect(savedSeller()).toMatchObject({ sellerType: "unknown" });
      expect(result.created_leads).toBe(1);
    },
  );

  it("photo check throws, and saving the seller type throws: lead kept", async () => {
    vi.mocked(callAnthropicForSellerClassify).mockRejectedValue(new Error("boom"));
    vi.mocked(saveListingSellerType).mockRejectedValue(new Error("db"));
    expect((await ingest()).created_leads).toBe(1);
  });

  it("close to the time limit: skips the photo check, keeps the lead", async () => {
    const result = await ingest(car(), { loopDeadline: Date.now() + 3_000 });
    expect(photoChecks()).toBe(0);
    expect(savedSeller()).toMatchObject({ sellerType: "unknown" });
    expect(result.created_leads).toBe(1);
  });
});

describe("MMR-first: cars priced on a retry", () => {
  it("cox_no_data retry: checks the seller and creates the lead", async () => {
    vi.mocked(getMmrLookupOutcome).mockResolvedValue(miss("cox_no_data", { lookupModel: "CAMRY", lookupTrim: "4D SE" }));
    vi.mocked(retryMmrAfterCoxNoData).mockResolvedValue(hit);
    const result = await ingest();
    expect(result.created_leads).toBe(0);
    expect(leads()).toBe(1);
    expect(photoChecks()).toBe(1);
    expect(savedSeller()).toMatchObject({ sellerType: "private_party", source: "photo" });
    expect(scheduleIngestMaxbuyEvaluate).toHaveBeenCalledTimes(1);
  });

  it("rate-limit retry: remembers what the free checks found", async () => {
    vi.mocked(getMmrLookupOutcome).mockResolvedValueOnce(miss("cox_rate_limited")).mockResolvedValueOnce(hit);
    await ingest(car({ details: { vehicle: { dealershipName: "Big Lot Motors" } } }));
    expect(leads()).toBe(1);
    expect(photoChecks()).toBe(0);
    expect(savedSeller()).toMatchObject({ sellerType: "dealer", source: "scraper_dealership" });
  });

  it("setting off: a retry only saves the MMR, as before", async () => {
    vi.mocked(getMmrLookupOutcome).mockResolvedValueOnce(miss("cox_rate_limited")).mockResolvedValueOnce(hit);
    vi.mocked(loadBlockedSellerLookup).mockResolvedValue(null);
    await ingest(car(), { env: { MMR_FIRST_REGIONS: "" } });
    expect(leads()).toBe(0);
    expect(saveListingSellerType).not.toHaveBeenCalled();
    expect(scheduleIngestMaxbuyEvaluate).toHaveBeenCalledTimes(1);
  });
});

describe("MMR_FIRST_REGIONS", () => {
  const dealerAd = car({ description: "We finance! Visit our lot." });
  const dropped = () => vi.mocked(writeFilteredOut).mock.calls.length === 1;

  it.each([
    ["empty", "", "dallas_tx", true],
    ["missing", undefined, "dallas_tx", true],
    ["another region", "houston_tx", "dallas_tx", true],
    ["listed", "houston_tx, dallas_tx", "dallas_tx", false],
    ["all", "all", "miami_fl", false],
  ])("%s", async (_label, setting, region, isDropped) => {
    await ingest(dealerAd, { env: { MMR_FIRST_REGIONS: setting } as Partial<Env>, region });
    expect(dropped()).toBe(isDropped);
    expect(vi.mocked(loadKnownDealerLookup).mock.calls.length).toBe(isDropped ? 0 : 1);
    expect(vi.mocked(loadBlockedSellerLookup).mock.calls.length).toBe(isDropped ? 1 : 0);
  });

  it("junk is still dropped with a reason", async () => {
    await ingest(car({ title: "2020 Toyota Camry salvage title" }));
    expect(vi.mocked(writeFilteredOut).mock.calls[0]![2]).toMatchObject({ reason_code: "salvage_or_rebuilt_title" });
    expect(getMmrLookupOutcome).not.toHaveBeenCalled();
  });
});
