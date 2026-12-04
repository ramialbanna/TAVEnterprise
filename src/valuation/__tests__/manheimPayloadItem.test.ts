import { describe, expect, it } from "vitest";

import {
  preferExactTrimItem,
  selectMmrPayloadItem,
  selectMmrPayloadItemByStyle,
} from "../manheimPayloadItem";
import { extractMmrAdjustedValue } from "../manheimResponseParser";

describe("selectMmrPayloadItem", () => {
  it("prefers bestMatch over items[0]", () => {
    const payload = {
      items: [
        { description: { trim: "TREMOR" }, adjustedPricing: { wholesale: { average: 34900 } } },
        { bestMatch: true, description: { trim: "XLT" }, adjustedPricing: { wholesale: { average: 25100 } } },
      ],
    };
    expect(selectMmrPayloadItem(payload)?.description).toEqual({ trim: "XLT" });
  });

  it("falls back to items[0] when no bestMatch flag", () => {
    const payload = {
      items: [
        { description: { trim: "FIRST" } },
        { description: { trim: "SECOND" } },
      ],
    };
    expect(selectMmrPayloadItem(payload)?.description).toEqual({ trim: "FIRST" });
  });

  it("reads root object when items array is absent", () => {
    const payload = { adjustedPricing: { wholesale: { average: 19400 } }, sampleSize: "12" };
    expect(selectMmrPayloadItem(payload)).toBe(payload);
  });

  it("returns null for empty items array", () => {
    expect(selectMmrPayloadItem({ items: [] })).toEqual({ items: [] });
  });
});

/** 2022 Camry SE parity case — items[0] is AWD ($19,950); correct SE is items[1] ($15,850). */
const CAMRY_2022_ITEMS = {
  items: [
    {
      description: {
        trim: "SE",
        subSeries: "AWD 4D SEDAN SE",
        description: "2022 TOYOTA CAMRY AWD 4C 4D SEDAN SE",
      },
      wholesale: { average: 19_950, below: 16_400, above: 23_500 },
      averageGrade: 38,
    },
    {
      description: {
        trim: "SE",
        subSeries: "4D SEDAN SE",
        description: "2022 TOYOTA CAMRY 4C 4D SEDAN SE",
      },
      wholesale: { average: 15_850, below: 14_000, above: 17_700 },
      averageGrade: 23,
    },
  ],
};

describe("selectMmrPayloadItemByStyle", () => {
  it("prefers bestMatch over style scoring", () => {
    const payload = {
      items: [
        { description: { trim: "SE" }, wholesale: { average: 19_950 } },
        {
          bestMatch: true,
          description: { trim: "XLT" },
          wholesale: { average: 25_100 },
        },
      ],
    };
    expect(selectMmrPayloadItemByStyle(payload, "SE 4D Sedan")?.wholesale).toEqual({ average: 25_100 });
  });

  it("selects non-AWD Camry SE for catalog style SE 4D Sedan (Item 17)", () => {
    const chosen = selectMmrPayloadItemByStyle(CAMRY_2022_ITEMS, "SE 4D Sedan");
    expect((chosen?.wholesale as { average: number }).average).toBe(15_850);
    expect(chosen?.averageGrade).toBe(23);
  });

  it("does not pick AWD variant when style omits AWD", () => {
    const chosen = selectMmrPayloadItemByStyle(CAMRY_2022_ITEMS, "SE 4D Sedan");
    const subSeries = (chosen?.description as { subSeries: string }).subSeries;
    expect(subSeries).not.toMatch(/AWD/i);
  });

  it("falls back to items[0] when style name is empty", () => {
    const chosen = selectMmrPayloadItemByStyle(CAMRY_2022_ITEMS, "");
    expect((chosen?.wholesale as { average: number }).average).toBe(19_950);
  });

  it("returns single item object suitable for downstream parsers", () => {
    const chosen = selectMmrPayloadItemByStyle(CAMRY_2022_ITEMS, "SE 4D Sedan");
    expect(selectMmrPayloadItem(chosen)?.wholesale).toEqual(chosen?.wholesale);
  });
});

// Shape of the real Cox response for 2021 HONDA CIVIC "4D HATCHBACK SPORT" at 32,110 mi
// (2026-12-04): the prefix search also returns SPORT TOURING, and lists it first.
const CIVIC_2021_SPORT_SEARCH = {
  href: "https://api.coxautoinc.com/wholesale-valuations/vehicle/mmr/search/2021/HONDA/CIVIC/4D%20HATCHBACK%20SPORT",
  count: 2,
  items: [
    {
      description: { year: 2021, make: "HONDA", model: "CIVIC", trim: "4D HATCHBACK SPORT TOURING", subSeries: "SPORT TRG" },
      wholesale: { above: 20600, below: 15250, average: 17900 },
      adjustedPricing: { wholesale: { above: 27000, below: 21700, average: 24300 } },
    },
    {
      description: { year: 2021, make: "HONDA", model: "CIVIC", trim: "4D HATCHBACK SPORT", subSeries: "SPORT" },
      wholesale: { above: 16200, below: 12100, average: 14150 },
      adjustedPricing: { wholesale: { above: 19500, below: 17050, average: 18250 } },
    },
  ],
};

describe("preferExactTrimItem", () => {
  it("moves the exact trim to items[0] so parsers value the right trim", () => {
    expect(extractMmrAdjustedValue(CIVIC_2021_SPORT_SEARCH)).toBe(24300);
    const fixed = preferExactTrimItem(CIVIC_2021_SPORT_SEARCH, "4D HATCHBACK SPORT");
    expect(extractMmrAdjustedValue(fixed)).toBe(18250);
    expect(fixed.items.map((i) => i.description.trim)).toEqual([
      "4D HATCHBACK SPORT",
      "4D HATCHBACK SPORT TOURING",
    ]);
    expect((fixed as Record<string, unknown>).tav_item_selection).toEqual({
      by: "exact_trim",
      requested_trim: "4D HATCHBACK SPORT",
      original_index: 1,
    });
  });

  it("does not mutate the input payload", () => {
    preferExactTrimItem(CIVIC_2021_SPORT_SEARCH, "4D HATCHBACK SPORT");
    expect(CIVIC_2021_SPORT_SEARCH.items[0]?.description.trim).toBe("4D HATCHBACK SPORT TOURING");
    expect(CIVIC_2021_SPORT_SEARCH).not.toHaveProperty("tav_item_selection");
  });

  it("matches ignoring case and extra whitespace", () => {
    const fixed = preferExactTrimItem(CIVIC_2021_SPORT_SEARCH, "  4d  hatchback sport ");
    expect(extractMmrAdjustedValue(fixed)).toBe(18250);
  });

  it("keeps the other items in their original order", () => {
    const payload = {
      items: [
        { description: { trim: "A" } },
        { description: { trim: "B" } },
        { description: { trim: "C" } },
        { description: { trim: "D" } },
      ],
    };
    const fixed = preferExactTrimItem(payload, "C");
    expect(fixed.items.map((i) => i.description.trim)).toEqual(["C", "A", "B", "D"]);
  });

  it("returns the same object when the first item is already the exact trim", () => {
    expect(preferExactTrimItem(CIVIC_2021_SPORT_SEARCH, "4D HATCHBACK SPORT TOURING")).toBe(
      CIVIC_2021_SPORT_SEARCH,
    );
  });

  it("returns the same object when no item matches exactly (no fuzzy matching)", () => {
    expect(preferExactTrimItem(CIVIC_2021_SPORT_SEARCH, "4D HATCHBACK")).toBe(CIVIC_2021_SPORT_SEARCH);
  });

  it("returns the same object when two items share the requested trim", () => {
    const payload = {
      items: [
        { description: { trim: "OTHER" } },
        { description: { trim: "SE" } },
        { description: { trim: "SE" } },
      ],
    };
    expect(preferExactTrimItem(payload, "SE")).toBe(payload);
  });

  it("leaves payloads with a bestMatch flag to Cox", () => {
    const payload = {
      items: [
        { bestMatch: true, description: { trim: "XLT" } },
        { description: { trim: "TREMOR" } },
      ],
    };
    expect(preferExactTrimItem(payload, "TREMOR")).toBe(payload);
  });

  it("returns the input unchanged for single items, no items, empty trim or non-objects", () => {
    const single = { items: [{ description: { trim: "X" } }] };
    const root = { adjustedPricing: { wholesale: { average: 1 } } };
    expect(preferExactTrimItem(single, "X")).toBe(single);
    expect(preferExactTrimItem(root, "X")).toBe(root);
    expect(preferExactTrimItem(CIVIC_2021_SPORT_SEARCH, "")).toBe(CIVIC_2021_SPORT_SEARCH);
    expect(preferExactTrimItem(CIVIC_2021_SPORT_SEARCH, null)).toBe(CIVIC_2021_SPORT_SEARCH);
    expect(preferExactTrimItem(null, "X")).toBeNull();
    expect(preferExactTrimItem([1, 2], "X")).toEqual([1, 2]);
  });
});
