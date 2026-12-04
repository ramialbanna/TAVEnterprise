import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { performMmrLookup } from "../mmrLookup";
import type { MmrLookupDeps, MmrLookupInput } from "../mmrLookup";
import type { MmrResponseEnvelope } from "../../validate";
import type { ManheimVinResponse, ManheimYmmResponse } from "../../clients/manheim";
import { CacheLockError, ManheimUnavailableError } from "../../errors";
import {
  POSITIVE_CACHE_TTL_SECONDS as POS_TTL,
  NEGATIVE_CACHE_TTL_SECONDS as NEG_TTL,
} from "../../cache/constants";

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeDeps(): MmrLookupDeps & {
  client: { lookupByVin: ReturnType<typeof vi.fn>; lookupByYmm: ReturnType<typeof vi.fn> };
  cache:  { get: ReturnType<typeof vi.fn>; set: ReturnType<typeof vi.fn>; invalidate: ReturnType<typeof vi.fn> };
  lock:   { acquire: ReturnType<typeof vi.fn>; release: ReturnType<typeof vi.fn>; wait: ReturnType<typeof vi.fn> };
} {
  return {
    client: {
      lookupByVin: vi.fn(),
      lookupByYmm: vi.fn(),
    },
    cache: {
      get:        vi.fn(),
      set:        vi.fn(),
      invalidate: vi.fn(),
    },
    lock: {
      acquire: vi.fn(),
      release: vi.fn(),
      wait:    vi.fn(),
    },
  };
}

const VIN_INPUT: MmrLookupInput = {
  kind:    "vin",
  vin:     "1HGCM82633A123456",
  year:    2020,
  mileage: 45_000,
};

const YMM_INPUT: MmrLookupInput = {
  kind:  "ymm",
  year:  2020,
  make:  "Toyota",
  model: "Camry",
  trim:  "SE",
  mileage: 60_000,
};

const cachedEnvelope: MmrResponseEnvelope = {
  ok:                  true,
  mmr_value:           18_500,
  mileage_used:        45_000,
  is_inferred_mileage: false,
  cache_hit:           false, // cache stores the freshly-fetched form; service flips it to true on read
  source:              "manheim",
  fetched_at:          "2026-05-07T12:00:00.000Z",
  expires_at:          "2026-05-08T12:00:00.000Z",
  mmr_payload:         { items: [{ wholesale: { average: 18500 } }] },
  error_code:          null,
  error_message:       null,
};

const vinLiveResult: ManheimVinResponse = {
  mmr_value:  18_500,
  payload:    { items: [{ wholesale: { average: 18500 } }] },
  fetched_at: "2026-05-07T12:00:00.000Z",
  retryCount: 0,
};

const ymmLiveResult: ManheimYmmResponse = {
  mmr_value:  17_250,
  payload:    { items: [{ wholesale: { average: 17250 } }] },
  fetched_at: "2026-05-07T12:00:00.000Z",
  retryCount: 0,
};

// ── Suite ─────────────────────────────────────────────────────────────────────

describe("performMmrLookup", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  function logEvents(): Array<{ event: string; [k: string]: unknown }> {
    return logSpy.mock.calls.map((call) =>
      JSON.parse(String(call[0])) as { event: string; [k: string]: unknown },
    );
  }

  it("cache hit: returns cached envelope, no client call, no lock attempt", async () => {
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue(cachedEnvelope);

    const result = await performMmrLookup(
      { input: VIN_INPUT, requestId: "req-1" },
      deps,
    );

    expect(result.cache_hit).toBe(true);
    expect(result.mmr_value).toBe(18_500);
    expect(deps.client.lookupByVin).not.toHaveBeenCalled();
    expect(deps.client.lookupByYmm).not.toHaveBeenCalled();
    expect(deps.lock.acquire).not.toHaveBeenCalled();
    expect(deps.cache.set).not.toHaveBeenCalled();
  });

  it("cache miss + lock acquired → calls client, writes cache, returns cache_hit=false", async () => {
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue(null);                  // initial miss
    deps.lock.acquire.mockResolvedValue(true);
    deps.client.lookupByVin.mockResolvedValue(vinLiveResult);
    deps.cache.set.mockResolvedValue(undefined);
    deps.lock.release.mockResolvedValue(undefined);

    const result = await performMmrLookup(
      { input: VIN_INPUT, requestId: "req-2" },
      deps,
    );

    expect(result.cache_hit).toBe(false);
    expect(result.mmr_value).toBe(18_500);
    expect(result.source).toBe("manheim");
    expect(deps.client.lookupByVin).toHaveBeenCalledTimes(1);
    expect(deps.cache.set).toHaveBeenCalledTimes(1);
    expect(deps.lock.release).toHaveBeenCalledWith(
      "vin:1HGCM82633A123456:45000",
      "req-2",
    );
  });

  it("force_refresh: skips initial cache.get, calls client, writes cache", async () => {
    const deps = makeDeps();
    // Even if cache returned a value, force_refresh should bypass.
    deps.cache.get.mockResolvedValue(cachedEnvelope);
    deps.lock.acquire.mockResolvedValue(true);
    deps.client.lookupByVin.mockResolvedValue(vinLiveResult);

    const result = await performMmrLookup(
      { input: VIN_INPUT, requestId: "req-3", forceRefresh: true },
      deps,
    );

    // We must NOT have read the cache for the initial check OR the recheck.
    expect(deps.cache.get).not.toHaveBeenCalled();
    expect(deps.client.lookupByVin).toHaveBeenCalledTimes(1);
    expect(deps.cache.set).toHaveBeenCalledTimes(1);
    expect(result.cache_hit).toBe(false);
  });

  it("lock contention: acquire false → wait → cache populated → cache_hit=true", async () => {
    const deps = makeDeps();
    // Initial miss, then after waiting, a populated cache.
    deps.cache.get
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(cachedEnvelope);
    deps.lock.acquire.mockResolvedValue(false);
    deps.lock.wait.mockResolvedValue(undefined);

    const result = await performMmrLookup(
      { input: VIN_INPUT, requestId: "req-4" },
      deps,
    );

    expect(result.cache_hit).toBe(true);
    expect(result.mmr_value).toBe(18_500);
    expect(deps.lock.wait).toHaveBeenCalledTimes(1);
    expect(deps.client.lookupByVin).not.toHaveBeenCalled();
  });

  it("lock contention: acquire false → wait → cache STILL empty → throws CacheLockError", async () => {
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue(null); // miss before AND after wait
    deps.lock.acquire.mockResolvedValue(false);
    deps.lock.wait.mockResolvedValue(undefined);

    await expect(
      performMmrLookup({ input: VIN_INPUT, requestId: "req-5" }, deps),
    ).rejects.toBeInstanceOf(CacheLockError);

    expect(deps.client.lookupByVin).not.toHaveBeenCalled();
  });

  it("VIN without mileage: no odometer sent to client, mileage_used is null", async () => {
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue(null);
    deps.lock.acquire.mockResolvedValue(true);
    deps.client.lookupByVin.mockResolvedValue(vinLiveResult);

    const result = await performMmrLookup(
      { input: { kind: "vin", vin: "1HGCM82633A123456" }, requestId: "req-6" },
      deps,
    );

    expect(result.is_inferred_mileage).toBe(false);
    expect(result.mileage_used).toBeNull();
    const callArg = deps.client.lookupByVin.mock.calls[0]?.[0] as { mileage?: number };
    expect(callArg.mileage).toBeUndefined();
    expect(deps.lock.release).toHaveBeenCalledWith(
      "vin:1HGCM82633A123456",
      "req-6",
    );
  });

  it("YMM without mileage: no odometer sent to client, mileage_used is null", async () => {
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue(null);
    deps.lock.acquire.mockResolvedValue(true);
    deps.client.lookupByYmm.mockResolvedValue(ymmLiveResult);

    const result = await performMmrLookup(
      {
        input: { kind: "ymm", year: 2020, make: "Toyota", model: "Camry", trim: "SE" },
        requestId: "req-6b",
      },
      deps,
    );

    expect(result.is_inferred_mileage).toBe(false);
    expect(result.mileage_used).toBeNull();
    const callArg = deps.client.lookupByYmm.mock.calls[0]?.[0] as { mileage?: number };
    expect(callArg.mileage).toBeUndefined();
    expect(deps.lock.release).toHaveBeenCalledWith(
      "ymm:2020:toyota:camry:se",
      "req-6b",
    );
  });

  it("negative result (mmr_value=null): cache.set uses NEGATIVE_CACHE_TTL_SECONDS", async () => {
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue(null);
    deps.lock.acquire.mockResolvedValue(true);
    deps.client.lookupByVin.mockResolvedValue({
      ...vinLiveResult,
      mmr_value: null,
      payload:   {},
    });

    const result = await performMmrLookup(
      { input: VIN_INPUT, requestId: "req-7" },
      deps,
    );

    expect(result.mmr_value).toBeNull();
    expect(result.ok).toBe(false);
    const setArgs = deps.cache.set.mock.calls[0] as [string, unknown, number, string];
    expect(setArgs[2]).toBe(NEG_TTL);
  });

  it("positive result: cache.set uses POSITIVE_CACHE_TTL_SECONDS", async () => {
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue(null);
    deps.lock.acquire.mockResolvedValue(true);
    deps.client.lookupByVin.mockResolvedValue(vinLiveResult);

    await performMmrLookup({ input: VIN_INPUT, requestId: "req-8" }, deps);

    const setArgs = deps.cache.set.mock.calls[0] as [string, unknown, number, string];
    expect(setArgs[2]).toBe(POS_TTL);
  });

  it("requestId propagates to cache, lock, and client", async () => {
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue(null);
    deps.lock.acquire.mockResolvedValue(true);
    deps.client.lookupByVin.mockResolvedValue(vinLiveResult);

    await performMmrLookup(
      { input: VIN_INPUT, requestId: "trace-req" },
      deps,
    );

    expect(deps.cache.get).toHaveBeenCalledWith(expect.any(String), "trace-req");
    expect(deps.lock.acquire).toHaveBeenCalledWith(expect.any(String), expect.any(Number), "trace-req");
    expect(deps.lock.release).toHaveBeenCalledWith(expect.any(String), "trace-req");
    expect(deps.cache.set).toHaveBeenCalledWith(expect.any(String), expect.any(Object), expect.any(Number), "trace-req");
    const clientArgs = deps.client.lookupByVin.mock.calls[0]?.[0] as { requestId: string };
    expect(clientArgs.requestId).toBe("trace-req");
  });

  it("lock release happens even when client.lookup throws", async () => {
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue(null);
    deps.lock.acquire.mockResolvedValue(true);
    const upstream = new ManheimUnavailableError("boom", { attempts: 4 });
    deps.client.lookupByVin.mockRejectedValue(upstream);

    await expect(
      performMmrLookup({ input: VIN_INPUT, requestId: "req-9" }, deps),
    ).rejects.toBe(upstream);

    expect(deps.lock.release).toHaveBeenCalledWith(
      "vin:1HGCM82633A123456:45000",
      "req-9",
    );
    expect(deps.cache.set).not.toHaveBeenCalled();
  });

  it("Manheim errors bubble unchanged", async () => {
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue(null);
    deps.lock.acquire.mockResolvedValue(true);
    const upstream = new ManheimUnavailableError("rate exhausted");
    deps.client.lookupByVin.mockRejectedValue(upstream);

    const promise = performMmrLookup({ input: VIN_INPUT, requestId: "req-10" }, deps);
    await expect(promise).rejects.toBe(upstream);
  });

  it("cache.set rejection does NOT block the response", async () => {
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue(null);
    deps.lock.acquire.mockResolvedValue(true);
    deps.client.lookupByVin.mockResolvedValue(vinLiveResult);
    deps.cache.set.mockRejectedValue(new Error("kv write failed"));

    const result = await performMmrLookup(
      { input: VIN_INPUT, requestId: "req-11" },
      deps,
    );

    expect(result.mmr_value).toBe(18_500);
    expect(deps.lock.release).toHaveBeenCalled();
    expect(logEvents().some((e) =>
      e.event === "mmr.lookup.cache_set_failed",
    )).toBe(true);
  });

  it("re-check after lock acquired: if cache populated, NO client call", async () => {
    const deps = makeDeps();
    // Initial check: miss. Re-check after acquire: hit.
    deps.cache.get
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(cachedEnvelope);
    deps.lock.acquire.mockResolvedValue(true);

    const result = await performMmrLookup(
      { input: VIN_INPUT, requestId: "req-12" },
      deps,
    );

    expect(result.cache_hit).toBe(true);
    expect(deps.client.lookupByVin).not.toHaveBeenCalled();
    expect(deps.cache.set).not.toHaveBeenCalled();
    expect(deps.lock.release).toHaveBeenCalled();
  });

  it("final log line includes route, cacheHit, lockAttempted, cacheKey, inferredMileage, retryCount, latencyMs", async () => {
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue(null);
    deps.lock.acquire.mockResolvedValue(true);
    deps.client.lookupByVin.mockResolvedValue({ ...vinLiveResult, retryCount: 2 });

    await performMmrLookup({ input: VIN_INPUT, requestId: "req-13" }, deps);

    const completion = logEvents().find((e) => e.event === "mmr.lookup.complete");
    expect(completion).toBeDefined();
    expect(completion?.route).toBe("vin");
    expect(completion?.cacheHit).toBe(false);
    expect(completion?.lockAttempted).toBe(true);
    expect(completion?.cacheKey).toBe("vin:1HGCM82633A123456:45000");
    expect(completion?.inferredMileage).toBe(false);
    expect(completion?.retryCount).toBe(2);
    expect(typeof completion?.latencyMs).toBe("number");
    expect(completion?.kpi).toBe(true);
  });

  it("retryCount from client appears in the completion log", async () => {
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue(null);
    deps.lock.acquire.mockResolvedValue(true);
    deps.client.lookupByVin.mockResolvedValue({ ...vinLiveResult, retryCount: 3 });

    await performMmrLookup({ input: VIN_INPUT, requestId: "req-14" }, deps);

    const completion = logEvents().find((e) => e.event === "mmr.lookup.complete");
    expect(completion?.retryCount).toBe(3);
  });

  it("VIN input uses deriveVinCacheKey; YMM input uses deriveYmmCacheKey", async () => {
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue(null);
    deps.lock.acquire.mockResolvedValue(true);
    deps.client.lookupByVin.mockResolvedValue(vinLiveResult);
    deps.client.lookupByYmm.mockResolvedValue(ymmLiveResult);

    await performMmrLookup({ input: VIN_INPUT, requestId: "vin-req" }, deps);
    const vinKey = deps.cache.get.mock.calls[0]?.[0];
    expect(vinKey).toBe("vin:1HGCM82633A123456:45000");

    deps.cache.get.mockResolvedValue(null);
    await performMmrLookup({ input: YMM_INPUT, requestId: "ymm-req" }, deps);
    const ymmKey = deps.cache.get.mock.calls[deps.cache.get.mock.calls.length - 1]?.[0];
    // year:2020, make:toyota, model:camry, trim:se, bucket: round(60000/5000)*5000 = 60000
    expect(ymmKey).toBe("ymm:2020:toyota:camry:se:60000");
  });

  it("YMM path: client.lookupByYmm called with normalized inputs", async () => {
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue(null);
    deps.lock.acquire.mockResolvedValue(true);
    deps.client.lookupByYmm.mockResolvedValue(ymmLiveResult);

    await performMmrLookup(
      { input: YMM_INPUT, requestId: "ymm-call" },
      deps,
    );

    expect(deps.client.lookupByYmm).toHaveBeenCalledTimes(1);
    const arg = deps.client.lookupByYmm.mock.calls[0]?.[0] as {
      year:    number;
      make:    string;
      model:   string;
      trim?:   string;
      mileage: number;
    };
    expect(arg.year).toBe(2020);
    expect(arg.make).toBe("Toyota");
    expect(arg.model).toBe("Camry");
    expect(arg.trim).toBe("SE");
    expect(arg.mileage).toBe(60_000);
  });

  // ── Adjustment recompute path: lock bypass (race-condition fix) ─────────────
  // When adjustments are supplied, skipCache=true and forceRefresh=true. The
  // lock exists only to prevent stampedes on cache misses; adjustment calls
  // neither read nor write the cache, so acquiring the lock only causes
  // contention when a buyer changes color/grade while an odometer recompute
  // is in flight. The fix: skip acquire/release entirely for adjustment calls.

  it("adjustment recompute: bypasses lock.acquire, calls client, bypasses lock.release", async () => {
    const deps = makeDeps();
    deps.client.lookupByVin.mockResolvedValue(vinLiveResult);

    const result = await performMmrLookup(
      {
        input: {
          ...VIN_INPUT,
          adjustments: { grade: "45", color: "Black", exclude_build: false },
        },
        requestId: "adj-1",
      },
      deps,
    );

    expect(result.mmr_value).toBe(18_500);
    expect(result.cache_hit).toBe(false);
    expect(deps.client.lookupByVin).toHaveBeenCalledTimes(1);
    // Cache is never read or written for adjustment recomputes.
    expect(deps.cache.get).not.toHaveBeenCalled();
    expect(deps.cache.set).not.toHaveBeenCalled();
    // Lock is neither acquired nor released — the caller is doing a
    // force-refresh and must not contend with or invalidate another
    // request's lock on the same VIN+mileage key.
    expect(deps.lock.acquire).not.toHaveBeenCalled();
    expect(deps.lock.release).not.toHaveBeenCalled();
  });

  it("adjustment recompute: does not block a concurrent cache-miss lookup's lock", async () => {
    // Two concurrent calls for the same VIN+mileage: one adjustment recompute
    // (skipCache=true), one normal cache-miss lookup. The adjustment call
    // must NOT release a lock it never acquired — otherwise it could delete
    // the normal lookup's lock mid-flight.
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue(null);
    deps.lock.acquire.mockResolvedValue(true);
    deps.client.lookupByVin.mockResolvedValue(vinLiveResult);

    // Fire both concurrently.
    await Promise.all([
      performMmrLookup(
        {
          input: {
            ...VIN_INPUT,
            adjustments: { grade: "45" },
          },
          requestId: "adj-concurrent",
        },
        deps,
      ),
      performMmrLookup(
        { input: VIN_INPUT, requestId: "normal-concurrent" },
        deps,
      ),
    ]);

    // The normal lookup acquired and released its lock exactly once.
    expect(deps.lock.acquire).toHaveBeenCalledTimes(1);
    expect(deps.lock.acquire).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Number),
      "normal-concurrent",
    );
    expect(deps.lock.release).toHaveBeenCalledTimes(1);
    expect(deps.lock.release).toHaveBeenCalledWith(
      expect.any(String),
      "normal-concurrent",
    );
  });

  it("adjustment recompute: completion log records lockAttempted=false", async () => {
    const deps = makeDeps();
    deps.client.lookupByVin.mockResolvedValue(vinLiveResult);

    await performMmrLookup(
      {
        input: {
          ...VIN_INPUT,
          adjustments: { color: "Black" },
        },
        requestId: "adj-log",
      },
      deps,
    );

    const completion = logEvents().find((e) => e.event === "mmr.lookup.complete");
    expect(completion).toBeDefined();
    expect(completion?.cacheHit).toBe(false);
    expect(completion?.lockAttempted).toBe(false);
  });

  // ── Exact-trim item selection (YMM) ──────────────────────────────────────────

  // Cox prefix search for "4D HATCHBACK SPORT" lists SPORT TOURING first.
  const CIVIC_INPUT: MmrLookupInput = {
    kind: "ymm", year: 2021, make: "HONDA", model: "CIVIC", trim: "4D HATCHBACK SPORT", mileage: 32_110,
  };
  const civicPayload = {
    count: 2,
    items: [
      {
        description:     { trim: "4D HATCHBACK SPORT TOURING" },
        adjustedPricing: { wholesale: { above: 27000, below: 21700, average: 24300 } },
      },
      {
        description:     { trim: "4D HATCHBACK SPORT" },
        adjustedPricing: { wholesale: { above: 19500, below: 17050, average: 18250 } },
      },
    ],
  };

  it("YMM live result: values the exact trim, and caches the corrected envelope", async () => {
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue(null);
    deps.lock.acquire.mockResolvedValue(true);
    deps.client.lookupByYmm.mockResolvedValue({
      mmr_value: 24_300, payload: civicPayload, fetched_at: "2026-12-04T15:00:00.000Z", retryCount: 0,
    } satisfies ManheimYmmResponse);

    const result = await performMmrLookup({ input: CIVIC_INPUT, requestId: "req-trim-1" }, deps);

    expect(result.mmr_value).toBe(18_250);
    expect(result.ok).toBe(true);
    const items = (result.mmr_payload as { items: Array<{ description: { trim: string } }> }).items;
    expect(items.map((i) => i.description.trim)).toEqual([
      "4D HATCHBACK SPORT",
      "4D HATCHBACK SPORT TOURING",
    ]);
    const cachedArg = deps.cache.set.mock.calls[0]?.[1] as MmrResponseEnvelope;
    expect(cachedArg.mmr_value).toBe(18_250);
    expect(deps.cache.set.mock.calls[0]?.[2]).toBe(POS_TTL);
  });

  it("YMM cache hit written before the fix: corrected on read", async () => {
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue({
      ...cachedEnvelope, mmr_value: 24_300, mileage_used: 32_110, mmr_payload: civicPayload,
    });

    const result = await performMmrLookup({ input: CIVIC_INPUT, requestId: "req-trim-2" }, deps);

    expect(result.cache_hit).toBe(true);
    expect(result.mmr_value).toBe(18_250);
    expect(deps.client.lookupByYmm).not.toHaveBeenCalled();
  });

  it("YMM cache hit after lock wait: corrected on read", async () => {
    const deps = makeDeps();
    deps.cache.get
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...cachedEnvelope, mmr_value: 24_300, mmr_payload: civicPayload });
    deps.lock.acquire.mockResolvedValue(false);
    deps.lock.wait.mockResolvedValue(undefined);

    const result = await performMmrLookup({ input: CIVIC_INPUT, requestId: "req-trim-3" }, deps);

    expect(result.mmr_value).toBe(18_250);
  });

  it("YMM with no exact trim match: envelope unchanged (today's items[0] behaviour)", async () => {
    const deps = makeDeps();
    const cached = { ...cachedEnvelope, mmr_value: 24_300, mmr_payload: civicPayload };
    deps.cache.get.mockResolvedValue(cached);

    const result = await performMmrLookup(
      { input: { ...CIVIC_INPUT, trim: "4D HATCHBACK" }, requestId: "req-trim-4" },
      deps,
    );

    expect(result.mmr_value).toBe(24_300);
    expect(result.mmr_payload).toBe(civicPayload);
  });

  it("VIN cache hit: never reordered, even if the payload has several trims", async () => {
    const deps = makeDeps();
    deps.cache.get.mockResolvedValue({ ...cachedEnvelope, mmr_value: 24_300, mmr_payload: civicPayload });

    const result = await performMmrLookup({ input: VIN_INPUT, requestId: "req-trim-5" }, deps);

    expect(result.mmr_value).toBe(24_300);
    expect(result.mmr_payload).toBe(civicPayload);
  });
});
