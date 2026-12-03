import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  diffNewRowIds,
  expireFreshRows,
  NEW_ROW_HIGHLIGHT_MS,
  useNewRowTracker,
} from "./new-row-tracker";

describe("diffNewRowIds", () => {
  it("flags nothing on the first load of a scope", () => {
    const { newIds, seen } = diffNewRowIds(null, ["a", "b"]);
    expect(newIds).toEqual([]);
    expect([...seen]).toEqual(["a", "b"]);
  });

  it("flags ids not seen before and remembers them", () => {
    const { newIds, seen } = diffNewRowIds(new Set(["a", "b"]), ["c", "a", "b"]);
    expect(newIds).toEqual(["c"]);
    expect(seen.has("c")).toBe(true);
  });

  it("does not re-flag a row that dropped off and came back", () => {
    const { seen } = diffNewRowIds(new Set(["a"]), ["b"]);
    expect(diffNewRowIds(seen, ["a", "b"]).newIds).toEqual([]);
  });
});

describe("expireFreshRows", () => {
  it("keeps recent rows and returns the same map when nothing expired", () => {
    const fresh = new Map([["a", 1_000]]);
    expect(expireFreshRows(fresh, 2_000)).toBe(fresh);
  });

  it("drops rows older than the highlight window", () => {
    const fresh = new Map([
      ["old", 0],
      ["new", NEW_ROW_HIGHLIGHT_MS],
    ]);
    const next = expireFreshRows(fresh, NEW_ROW_HIGHLIGHT_MS + 1);
    expect([...next.keys()]).toEqual(["new"]);
  });
});

describe("useNewRowTracker", () => {
  it("highlights rows that arrive by polling in the same scope", () => {
    const { result, rerender } = renderHook(
      ({ ids, scope, ready }) => useNewRowTracker(ids, scope, ready),
      { initialProps: { ids: ["a", "b"] as string[] | undefined, scope: "s1", ready: true } },
    );
    expect(result.current.freshCount).toBe(0);

    rerender({ ids: ["c", "a", "b"], scope: "s1", ready: true });
    expect(result.current.freshCount).toBe(1);
    expect(result.current.freshIds.has("c")).toBe(true);

    act(() => result.current.clearFresh());
    expect(result.current.freshCount).toBe(0);
  });

  it("starts over when the scope changes (tab, sort or page)", () => {
    const { result, rerender } = renderHook(
      ({ ids, scope, ready }) => useNewRowTracker(ids, scope, ready),
      { initialProps: { ids: ["a"] as string[] | undefined, scope: "s1", ready: true } },
    );
    rerender({ ids: ["x", "y"], scope: "s2", ready: true });
    expect(result.current.freshCount).toBe(0);
  });

  it("ignores placeholder rows from the previous scope", () => {
    const { result, rerender } = renderHook(
      ({ ids, scope, ready }) => useNewRowTracker(ids, scope, ready),
      { initialProps: { ids: ["a"] as string[] | undefined, scope: "s1", ready: true } },
    );
    rerender({ ids: ["a"], scope: "s2", ready: false });
    rerender({ ids: ["x", "y"], scope: "s2", ready: true });
    expect(result.current.freshCount).toBe(0);
  });
});
