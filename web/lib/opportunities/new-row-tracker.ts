"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** How long a row that arrived by polling stays highlighted. */
export const NEW_ROW_HIGHLIGHT_MS = 5 * 60_000;

/**
 * Pure step of the tracker: given the ids already seen in this scope and the
 * ids of a fresh fetch, return the ids that are new plus the updated seen set.
 * A null `seen` means first load of the scope: nothing counts as new.
 */
export function diffNewRowIds(
  seen: ReadonlySet<string> | null,
  ids: readonly string[],
): { newIds: string[]; seen: Set<string> } {
  if (seen === null) return { newIds: [], seen: new Set(ids) };
  const next = new Set(seen);
  const newIds: string[] = [];
  for (const id of ids) {
    if (!next.has(id)) {
      newIds.push(id);
      next.add(id);
    }
  }
  return { newIds, seen: next };
}

/** Drop highlights older than {@link NEW_ROW_HIGHLIGHT_MS}. Returns the same map when nothing expired. */
export function expireFreshRows(
  fresh: ReadonlyMap<string, number>,
  now: number,
): ReadonlyMap<string, number> {
  let changed = false;
  const next = new Map<string, number>();
  for (const [id, arrivedAt] of fresh) {
    if (now - arrivedAt < NEW_ROW_HIGHLIGHT_MS) next.set(id, arrivedAt);
    else changed = true;
  }
  return changed ? next : fresh;
}

/**
 * Tracks queue rows that arrived through background polling after the buyer
 * opened the current view, so they can be highlighted and counted.
 *
 * `scopeKey` identifies what the table is showing (view, sort, page, viewer).
 * Changing it starts over, so switching tabs or pages never flags rows as new.
 * `ready` must be false while the table shows placeholder rows from another scope.
 */
export function useNewRowTracker(
  ids: readonly string[] | undefined,
  scopeKey: string,
  ready: boolean,
): {
  freshIds: ReadonlySet<string>;
  freshCount: number;
  clearFresh: () => void;
} {
  const seenRef = useRef<{ scopeKey: string; seen: Set<string> } | null>(null);
  const [fresh, setFresh] = useState<ReadonlyMap<string, number>>(() => new Map());

  const idsKey = ids ? ids.join(",") : "";

  useEffect(() => {
    if (!ready || ids === undefined) return;
    const prior = seenRef.current?.scopeKey === scopeKey ? seenRef.current.seen : null;
    if (prior === null) setFresh(new Map());
    const { newIds, seen } = diffNewRowIds(prior, ids);
    seenRef.current = { scopeKey, seen };
    if (newIds.length > 0) {
      const arrivedAt = Date.now();
      setFresh((current) => {
        const next = new Map(current);
        for (const id of newIds) next.set(id, arrivedAt);
        return next;
      });
    }
    // `idsKey` stands in for `ids` so a refetch with identical rows is a no-op.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey, scopeKey, ready]);

  useEffect(() => {
    if (fresh.size === 0) return;
    const timer = window.setInterval(() => {
      setFresh((current) => expireFreshRows(current, Date.now()));
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [fresh.size]);

  const clearFresh = useCallback(() => setFresh(new Map()), []);

  const visible = new Set<string>();
  if (ids) {
    for (const id of ids) if (fresh.has(id)) visible.add(id);
  }

  return { freshIds: visible, freshCount: visible.size, clearFresh };
}
