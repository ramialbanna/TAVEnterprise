"use client";

import { startTransition, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, ArrowUp, Sparkles, type LucideIcon } from "lucide-react";
import { toast } from "sonner";

import {
  claimOpportunity,
  dismissOpportunity,
  getAppMe,
  getOpportunityCounts,
  listOpportunitiesPage,
  type OpportunitiesPageFilter,
  type OpportunitySort,
  type OpportunityView,
} from "@/lib/app-api/client";
import type { ApiResult } from "@/lib/app-api";
import { codeMessage } from "@/lib/app-api";
import type { OpportunityListPage } from "@/lib/app-api/schemas";
import { PAGE_COPY } from "@/lib/copy/opportunities-labels";
import type { DismissReasonCode } from "@/lib/opportunities/dismiss-reasons";
import {
  prefetchHomeCounts,
  queueListFilter,
  QUEUE_LIST_STALE_TIME_MS,
  viewerFetchOptions,
} from "@/lib/opportunities/queue-prefetch";
import {
  DEFAULT_QUEUE_VIEW,
  formatQueueSummaryLine,
} from "@/lib/opportunities/queue-views";
import { useNewRowTracker } from "@/lib/opportunities/new-row-tracker";
import {
  DEFAULT_PAGE_SIZE,
  DEFAULT_SORT,
  readSortPreference,
  writeSortPreference,
} from "@/lib/opportunities/table-preferences";
import { formatRelativeTime } from "@/lib/format";
import { OPPORTUNITIES_REFETCH_MS, opportunitiesRefetchInterval, queryKeys } from "@/lib/query";
import { cn } from "@/lib/utils";
import { ErrorState, UnavailableState } from "@/components/data-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

import { ClaimFeedbackInline } from "./claim-feedback-inline";
import { DismissOpportunityDialog } from "./dismiss-opportunity-dialog";
import { OpportunitiesMobileActionBar } from "./opportunities-mobile-action-bar";
import { OpportunitiesQueueTabs } from "./opportunities-queue-tabs";
import { OpportunitiesTableNew } from "./opportunities-table-new";
import { OpportunitiesTourNew } from "./opportunities-tour-new";
import { ManualSubmitDialog } from "./manual-submit-dialog";
import type { OpportunityRow } from "@/lib/app-api/schemas";

// Poll every 15s while visible and every 60s while the tab is hidden, so the
// queue is close to current when the buyer comes back. Returning to the tab is
// handled by the visibility effect below (refetch if older than one interval).
const LIST_POLL = {
  staleTime: QUEUE_LIST_STALE_TIME_MS,
  refetchInterval: opportunitiesRefetchInterval,
  refetchIntervalInBackground: true,
  refetchOnWindowFocus: false,
} as const;

const QUEUE_VIEWS = new Set<OpportunityView>([
  "needs_action",
  "mine",
  "worth_a_look",
  "scraper_review",
  "flagged_leads",
  "all",
]);

function parseViewParam(raw: string | null): OpportunityView {
  if (raw && QUEUE_VIEWS.has(raw as OpportunityView)) return raw as OpportunityView;
  return DEFAULT_QUEUE_VIEW;
}

function listPageFilter(
  view: OpportunityView,
  opts: { limit: number; offset: number; sort: OpportunitySort },
): OpportunitiesPageFilter {
  return queueListFilter(view, opts);
}

/**
 * Dashboard-style stat card (NEXT_STEPS #58) — big number + label + a small
 * attention indicator, instead of the two counts reading as plain inline
 * text. `srLabel` carries the full human sentence (e.g. "3 need you") for
 * assistive tech / tests; the visible number + label are split for the
 * "stat card" look.
 */
function QueueStatCard({
  value,
  label,
  srLabel,
  icon: Icon,
  activeClass,
}: {
  value: number;
  label: string;
  srLabel: string;
  icon: LucideIcon;
  activeClass: string;
}) {
  const active = value > 0;
  return (
    <div className="flex flex-1 items-center gap-3 rounded-lg border border-border bg-card px-4 py-3 shadow-sm">
      <span className="sr-only">{srLabel}</span>
      <div aria-hidden className="flex flex-1 flex-col">
        <span className="text-2xl font-semibold leading-none tabular-nums text-foreground">
          {value}
        </span>
        <span className="mt-1 text-xs text-muted-foreground">{label}</span>
      </div>
      <Icon
        aria-hidden
        className={cn("size-4 shrink-0", active ? activeClass : "text-muted-foreground/30")}
      />
    </div>
  );
}

/** "Updated 12s ago" / "Refreshing…" so buyers can see the queue is live. */
function QueueFreshness({ updatedAt, fetching }: { updatedAt: number; fetching: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, []);
  if (fetching) {
    return <span className="text-xs text-muted-foreground">Refreshing…</span>;
  }
  if (!updatedAt) return null;
  const seconds = Math.max(0, Math.round((Math.max(now, updatedAt) - updatedAt) / 1000));
  const label =
    seconds < 60 ? `${seconds}s ago` : formatRelativeTime(new Date(updatedAt).toISOString());
  return <span className="text-xs text-muted-foreground">Updated {label}</span>;
}

function QueueSummaryStats({ needsYou, newToday }: { needsYou: number; newToday: number }) {
  const summaryLine = formatQueueSummaryLine({ needsYou, newToday });
  const [needsPart, todayPart] = summaryLine.split(" · ", 2) as [string, string];
  return (
    <div className="flex flex-wrap gap-3 border-b border-border pb-3">
      <QueueStatCard
        value={needsYou}
        label="Need your attention"
        srLabel={needsPart}
        icon={AlertCircle}
        activeClass="text-status-review"
      />
      <QueueStatCard
        value={newToday}
        label="New today"
        srLabel={todayPart}
        icon={Sparkles}
        activeClass="text-status-healthy"
      />
    </div>
  );
}

export function OpportunitiesClientNew({
  initial,
  initialView = DEFAULT_QUEUE_VIEW,
}: {
  initial?: ApiResult<OpportunityListPage>;
  initialView?: OpportunityView;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<OpportunityRow | null>(null);
  const [offset, setOffset] = useState(0);
  const [limit, setLimit] = useState(DEFAULT_PAGE_SIZE);
  const [sort, setSort] = useState<OpportunitySort>(readSortPreference);
  const tableTopRef = useRef<HTMLDivElement>(null);
  const [claimFeedbackRow, setClaimFeedbackRow] = useState<OpportunityRow | null>(null);
  const [dismissTarget, setDismissTarget] = useState<OpportunityRow | null>(null);

  const viewParam = searchParams.get("view");
  const viewKey = viewParam ?? "";
  const urlView: OpportunityView =
    viewParam === null ? initialView : parseViewParam(viewParam);

  // Optimistic tab selection — highlight + fetch target immediately (#52).
  // URL catches up via startTransition(router.replace) without blocking paint.
  // `pendingViewKey` ignores stale in-flight URL updates when the user clicks
  // another tab before the first replace lands (avoids snap-back).
  const [view, setView] = useState(urlView);
  const [pendingViewKey, setPendingViewKey] = useState<string | null>(null);
  const [syncedViewKey, setSyncedViewKey] = useState(viewKey);

  if (syncedViewKey !== viewKey) {
    setSyncedViewKey(viewKey);
    if (pendingViewKey !== null) {
      if (pendingViewKey === viewKey) {
        setPendingViewKey(null);
      }
      // else: stale URL from an earlier click — keep optimistic `view`
    } else if (urlView !== view) {
      // Browser back/forward or external navigation
      setView(urlView);
      setOffset(0);
      setSelected(null);
    }
  }

  const listFilter = listPageFilter(view, { limit, offset, sort });

  const matchesInitialFetch =
    initial !== undefined &&
    view === initialView &&
    offset === 0 &&
    limit === DEFAULT_PAGE_SIZE &&
    sort === DEFAULT_SORT;

  const meQuery = useQuery({
    queryKey: queryKeys.appMe,
    queryFn: getAppMe,
  });

  const viewerOpts = viewerFetchOptions(meQuery.data);
  const viewerUserId = viewerOpts?.viewerUserId ?? null;

  const query = useQuery({
    queryKey: queryKeys.opportunitiesPage(listFilter, viewerUserId),
    queryFn: () => listOpportunitiesPage(listFilter, viewerOpts),
    initialData: matchesInitialFetch ? initial : undefined,
    // Wait for /me: the key includes the viewer id, so fetching before it lands
    // ran the (slow) queue request twice on every page load.
    enabled: view === "mine" ? meQuery.isSuccess : meQuery.isFetched,
    ...LIST_POLL,
    // Keep prior tab rows visible while the next view loads (#43) — avoids
    // unmounting the queue shell (which felt like a "dead" double-click, #52).
    // Do not reuse an error page or show another view's rows under Mine before /me.
    placeholderData: (previousData) => {
      if (view === "mine" && !viewerUserId) return undefined;
      return previousData?.ok === true ? previousData : undefined;
    },
  });

  const prefetchView = useCallback(
    (nextView: OpportunityView) => {
      if (nextView === view) return;
      if (nextView === "mine" && !meQuery.isSuccess) return;
      const filter = listPageFilter(nextView, {
        limit: DEFAULT_PAGE_SIZE,
        offset: 0,
        sort,
      });
      void queryClient.prefetchQuery({
        queryKey: queryKeys.opportunitiesPage(filter, viewerUserId),
        queryFn: () => listOpportunitiesPage(filter, viewerOpts),
        staleTime: QUEUE_LIST_STALE_TIME_MS,
      });
    },
    [meQuery.isSuccess, queryClient, sort, view, viewerOpts, viewerUserId],
  );

  const countsQuery = useQuery({
    queryKey: queryKeys.opportunityCounts,
    queryFn: getOpportunityCounts,
    ...LIST_POLL,
  });

  useEffect(() => {
    prefetchHomeCounts(queryClient, { me: meQuery.data });
  }, [meQuery.data, queryClient]);

  // Coming back to the tab: refresh right away if the queue is older than one poll.
  const { dataUpdatedAt, refetch: refetchList } = query;
  const { refetch: refetchCounts } = countsQuery;
  useEffect(() => {
    function onVisibilityChange() {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - dataUpdatedAt < OPPORTUNITIES_REFETCH_MS) return;
      void refetchList();
      void refetchCounts();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [dataUpdatedAt, refetchCounts, refetchList]);

  const claimMutation = useMutation({
    mutationFn: (row: OpportunityRow) => claimOpportunity(row.id),
    onSuccess: (result, row) => {
      if (result.ok) {
        toast.success(PAGE_COPY.claimAction);
        void queryClient.invalidateQueries({ queryKey: ["opportunities-page"] });
        void queryClient.invalidateQueries({ queryKey: queryKeys.opportunityCounts });
        void queryClient.invalidateQueries({ queryKey: queryKeys.opportunity(row.id) });
        setSelected(result.data);
        setClaimFeedbackRow(result.data);
        return;
      }
      toast.error(codeMessage(result.error));
    },
  });

  const dismissMutation = useMutation({
    mutationFn: (input: { row: OpportunityRow; reason: DismissReasonCode; notes?: string }) =>
      dismissOpportunity(input.row.id, { reason: input.reason, notes: input.notes }),
    onSuccess: (result, variables) => {
      if (result.ok) {
        toast.success("Flagged as bad lead");
        setDismissTarget(null);
        if (selected?.id === variables.row.id) setSelected(null);
        void queryClient.invalidateQueries({ queryKey: ["opportunities-page"] });
        void queryClient.invalidateQueries({ queryKey: queryKeys.opportunityCounts });
        void queryClient.invalidateQueries({ queryKey: queryKeys.opportunity(variables.row.id) });
        return;
      }
      if (!result.ok) toast.error(codeMessage(result.error));
    },
  });

  const result = query.data;
  const showingPlaceholder = query.isPlaceholderData === true;
  const rowIds = result?.ok === true ? result.data.items.map((row) => row.id) : undefined;
  const { freshIds, freshCount, clearFresh } = useNewRowTracker(
    rowIds,
    `${view}|${sort}|${offset}|${limit}|${viewerUserId ?? ""}`,
    !showingPlaceholder,
  );

  function showNewRows() {
    tableTopRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    clearFresh();
  }
  const claimActor = meQuery.data?.ok ? meQuery.data.data : null;

  const counts = countsQuery.data?.ok === true ? countsQuery.data.data : undefined;
  const tabCounts: Partial<Record<OpportunityView, number>> = {
    needs_action: counts?.needs_action,
    mine: counts?.mine,
    worth_a_look: counts?.worth_a_look,
    scraper_review: counts?.scraper_review,
    flagged_leads: counts?.flagged_leads,
  };

  const needsYou = tabCounts.needs_action ?? 0;
  const newToday = counts?.new_today ?? 0;

  function handleViewChange(nextView: OpportunityView) {
    if (nextView === view) return;
    setView(nextView);
    setOffset(0);
    setSelected(null);
    const params = new URLSearchParams(searchParams.toString());
    if (nextView === DEFAULT_QUEUE_VIEW) {
      params.delete("view");
    } else {
      params.set("view", nextView);
    }
    const qs = params.toString();
    setPendingViewKey(nextView === DEFAULT_QUEUE_VIEW ? "" : nextView);
    startTransition(() => {
      router.replace(qs ? `/opportunities?${qs}` : "/opportunities", { scroll: false });
    });
  }

  function handlePaginationChange(nextOffset: number, nextLimit: number) {
    setOffset(nextOffset);
    setLimit(nextLimit);
  }

  function handleSortChange(nextSort: OpportunitySort) {
    writeSortPreference(nextSort);
    setSort(nextSort);
    setOffset(0);
  }

  // First paint only — never tear down tabs mid-switch (#52).
  if (result === undefined) {
    return (
      <div className="space-y-4">
        <OpportunitiesTourNew />
        <Card>
          <CardHeader className="space-y-3 pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              {PAGE_COPY.queueSummaryTitle}
            </CardTitle>
            <QueueSummaryStats needsYou={needsYou} newToday={newToday} />
            <OpportunitiesQueueTabs
              view={view}
              counts={tabCounts}
              onViewChange={handleViewChange}
              onPrefetchView={prefetchView}
            />
          </CardHeader>
          <CardContent>
            <p className="sr-only">Loading opportunities…</p>
            <div className="space-y-2" aria-hidden>
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-3/4" />
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!result.ok) {
    return (
      <Card>
        <CardContent className="pt-6">
          {result.kind === "unavailable" ? (
            <UnavailableState code={result.error} title="Opportunities unavailable" />
          ) : (
            <ErrorState error={result} onRetry={() => void query.refetch()} />
          )}
        </CardContent>
      </Card>
    );
  }

  const { items: rows, total } = result.data;

  return (
    <div className={cn("space-y-4", selected && "pb-28 md:pb-0")}>
      <OpportunitiesTourNew />

      {claimFeedbackRow ? (
        <ClaimFeedbackInline row={claimFeedbackRow} onDismiss={() => setClaimFeedbackRow(null)} />
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <ManualSubmitDialog />
      </div>

      <Card ref={tableTopRef} className="scroll-mt-4">
        <CardHeader className="space-y-3 pb-2">
          <CardTitle className="text-sm font-medium text-muted-foreground">
            {PAGE_COPY.queueSummaryTitle}
          </CardTitle>
          <QueueSummaryStats needsYou={needsYou} newToday={newToday} />
          <OpportunitiesQueueTabs
            view={view}
            counts={tabCounts}
            loading={query.isFetching && showingPlaceholder}
            onViewChange={handleViewChange}
            onPrefetchView={prefetchView}
          />
        </CardHeader>
        <CardContent
          className={cn(
            showingPlaceholder && query.isFetching && "opacity-70 transition-opacity",
          )}
        >
          <OpportunitiesTableNew
            rows={rows}
            total={total}
            offset={offset}
            limit={limit}
            sort={sort}
            loading={query.isLoading && !showingPlaceholder}
            freshIds={freshIds}
            toolbarStart={
              <div className="flex items-center gap-3">
                <QueueFreshness updatedAt={query.dataUpdatedAt} fetching={query.isFetching} />
                {freshCount > 0 ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={showNewRows}
                    className="h-7 border-emerald-500/50 bg-emerald-500/10 text-xs text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                  >
                    <ArrowUp className="size-3.5" />
                    {freshCount} new {freshCount === 1 ? "lead" : "leads"}
                  </Button>
                ) : null}
              </div>
            }
            selectedId={selected?.id ?? null}
            claimActor={claimActor}
            claimPendingId={claimMutation.isPending ? (claimMutation.variables?.id ?? null) : null}
            dismissPendingId={
              dismissMutation.isPending ? (dismissMutation.variables?.row.id ?? null) : null
            }
            onOpenDetail={(row) => router.push(`/opportunities/${row.id}`)}
            onPaginationChange={handlePaginationChange}
            onSortChange={handleSortChange}
            onClaim={(row) => claimMutation.mutate(row)}
            onDismiss={(row) => setDismissTarget(row)}
            queueView={view}
          />
        </CardContent>
      </Card>

      <DismissOpportunityDialog
        open={dismissTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDismissTarget(null);
        }}
        vehicleLabel={
          dismissTarget
            ? [dismissTarget.year, dismissTarget.make, dismissTarget.model]
                .filter(Boolean)
                .join(" ") || dismissTarget.title
            : null
        }
        pending={dismissMutation.isPending}
        onSubmit={({ reason, notes }) => {
          if (!dismissTarget) return;
          dismissMutation.mutate({ row: dismissTarget, reason, notes });
        }}
      />

      {selected ? (
        <OpportunitiesMobileActionBar
          row={selected}
          claimActor={claimActor}
          claimPending={claimMutation.isPending}
          onClaim={() => claimMutation.mutate(selected)}
          onOpenDetail={() => router.push(`/opportunities/${selected.id}`)}
        />
      ) : null}
    </div>
  );
}
