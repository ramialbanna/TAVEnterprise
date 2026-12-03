"use client";

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Columns3, Info } from "lucide-react";

import type { OpportunitySort, OpportunityView } from "@/lib/app-api/client";
import type { OpportunityRow } from "@/lib/app-api/schemas";
import {
  formatOpportunityStatus,
  formatRegion,
  TOOLTIPS,
} from "@/lib/copy/opportunities-labels";
import { canShowClaimAction } from "@/lib/opportunities/claim-eligibility";
import { isSuppressedFromActiveQueue } from "@/lib/opportunities/dismiss-reasons";
import {
  DEFAULT_PAGE_SIZE,
  SORT_OPTIONS,
  TABLE_COLUMNS,
  type TableColumnId,
  type TableDensity,
  defaultColumnVisibility,
  readColumnVisibility,
  readTableDensity,
  writeColumnVisibility,
  writeTableDensity,
} from "@/lib/opportunities/table-preferences";
import { formatNumber, formatMoney, formatDateTime, formatRelativeTime, EMPTY_VALUE } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { emptyStateForView } from "@/lib/opportunities/empty-state-new";
import { LoadingState } from "@/components/data-state";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

import { OpportunitiesEmptyStateNew } from "./opportunities-empty-state-new";
import { OpportunityVehicleCellNew } from "./opportunity-vehicle-cell-new";
import { OpportunityRowActionsNew, SpreadSignalCell } from "./opportunity-row-actions-new";

/** Rows the TAV-owned Facebook scraper sent: a 4px indigo left edge. The row background stays as-is. */
const TAV_SCRAPER_EDGE_CLASS = "shadow-[inset_4px_0_0_var(--color-indigo-500)]";

/** Rows that arrived by polling since the buyer opened this view (see useNewRowTracker). */
const FRESH_ROW_CLASS = "bg-emerald-500/10 transition-colors duration-1000";

const ROW_PADDING: Record<TableDensity, string> = {
  comfortable: "px-3 py-2.5",
  compact: "px-3 py-1.5",
};

function HeaderWithTooltip({ label, tooltip }: { label: string; tooltip: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      {label}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className="inline-flex text-muted-foreground hover:text-foreground"
            aria-label={`About ${label}`}
            onClick={(event) => event.stopPropagation()}
          >
            <Info className="size-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-xs">
          {tooltip}
        </TooltipContent>
      </Tooltip>
    </span>
  );
}

function ServerPagination({
  offset,
  limit,
  total,
  onChange,
}: {
  offset: number;
  limit: number;
  total: number;
  onChange: (nextOffset: number, nextLimit: number) => void;
}) {
  const first = total === 0 ? 0 : offset + 1;
  const last = Math.min(total, offset + limit);
  const canPrev = offset > 0;
  const canNext = offset + limit < total;
  const needsPager = canPrev || canNext;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-1 py-1 text-xs text-muted-foreground">
      <span>
        {total === 0
          ? "No rows"
          : needsPager
            ? `Showing ${first}–${last} of ${total}`
            : `${total} ${total === 1 ? "lead" : "leads"}`}
      </span>
      {needsPager ? (
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onChange(Math.max(0, offset - limit), limit)}
            disabled={!canPrev}
            aria-label="Previous page"
          >
            <ChevronLeft />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onChange(offset + limit, limit)}
            disabled={!canNext}
            aria-label="Next page"
          >
            <ChevronRight />
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function OpportunitiesTableNew({
  rows,
  total,
  offset,
  limit = DEFAULT_PAGE_SIZE,
  sort,
  loading = false,
  selectedId,
  claimActor,
  claimPendingId,
  dismissPendingId,
  onOpenDetail,
  onPaginationChange,
  onSortChange,
  onClaim,
  onDismiss,
  queueView,
  freshIds,
  toolbarStart,
}: {
  rows: OpportunityRow[];
  total: number;
  offset: number;
  limit?: number;
  sort: OpportunitySort;
  loading?: boolean;
  selectedId?: string | null;
  claimActor: Parameters<typeof canShowClaimAction>[0];
  claimPendingId?: string | null;
  dismissPendingId?: string | null;
  onSelect?: (row: OpportunityRow) => void;
  onOpenDetail: (row: OpportunityRow) => void;
  onPaginationChange: (offset: number, limit: number) => void;
  onSortChange: (sort: OpportunitySort) => void;
  onClaim: (row: OpportunityRow) => void;
  onDismiss: (row: OpportunityRow) => void;
  queueView: OpportunityView;
  /** Ids to highlight as newly arrived. */
  freshIds?: ReadonlySet<string>;
  /** Left side of the toolbar (freshness label, new-rows pill). */
  toolbarStart?: React.ReactNode;
}) {
  const [columnVisibility, setColumnVisibility] = useState(() =>
    typeof window === "undefined" ? defaultColumnVisibility() : readColumnVisibility(),
  );
  const [density, setDensity] = useState<TableDensity>(() =>
    typeof window === "undefined" ? "compact" : readTableDensity(),
  );
  const [columnsOpen, setColumnsOpen] = useState(false);

  const visibleColumns = useMemo(
    () => TABLE_COLUMNS.filter((col) => columnVisibility[col.id]),
    [columnVisibility],
  );

  const cellPad = ROW_PADDING[density];

  function setColumnVisible(id: TableColumnId, visible: boolean) {
    const next = { ...columnVisibility, [id]: visible, vehicle: true, actions: true };
    writeColumnVisibility(next);
    setColumnVisibility(next);
  }

  function toggleDensity() {
    const next: TableDensity = density === "comfortable" ? "compact" : "comfortable";
    writeTableDensity(next);
    setDensity(next);
  }

  if (loading && rows.length === 0) {
    return <LoadingState variant="table" />;
  }

  if (!loading && total === 0) {
    return <OpportunitiesEmptyStateNew state={emptyStateForView(queueView)} />;
  }

  function renderCell(columnId: TableColumnId, row: OpportunityRow, detailHref?: string) {
    switch (columnId) {
      case "vehicle":
        return <OpportunityVehicleCellNew row={row} detailHref={detailHref} />;
      case "price":
        return formatMoney(row.price);
      case "mmrValue":
        return formatMoney(row.mmrValue);
      case "spread":
        return <SpreadSignalCell spread={row.spread} />;
      case "finalScore":
        return formatNumber(row.finalScore);
      case "postedAt": {
        const relative = formatRelativeTime(row.postedAt);
        if (!row.postedAt || relative === EMPTY_VALUE) return EMPTY_VALUE;
        return (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="cursor-default tabular-nums" title={formatDateTime(row.postedAt)}>
                {relative}
              </span>
            </TooltipTrigger>
            <TooltipContent side="top">{formatDateTime(row.postedAt)}</TooltipContent>
          </Tooltip>
        );
      }
      case "receivedAt":
        return formatDateTime(row.receivedAt);
      case "assignedCloserName":
        return row.assignedCloserName ?? "—";
      case "claimedBy":
        return row.claimedBy ?? "—";
      case "status":
        return formatOpportunityStatus(row.status);
      case "region":
        return formatRegion(row.region);
      case "lastSeenAt":
        return formatDateTime(row.lastSeenAt);
      case "actions":
        return (
          <OpportunityRowActionsNew
            row={row}
            canClaim={canShowClaimAction(claimActor, row)}
            canDismiss={
              !!claimActor &&
              (claimActor.role === "admin" || claimActor.role === "closer") &&
              !isSuppressedFromActiveQueue(row.status)
            }
            claimPending={claimPendingId === row.id}
            dismissPending={dismissPendingId === row.id}
            onClaim={onClaim}
            onDismiss={onDismiss}
          />
        );
      default:
        return "—";
    }
  }

  function headerLabel(columnId: TableColumnId): React.ReactNode {
    const col = TABLE_COLUMNS.find((c) => c.id === columnId);
    if (!col) return columnId;
    if (columnId === "mmrValue") {
      return <HeaderWithTooltip label={col.label} tooltip={TOOLTIPS.mmrValue} />;
    }
    if (columnId === "spread") {
      return <HeaderWithTooltip label={col.label} tooltip={TOOLTIPS.spread} />;
    }
    if (columnId === "finalScore") {
      return <HeaderWithTooltip label={col.label} tooltip={TOOLTIPS.finalScore} />;
    }
    if (columnId === "postedAt") {
      return <HeaderWithTooltip label={col.label} tooltip={TOOLTIPS.postedAt} />;
    }
    if (columnId === "receivedAt") {
      return <HeaderWithTooltip label={col.label} tooltip={TOOLTIPS.receivedAt} />;
    }
    return col.label;
  }

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-h-8">{toolbarStart}</div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              Sort by
              <select
                className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={sort}
                onChange={(event) => onSortChange(event.target.value as OpportunitySort)}
                aria-label="Sort opportunities"
              >
                {SORT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            <DropdownMenu open={columnsOpen} onOpenChange={setColumnsOpen}>
              <DropdownMenuTrigger asChild>
                <Button type="button" size="sm" variant="outline" aria-label="Choose columns">
                  <Columns3 className="size-4" />
                  Columns
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuLabel>Show columns</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {TABLE_COLUMNS.filter((col) => col.hideable).map((col) => (
                  <DropdownMenuCheckboxItem
                    key={col.id}
                    checked={columnVisibility[col.id]}
                    onCheckedChange={(checked) => setColumnVisible(col.id, checked === true)}
                  >
                    {col.label}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={toggleDensity}
              aria-pressed={density === "compact"}
            >
              {density === "comfortable" ? "Compact rows" : "Comfortable rows"}
            </Button>
          </div>
        </div>

        <div className="overflow-auto rounded-lg border border-border">
          <table className="w-full caption-bottom text-sm">
            <thead className="sticky top-0 z-10 bg-card">
              <tr className="border-b border-border">
                {visibleColumns.map((col) => (
                  <th
                    key={col.id}
                    scope="col"
                    className={cn("text-left align-middle font-medium text-muted-foreground", cellPad)}
                  >
                    {headerLabel(col.id)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const selected = selectedId === row.id;
                const fresh = freshIds?.has(row.id) === true;
                const detailHref = `/opportunities/${row.id}`;

                function openDetail(event?: {
                  metaKey?: boolean;
                  ctrlKey?: boolean;
                  button?: number;
                }) {
                  if (
                    event &&
                    (event.metaKey || event.ctrlKey || event.button === 1)
                  ) {
                    window.open(detailHref, "_blank", "noopener,noreferrer");
                    return;
                  }
                  onOpenDetail(row);
                }

                return (
                  <tr
                    key={row.id}
                    role="link"
                    tabIndex={0}
                    onClick={(event) => {
                      if (event.button !== 0) return;
                      openDetail(event);
                    }}
                    onAuxClick={(event) => {
                      if (event.button !== 1) return;
                      // Let listing / external links handle middle-click themselves.
                      const target = event.target as HTMLElement | null;
                      if (target?.closest('a[target="_blank"]')) return;
                      event.preventDefault();
                      openDetail({ button: 1 });
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        openDetail();
                      }
                    }}
                    data-selected={selected ? "true" : undefined}
                    data-tav-scraper={row.fromTavScraper ? "true" : undefined}
                    data-fresh={fresh ? "true" : undefined}
                    className={cn(
                      "cursor-pointer border-b border-border last:border-0 hover:bg-muted/40 focus:outline-none focus-visible:bg-muted/60",
                      fresh && FRESH_ROW_CLASS,
                      selected && "bg-muted/60",
                    )}
                  >
                    {visibleColumns.map((col, colIndex) => (
                      <td
                        key={col.id}
                        className={cn(
                          "align-middle",
                          cellPad,
                          row.fromTavScraper && colIndex === 0 && TAV_SCRAPER_EDGE_CLASS,
                        )}
                      >
                        {fresh && colIndex === 0 ? <span className="sr-only">New. </span> : null}
                        {renderCell(col.id, row, detailHref)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <ServerPagination offset={offset} limit={limit} total={total} onChange={onPaginationChange} />
      </div>
    </TooltipProvider>
  );
}
