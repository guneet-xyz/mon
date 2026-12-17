"use client"

import {
  CheckCircle2,
  CircleHelp,
  CircleX,
  Search,
  TriangleAlert,
  X,
} from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useMemo, useState } from "react"

import type { MonitorTile } from "@mon/config/schema"

import { ConfigErrorBanner } from "@/app/_components/config-error-banner"
import { DetailsNavbar } from "@/app/_components/details-navbar"
import { Button } from "@/components/ui/button"
import {
  buildDetailsRows,
  filterDetailsRows,
  MONITOR_TYPE_LABELS,
  type DetailsFilterState,
  type DetailsMonitorRow,
  type InlineMetric,
  type StatusFilter,
} from "@/lib/client/details-overview"
import {
  BoardSnapshotProvider,
  useCurrentBoardSnapshot,
} from "@/lib/client/hooks/board-snapshot"
import { monitorDetailHref } from "@/lib/client/monitor-link"
import type { BoardSnapshot } from "@/lib/server/monitors/snapshot"
import type { Tone } from "@/lib/tile-state"
import { cn } from "@/lib/utils"

const STATUS_BADGE: Record<
  Tone,
  { label: string; icon: typeof CheckCircle2; className: string }
> = {
  down: {
    label: "Down",
    icon: CircleX,
    className:
      "border-rose-600/35 bg-rose-500/15 text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300",
  },
  warning: {
    label: "Warning",
    icon: TriangleAlert,
    className:
      "border-amber-600/35 bg-amber-500/15 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300",
  },
  unknown: {
    label: "No data",
    icon: CircleHelp,
    className:
      "border-stone-500/35 bg-stone-500/10 text-stone-700 dark:border-stone-500/40 dark:bg-stone-500/15 dark:text-stone-300",
  },
  ok: {
    label: "Up",
    icon: CheckCircle2,
    className:
      "border-emerald-600/25 bg-emerald-500/10 text-emerald-800 dark:border-emerald-500/35 dark:bg-emerald-500/15 dark:text-emerald-300",
  },
}

const ROW_ACCENT: Record<Tone, string> = {
  down: "border-l-rose-600 bg-rose-500/[0.04] dark:border-l-rose-500 dark:bg-rose-500/[0.07]",
  warning:
    "border-l-amber-500 bg-amber-500/[0.04] dark:border-l-amber-500 dark:bg-amber-500/[0.06]",
  unknown:
    "border-l-stone-400 bg-stone-500/[0.03] dark:border-l-stone-500 dark:bg-stone-500/[0.05]",
  ok: "border-l-transparent",
}

const PROBLEM_TEXT: Record<Exclude<Tone, "ok">, string> = {
  down: "text-rose-800 dark:text-rose-300",
  warning: "text-amber-900 dark:text-amber-300",
  unknown: "text-stone-700 dark:text-stone-300",
}

const STATUS_PILLS: Array<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "problems", label: "Problems" },
  { value: "down", label: "Down" },
  { value: "warning", label: "Warning" },
  { value: "ok", label: "OK" },
]

const DEFAULT_FILTERS: DetailsFilterState = {
  search: "",
  status: "all",
  type: "all",
  group: "all",
}

function StatusBadge({ tone }: { tone: Tone }) {
  const { label, icon: Icon, className } = STATUS_BADGE[tone]
  return (
    <span
      data-tone={tone}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        className,
      )}
    >
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span>{label}</span>
    </span>
  )
}

function MetricsList({
  metrics,
  stale,
}: {
  metrics: InlineMetric[]
  stale: boolean
}) {
  if (metrics.length === 0) {
    return <span className="text-xs text-muted-foreground">—</span>
  }
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums",
        stale && "opacity-75",
      )}
    >
      {metrics.map((metric, index) => (
        <span
          key={`${metric.label ?? "v"}-${index}`}
          className="inline-flex items-baseline gap-1 whitespace-nowrap"
        >
          {metric.label ? (
            <span className="text-muted-foreground">{metric.label}</span>
          ) : null}
          <span
            className={cn(
              "font-medium",
              metric.emphasis === "down"
                ? "text-rose-800 dark:text-rose-300"
                : metric.emphasis === "warning"
                  ? "text-amber-900 dark:text-amber-300"
                  : "text-foreground",
            )}
          >
            {metric.value}
          </span>
        </span>
      ))}
    </div>
  )
}

function ProblemLine({ row }: { row: DetailsMonitorRow }) {
  if (!row.problem || row.tone === "ok") return null
  const Icon = STATUS_BADGE[row.tone].icon
  return (
    <p
      className={cn(
        "mt-1 flex items-start gap-1.5 text-xs font-medium",
        PROBLEM_TEXT[row.tone],
      )}
    >
      <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span>{row.problem}</span>
    </p>
  )
}

function DetailsOverviewContent({ configPath }: { configPath: string }) {
  const router = useRouter()
  const { snapshot, generatedAt } = useCurrentBoardSnapshot()
  const [filters, setFilters] = useState<DetailsFilterState>(DEFAULT_FILTERS)

  const { rows, counts, groupOptions, availableTypes } = useMemo(
    () => buildDetailsRows(snapshot, generatedAt),
    [snapshot, generatedAt],
  )

  // Reset type/group filter cleanly if a config reload removes that option.
  const effectiveFilters = useMemo<DetailsFilterState>(
    () => ({
      ...filters,
      type:
        filters.type !== "all" && !availableTypes.includes(filters.type)
          ? "all"
          : filters.type,
      group:
        filters.group !== "all" &&
        !groupOptions.some((g) => g.key === filters.group)
          ? "all"
          : filters.group,
    }),
    [filters, availableTypes, groupOptions],
  )

  const filteredRows = useMemo(
    () => filterDetailsRows(rows, effectiveFilters),
    [rows, effectiveFilters],
  )

  const hasActiveFilters =
    effectiveFilters.search.trim().length > 0 ||
    effectiveFilters.status !== "all" ||
    effectiveFilters.type !== "all" ||
    effectiveFilters.group !== "all"

  const clearFilters = () => setFilters(DEFAULT_FILTERS)

  const selectKpi = (status: StatusFilter) => {
    setFilters((prev) => ({
      ...prev,
      status: prev.status === status && status !== "all" ? "all" : status,
    }))
  }

  const kpis: Array<{
    status: StatusFilter
    label: string
    count: number
    toneClass: string
    activeClass: string
    icon: typeof CheckCircle2 | null
  }> = [
    {
      status: "all",
      label: "All monitors",
      count: counts.total,
      toneClass: "border-border bg-card text-foreground hover:bg-muted/50",
      activeClass: "border-foreground/40 ring-2 ring-ring/40",
      icon: null,
    },
    {
      status: "down",
      label: "Down",
      count: counts.down,
      toneClass:
        counts.down > 0
          ? "border-rose-600/35 bg-rose-500/10 text-rose-900 hover:bg-rose-500/15 dark:border-rose-500/35 dark:text-rose-200"
          : "border-border bg-card text-muted-foreground hover:bg-muted/50",
      activeClass: "border-rose-600 ring-2 ring-rose-500/35",
      icon: CircleX,
    },
    {
      status: "warning",
      label: "Warning",
      count: counts.warning,
      toneClass:
        counts.warning > 0
          ? "border-amber-600/35 bg-amber-500/10 text-amber-950 hover:bg-amber-500/15 dark:border-amber-500/35 dark:text-amber-200"
          : "border-border bg-card text-muted-foreground hover:bg-muted/50",
      activeClass: "border-amber-600 ring-2 ring-amber-500/35",
      icon: TriangleAlert,
    },
    {
      status: "unknown",
      label: "Unknown",
      count: counts.unknown,
      toneClass:
        counts.unknown > 0
          ? "border-stone-500/35 bg-stone-500/10 text-stone-800 hover:bg-stone-500/15 dark:border-stone-500/35 dark:text-stone-200"
          : "border-border bg-card text-muted-foreground hover:bg-muted/50",
      activeClass: "border-stone-500 ring-2 ring-stone-500/35",
      icon: CircleHelp,
    },
    {
      status: "ok",
      label: "Up",
      count: counts.ok,
      toneClass:
        counts.ok > 0
          ? "border-emerald-600/30 bg-emerald-500/10 text-emerald-900 hover:bg-emerald-500/15 dark:border-emerald-500/30 dark:text-emerald-200"
          : "border-border bg-card text-muted-foreground hover:bg-muted/50",
      activeClass: "border-emerald-600 ring-2 ring-emerald-500/35",
      icon: CheckCircle2,
    },
  ]

  return (
    <div className="min-h-screen bg-background text-foreground">
      <DetailsNavbar />

      <main className="mx-auto w-full max-w-7xl space-y-4 px-3 py-4 sm:px-6 sm:py-5">
        {counts.total === 0 ? (
          <section
            data-testid="empty-details"
            className="rounded-xl border border-border bg-card p-6 text-center"
          >
            <h1 className="font-display text-lg font-semibold">
              No monitors on this board yet
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Add monitor tiles to{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                {configPath}
              </code>{" "}
              and refresh to see live fleet telemetry here.
            </p>
          </section>
        ) : (
          <>
            {/* Fleet KPI summary strip */}
            <section aria-label="Fleet summary" data-testid="fleet-kpi-bar">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {kpis.map((kpi) => {
                  const active = effectiveFilters.status === kpi.status
                  const Icon = kpi.icon
                  return (
                    <button
                      key={kpi.status}
                      type="button"
                      aria-pressed={active}
                      data-testid={`kpi-${kpi.status}`}
                      onClick={() => selectKpi(kpi.status)}
                      className={cn(
                        "flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        kpi.status === "all" && "col-span-2 sm:col-span-1",
                        kpi.toneClass,
                        active && kpi.activeClass,
                      )}
                    >
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                        {Icon ? (
                          <Icon aria-hidden className="size-3.5 shrink-0" />
                        ) : null}
                        <span>{kpi.label}</span>
                      </span>
                      <span className="font-display text-lg leading-none font-semibold tabular-nums">
                        {kpi.count}
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>

            {/* Search & Filter toolbar */}
            <section
              aria-label="Filter monitors"
              className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-3"
            >
              <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
                <div className="relative flex-1">
                  <Search
                    aria-hidden
                    className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <input
                    type="search"
                    value={effectiveFilters.search}
                    onChange={(event) =>
                      setFilters((prev) => ({
                        ...prev,
                        search: event.target.value,
                      }))
                    }
                    placeholder="Search monitors, targets, groups..."
                    aria-label="Search monitors"
                    data-testid="details-search"
                    className="h-9 w-full rounded-md border border-input bg-background pr-8 pl-8 text-sm text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                  />
                  {effectiveFilters.search ? (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={() =>
                        setFilters((prev) => ({ ...prev, search: "" }))
                      }
                      className="absolute top-1/2 right-2 inline-flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-muted-foreground hover:text-foreground"
                    >
                      <X aria-hidden className="size-3.5" />
                    </button>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div
                    role="group"
                    aria-label="Filter by status"
                    className="inline-flex flex-wrap items-center gap-1 rounded-md border border-input bg-muted/40 p-0.5"
                  >
                    {STATUS_PILLS.map((pill) => {
                      const active = effectiveFilters.status === pill.value
                      return (
                        <button
                          key={pill.value}
                          type="button"
                          aria-pressed={active}
                          data-testid={`status-filter-${pill.value}`}
                          onClick={() =>
                            setFilters((prev) => ({
                              ...prev,
                              status: pill.value,
                            }))
                          }
                          className={cn(
                            "h-7 cursor-pointer rounded px-2.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            active
                              ? "bg-background text-foreground shadow-xs"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {pill.label}
                          {pill.value === "problems" && counts.problems > 0
                            ? ` (${counts.problems})`
                            : ""}
                        </button>
                      )
                    })}
                  </div>

                  {availableTypes.length > 1 ? (
                    <select
                      aria-label="Filter by type"
                      data-testid="details-type-filter"
                      value={effectiveFilters.type}
                      onChange={(event) =>
                        setFilters((prev) => ({
                          ...prev,
                          type: event.target.value as
                            MonitorTile["type"] | "all",
                        }))
                      }
                      className="h-9 cursor-pointer rounded-md border border-input bg-background py-0 pr-7 pl-2.5 text-xs font-medium text-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                    >
                      <option value="all">All types</option>
                      {availableTypes.map((type) => (
                        <option key={type} value={type}>
                          {MONITOR_TYPE_LABELS[type]}
                        </option>
                      ))}
                    </select>
                  ) : null}

                  {groupOptions.length > 0 ? (
                    <select
                      aria-label="Filter by group"
                      data-testid="details-group-filter"
                      value={effectiveFilters.group}
                      onChange={(event) =>
                        setFilters((prev) => ({
                          ...prev,
                          group: event.target.value,
                        }))
                      }
                      className="h-9 max-w-[14rem] cursor-pointer rounded-md border border-input bg-background py-0 pr-7 pl-2.5 text-xs font-medium text-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                    >
                      <option value="all">All groups</option>
                      {groupOptions.map((group) => (
                        <option key={group.key} value={group.key}>
                          {group.path} ({group.count})
                        </option>
                      ))}
                    </select>
                  ) : null}
                </div>
              </div>

              {hasActiveFilters ? (
                <div className="flex items-center justify-between border-t border-border/60 pt-2 text-xs text-muted-foreground">
                  <span data-testid="details-result-count">
                    Showing {filteredRows.length} of {counts.total} monitors
                  </span>
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="cursor-pointer font-medium text-foreground underline-offset-4 hover:underline"
                  >
                    Clear filters
                  </button>
                </div>
              ) : null}
            </section>

            {/* Monitor rows or empty-filter message */}
            {filteredRows.length === 0 ? (
              <section
                data-testid="details-empty-filter"
                className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-card px-4 py-10 text-center"
              >
                <p className="text-sm font-medium text-foreground">
                  No monitors match the current filters.
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  data-testid="clear-filters"
                  onClick={clearFilters}
                >
                  Clear filters
                </Button>
              </section>
            ) : (
              <>
                {/* Desktop dense monitor table */}
                <div className="hidden overflow-hidden rounded-xl border border-border bg-card md:block">
                  <table
                    data-testid="details-table"
                    className="w-full border-collapse text-left"
                  >
                    <thead>
                      <tr className="border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground">
                        <th scope="col" className="w-28 px-3 py-2.5">
                          Status
                        </th>
                        <th scope="col" className="px-3 py-2.5">
                          Monitor
                        </th>
                        <th scope="col" className="px-3 py-2.5">
                          Telemetry
                        </th>
                        <th scope="col" className="w-28 px-3 py-2.5 text-right">
                          Checked
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {filteredRows.map((row) => {
                        const href = monitorDetailHref(row.type, row.key)
                        return (
                          <tr
                            key={row.id}
                            data-testid="details-row"
                            data-monitor-id={row.id}
                            data-tone={row.tone}
                            onClick={(event) => {
                              if (
                                event.metaKey ||
                                event.ctrlKey ||
                                event.shiftKey ||
                                event.altKey ||
                                event.button !== 0
                              ) {
                                return
                              }
                              const target = event.target as HTMLElement | null
                              if (target?.closest("a, button")) return
                              router.push(href)
                            }}
                            className={cn(
                              "cursor-pointer border-l-[3px] transition-colors hover:bg-muted/50",
                              ROW_ACCENT[row.tone],
                            )}
                          >
                            <td className="px-3 py-2.5 align-top">
                              <StatusBadge tone={row.tone} />
                            </td>

                            <td className="max-w-md px-3 py-2.5 align-top">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Link
                                  href={href}
                                  className="rounded text-left text-sm font-semibold text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                  {row.name}
                                </Link>
                                <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                                  {MONITOR_TYPE_LABELS[row.type]}
                                </span>
                                {row.groups.map((group) => (
                                  <span
                                    key={group.path}
                                    className="rounded border border-border/80 bg-background px-1.5 py-0.5 text-[11px] text-muted-foreground"
                                  >
                                    {group.path}
                                  </span>
                                ))}
                              </div>
                              {row.target ? (
                                <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                                  {row.target}
                                </p>
                              ) : null}
                              <ProblemLine row={row} />
                            </td>

                            <td className="px-3 py-2.5 align-top">
                              <MetricsList
                                metrics={row.metrics}
                                stale={row.stale}
                              />
                            </td>

                            <td className="px-3 py-2.5 text-right align-top">
                              <div className="inline-flex flex-col items-end gap-0.5">
                                <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                                  {row.checkedAge}
                                </span>
                                {row.stale ? (
                                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 dark:text-amber-300">
                                    Stale
                                  </span>
                                ) : null}
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Phone dense monitor list */}
                <div
                  data-testid="details-mobile-list"
                  className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card md:hidden"
                >
                  {filteredRows.map((row) => (
                    <Link
                      key={row.id}
                      href={monitorDetailHref(row.type, row.key)}
                      data-testid="details-mobile-row"
                      data-monitor-id={row.id}
                      data-tone={row.tone}
                      className={cn(
                        "block w-full border-l-[3px] px-3 py-3 text-left transition-colors outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                        ROW_ACCENT[row.tone],
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <StatusBadge tone={row.tone} />
                          <span className="truncate text-sm font-semibold text-foreground">
                            {row.name}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {row.stale ? (
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 dark:text-amber-300">
                              Stale
                            </span>
                          ) : null}
                          <span className="text-xs text-muted-foreground tabular-nums">
                            {row.checkedAge}
                          </span>
                        </div>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                          {MONITOR_TYPE_LABELS[row.type]}
                        </span>
                        {row.groups.map((group) => (
                          <span
                            key={group.path}
                            className="rounded border border-border/80 bg-background px-1.5 py-0.5 text-[11px] text-muted-foreground"
                          >
                            {group.path}
                          </span>
                        ))}
                        {row.target ? (
                          <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                            {row.target}
                          </span>
                        ) : null}
                      </div>

                      <ProblemLine row={row} />

                      {row.metrics.length > 0 ? (
                        <div className="mt-2">
                          <MetricsList
                            metrics={row.metrics}
                            stale={row.stale}
                          />
                        </div>
                      ) : null}
                    </Link>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </main>

      <ConfigErrorBanner />
    </div>
  )
}

export function DetailsOverview({
  initialSnapshot,
  configPath,
}: {
  initialSnapshot: BoardSnapshot
  configPath: string
}) {
  return (
    <BoardSnapshotProvider initialSnapshot={initialSnapshot}>
      <DetailsOverviewContent configPath={configPath} />
    </BoardSnapshotProvider>
  )
}
