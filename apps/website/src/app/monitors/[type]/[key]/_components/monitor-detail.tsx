"use client"

import { keepPreviousData, useQuery } from "@tanstack/react-query"
import {
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  CircleHelp,
  CircleX,
  TriangleAlert,
} from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"

import type { MonitorTile } from "@mon/config/schema"

import { ConfigErrorBanner } from "@/app/_components/config-error-banner"
import { DetailsNavbar } from "@/app/_components/details-navbar"
import { Incidents } from "@/components/dialogs/incidents"
import { MonitorLink } from "@/components/dialogs/monitor-link"
import { SeriesChart, type ChartLine } from "@/components/dialogs/series-chart"
import { DynamicIcon } from "@/components/dynamic-icon"
import { StatusDot } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import {
  formatCheckedAge,
  getMonitorGroupContext,
  MONITOR_TYPE_LABELS,
} from "@/lib/client/details-overview"
import { formatBytes, formatLatency, formatPercent } from "@/lib/client/format"
import {
  BoardSnapshotProvider,
  useCurrentBoardSnapshot,
  useMonitorTileInfo,
} from "@/lib/client/hooks/board-snapshot"
import { monitorDetailHref } from "@/lib/client/monitor-link"
import { monitorState } from "@/lib/client/monitor-state"
import { uptimeStats } from "@/lib/client/monitor-summary"
import { getMonitorDetailMeta } from "@/lib/server/actions/get-monitor-detail-meta"
import { getMonitorDetailRange } from "@/lib/server/actions/get-monitor-detail-range"
import type {
  MonitorOverviewMeta,
  MonitorRangeData,
} from "@/lib/server/monitors/detail"
import type { HistoryRange, SeriesPoint } from "@/lib/server/monitors/history"
import type { BoardSnapshot } from "@/lib/server/monitors/snapshot"
import { toneOf, type Tone } from "@/lib/tile-state"
import { cn } from "@/lib/utils"

import { formatExactTimestamp } from "./format-time"
import { RecentChecksTable } from "./recent-checks"
import {
  GithubCommitHistoryCard,
  LatencyStatsPills,
  TypeTelemetrySection,
  WebsiteStatusBreakdownCard,
} from "./type-telemetry"
import { UptimeRibbon } from "./uptime-ribbon"

const emptySubscribe = () => () => undefined

const RANGES: Array<{ value: HistoryRange; label: string }> = [
  { value: "24h", label: "24 h" },
  { value: "7d", label: "7 d" },
  { value: "30d", label: "30 d" },
]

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

const CPU_LINE: ChartLine = {
  key: "cpu",
  label: "CPU",
  color: "#0ea5e9",
  value: (p) => p.cpu,
}

const MEMORY_LINE: ChartLine = {
  key: "memory",
  label: "Memory",
  color: "#a855f7",
  value: (p) => p.memory,
}

const LATENCY_LINE: ChartLine = {
  key: "latency",
  label: "Latency",
  color: "#22c55e",
  value: (p) => p.latency,
}

const DISK_COLORS = ["#f59e0b", "#14b8a6", "#ec4899", "#6366f1", "#84cc16"]

function diskLines(series: SeriesPoint[]): ChartLine[] {
  const names = [
    ...new Set(series.flatMap((point) => Object.keys(point.disks ?? {}))),
  ].sort()
  return names.map((name, index) => ({
    key: `disk-${index}`,
    label: name,
    color: DISK_COLORS[index % DISK_COLORS.length]!,
    value: (p) => p.disks?.[name] ?? null,
  }))
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true
  if (target.isContentEditable) return true
  return target.closest("[contenteditable='true']") !== null
}

function MonitorDetailContent({
  type,
  dbKey,
  initialSnapshotGeneratedAt,
  initialMeta,
  initialRangeData,
}: {
  type: MonitorTile["type"]
  dbKey: string
  initialSnapshotGeneratedAt: string
  initialMeta: MonitorOverviewMeta
  initialRangeData: MonitorRangeData
}) {
  const router = useRouter()
  const { snapshot, generatedAt } = useCurrentBoardSnapshot()
  const { data: info } = useMonitorTileInfo(type, dbKey)
  const [range, setRange] = useState<HistoryRange>(initialRangeData.range)
  const [initialDataUpdatedAt] = useState(() => Date.now())
  const lastSnapshotAt = useRef(initialSnapshotGeneratedAt)

  const hydrated = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  )

  const [now, setNow] = useState<Date>(() => generatedAt)
  useEffect(() => {
    setNow(new Date())
    const timer = setInterval(() => setNow(new Date()), 5_000)
    return () => clearInterval(timer)
  }, [generatedAt])

  // Escape returns cleanly to /details unless typing in an input or inside a dialog.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
        return
      }
      if (event.defaultPrevented) return
      if (isEditableElement(event.target)) return
      if (document.querySelector('[role="dialog"]')) return
      event.preventDefault()
      router.push("/details")
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [router])

  // Range-independent metadata (24h/7d/30d uptime, firstCheck, recent checks).
  // Never re-queried when switching range; only refreshed when BoardSnapshot
  // itself refreshes.
  const { data: meta, refetch: refetchMeta } = useQuery({
    queryKey: ["monitor-detail-meta", type, dbKey],
    queryFn: async () => await getMonitorDetailMeta(type, dbKey),
    initialData: initialMeta,
    initialDataUpdatedAt,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  })

  // Range-isolated query: switching 24h / 7d / 30d NEVER re-queries uptime or
  // firstCheck.
  const {
    data: rangeData,
    isFetching: isFetchingRange,
    refetch: refetchRange,
  } = useQuery({
    queryKey: ["monitor-detail-range", type, dbKey, range],
    queryFn: async () => await getMonitorDetailRange(type, dbKey, range),
    initialData:
      range === initialRangeData.range ? initialRangeData : undefined,
    initialDataUpdatedAt:
      range === initialRangeData.range ? initialDataUpdatedAt : undefined,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  })

  useEffect(() => {
    if (snapshot.generatedAt === lastSnapshotAt.current) return
    lastSnapshotAt.current = snapshot.generatedAt
    void refetchMeta()
    void refetchRange()
  }, [snapshot.generatedAt, refetchMeta, refetchRange])

  const effectiveMeta = meta ?? initialMeta
  const effectiveRangeData = rangeData ?? initialRangeData
  const groupContext = useMemo(
    () => getMonitorGroupContext(snapshot, type, dbKey),
    [snapshot, type, dbKey],
  )

  const effectiveNow = hydrated ? now : generatedAt

  if (!info) {
    return (
      <div className="min-h-screen bg-background text-foreground">
        <DetailsNavbar />
        <main className="mx-auto w-full max-w-7xl space-y-4 px-3 py-6 sm:px-6">
          <div className="rounded-xl border border-border bg-card p-6 text-center">
            <h1 className="font-display text-lg font-semibold">
              Monitor no longer available
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              This monitor was removed or hidden by a configuration update.
            </p>
            <div className="mt-4">
              <Button asChild size="sm" variant="outline">
                <Link href="/details">Back to Details</Link>
              </Button>
            </div>
          </div>
        </main>
        <ConfigErrorBanner />
      </div>
    )
  }

  const config = info.config
  const name = config.name ?? config.key
  const tone = toneOf(info.status, info.warnings.length)
  const badge = STATUS_BADGE[tone]
  const BadgeIcon = badge.icon
  const state = monitorState(info, type, effectiveNow)
  const checkedAge = formatCheckedAge(info.lastCheck, effectiveNow)
  const exactChecked = info.lastCheck
    ? formatExactTimestamp(info.lastCheck.timestamp, hydrated)
    : null
  const uptimeCards = uptimeStats(
    effectiveMeta.uptime,
    effectiveMeta.firstCheck,
    generatedAt,
  )

  const series = effectiveRangeData.series
  const memoryReferenceValue =
    info.details.type === "container"
      ? info.details.memoryLimit
      : info.details.type === "agent"
        ? info.details.memoryTotal
        : null
  const memoryReferenceLine =
    memoryReferenceValue && memoryReferenceValue > 0
      ? {
          value: memoryReferenceValue,
          label: `${type === "container" ? "Limit" : "Total"} · ${formatBytes(memoryReferenceValue) ?? ""}`,
        }
      : null

  return (
    <div className="min-h-screen bg-background text-foreground">
      <DetailsNavbar />

      <main className="mx-auto w-full max-w-7xl space-y-4 px-3 py-4 sm:px-6 sm:py-5">
        {/* Context & Navigation sub-header */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <nav
              aria-label="Breadcrumb"
              className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
            >
              <Link
                href="/details"
                data-testid="back-to-details"
                className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 font-medium text-foreground transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ArrowLeft aria-hidden className="size-3.5" />
                <span>Details</span>
              </Link>
              {groupContext.primaryGroup ? (
                <>
                  <ChevronRight aria-hidden className="size-3.5 shrink-0" />
                  <span
                    data-testid="monitor-breadcrumb-group"
                    className="truncate font-medium text-muted-foreground"
                  >
                    {groupContext.primaryGroup.path}
                  </span>
                </>
              ) : null}
              <ChevronRight aria-hidden className="size-3.5 shrink-0" />
              <span className="truncate font-medium text-foreground">
                {name}
              </span>
            </nav>

            <span className="hidden items-center gap-1 text-[11px] text-muted-foreground sm:inline-flex">
              <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium text-foreground">
                Esc
              </kbd>
              <span>back to Details</span>
            </span>
          </div>

          {groupContext.siblings.length > 1 && groupContext.primaryGroup ? (
            <div
              data-testid="sibling-switcher"
              aria-label={`Monitors in ${groupContext.primaryGroup.name}`}
              className="flex flex-wrap items-center gap-1.5"
            >
              <span className="mr-0.5 text-xs font-medium text-muted-foreground">
                {groupContext.primaryGroup.name}:
              </span>
              {groupContext.siblings.map((sibling) => {
                const isCurrent = sibling.type === type && sibling.key === dbKey
                return (
                  <Link
                    key={`${sibling.type}:${sibling.key}`}
                    href={monitorDetailHref(sibling.type, sibling.key)}
                    aria-current={isCurrent ? "page" : undefined}
                    data-testid="sibling-pill"
                    className={cn(
                      "inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isCurrent
                        ? "border-foreground/35 bg-muted font-semibold text-foreground"
                        : "border-border bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                    )}
                  >
                    <StatusDot
                      status={sibling.status}
                      warning={sibling.warning}
                      className="size-2"
                    />
                    <span className="truncate">{sibling.name}</span>
                  </Link>
                )
              })}
            </div>
          ) : null}
        </div>

        {/* Hero Header Card */}
        <section
          data-testid="monitor-hero"
          className="space-y-3 rounded-xl border border-border bg-card p-4 sm:p-5"
        >
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                {config.icon ? (
                  <DynamicIcon
                    icon={config.icon}
                    className="size-5 shrink-0 text-muted-foreground"
                  />
                ) : null}
                <h1 className="font-display text-xl font-semibold tracking-tight sm:text-2xl">
                  {name}
                </h1>
                <span
                  data-testid="monitor-status-badge"
                  data-tone={tone}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium",
                    badge.className,
                  )}
                >
                  <BadgeIcon aria-hidden className="size-3.5 shrink-0" />
                  <span>{badge.label}</span>
                </span>
                <span className="rounded bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                  {MONITOR_TYPE_LABELS[type]}
                </span>
                {config.type === "website" ? (
                  <span className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground">
                    {config.method}
                  </span>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <MonitorLink config={config} />
                {config.type === "host" ? (
                  <span className="font-mono text-xs text-muted-foreground">
                    {config.address}
                  </span>
                ) : null}
                {config.type === "container" ? (
                  <span className="font-mono text-xs text-muted-foreground">
                    {config.container_name}
                  </span>
                ) : null}
              </div>
            </div>

            <div
              data-testid="monitor-last-checked"
              className="flex shrink-0 flex-col gap-0.5 text-xs sm:items-end sm:text-right"
            >
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <span>
                  {type === "agent" ? "Last reported" : "Last checked"}
                </span>
                <span className="font-medium text-foreground tabular-nums">
                  {checkedAge}
                </span>
                {info.stale ? (
                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 dark:text-amber-300">
                    Stale
                  </span>
                ) : null}
              </div>
              {exactChecked ? (
                <time
                  dateTime={new Date(info.lastCheck!.timestamp).toISOString()}
                  className="font-mono text-[11px] text-muted-foreground tabular-nums"
                >
                  {exactChecked}
                </time>
              ) : null}
            </div>
          </div>

          {state.tone === "down" || state.tone === "unknown" ? (
            <div
              data-testid="monitor-problem"
              className={cn(
                "flex items-center gap-2 rounded-xl border p-3 text-sm font-medium",
                state.tone === "down"
                  ? "border-rose-600/45 bg-rose-500/10 text-rose-800 dark:text-rose-300"
                  : "border-stone-500/45 bg-stone-500/10 text-stone-700 dark:text-stone-300",
              )}
            >
              {state.tone === "down" ? (
                <CircleX aria-hidden className="size-4 shrink-0" />
              ) : (
                <CircleHelp aria-hidden className="size-4 shrink-0" />
              )}
              <span>{state.message}</span>
            </div>
          ) : null}

          {info.warnings.length > 0 ? (
            <ul
              data-testid="monitor-warnings"
              className="space-y-1 rounded-xl border border-amber-600/45 bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-300"
            >
              {info.warnings.map((warning) => (
                <li key={warning} className="flex items-center gap-2">
                  <TriangleAlert aria-hidden className="size-4 shrink-0" />
                  <span>{warning}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        {/* Current Telemetry (unlocked Postgres columns) */}
        <TypeTelemetrySection
          config={config}
          details={info.details}
          now={effectiveNow}
          hydrated={hydrated}
          reboots={effectiveRangeData.reboots}
          range={effectiveRangeData.range}
        />

        {/* Availability, Uptime Stats & Visual Uptime Ribbon */}
        <section
          data-testid="uptime-section"
          className="space-y-4 rounded-xl border border-border bg-card p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-semibold">
                Availability & history
              </h2>
              <p className="text-xs text-muted-foreground">
                Segmented availability ribbon and range telemetry
              </p>
            </div>
            <div
              role="group"
              aria-label="History range"
              className="inline-flex items-center gap-1 rounded-md border border-input bg-muted/40 p-0.5"
            >
              {RANGES.map(({ value, label }) => {
                const active = value === range
                return (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={active}
                    data-testid={`range-${value}`}
                    onClick={() => setRange(value)}
                    className={cn(
                      "h-7 cursor-pointer rounded px-2.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      active
                        ? "bg-background text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          </div>

          <dl className="grid grid-cols-3 gap-2.5">
            {uptimeCards.map((stat) => (
              <div
                key={stat.label}
                data-testid={`uptime-stat-${stat.label.replace(/\s+/g, "")}`}
                className="min-w-0 rounded-lg border border-border bg-muted/30 px-3 py-2"
              >
                <dt className="text-xs text-muted-foreground">{stat.label}</dt>
                <dd className="mt-0.5 font-display text-lg font-semibold tabular-nums">
                  {stat.value}
                </dd>
                {stat.detail ? (
                  <dd className="text-[11px] leading-tight text-muted-foreground">
                    {stat.detail}
                  </dd>
                ) : null}
              </div>
            ))}
          </dl>

          <div
            className={cn(
              "transition-opacity",
              isFetchingRange && "opacity-70",
            )}
          >
            <UptimeRibbon
              buckets={effectiveRangeData.uptimeRibbon}
              range={effectiveRangeData.range}
              hydrated={hydrated}
              isAgent={type === "agent"}
            />
          </div>
        </section>

        {/* Range Charts & Type-Specific Range Breakdown */}
        {series && (type === "host" || type === "website") ? (
          <section className="rounded-xl border border-border bg-card p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-sm font-semibold">Latency</h2>
              <LatencyStatsPills stats={effectiveRangeData.latencyStats} />
            </div>
            <SeriesChart
              points={series}
              lines={[LATENCY_LINE]}
              label="Latency"
              range={effectiveRangeData.range}
              format={formatLatency}
            />
          </section>
        ) : null}

        {type === "website" && effectiveRangeData.statusBreakdown ? (
          <WebsiteStatusBreakdownCard
            buckets={effectiveRangeData.statusBreakdown}
            range={effectiveRangeData.range}
          />
        ) : null}

        {series && type === "container" ? (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="rounded-xl border border-border bg-card p-4">
              <h2 className="mb-3 font-display text-sm font-semibold">CPU</h2>
              <SeriesChart
                points={series}
                lines={[CPU_LINE]}
                label="CPU"
                range={effectiveRangeData.range}
                format={formatPercent}
              />
            </section>
            <section className="rounded-xl border border-border bg-card p-4">
              <h2 className="mb-3 font-display text-sm font-semibold">
                Memory
              </h2>
              <SeriesChart
                points={series}
                lines={[MEMORY_LINE]}
                label="Memory"
                range={effectiveRangeData.range}
                format={formatBytes}
                referenceLine={memoryReferenceLine}
              />
            </section>
          </div>
        ) : null}

        {series && type === "agent" ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <section className="rounded-xl border border-border bg-card p-4">
                <h2 className="mb-3 font-display text-sm font-semibold">CPU</h2>
                <SeriesChart
                  points={series}
                  lines={[CPU_LINE]}
                  label="CPU"
                  range={effectiveRangeData.range}
                  format={formatPercent}
                />
              </section>
              <section className="rounded-xl border border-border bg-card p-4">
                <h2 className="mb-3 font-display text-sm font-semibold">
                  Memory
                </h2>
                <SeriesChart
                  points={series}
                  lines={[MEMORY_LINE]}
                  label="Memory"
                  range={effectiveRangeData.range}
                  format={formatBytes}
                  referenceLine={memoryReferenceLine}
                />
              </section>
            </div>
            <section className="rounded-xl border border-border bg-card p-4">
              <h2 className="mb-3 font-display text-sm font-semibold">Disks</h2>
              <SeriesChart
                points={series}
                lines={diskLines(series)}
                label="Disk usage"
                range={effectiveRangeData.range}
                format={formatPercent}
                showLegend
              />
            </section>
          </div>
        ) : null}

        {config.type === "github" && effectiveRangeData.commitHistory ? (
          <GithubCommitHistoryCard
            commits={effectiveRangeData.commitHistory}
            repo={config.repo}
            range={effectiveRangeData.range}
            hydrated={hydrated}
          />
        ) : null}

        {/* Incidents Timeline */}
        <section
          data-testid="incidents-section"
          className="rounded-xl border border-border bg-card p-4"
        >
          <div className="mb-3 flex items-baseline justify-between gap-2">
            <h2 className="font-display text-sm font-semibold">Incidents</h2>
            <span className="text-xs text-muted-foreground tabular-nums">
              {effectiveRangeData.incidents.length} in{" "}
              {effectiveRangeData.range}
            </span>
          </div>
          <div className="max-h-72 overflow-y-auto">
            <Incidents
              incidents={effectiveRangeData.incidents}
              range={effectiveRangeData.range}
            />
          </div>
        </section>

        {/* Recent Checks Log (last 50 raw checks) */}
        <section
          data-testid="recent-checks-section"
          className="rounded-xl border border-border bg-card p-4"
        >
          <div className="mb-3 flex items-baseline justify-between gap-2">
            <h2 className="font-display text-sm font-semibold">
              Recent checks
            </h2>
            <span className="text-xs text-muted-foreground tabular-nums">
              Latest {effectiveMeta.recentChecks.length}
            </span>
          </div>
          <RecentChecksTable
            checks={effectiveMeta.recentChecks}
            hydrated={hydrated}
            websiteUrl={config.type === "website" ? config.url : undefined}
            githubRepo={config.type === "github" ? config.repo : undefined}
          />
        </section>
      </main>

      <ConfigErrorBanner />
    </div>
  )
}

export function MonitorDetail({
  type,
  dbKey,
  initialSnapshot,
  initialMeta,
  initialRangeData,
}: {
  type: MonitorTile["type"]
  dbKey: string
  initialSnapshot: BoardSnapshot
  initialMeta: MonitorOverviewMeta
  initialRangeData: MonitorRangeData
}) {
  return (
    <BoardSnapshotProvider initialSnapshot={initialSnapshot}>
      <MonitorDetailContent
        type={type}
        dbKey={dbKey}
        initialSnapshotGeneratedAt={initialSnapshot.generatedAt}
        initialMeta={initialMeta}
        initialRangeData={initialRangeData}
      />
    </BoardSnapshotProvider>
  )
}
