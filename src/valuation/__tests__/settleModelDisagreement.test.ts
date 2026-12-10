import { describe, expect, it } from "vitest";

import { settleModelDisagreement } from "../workerClient";
import type { LlmYmmsResolution } from "../resolveListingWithLLM";
import type { IngestListingCatalogResolution } from "../resolveListingToCatalog";

function needsReview(canonical?: { make: string; model: string; style: string }): LlmYmmsResolution {
  return {
    kind: "llm_needs_review",
    proposal: {
      make: canonical?.make ?? "AUDI",
      model: canonical?.model ?? "A5",
      style: canonical?.style ?? "4D HATCHBACK PREMIUM",
      confidence: 0.4,
      reasoning: "unsure",
      needsReview: true,
    },
    catalogRowCount: 19,
    ...(canonical && { canonical }),
    latencyMs: 10,
    anthropicModel: "claude-haiku-5-5",
  };
}

function ladder(overrides: Partial<IngestListingCatalogResolution> = {}): IngestListingCatalogResolution {
  return {
    make: "AUDI",
    model: "RS 5",
    style: "4D HATCHBACK",
    styleEstimated: true,
    unmatched: [],
    catalogConnected: true,
    modelVariantAmbiguous: false,
    ...overrides,
  };
}

const A5 = { make: "AUDI", model: "A5", style: "4D HATCHBACK PREMIUM" };
const A5_LISTING = { title: "2019 Audi A5 · Hatchback Sedan 4D", model: "a5" };
const V8 = { make: "CHEVROLET", model: "1500 SILVERADO 4WD V8", style: "CREW CAB LT" };
const FOUR_CYL = ladder({ make: "CHEVROLET", model: "1500 SILVERADO 2WD 4C", style: "CREW CAB WT" });
const SILVERADO_LISTING = { title: "2020 Chevrolet Silverado 1500", model: "silverado 1500" };

describe("settleModelDisagreement", () => {
  it("prices the A5 as an A5, flagged as estimated", () => {
    const out = settleModelDisagreement(needsReview(A5), ladder(), [A5], A5_LISTING);
    expect(out.resolved).toMatchObject({ ...A5, styleEstimated: true });
    expect(out.choice).toEqual({ llmModel: "A5", used: "llm", reason: "only_llm_supported" });
  });

  it("sends Manheim's own spelling when the style has booked before", () => {
    const booked = { make: "B M W", model: "5 SERIES", style: "4D SEDAN 530I" };
    const out = settleModelDisagreement(
      needsReview({ make: "BMW", model: "5 Series", style: "4D Sedan 530i" }),
      ladder({ make: "B M W", model: "2 SERIES" }),
      [booked],
      { title: "2018 BMW 5-Series", model: "series 5" },
    );
    expect(out.resolved).toMatchObject(booked);
  });

  it("uses Claude's engine and drivetrain when that style has booked", () => {
    const out = settleModelDisagreement(needsReview(V8), FOUR_CYL, [V8], SILVERADO_LISTING);
    expect(out.resolved).toMatchObject(V8);
  });

  it("keeps the offline price when Claude's version of the same truck never booked", () => {
    const other = { make: "CHEVROLET", model: "1500 SILVERADO 2WD 4C", style: "CREW CAB WT" };
    const out = settleModelDisagreement(needsReview(V8), FOUR_CYL, [other], SILVERADO_LISTING);
    expect(out.resolved).toBe(FOUR_CYL);
    expect(out.choice?.reason).toBe("llm_style_never_booked");
  });

  it("never goes back to the wrong vehicle, even if Claude's style never booked", () => {
    const rs5 = { make: "AUDI", model: "RS 5", style: "4D HATCHBACK" };
    const out = settleModelDisagreement(needsReview(A5), ladder(), [rs5], A5_LISTING);
    expect(out.resolved).toMatchObject(A5);
  });

  it("refuses to price when the title supports neither model", () => {
    const out = settleModelDisagreement(
      needsReview({ make: "FORD", model: "F-150 LIGHTNING AWD ELEC", style: "PRO" }),
      ladder({ make: "FORD", model: "F-150 POLICE RESPONDER 4WD V6" }),
      [],
      { title: "2024 Ford F-150", model: "f-150" },
    );
    expect(out.resolved).toBeNull();
    expect(out.choice?.used).toBe("none");
  });

  it("refuses to price when both agree on a model the ad contradicts", () => {
    const out = settleModelDisagreement(
      needsReview({ make: "FORD", model: "F-150 LIGHTNING AWD ELEC", style: "PRO" }),
      ladder({ make: "FORD", model: "F-150 LIGHTNING AWD ELEC" }),
      [],
      { title: "2025 Ford F-150", model: "f-150" },
    );
    expect(out).toEqual({
      resolved: null,
      choice: { llmModel: "F-150 LIGHTNING AWD ELEC", used: "none", reason: "not_in_listing" },
    });
  });

  it("refuses to price when both name a police truck but differ on drivetrain", () => {
    const out = settleModelDisagreement(
      needsReview({ make: "FORD", model: "F-150 SPECIAL SERV 2WD V6", style: "CREW CAB" }),
      ladder({ make: "FORD", model: "F-150 SPECIAL SERV 4WD V6" }),
      [],
      { title: "2023 Ford F-150 · XL", model: "f-150" },
    );
    expect(out.resolved).toBeNull();
    expect(out.choice?.reason).toBe("not_in_listing");
  });

  it("leaves everything else alone", () => {
    const base = ladder();
    const hit: LlmYmmsResolution = { kind: "fallback", reason: "timeout" };
    expect(settleModelDisagreement(hit, base, [], A5_LISTING)).toEqual({ resolved: base });
    expect(settleModelDisagreement(needsReview(), base, [], A5_LISTING)).toEqual({ resolved: base });
    const same = ladder({ model: "A5", style: "2D COUPE PREMIUM" });
    expect(settleModelDisagreement(needsReview(A5), same, [A5], A5_LISTING)).toEqual({ resolved: same });
    const unresolved = ladder({ model: null, style: null });
    expect(settleModelDisagreement(needsReview(A5), unresolved, [A5], A5_LISTING)).toEqual({
      resolved: unresolved,
    });
  });
});
