import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  getMmrValueFromWorker,
  getMmrLookupOutcome,
  WorkerTimeoutError,
  WorkerRateLimitError,
  WorkerUnavailableError,
} from "../src/valuation/workerClient";
import { EMPTY_REFERENCE, type ReferenceData } from "../src/valuation/normalizeMmrParams";
import { loadMmrReferenceData } from "../src/valuation/loadMmrReferenceData";
import type { Env } from "../src/types/env";
import { upsertMmrStyleAlias } from "../src/persistence/mmrStyleAliases";
import { buildIngestCatalogOfflineDeps } from "../src/valuation/buildIngestCatalogOfflineDeps";
import { loadProvenBookableForMake } from "../src/persistence/coxProvenBookable";
import { insertLlmYmmsDecision } from "../src/persistence/llmYmmsDecisions";

// ── Module mocks ──────────────────────────────────────────────────────────────

vi.mock("../src/valuation/loadMmrReferenceData", () => ({
  loadMmrReferenceData: vi.fn(),
  resetReferenceDataCache: vi.fn(),
}));

vi.mock("../src/valuation/buildIngestCatalogOfflineDeps", () => ({
  buildIngestCatalogOfflineDeps: vi.fn(() => ({})),
  buildListingStyleAliasKey: vi.fn((make, model, trim) =>
    [make, model, trim].map((part) => (part ?? "").trim().toLowerCase()).join("|"),
  ),
}));

function makeSupabaseMock() {
  const chain = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    ilike: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue({ data: [], error: null }),
    maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    insert: vi.fn().mockReturnThis(),
    upsert: vi.fn().mockResolvedValue({ error: null }),
    update: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue({ data: null, error: null }),
  };
  return {
    schema: vi.fn(() => ({
      from: vi.fn(() => chain),
    })),
    from: vi.fn(() => chain),
  };
}

vi.mock("../src/persistence/supabase", () => ({
  getSupabaseClient: vi.fn(() => makeSupabaseMock()),
}));

vi.mock("../src/persistence/mmrStyleAliases", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/persistence/mmrStyleAliases")>();
  return {
    ...actual,
    upsertMmrStyleAlias: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock("../src/persistence/llmYmmsDecisions", () => ({
  insertLlmYmmsDecision: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../src/persistence/coxProvenBookable", () => ({
  loadProvenBookableForMake: vi.fn().mockResolvedValue([]),
  recordProvenBookableHit: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../src/persistence/coxCatalogTree", () => ({
  loadCoxCatalogTreeForMake: vi.fn(async (_db, _year, make: string) => {
    if (make.toUpperCase().includes("RAM")) {
      return [
        {
          year: 2022,
          make: "RAM",
          model: "1500",
          style: "4D Crew Cab Big Horn",
          searchText: "",
          variantKind: null,
        },
      ];
    }
    return [];
  }),
  hasCoxCatalogTreeForYear: vi.fn().mockResolvedValue(true),
}));

// ── Fixtures ──────────────────────────────────────────────────────────────────

const BASE_ENV: Env = {
  INTEL_WORKER_URL: "https://intel.example.com",
  INTEL_WORKER_SECRET: "secret-xyz",
} as unknown as Env;

// Default reference: Toyota/Camry exact-matched; used by existing YMM tests.
const DEFAULT_REF: ReferenceData = {
  makes: new Set(["Toyota", "Honda"]),
  models: new Map([
    ["Toyota", new Set(["Camry"])],
    ["Honda",  new Set(["Civic"])],
  ]),
  makeAliases: new Map(),
  modelAliases: new Map(),
};

// Reference that includes Chevrolet and a "chevy" alias for alias tests.
const ALIAS_REF: ReferenceData = {
  makes: new Set(["Chevrolet"]),
  models: new Map([["Chevrolet", new Set(["Malibu"])]]),
  makeAliases: new Map([["chevy", "Chevrolet"]]),
  modelAliases: new Map(),
};

const ENVELOPE_VIN = {
  ok: true,
  mmr_value: 18_500,
  mileage_used: 45_000,
  is_inferred_mileage: false,
  cache_hit: false,
  source: "manheim",
  fetched_at: "2026-05-08T12:00:00.000Z",
  expires_at: "2026-05-09T12:00:00.000Z",
  mmr_payload: {
    items: [{
      adjustedPricing: { wholesale: { above: 19_800, average: 18_500, below: 17_200 } },
      sampleSize: "42",
    }],
  },
  error_code: null,
  error_message: null,
};

const ENVELOPE_YMM = {
  ...ENVELOPE_VIN,
  mmr_value: 16_000,
  source: "cache",
  cache_hit: true,
};

const ENVELOPE_YMM_OMIT_ODOMETER = {
  ...ENVELOPE_YMM,
  mileage_used: null,
  is_inferred_mileage: false,
};

const ENVELOPE_NEGATIVE = {
  ok: false,
  mmr_value: null,
  mileage_used: 0,
  is_inferred_mileage: false,
  cache_hit: false,
  source: "manheim",
  fetched_at: "2026-05-08T12:00:00.000Z",
  expires_at: null,
  mmr_payload: {},
  error_code: "manheim_unavailable",
  error_message: "upstream error",
};

// Wrap an MmrResponseEnvelope in the intel-worker okResponse shape:
// { success: true, data: <envelope>, requestId, timestamp }.
// Tests pass raw envelopes; mockFetch wraps them on 2xx so the wire shape
// matches what tav-intelligence-worker actually returns.
function wrapOkEnvelope(body: unknown) {
  return {
    success:   true,
    data:      body,
    requestId: "test-req",
    timestamp: "2026-05-09T00:00:00.000Z",
  };
}

function catalogOk(items: string[]) {
  return {
    ok: true,
    status: 200,
    json: vi.fn().mockResolvedValue({
      success: true,
      data: { items, catalogState: "connected", cached: false, reason: null },
    }),
  };
}

function ymmOk() {
  return {
    ok: true,
    status: 200,
    json: vi.fn().mockResolvedValue(wrapOkEnvelope(ENVELOPE_YMM)),
  };
}

function mockFetch(status: number, body: unknown) {
  const isOk = status >= 200 && status < 300;
  // Auto-wrap on 2xx; non-2xx bodies pass through (workerClient short-circuits
  // before JSON parse on !res.ok), and unwrapped 200 bodies stay unwrapped to
  // exercise the envelope-mismatch path.
  const wireBody = isOk && isMmrEnvelopeShape(body) ? wrapOkEnvelope(body) : body;
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok:     isOk,
    status,
    json:   vi.fn().mockResolvedValue(wireBody),
  }));
}

function isMmrEnvelopeShape(b: unknown): boolean {
  return typeof b === "object" && b !== null && "ok" in (b as Record<string, unknown>) && "mmr_value" in (b as Record<string, unknown>);
}

function findFetchCallContaining(path: string): [string, RequestInit] {
  const call = (fetch as ReturnType<typeof vi.fn>).mock.calls.find(([url]) => String(url).includes(path));
  expect(call).toBeDefined();
  return call as [string, RequestInit];
}

beforeEach(() => {
  vi.clearAllMocks();
  // Default: YMM tests get a reference that exact-matches Toyota/Camry and Honda/Civic
  vi.mocked(loadMmrReferenceData).mockResolvedValue(DEFAULT_REF);
  vi.mocked(loadProvenBookableForMake).mockResolvedValue([]);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// ── transport configuration ───────────────────────────────────────────────────

describe("getMmrValueFromWorker — not configured", () => {
  it("returns null when BOTH INTEL_WORKER_URL is empty AND no service binding is present", async () => {
    const env = {
      ...BASE_ENV,
      INTEL_WORKER_URL: "",
      INTEL_WORKER: undefined,
    } as unknown as Env;
    vi.stubGlobal("fetch", vi.fn());
    const result = await getMmrValueFromWorker({ vin: "1HGCM82633A004352" }, env);
    expect(result).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns null when params are insufficient (no vin, no full ymm)", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const result = await getMmrValueFromWorker({ year: 2020, make: "Toyota" }, BASE_ENV);
    expect(result).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("getMmrValueFromWorker — service-binding-only transport", () => {
  it("uses env.INTEL_WORKER.fetch when binding is present and INTEL_WORKER_URL is empty (prod config)", async () => {
    const bindingFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: true, data: ENVELOPE_VIN }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const env = {
      ...BASE_ENV,
      INTEL_WORKER_URL: "",
      INTEL_WORKER: { fetch: bindingFetch } as unknown as Fetcher,
    } as unknown as Env;
    // Global fetch must NOT be hit — the service binding owns this transport.
    const globalFetch = vi.fn();
    vi.stubGlobal("fetch", globalFetch);

    const result = await getMmrValueFromWorker(
      { vin: "1HGCM82633A004352", mileage: 45_000 },
      env,
    );

    expect(result).toMatchObject({ mmrValue: 18_500, confidence: "high", method: "vin" });
    expect(bindingFetch).toHaveBeenCalledTimes(1);
    expect(globalFetch).not.toHaveBeenCalled();

    // URL passed to the binding must be a parseable absolute URL — Cloudflare's
    // Fetcher.fetch ignores the host but still requires URL syntax.
    const firstCall = bindingFetch.mock.calls[0] as unknown as [string, RequestInit];
    const endpoint = firstCall[0];
    expect(() => new URL(endpoint)).not.toThrow();
    expect(endpoint.endsWith("/mmr/vin")).toBe(true);
  });
});

// ── VIN path ──────────────────────────────────────────────────────────────────

describe("getMmrValueFromWorker — VIN path", () => {
  it("calls /mmr/vin and returns MmrResult with confidence 'high'", async () => {
    mockFetch(200, ENVELOPE_VIN);
    const result = await getMmrValueFromWorker(
      { vin: "1HGCM82633A004352", year: 2020, mileage: 45_000 },
      BASE_ENV,
    );
    expect(result).toMatchObject({ mmrValue: 18_500, confidence: "high", method: "vin" });
    expect((fetch as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toContain("/mmr/vin");
  });

  it("sends x-tav-service-secret header", async () => {
    mockFetch(200, ENVELOPE_VIN);
    await getMmrValueFromWorker({ vin: "1HGCM82633A004352" }, BASE_ENV);
    const [, opts] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect((opts.headers as Record<string, string>)["x-tav-service-secret"]).toBe("secret-xyz");
  });

  it("passes mmr_payload as rawResponse for distribution parsing", async () => {
    mockFetch(200, ENVELOPE_VIN);
    const result = await getMmrValueFromWorker({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(result?.rawResponse).toEqual(ENVELOPE_VIN.mmr_payload);
  });

  it("returns null for a negative-cache envelope (ok=false)", async () => {
    mockFetch(200, ENVELOPE_NEGATIVE);
    const result = await getMmrValueFromWorker({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(result).toBeNull();
  });

  it("returns null when envelope.mmr_value is null", async () => {
    mockFetch(200, { ...ENVELOPE_VIN, ok: true, mmr_value: null });
    const result = await getMmrValueFromWorker({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(result).toBeNull();
  });

  it("does not call loadMmrReferenceData on the VIN path", async () => {
    mockFetch(200, ENVELOPE_VIN);
    await getMmrValueFromWorker({ vin: "1HGCM82633A004352", year: 2020, mileage: 45_000 }, BASE_ENV);
    expect(loadMmrReferenceData).not.toHaveBeenCalled();
  });

  it("VIN result has no normalization metadata fields", async () => {
    mockFetch(200, ENVELOPE_VIN);
    const result = await getMmrValueFromWorker({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(result?.lookupMake).toBeUndefined();
    expect(result?.lookupModel).toBeUndefined();
    expect(result?.normalizationConfidence).toBeUndefined();
  });
});

// ── YMM path ──────────────────────────────────────────────────────────────────

describe("getMmrValueFromWorker — YMM path", () => {
  it("calls /mmr/year-make-model and returns MmrResult with confidence 'medium'", async () => {
    mockFetch(200, ENVELOPE_YMM);
    const result = await getMmrValueFromWorker(
      { year: 2019, make: "Toyota", model: "Camry", trim: "XSE", mileage: 60_000 },
      BASE_ENV,
    );
    expect(result).toMatchObject({ mmrValue: 16_000, confidence: "medium", method: "year_make_model" });
    expect(findFetchCallContaining("/mmr/year-make-model")[0]).toContain("/mmr/year-make-model");
  });

  it("prefers VIN over YMM when both are present", async () => {
    mockFetch(200, ENVELOPE_VIN);
    await getMmrValueFromWorker(
      { vin: "1HGCM82633A004352", year: 2020, make: "Honda", model: "Civic", mileage: 45_000 },
      BASE_ENV,
    );
    expect((fetch as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toContain("/mmr/vin");
  });
});

// ── YMM normalization ─────────────────────────────────────────────────────────

describe("getMmrValueFromWorker — YMM normalization", () => {
  it("sends canonical make/model when alias resolves", async () => {
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce(ALIAS_REF);
    mockFetch(200, ENVELOPE_YMM);

    await getMmrValueFromWorker(
      { year: 2019, make: "chevy", model: "Malibu", trim: "LT", mileage: 60_000 },
      BASE_ENV,
    );

    const [, opts] = findFetchCallContaining("/mmr/year-make-model");
    const sentBody = JSON.parse(opts.body as string) as Record<string, unknown>;
    expect(sentBody.make).toBe("Chevrolet");
    expect(sentBody.model).toBe("Malibu");
  });

  it("exact make/model keeps confidence 'medium'", async () => {
    mockFetch(200, ENVELOPE_YMM);
    const result = await getMmrValueFromWorker(
      { year: 2019, make: "Toyota", model: "Camry", trim: "XSE", mileage: 60_000 },
      BASE_ENV,
    );
    expect(result?.confidence).toBe("medium");
    expect(result?.normalizationConfidence).toBe("exact");
  });

  it("alias-resolved make/model keeps confidence 'medium'", async () => {
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce(ALIAS_REF);
    mockFetch(200, ENVELOPE_YMM);

    const result = await getMmrValueFromWorker(
      { year: 2019, make: "chevy", model: "Malibu", trim: "LT", mileage: 60_000 },
      BASE_ENV,
    );
    expect(result?.confidence).toBe("medium");
    expect(result?.normalizationConfidence).toBe("alias");
  });

  it("partial normalization (make resolves, model does not) downgrades confidence to 'low'", async () => {
    // ALIAS_REF has Chevrolet make but no "FakeTruck" model
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce(ALIAS_REF);
    mockFetch(200, ENVELOPE_YMM);

    const result = await getMmrValueFromWorker(
      { year: 2019, make: "Chevrolet", model: "FakeTruck", trim: "LT", mileage: 60_000 },
      BASE_ENV,
    );
    expect(result?.confidence).toBe("low");
    expect(result?.normalizationConfidence).toBe("partial");
  });

  it("none normalization (unrecognized make) downgrades confidence to 'low'", async () => {
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce(EMPTY_REFERENCE);
    mockFetch(200, ENVELOPE_YMM);

    const result = await getMmrValueFromWorker(
      { year: 2019, make: "Porsche", model: "911", trim: "Carrera", mileage: 60_000 },
      BASE_ENV,
    );
    expect(result?.confidence).toBe("low");
    expect(result?.normalizationConfidence).toBe("none");
  });

  it("empty reference data sends raw make/model in request body", async () => {
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce(EMPTY_REFERENCE);
    mockFetch(200, ENVELOPE_YMM);

    await getMmrValueFromWorker(
      { year: 2019, make: "Toyota", model: "Camry", trim: "XSE", mileage: 60_000 },
      BASE_ENV,
    );

    const [, opts] = findFetchCallContaining("/mmr/year-make-model");
    const sentBody = JSON.parse(opts.body as string) as Record<string, unknown>;
    expect(sentBody.make).toBe("Toyota");
    expect(sentBody.model).toBe("Camry");
  });

  it("empty reference data sets normalizationConfidence 'none' on result", async () => {
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce(EMPTY_REFERENCE);
    mockFetch(200, ENVELOPE_YMM);

    const result = await getMmrValueFromWorker(
      { year: 2019, make: "Toyota", model: "Camry", trim: "XSE", mileage: 60_000 },
      BASE_ENV,
    );
    expect(result?.normalizationConfidence).toBe("none");
    expect(result?.lookupMake).toBe("Toyota");
    expect(result?.lookupModel).toBe("Camry");
  });

  it("trim is included in the YMM request body when present", async () => {
    mockFetch(200, ENVELOPE_YMM);

    await getMmrValueFromWorker(
      { year: 2019, make: "Toyota", model: "Camry", trim: "XSE", mileage: 60_000 },
      BASE_ENV,
    );

    const [, opts] = findFetchCallContaining("/mmr/year-make-model");
    const sentBody = JSON.parse(opts.body as string) as Record<string, unknown>;
    // Cox MMR 1.4 YMMT requires bodyname (trim) as a path segment, so the
    // trim must cross the main-worker → intelligence-worker boundary.
    expect(sentBody.trim).toBe("XSE");
  });

  it("missing trim short-circuits before fetch (Cox YMMT requires bodyname)", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const result = await getMmrValueFromWorker(
      { year: 2019, make: "Toyota", model: "Camry", mileage: 60_000 },
      BASE_ENV,
    );
    expect(result).toBeNull();
    expect((fetch as ReturnType<typeof vi.fn>).mock.calls.some(([url]) => String(url).includes("/mmr/year-make-model"))).toBe(false);
  });

  it("whitespace-only trim short-circuits before fetch", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const result = await getMmrValueFromWorker(
      { year: 2019, make: "Toyota", model: "Camry", trim: "   ", mileage: 60_000 },
      BASE_ENV,
    );
    expect(result).toBeNull();
    expect((fetch as ReturnType<typeof vi.fn>).mock.calls.some(([url]) => String(url).includes("/mmr/year-make-model"))).toBe(false);
  });

  it("trim from params is present on result as lookupTrim", async () => {
    mockFetch(200, ENVELOPE_YMM);

    const result = await getMmrValueFromWorker(
      { year: 2019, make: "Toyota", model: "Camry", trim: "XSE", mileage: 60_000 },
      BASE_ENV,
    );
    expect(result?.lookupTrim).toBe("XSE");
  });

  it("normalization metadata present on YMM exact-match result", async () => {
    mockFetch(200, ENVELOPE_YMM);

    const result = await getMmrValueFromWorker(
      { year: 2019, make: "Toyota", model: "Camry", trim: "XSE", mileage: 60_000 },
      BASE_ENV,
    );
    expect(result?.lookupMake).toBe("Toyota");
    expect(result?.lookupModel).toBe("Camry");
    expect(result?.normalizationConfidence).toBe("exact");
  });
});

// ── Error cases ───────────────────────────────────────────────────────────────

describe("getMmrValueFromWorker — error cases", () => {
  it("throws WorkerRateLimitError on HTTP 429", async () => {
    mockFetch(429, { ok: false, error: "rate_limited" });
    await expect(getMmrValueFromWorker({ vin: "1HGCM82633A004352" }, BASE_ENV))
      .rejects.toBeInstanceOf(WorkerRateLimitError);
  });

  it("throws WorkerUnavailableError on HTTP 500", async () => {
    mockFetch(500, { ok: false, error: "internal_error" });
    await expect(getMmrValueFromWorker({ vin: "1HGCM82633A004352" }, BASE_ENV))
      .rejects.toBeInstanceOf(WorkerUnavailableError);
  });

  it("WorkerUnavailableError carries the HTTP status", async () => {
    mockFetch(503, { ok: false, error: "unavailable" });
    let caught: WorkerUnavailableError | undefined;
    try {
      await getMmrValueFromWorker({ vin: "1HGCM82633A004352" }, BASE_ENV);
    } catch (e) {
      caught = e instanceof WorkerUnavailableError ? e : undefined;
    }
    expect(caught).toBeInstanceOf(WorkerUnavailableError);
    expect(caught?.status).toBe(503);
  });

  it("throws WorkerTimeoutError when fetch is aborted", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => {
      const err = new Error("The operation was aborted");
      err.name = "AbortError";
      return Promise.reject(err);
    }));
    await expect(getMmrValueFromWorker({ vin: "1HGCM82633A004352" }, BASE_ENV))
      .rejects.toBeInstanceOf(WorkerTimeoutError);
  });

  it("returns null when response body is not valid JSON", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockRejectedValue(new SyntaxError("Unexpected token")),
    }));
    const result = await getMmrValueFromWorker({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(result).toBeNull();
  });

  it("returns null when response does not match MmrResponseEnvelope schema", async () => {
    mockFetch(200, { not: "an envelope" });
    const result = await getMmrValueFromWorker({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(result).toBeNull();
  });

  it("rejects a raw (un-wrapped) MMR envelope — must be wrapped in intel okResponse shape", async () => {
    // Regression for envelope contract drift between intel okResponse and main client.
    // Pass the raw envelope as the wire body without auto-wrapping; assert main returns null.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue(ENVELOPE_VIN),  // <-- not wrapped in {success, data}
    }));
    const result = await getMmrValueFromWorker({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(result).toBeNull();
  });

  it("accepts the intel okResponse envelope shape and unwraps `data`", async () => {
    // Explicit positive case for the wrapped shape — pinned to the actual intel
    // okResponse contract, not just the auto-wrap helper used by other tests.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({
        success:   true,
        data:      ENVELOPE_VIN,
        requestId: "intel-req-1",
        timestamp: "2026-05-09T00:00:00.000Z",
      }),
    }));
    const result = await getMmrValueFromWorker({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(result).toMatchObject({ mmrValue: 18_500, confidence: "high", method: "vin" });
  });

  it("OUTCOME: getMmrLookupOutcome returns hit for VIN path", async () => {
    mockFetch(200, ENVELOPE_VIN);
    const outcome = await getMmrLookupOutcome(
      { vin: "1HGCM82633A004352", year: 2020, mileage: 45_000 },
      BASE_ENV,
    );
    expect(outcome.kind).toBe("hit");
    if (outcome.kind !== "hit") return;
    expect(outcome.result.mmrValue).toBe(18_500);
    expect(outcome.result.method).toBe("vin");
  });

  it("OUTCOME: VIN negative envelope yields miss reason 'cox_no_data'", async () => {
    mockFetch(200, ENVELOPE_NEGATIVE);
    const outcome = await getMmrLookupOutcome(
      { vin: "1HGCM82633A004352", mileage: 45_000 },
      BASE_ENV,
    );
    expect(outcome.kind).toBe("miss");
    if (outcome.kind !== "miss") return;
    expect(outcome.reason).toBe("cox_no_data");
    expect(outcome.method).toBe("vin");
  });

  it("OUTCOME: unconfigured worker yields miss reason 'not_configured'", async () => {
    const env = {
      ...BASE_ENV,
      INTEL_WORKER_URL: "",
      INTEL_WORKER: undefined,
    } as unknown as Env;
    vi.stubGlobal("fetch", vi.fn());
    const outcome = await getMmrLookupOutcome({ vin: "1HGCM82633A004352" }, env);
    expect(outcome).toEqual({ kind: "miss", reason: "not_configured", method: null });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("OUTCOME: YMM path with missing mileage omits odometer and does not invent 15k/year miles (item 54)", async () => {
    mockFetch(200, ENVELOPE_YMM_OMIT_ODOMETER);
    const outcome = await getMmrLookupOutcome(
      { year: 2020, make: "Toyota", model: "Camry", trim: "SE" },
      BASE_ENV,
    );
    expect(outcome.kind).toBe("hit");
    if (outcome.kind !== "hit") return;
    expect(outcome.result.mmrValue).toBe(16_000);
    expect(outcome.result.mileageUsed).toBeNull();
    expect(outcome.result.isInferredMileage).toBe(false);
    expect(outcome.result.mileageMethod).toBeUndefined();

    const [, init] = findFetchCallContaining("/mmr/year-make-model");
    expect(JSON.parse(String(init.body))).toEqual({
      year: 2020,
      make: "Toyota",
      model: "Camry",
      trim: "SE",
    });
  });

  it("OUTCOME: YMM path with missing trim yields miss reason 'trim_missing' without valuation lookup (Cox YMMT requires bodyname)", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const outcome = await getMmrLookupOutcome(
      { year: 2020, make: "Toyota", model: "Camry", mileage: 45_000 },
      BASE_ENV,
    );
    expect(outcome.kind).toBe("miss");
    if (outcome.kind !== "miss") return;
    expect(outcome.reason).toBe("trim_missing");
    expect(outcome.method).toBe("year_make_model");
    expect((fetch as ReturnType<typeof vi.fn>).mock.calls.some(([url]) => String(url).includes("/mmr/year-make-model"))).toBe(false);
  });

  it("OUTCOME: incomplete YMM (no make) yields miss reason 'insufficient_params'", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const outcome = await getMmrLookupOutcome(
      { year: 2020, model: "Camry", mileage: 45_000, trim: "SE" },
      BASE_ENV,
    );
    expect(outcome.kind).toBe("miss");
    if (outcome.kind !== "miss") return;
    expect(outcome.reason).toBe("insufficient_params");
    expect(outcome.method).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("OUTCOME: YMM path with full inputs returns hit on success", async () => {
    mockFetch(200, ENVELOPE_YMM);
    const outcome = await getMmrLookupOutcome(
      { year: 2019, make: "Toyota", model: "Camry", trim: "XSE", mileage: 60_000 },
      BASE_ENV,
    );
    expect(outcome.kind).toBe("hit");
    if (outcome.kind !== "hit") return;
    expect(outcome.result.mmrValue).toBe(16_000);
    expect(outcome.result.method).toBe("year_make_model");
  });

  it("OUTCOME: worker 503 surfaces miss reason 'cox_unavailable' instead of throwing", async () => {
    mockFetch(503, { ok: false, error: "unavailable" });
    const outcome = await getMmrLookupOutcome({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(outcome.kind).toBe("miss");
    if (outcome.kind !== "miss") return;
    expect(outcome.reason).toBe("cox_unavailable");
  });

  it("OUTCOME: worker 429 surfaces miss reason 'cox_rate_limited' instead of throwing", async () => {
    mockFetch(429, { ok: false, error: "rate_limited" });
    const outcome = await getMmrLookupOutcome({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(outcome.kind).toBe("miss");
    if (outcome.kind !== "miss") return;
    expect(outcome.reason).toBe("cox_rate_limited");
  });

  it("OUTCOME: worker timeout surfaces miss reason 'cox_timeout' instead of throwing", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => {
      const err = new Error("The operation was aborted");
      err.name = "AbortError";
      return Promise.reject(err);
    }));
    const outcome = await getMmrLookupOutcome({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(outcome.kind).toBe("miss");
    if (outcome.kind !== "miss") return;
    expect(outcome.reason).toBe("cox_timeout");
  });

  it("OUTCOME: invalid envelope shape surfaces miss reason 'envelope_invalid'", async () => {
    mockFetch(200, { not: "a valid envelope" });
    const outcome = await getMmrLookupOutcome({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(outcome.kind).toBe("miss");
    if (outcome.kind !== "miss") return;
    expect(outcome.reason).toBe("envelope_invalid");
  });

  it("OUTCOME: existing getMmrValueFromWorker null behaviour is preserved", async () => {
    // Regression — the old null-return adapter must still flatten misses to null.
    mockFetch(200, ENVELOPE_NEGATIVE);
    const result = await getMmrValueFromWorker({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(result).toBeNull();
  });

  it("uses env.INTEL_WORKER service binding when bound (avoids CF 1042)", async () => {
    // When the service binding is present on env, workerClient must call
    // env.INTEL_WORKER.fetch — NOT global fetch. Public-URL fetch between
    // Workers on the same Cloudflare account fails with error code 1042.
    const bindingFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({
        success:   true,
        data:      ENVELOPE_VIN,
        requestId: "intel-req-2",
        timestamp: "2026-05-09T00:00:00.000Z",
      }),
    });
    const globalFetch = vi.fn();
    vi.stubGlobal("fetch", globalFetch);

    const env = {
      ...BASE_ENV,
      INTEL_WORKER: { fetch: bindingFetch } as unknown as Fetcher,
    } as unknown as Env;

    const result = await getMmrValueFromWorker({ vin: "1HGCM82633A004352" }, env);

    expect(result).toMatchObject({ mmrValue: 18_500, confidence: "high", method: "vin" });
    expect(bindingFetch).toHaveBeenCalledTimes(1);
    expect(globalFetch).not.toHaveBeenCalled();
    // Service-secret header still rides along as defense-in-depth
    const [, init] = bindingFetch.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)["x-tav-service-secret"]).toBe("secret-xyz");
  });
});

// ── #41 Phase 4b: actionable miss reasons + title-trim fallback ───────────────

/** Non-2xx mock that also exposes res.text() carrying the intel error envelope. */
function mockFetchErr(status: number, code: string) {
  const envelope = JSON.stringify({
    success: false,
    error: { code, message: "x" },
    requestId: "r",
    timestamp: "2026-05-16T00:00:00.000Z",
  });
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: false,
      status,
      json: vi.fn().mockResolvedValue(JSON.parse(envelope)),
      text: vi.fn().mockResolvedValue(envelope),
    }),
  );
}

describe("#41 actionable miss reasons (non-2xx is no longer flattened)", () => {
  it("HTTP 400 → cox_bad_request", async () => {
    mockFetchErr(400, "validation_error");
    const o = await getMmrLookupOutcome({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(o.kind === "miss" && o.reason).toBe("cox_bad_request");
  });

  it("HTTP 401 → cox_auth", async () => {
    mockFetchErr(401, "auth_error");
    const o = await getMmrLookupOutcome({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(o.kind === "miss" && o.reason).toBe("cox_auth");
  });

  it("HTTP 502 manheim_response_error → cox_vendor_bad_response", async () => {
    mockFetchErr(502, "manheim_response_error");
    const o = await getMmrLookupOutcome({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(o.kind === "miss" && o.reason).toBe("cox_vendor_bad_response");
  });

  it("HTTP 502 manheim_auth_error → cox_vendor_auth", async () => {
    mockFetchErr(502, "manheim_auth_error");
    const o = await getMmrLookupOutcome({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(o.kind === "miss" && o.reason).toBe("cox_vendor_auth");
  });

  it("HTTP 502 manheim_unavailable → cox_unavailable (preserved)", async () => {
    mockFetchErr(502, "manheim_unavailable");
    const o = await getMmrLookupOutcome({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(o.kind === "miss" && o.reason).toBe("cox_unavailable");
  });

  it("opaque non-2xx with no parseable body falls back to status mapping", async () => {
    mockFetch(503, { ok: false, error: "unavailable" });
    const o = await getMmrLookupOutcome({ vin: "1HGCM82633A004352" }, BASE_ENV);
    expect(o.kind === "miss" && o.reason).toBe("cox_unavailable");
  });
});

describe("#41 title-trim fallback before trim_missing", () => {
  it("derives a trim from the title and performs the YMM lookup", async () => {
    mockFetch(200, ENVELOPE_YMM);
    const outcome = await getMmrLookupOutcome(
      { year: 2020, make: "Toyota", model: "Camry", mileage: 45_000, title: "2020 Toyota Camry XSE" },
      BASE_ENV,
    );
    expect(outcome.kind).toBe("hit");
    expect(fetch).toHaveBeenCalled();
    const [, init] = findFetchCallContaining("/mmr/year-make-model");
    expect(JSON.parse(init.body as string).trim).toBe("XSE");
  });

  it("still returns trim_missing when the title has no recognizable token", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const outcome = await getMmrLookupOutcome(
      { year: 2011, make: "Toyota", model: "Camry", mileage: 136_000, title: "2011 Toyota Camry" },
      BASE_ENV,
    );
    expect(outcome.kind === "miss" && outcome.reason).toBe("trim_missing");
    expect((fetch as ReturnType<typeof vi.fn>).mock.calls.some(([url]) => String(url).includes("/mmr/year-make-model"))).toBe(false);
  });
});

describe("#43 Cox catalog style selection before YMM lookup", () => {
  it("uses an exact catalog style instead of the loose title trim", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(catalogOk(["Ford"]))
      .mockResolvedValueOnce(catalogOk(["F150"]))
      .mockResolvedValueOnce(catalogOk(["4D CREW CAB XLT", "2D REGULAR CAB XL", "2D REGULAR CAB XLT"]))
      .mockResolvedValueOnce(ymmOk());
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce({
      makes: new Set(["Ford"]),
      models: new Map([["Ford", new Set(["F150"])]]),
      makeAliases: new Map(),
      modelAliases: new Map(),
    });

    const outcome = await getMmrLookupOutcome(
      {
        year: 2019,
        make: "Ford",
        model: "F150",
        trim: "XL",
        mileage: 138_000,
        title: "2019 Ford F150 Regular Cab XL Pickup 2D 6 1/2 ft",
      },
      BASE_ENV,
    );

    expect(outcome.kind).toBe("hit");
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain("/catalog/years/2019/makes/Ford/models/F150/styles");
    const ymmInit = fetchMock.mock.calls[3]?.[1] as RequestInit;
    expect(JSON.parse(ymmInit.body as string).trim).toBe("2D REGULAR CAB XL");
  });

  it("uses the first live catalog style as an estimate when style evidence is ambiguous", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(catalogOk(["Chevrolet"]))
      .mockResolvedValueOnce(catalogOk(["Silverado 1500"]))
      .mockResolvedValueOnce(catalogOk(["4D CREW CAB RST", "4D DOUBLE CAB RST"]))
      .mockResolvedValueOnce(ymmOk());
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce({
      makes: new Set(["Chevrolet"]),
      models: new Map([["Chevrolet", new Set(["Silverado 1500"])]]),
      makeAliases: new Map(),
      modelAliases: new Map(),
    });

    const outcome = await getMmrLookupOutcome(
      {
        year: 2020,
        make: "Chevrolet",
        model: "Silverado 1500",
        trim: "RST",
        mileage: 13_848,
        title: "2020 Chevrolet Silverado 1500 RST Pickup 4D 5 3/4 ft",
      },
      BASE_ENV,
    );

    expect(outcome.kind).toBe("hit");
    if (outcome.kind !== "hit") return;
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const ymmInit = fetchMock.mock.calls[3]?.[1] as RequestInit;
    expect(JSON.parse(ymmInit.body as string).trim).toBe("4D CREW CAB RST");
    expect(outcome.result.lookupTrim).toBe("4D CREW CAB RST");
    expect(outcome.result.normalizationConfidence).toBe("partial");
    expect(outcome.result.confidence).toBe("low");
  });

  it("uses the first live catalog style as an estimate when source trim is missing", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(catalogOk(["Land Rover"]))
      .mockResolvedValueOnce(catalogOk(["Range Rover Evoque"]))
      .mockResolvedValueOnce(catalogOk(["4D SUV R-DYNAMIC HST", "4D SUV R-DYNAMIC S", "4D SUV SE"]))
      .mockResolvedValueOnce(ymmOk());
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce({
      makes: new Set(["Land Rover"]),
      models: new Map([["Land Rover", new Set(["Range Rover Evoque"])]]),
      makeAliases: new Map(),
      modelAliases: new Map(),
    });

    const outcome = await getMmrLookupOutcome(
      {
        year: 2022,
        make: "Land Rover",
        model: "Range Rover Evoque",
        mileage: 60_000,
        title: "2022 Land Rover Range Rover Evoque",
      },
      BASE_ENV,
    );

    expect(outcome.kind).toBe("hit");
    if (outcome.kind !== "hit") return;
    const ymmInit = fetchMock.mock.calls[3]?.[1] as RequestInit;
    expect(JSON.parse(ymmInit.body as string).trim).toBe("4D SUV R-DYNAMIC HST");
    expect(outcome.result.lookupTrim).toBe("4D SUV R-DYNAMIC HST");
    expect(outcome.result.normalizationConfidence).toBe("partial");
  });
});

describe("#53 Cox catalog model variant selection before style lookup", () => {
  it("uses an exact Cox model variant when drivetrain evidence is present", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(catalogOk(["Kia"]))
      .mockResolvedValueOnce(catalogOk(["K5 AWD", "K5 FWD"]))
      .mockResolvedValueOnce(catalogOk(["4D SEDAN GT-LINE", "4D SEDAN LXS"]))
      .mockResolvedValueOnce(ymmOk());
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce({
      makes: new Set(["Kia"]),
      models: new Map([["Kia", new Set(["K5"])]]),
      makeAliases: new Map(),
      modelAliases: new Map(),
    });

    const outcome = await getMmrLookupOutcome(
      {
        year: 2021,
        make: "Kia",
        model: "K5",
        trim: "GT-Line",
        mileage: 47_532,
        title: "2021 Kia K5 AWD GT-Line Sedan 4D",
      },
      BASE_ENV,
    );

    expect(outcome.kind).toBe("hit");
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/catalog/years/2021/makes");
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/catalog/years/2021/makes/Kia/models");
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain("/catalog/years/2021/makes/Kia/models/K5%20AWD/styles");
    const ymmInit = fetchMock.mock.calls[3]?.[1] as RequestInit;
    const sentBody = JSON.parse(ymmInit.body as string) as Record<string, unknown>;
    expect(sentBody.model).toBe("K5 AWD");
    expect(sentBody.trim).toBe("4D SEDAN GT-LINE");
  });

  /**
   * Item 72 — this used to return `model_variant_missing`. Abstaining while
   * holding every legal Cox style is the single largest miss bucket (~20% of
   * attempts, 82% of them with a loaded catalog), and abstaining costs exactly
   * as much as guessing wrong. The pick is flagged estimated so a closer sees
   * the drivetrain was inferred and can correct it.
   */
  it("falls back to a real catalog variant instead of abstaining on AWD/FWD ambiguity", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(catalogOk(["Honda"]))
      .mockResolvedValueOnce(catalogOk(["CR-V AWD", "CR-V FWD", "CR-Z HYBRID"]))
      .mockResolvedValueOnce(catalogOk(["4D Sport Utility LX"]))
      .mockResolvedValueOnce(catalogOk(["4D Sport Utility LX"]))
      .mockResolvedValueOnce(ymmOk());
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce({
      makes: new Set(["Honda"]),
      models: new Map([["Honda", new Set(["CR-V"])]]),
      makeAliases: new Map(),
      modelAliases: new Map(),
    });

    const outcome = await getMmrLookupOutcome(
      {
        year: 2016,
        make: "Honda",
        model: "CR-V",
        trim: "Sport Utility",
        mileage: 79_200,
        title: "2016 Honda CR-V Sport Utility 4D",
      },
      BASE_ENV,
    );

    expect(outcome.kind).toBe("hit");
    if (outcome.kind !== "hit") return;

    const [, ymmInit] = findFetchCallContaining("/mmr/year-make-model");
    const sentBody = JSON.parse(ymmInit.body as string) as Record<string, unknown>;
    // A Cox catalog variant, never the raw listing model `CR-V`.
    expect(["CR-V AWD", "CR-V FWD"]).toContain(sentBody.model);
    expect(sentBody.trim).toBe("4D Sport Utility LX");
    // Flagged so the queue badges it rather than presenting a guess as fact.
    expect(outcome.result.normalizationConfidence).toBe("partial");
    expect(outcome.result.confidence).toBe("low");
  });

  it("still abstains when the catalog offers no candidate at all", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(catalogOk(["Honda"]))
      .mockResolvedValueOnce(catalogOk([]));
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce({
      makes: new Set(["Honda"]),
      models: new Map([["Honda", new Set(["CR-V"])]]),
      makeAliases: new Map(),
      modelAliases: new Map(),
    });

    const outcome = await getMmrLookupOutcome(
      { year: 2016, make: "Honda", model: "CR-V", mileage: 79_200, title: "2016 Honda CR-V" },
      BASE_ENV,
    );

    expect(outcome.kind).toBe("miss");
  });
});

describe("item 57 §6 — precomputed llmResolution opt (batched ingest path)", () => {
  it("uses an alias_hit llmResolution directly, skipping the catalog fetch cascade entirely", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(ymmOk());
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce(DEFAULT_REF);

    const outcome = await getMmrLookupOutcome(
      { year: 2022, make: "Ram", model: "1500 Bighorn", trim: "big horn", mileage: 30_000, title: "2022 Ram 1500 Big Horn" },
      BASE_ENV,
      { llmResolution: { kind: "alias_hit", make: "Ram", model: "1500", style: "4D Crew Cab Big Horn" } },
    );

    expect(outcome.kind).toBe("hit");
    // Only the /mmr/year-make-model call — no /catalog/* lookups at all.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const ymmInit = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const sentBody = JSON.parse(ymmInit.body as string) as Record<string, unknown>;
    expect(sentBody.make).toBe("Ram");
    expect(sentBody.model).toBe("1500");
    expect(sentBody.trim).toBe("4D Crew Cab Big Horn");
  });

  it("uses a valid llm_hit llmResolution directly, skipping the catalog fetch cascade entirely", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(ymmOk());
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce(DEFAULT_REF);

    const outcome = await getMmrLookupOutcome(
      { year: 2022, make: "Ram", model: "1500 Bighorn", trim: "big horn", mileage: 30_000, title: "2022 Ram 1500 Big Horn" },
      BASE_ENV,
      {
        llmResolution: {
          kind: "llm_hit",
          make: "Ram",
          model: "1500",
          style: "4D Crew Cab Big Horn",
          confidence: 0.9,
          reasoning: "Big Horn + Crew Cab in title",
          latencyMs: 1200,
          anthropicModel: "claude-sonnet-5",
          catalogRowCount: 12,
        },
      },
    );

    expect(outcome.kind).toBe("hit");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const ymmInit = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const sentBody = JSON.parse(ymmInit.body as string) as Record<string, unknown>;
    expect(sentBody.model).toBe("1500");
    expect(sentBody.trim).toBe("4D Crew Cab Big Horn");
    expect(upsertMmrStyleAlias).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        aliasKey: "ram|1500 bighorn|big horn",
        canonicalMake: "Ram",
        canonicalModel: "1500",
        canonicalStyle: "4D Crew Cab Big Horn",
        source: "ingest_learned",
      }),
    );
  });

  it("item 72: writes llm_ymms_decisions with normalized_listing_id when ingest supplies it", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(ymmOk()));
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce(DEFAULT_REF);

    await getMmrLookupOutcome(
      { year: 2022, make: "Ram", model: "1500 Bighorn", trim: "big horn", mileage: 30_000, title: "2022 Ram 1500 Big Horn" },
      BASE_ENV,
      {
        normalizedListingId: "nl-from-ingest",
        llmResolution: {
          kind: "llm_hit",
          make: "Ram",
          model: "1500",
          style: "4D Crew Cab Big Horn",
          confidence: 0.9,
          reasoning: "Big Horn + Crew Cab in title",
          latencyMs: 1200,
          anthropicModel: "claude-sonnet-5",
          catalogRowCount: 12,
        },
      },
    );

    expect(insertLlmYmmsDecision).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        normalizedListingId: "nl-from-ingest",
        year: 2022,
        inputMake: "Ram",
        outcome: "llm_hit",
        proposedModel: "1500",
        proposedStyle: "4D Crew Cab Big Horn",
      }),
    );
  });

  it("does not learn an alias when llmResolution is alias_hit", async () => {
    vi.mocked(upsertMmrStyleAlias).mockClear();
    const fetchMock = vi.fn().mockResolvedValueOnce(ymmOk());
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce(DEFAULT_REF);

    await getMmrLookupOutcome(
      { year: 2022, make: "Ram", model: "1500 Bighorn", trim: "big horn", mileage: 30_000 },
      BASE_ENV,
      { llmResolution: { kind: "alias_hit", make: "Ram", model: "1500", style: "4D Crew Cab Big Horn" } },
    );

    expect(upsertMmrStyleAlias).not.toHaveBeenCalled();
  });

  it("falls through to the normal catalog cascade when llmResolution is a fallback (e.g. llm_disabled)", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(catalogOk(["Toyota"]))
      .mockResolvedValueOnce(catalogOk(["Camry"]))
      .mockResolvedValueOnce(catalogOk(["4D Sedan SE"]))
      .mockResolvedValueOnce(ymmOk());
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce(DEFAULT_REF);

    const outcome = await getMmrLookupOutcome(
      { year: 2021, make: "Toyota", model: "Camry", trim: "SE", mileage: 40_000, title: "2021 Toyota Camry SE" },
      BASE_ENV,
      { llmResolution: { kind: "fallback", reason: "llm_disabled" } },
    );

    expect(outcome.kind).toBe("hit");
    // Full catalog cascade ran — 3 catalog calls + 1 MMR call — exactly the
    // same as when no opts are passed at all (see the pre-item-57 YMM tests
    // above), proving a non-hit precomputed resolution is a true no-op.
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("omitting opts entirely preserves the original inline-resolve behavior (backward compatible)", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(catalogOk(["Toyota"]))
      .mockResolvedValueOnce(catalogOk(["Camry"]))
      .mockResolvedValueOnce(catalogOk(["4D Sedan LE"]))
      .mockResolvedValueOnce(ymmOk());
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce(DEFAULT_REF);

    // No third argument at all — matches every call site that predates item 57 §6.
    const outcome = await getMmrLookupOutcome(
      { year: 2020, make: "Toyota", model: "Camry", trim: "LE", mileage: 20_000 },
      BASE_ENV,
    );

    expect(outcome.kind).toBe("hit");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

describe("item 72 action 2 — proven-bookable gate", () => {
  it("does not send listing-text tokens that have never booked", async () => {
    vi.mocked(loadProvenBookableForMake).mockResolvedValueOnce([
      { make: "B M W", model: "X SERIES", style: "4D SUV X3 XDRIVE30I" },
    ]);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(catalogOk(["B M W"]))
      .mockResolvedValueOnce(catalogOk([]));
    vi.stubGlobal("fetch", fetchMock);

    const outcome = await getMmrLookupOutcome(
      {
        year: 2018,
        make: "bmw",
        model: "x5",
        trim: "Performance",
        mileage: 40_000,
        title: "2018 BMW X5 Performance",
      },
      BASE_ENV,
      { llmResolution: { kind: "fallback", reason: "catalog_not_synced" } },
    );

    expect(outcome.kind).toBe("miss");
    if (outcome.kind !== "miss") return;
    expect(outcome.reason).toBe("not_proven_bookable");
    expect(outcome.lookupModel).toBe("x5");
    expect(outcome.lookupTrim).toBe("Performance");
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/mmr/year-make-model"))).toBe(false);
  });

  it("rewrites a ladder hit to the booked Cox spelling", async () => {
    vi.mocked(loadProvenBookableForMake).mockResolvedValueOnce([
      { make: "B M W", model: "X SERIES", style: "4D SUV X3 XDRIVE30I" },
    ]);
    const fetchMock = vi.fn().mockResolvedValueOnce(ymmOk());
    vi.stubGlobal("fetch", fetchMock);

    const outcome = await getMmrLookupOutcome(
      {
        year: 2018,
        make: "bmw",
        model: "x series",
        trim: "4d suv x3 xdrive30i",
        mileage: 40_000,
        title: "2018 BMW X3 xDrive30i",
      },
      BASE_ENV,
      {
        llmResolution: {
          kind: "alias_hit",
          make: "bmw",
          model: "x series",
          style: "4d suv x3 xdrive30i",
        },
      },
    );

    expect(outcome.kind).toBe("hit");
    const sentBody = JSON.parse(
      (fetchMock.mock.calls[0]?.[1] as RequestInit).body as string,
    ) as Record<string, unknown>;
    expect(sentBody.make).toBe("B M W");
    expect(sentBody.model).toBe("X SERIES");
    expect(sentBody.trim).toBe("4D SUV X3 XDRIVE30I");
  });

  it("still sends a catalog-valid ladder hit that has never booked, so the set can grow", async () => {
    vi.mocked(loadProvenBookableForMake).mockResolvedValueOnce([
      { make: "Ram", model: "2500", style: "4D Crew Cab Laramie" },
    ]);
    const fetchMock = vi.fn().mockResolvedValueOnce(ymmOk());
    vi.stubGlobal("fetch", fetchMock);

    const outcome = await getMmrLookupOutcome(
      { year: 2022, make: "Ram", model: "1500 Bighorn", trim: "big horn", mileage: 30_000, title: "2022 Ram 1500 Big Horn" },
      BASE_ENV,
      { llmResolution: { kind: "alias_hit", make: "Ram", model: "1500", style: "4D Crew Cab Big Horn" } },
    );

    expect(outcome.kind).toBe("hit");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const sentBody = JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string) as Record<string, unknown>;
    expect(sentBody.model).toBe("1500");
    expect(sentBody.trim).toBe("4D Crew Cab Big Horn");
  });
});

describe("Claude is unsure and the offline matcher names another model", () => {
  const row = (make: string, year: number, model: string, style: string) => ({
    year,
    make,
    model,
    style,
    searchText: "",
    variantKind: "base",
  });
  const unsure = (make: string, model: string, style: string) => ({
    kind: "llm_needs_review" as const,
    proposal: { make, model, style, confidence: 0.4, reasoning: "unsure", needsReview: true },
    canonical: { make, model, style },
    catalogRowCount: 3,
    latencyMs: 900,
    anthropicModel: "claude-haiku-5-5",
  });
  const withTree = (rows: ReturnType<typeof row>[]) =>
    vi.mocked(buildIngestCatalogOfflineDeps).mockReturnValueOnce({
      hasTreeForYear: async () => true,
      loadTreeRows: async () => rows,
    } as unknown as ReturnType<typeof buildIngestCatalogOfflineDeps>);

  // Facebook listing 1150816604405069: trim box said "rs 5", priced as an RS 5 at $22,700.
  it("prices an A5 as an A5 when the seller typed RS 5 as the trim", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(ymmOk());
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce(DEFAULT_REF);
    withTree([
      row("AUDI", 2019, "A5", "4D HATCHBACK PREMIUM"),
      row("AUDI", 2019, "A5", "4D HATCHBACK PREMIUM PLUS"),
      row("AUDI", 2019, "RS 5", "2D COUPE"),
      row("AUDI", 2019, "RS 5", "4D HATCHBACK"),
    ]);

    const outcome = await getMmrLookupOutcome(
      { year: 2019, make: "audi", model: "a5", trim: "rs 5", mileage: 90_000, title: "2019 Audi A5 · Hatchback Sedan 4D" },
      BASE_ENV,
      { llmResolution: unsure("AUDI", "A5", "4D HATCHBACK PREMIUM") },
    );

    expect(outcome.kind).toBe("hit");
    const sent = JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string) as Record<string, unknown>;
    expect(sent).toMatchObject({ make: "AUDI", model: "A5", trim: "4D HATCHBACK PREMIUM" });
  });

  it("does not price a plain F-150 as a Lightning when nothing backs Claude up", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(loadMmrReferenceData).mockResolvedValueOnce(DEFAULT_REF);
    withTree([
      row("FORD", 2024, "F-150 LIGHTNING AWD ELEC", "4D SUPERCREW PRO"),
      row("FORD", 2024, "F-150 POLICE RESPONDER 4WD V6", "4D SUPERCREW"),
    ]);

    const outcome = await getMmrLookupOutcome(
      { year: 2024, make: "ford", model: "f-150", trim: "police supercrew 4wd", title: "2024 Ford F-150" },
      BASE_ENV,
      { llmResolution: unsure("FORD", "F-150 LIGHTNING AWD ELEC", "4D SUPERCREW PRO") },
    );

    expect(outcome).toMatchObject({ kind: "miss", reason: "model_conflict" });
    const priced = fetchMock.mock.calls.filter(([url]) => String(url).includes("/mmr/"));
    expect(priced).toEqual([]);
  });
});
