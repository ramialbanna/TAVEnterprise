import { describe, expect, it, beforeEach } from "vitest";

import {
  DEFAULT_PAGE_SIZE,
  DEFAULT_SORT,
  defaultColumnVisibility,
  readColumnVisibility,
  readSortPreference,
  writeColumnVisibility,
  writeSortPreference,
} from "./table-preferences";

beforeEach(() => {
  window.localStorage.clear();
});

describe("table-preferences", () => {
  it("pages the queue 100 rows at a time", () => {
    expect(DEFAULT_PAGE_SIZE).toBe(100);
  });

  it("sorts by listed time (newest first) by default", () => {
    expect(DEFAULT_SORT).toBe("posted_desc");
    expect(readSortPreference()).toBe("posted_desc");
  });

  it("remembers the sort choice", () => {
    writeSortPreference("spread_desc");
    expect(readSortPreference()).toBe("spread_desc");
  });

  it("ignores an unknown stored sort", () => {
    window.localStorage.setItem("tav.opportunities.new.sort", "bogus");
    expect(readSortPreference()).toBe(DEFAULT_SORT);
  });

  it("defaults hide region and last seen", () => {
    const visibility = defaultColumnVisibility();
    expect(visibility.region).toBe(false);
    expect(visibility.lastSeenAt).toBe(false);
    expect(visibility.vehicle).toBe(true);
  });

  it("persists column visibility", () => {
    const visibility = defaultColumnVisibility();
    visibility.region = true;
    writeColumnVisibility(visibility);
    expect(readColumnVisibility().region).toBe(true);
  });

  it("keeps vehicle and actions visible when loading stored prefs", () => {
    window.localStorage.setItem(
      "tav.opportunities.new.columns",
      JSON.stringify({ vehicle: false, actions: false, region: true }),
    );
    const visibility = readColumnVisibility();
    expect(visibility.vehicle).toBe(true);
    expect(visibility.actions).toBe(true);
    expect(visibility.region).toBe(true);
  });
});
