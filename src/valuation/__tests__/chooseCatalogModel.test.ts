import { describe, expect, it } from "vitest";

import { catalogModelFitsListing, catalogNameplateTokens, chooseCatalogModel } from "../chooseCatalogModel";

/** [Facebook model field, title, Claude's pick, offline pick, expected winner] — all real cars. */
const LLM_WINS: Array<[string, string, string, string]> = [
  ["a5", "2019 Audi A5 · Hatchback Sedan 4D", "A5", "RS 5"],
  ["f-150 xl", "2022 Ford F-150 XL", "F150 4WD V6 FFV", "F-150 LIGHTNING AWD ELEC"],
  ["silverado 2500hd", "2020 Chevrolet Silverado 2500HD", "2500HD SILVERADO 4WD V8", "1500 SILVERADO 2WD 4C"],
  ["silverado 2500", "2024 Chevrolet Silverado 2500", "2500HD SILVERADO 4WD V8", "1500 SILVERADO 2WD 4C"],
  ["transit 250 cargo van", "2017 Ford Transit 250 Cargo Van", "T250 CARGO V6", "TRANSIT CONNECT"],
  ["wrangler unlimited", "2018 Jeep Wrangler Unlimited", "WRANGLER UNLIMITED 4C", "WRANGLER 4C"],
  ["santa fe", "2022 Hyundai Santa Fe", "SANTA FE AWD", "SANTA CRUZ AWD 4C"],
  ["model y", "2021 Tesla MODEL Y", "MODEL Y AWD", "MODEL 3 2WD"],
  ["series 5", "2018 BMW 5-Series", "5 SERIES", "2 SERIES"],
];

const FALLBACK_WINS: Array<[string, string, string, string]> = [
  ["civic type r", "2019 Honda Civic Type R", "CIVIC", "CIVIC TYPE R"],
  ["gls", "2018 Mercedes-Benz GLS · 450 4Matic", "G CLASS", "GLS"],
  ["ram 2500 crew cab", "2019 Ram 2500 Crew Cab", "1500 4WD V8", "2500 2WD 6C TDSL"],
  ["f-150", "2026 Ford F-150", "F-150 LIGHTNING AWD ELEC", "F150 4WD V6"],
];

const CONFLICTS: Array<[string, string, string, string]> = [
  ["f-150", "2024 Ford F-150", "F-150 LIGHTNING AWD ELEC", "F-150 POLICE RESPONDER 4WD V6"],
  ["s 1000", "2024 BMW S 1000", "M SERIES", "2 SERIES"],
  ["transit van", "2018 Ford TRANSIT VAN", "T250 CARGO V6", "TRANSIT CONNECT"],
];

describe("chooseCatalogModel", () => {
  it.each(LLM_WINS)("%s: keeps Claude's model over the offline one", (model, title, llm, fallback) => {
    expect(chooseCatalogModel(llm, fallback, { title, model }).winner).toBe("llm");
  });

  it.each(FALLBACK_WINS)("%s: keeps the offline model", (model, title, llm, fallback) => {
    expect(chooseCatalogModel(llm, fallback, { title, model }).winner).toBe("fallback");
  });

  it.each(CONFLICTS)("%s: refuses both when the title supports neither", (model, title, llm, fallback) => {
    expect(chooseCatalogModel(llm, fallback, { title, model })).toEqual({
      winner: "conflict",
      reason: "neither_supported",
    });
  });

  it("keeps a real RS 5 as an RS 5", () => {
    expect(
      chooseCatalogModel("A5", "RS 5", { title: "2019 Audi RS 5 · Sportback", model: "a5" }),
    ).toEqual({ winner: "fallback", reason: "title_supported" });
  });

  it("trusts Claude when only the engine or drivetrain differs", () => {
    expect(
      chooseCatalogModel("1500 SILVERADO 4WD V8", "1500 SILVERADO 2WD 4C", {
        title: "2020 Chevrolet Silverado",
        model: "silverado",
      }),
    ).toEqual({ winner: "llm", reason: "same_nameplate" });
  });

  it("does not read Sport Utility as a Range Rover Sport", () => {
    expect(
      chooseCatalogModel("RANGE ROVER SPORT V8", "RANGE ROVER V8", {
        title: "2017 Land Rover Range Rover · Supercharged Sport Utility 4D",
        model: "range rover",
      }).winner,
    ).toBe("fallback");
  });

  it("reports the same model as no disagreement, whatever the spelling", () => {
    expect(chooseCatalogModel("CR-V AWD", "cr v awd", {}).reason).toBe("same_model");
  });

  it("refuses to choose with no listing text", () => {
    expect(chooseCatalogModel("A5", "RS 5", { title: null, model: undefined }).winner).toBe("conflict");
  });
});

describe("catalogNameplateTokens", () => {
  it("drops engine, drivetrain and fuel", () => {
    expect(catalogNameplateTokens("1500 SILVERADO 4WD V8 FFV")).toEqual(["1500", "silverado"]);
    expect(catalogNameplateTokens("F350 SRW 4WD V8 TDSL")).toEqual(["f350"]);
  });
});

describe("catalogModelFitsListing", () => {
  /** [Facebook model field, title, Claude's unsure pick] — all real cars that were priced this way. */
  it.each([
    ["f-150", "2025 Ford F-150", "F-150 LIGHTNING AWD ELEC"],
    ["f-150", "2024 Ford F-150", "F-150 POLICE RESPONDER 4WD V6"],
    ["tundra", "2027 Toyota Tundra · 1794 Edition", "LAND CRUISER HYBRID"],
    ["express 2500 passenger", "2017 Chevrolet Express 2500 Passenger", "SS"],
    ["ram 1500 crew cab", "2018 Dodge Ram 1500 Crew Cab", "CHARGER 2WD V8"],
    ["transit", "2015 Ford Transit", "TRANSIT CONNECT"],
    ["wrangler", "2025 Jeep Wrangler", "WRANGLER 4XE"],
    ["encore", "2023 Buick Encore", "ENCORE GX FWD"],
    ["sierra 3500hd", "2026 GMC Sierra 3500HD SLT", "2500HD SIERRA 4WD V8 TDSL"],
    ["camaro 1ss", "2016 Chevrolet Camaro 1SS", "SS"],
  ])("%s: refuses a model the ad does not back up", (model, title, pick) => {
    expect(catalogModelFitsListing(pick, { title, model })).toBe(false);
  });

  it.each([
    ["f-150 lightning", "2023 Ford F-150 Lightning", "F-150 LIGHTNING AWD ELEC"],
    ["gti", "2025 Volkswagen GTI", "GOLF GTI"],
    ["miata", "2023 Mazda Miata", "MX-5 MIATA"],
    ["frontier", "2024 Nissan Frontier SV", "FRONTIER PICKUP 2WD V6"],
    ["1500 regular cab", "2026 Chevrolet 1500 Regular Cab", "1500 SILVERADO 2WD 4C"],
    ["suburban", "2019 Chevrolet Suburban Premier", "SUBURBAN 1500 2WD FFV"],
    ["f250sd", "2017 Ford F250SD", "F250 4WD V8 TDSL"],
    ["silverado", "2020 Chevrolet Silverado", "2500HD SILVERADO 4WD V8"],
  ])("%s: accepts a model the ad partly names", (model, title, pick) => {
    expect(catalogModelFitsListing(pick, { title, model })).toBe(true);
  });
});
