import type { OpportunitySort } from "@/lib/app-api/client";

export type TableColumnId =
  | "vehicle"
  | "price"
  | "mmrValue"
  | "spread"
  | "finalScore"
  | "postedAt"
  | "receivedAt"
  | "assignedCloserName"
  | "claimedBy"
  | "status"
  | "region"
  | "lastSeenAt"
  | "actions";

export type TableDensity = "comfortable" | "compact";

/**
 * Rows per queue page. 500 rendered ~19k DOM nodes and a ~700 KB response per
 * 15s poll, which made the page sluggish; 100 keeps a full day's newest leads on
 * page one and uses the pager for the rest.
 */
export const DEFAULT_PAGE_SIZE = 100;

/** Newest listings first: what buyers scan for. */
export const DEFAULT_SORT: OpportunitySort = "posted_desc";

export const SORT_OPTIONS: readonly { value: OpportunitySort; label: string }[] = [
  { value: "posted_desc", label: "Listed (newest first)" },
  { value: "received_desc", label: "Received (newest first)" },
  { value: "spread_desc", label: "Room to make (best first)" },
  { value: "score_desc", label: "Deal score (highest first)" },
  { value: "last_seen_desc", label: "Last seen (newest first)" },
];

export const TABLE_COLUMNS: readonly {
  id: TableColumnId;
  label: string;
  defaultVisible: boolean;
  hideable: boolean;
}[] = [
  { id: "vehicle", label: "Vehicle", defaultVisible: true, hideable: false },
  { id: "price", label: "Asking price", defaultVisible: true, hideable: true },
  { id: "mmrValue", label: "MMR Value", defaultVisible: true, hideable: true },
  { id: "spread", label: "Room to make", defaultVisible: true, hideable: true },
  { id: "finalScore", label: "Deal score", defaultVisible: true, hideable: true },
  { id: "postedAt", label: "Listed", defaultVisible: true, hideable: true },
  { id: "receivedAt", label: "Received", defaultVisible: true, hideable: true },
  { id: "assignedCloserName", label: "Assignee", defaultVisible: true, hideable: true },
  { id: "claimedBy", label: "Working by", defaultVisible: true, hideable: true },
  { id: "status", label: "Status", defaultVisible: true, hideable: true },
  { id: "region", label: "Region", defaultVisible: false, hideable: true },
  { id: "lastSeenAt", label: "Last seen", defaultVisible: false, hideable: true },
  { id: "actions", label: "Actions", defaultVisible: true, hideable: false },
];

const COLUMN_STORAGE_KEY = "tav.opportunities.new.columns";
const DENSITY_STORAGE_KEY = "tav.opportunities.new.density";
const SORT_STORAGE_KEY = "tav.opportunities.new.sort";

function isOpportunitySort(value: unknown): value is OpportunitySort {
  return SORT_OPTIONS.some((option) => option.value === value);
}

/** The buyer's last sort choice, or {@link DEFAULT_SORT}. Safe on the server. */
export function readSortPreference(): OpportunitySort {
  if (typeof window === "undefined") return DEFAULT_SORT;
  try {
    const stored = window.localStorage.getItem(SORT_STORAGE_KEY);
    return isOpportunitySort(stored) ? stored : DEFAULT_SORT;
  } catch {
    return DEFAULT_SORT;
  }
}

export function writeSortPreference(sort: OpportunitySort): void {
  try {
    window.localStorage.setItem(SORT_STORAGE_KEY, sort);
  } catch {
    // Storage full or blocked: the choice still applies for this visit.
  }
}

export function defaultColumnVisibility(): Record<TableColumnId, boolean> {
  return Object.fromEntries(TABLE_COLUMNS.map((col) => [col.id, col.defaultVisible])) as Record<
    TableColumnId,
    boolean
  >;
}

export function readColumnVisibility(): Record<TableColumnId, boolean> {
  if (typeof window === "undefined") return defaultColumnVisibility();
  try {
    const raw = window.localStorage.getItem(COLUMN_STORAGE_KEY);
    if (!raw) return defaultColumnVisibility();
    const parsed = JSON.parse(raw) as Partial<Record<TableColumnId, boolean>>;
    const defaults = defaultColumnVisibility();
    for (const col of TABLE_COLUMNS) {
      if (typeof parsed[col.id] === "boolean") {
        defaults[col.id] = parsed[col.id]!;
      }
    }
    defaults.vehicle = true;
    defaults.actions = true;
    return defaults;
  } catch {
    return defaultColumnVisibility();
  }
}

export function writeColumnVisibility(visibility: Record<TableColumnId, boolean>): void {
  window.localStorage.setItem(COLUMN_STORAGE_KEY, JSON.stringify(visibility));
}

export function readTableDensity(): TableDensity {
  if (typeof window === "undefined") return "compact";
  const stored = window.localStorage.getItem(DENSITY_STORAGE_KEY);
  return stored === "comfortable" ? "comfortable" : "compact";
}

export function writeTableDensity(density: TableDensity): void {
  window.localStorage.setItem(DENSITY_STORAGE_KEY, density);
}
