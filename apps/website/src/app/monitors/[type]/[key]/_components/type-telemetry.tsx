"use client"

import {
  CheckCircle2,
  CircleDashed,
  CircleX,
  Clock,
  ExternalLink,
  GitCommitHorizontal,
  RotateCcw,
  TriangleAlert,
} from "lucide-react"

import type { PublicMonitorTile } from "@mon/config/schema"

import {
  formatBytes,
  formatDuration,
  formatLatency,
  formatPercent,
  formatSeconds,
} from "@/lib/client/format"
import { githubCommitUrl, safeHttpUrl } from "@/lib/client/monitor-link"
import type {
  GithubCheckRunSummary,
  MonitorDetails,
} from "@/lib/server/monitors/details"
import type {
  AgentRebootEvent,
  GithubCommitSummary,
  HistoryRange,
  LatencyStats,
  WebsiteStatusBucket,
  WebsiteStatusBucketKey,
} from "@/lib/server/monitors/history"
import {
  CERT_WARNING_DAYS,
  diskLabel,
  USAGE_WARNING_PERCENT,
} from "@/lib/tile-state"
import { cn } from "@/lib/utils"

import { formatExactDate, formatExactTimestamp, toDate } from "./format-time"

const DAY_MS = 24 * 60 * 60 * 1000
const CERT_SCALE_DAYS = 90

function MetricCard({
  label,
  value,
  detail,
  emphasis,
  children,
}: {
  label: string
  value?: string
  detail?: string
  emphasis?: "down" | "warning" | "ok"
  children?: React.ReactNode
}) {
  return (
    <div className="flex min-w-0 flex-col justify-between rounded-xl border border-border bg-card p-3.5">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      {value !== undefined ? (
        <dd
          className={cn(
            "mt-1 truncate font-display text-lg font-semibold tabular-nums",
            emphasis === "down"
              ? "text-rose-800 dark:text-rose-300"
              : emphasis === "warning"
                ? "text-amber-900 dark:text-amber-300"
                : emphasis === "ok"
                  ? "text-emerald-800 dark:text-emerald-300"
                  : "text-foreground",
          )}
          title={value}
        >
          {value}
        </dd>
      ) : null}
      {detail ? (
        <dd
          className="mt-0.5 text-xs leading-tight break-words text-muted-foreground tabular-nums"
          title={detail}
        >
          {detail}
        </dd>
      ) : null}
      {children}
    </div>
  )
}

function CapacityBar({
  label,
  used,
  total,
  testId,
}: {
  label: string
  used: number
  total: number
  testId?: string
}) {
  const pct = total > 0 ? Math.min(100, Math.max(0, (used / total) * 100)) : 0
  const free = Math.max(0, total - used)
  const tone =
    pct >= 95 ? "down" : pct >= USAGE_WARNING_PERCENT ? "warning" : "ok"
  const barClass =
    tone === "down"
      ? "bg-rose-500 dark:bg-rose-400"
      : tone === "warning"
        ? "bg-amber-500 dark:bg-amber-400"
        : "bg-emerald-500 dark:bg-emerald-400"

  return (
    <div data-testid={testId} className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
        <span className="font-medium text-foreground">{label}</span>
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 tabular-nums">
          <span
            className={cn(
              "font-semibold",
              tone === "down"
                ? "text-rose-800 dark:text-rose-300"
                : tone === "warning"
                  ? "text-amber-900 dark:text-amber-300"
                  : "text-foreground",
            )}
          >
            {formatPercent(pct)}
          </span>
          <span className="text-muted-foreground">
            {formatBytes(used)} / {formatBytes(total)}
          </span>
          <span className="text-muted-foreground">
            ({formatBytes(free)} free)
          </span>
        </div>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        className="h-2 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn("h-full rounded-full transition-all", barClass)}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  )
}

export function LatencyStatsPills({ stats }: { stats: LatencyStats | null }) {
  if (!stats) return null
  const items = [
    { label: "Min", value: formatLatency(stats.min) ?? "—" },
    { label: "Avg", value: formatLatency(stats.avg) ?? "—" },
    { label: "p95", value: formatLatency(stats.p95) ?? "—" },
    { label: "Max", value: formatLatency(stats.max) ?? "—" },
  ]
  return (
    <div
      data-testid="latency-stats"
      className="flex flex-wrap items-center gap-1.5"
    >
      {items.map((item) => (
        <span
          key={item.label}
          className="inline-flex items-baseline gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-1 text-xs tabular-nums"
        >
          <span className="text-muted-foreground">{item.label}</span>
          <span className="font-semibold text-foreground">{item.value}</span>
        </span>
      ))}
    </div>
  )
}

const STATUS_BUCKET_META: Record<
  WebsiteStatusBucketKey,
  { label: string; bar: string; badge: string }
> = {
  "200": {
    label: "200 OK",
    bar: "bg-emerald-500",
    badge:
      "border-emerald-600/25 bg-emerald-500/10 text-emerald-800 dark:border-emerald-500/35 dark:text-emerald-300",
  },
  "2xx": {
    label: "2xx",
    bar: "bg-emerald-400",
    badge:
      "border-emerald-600/25 bg-emerald-500/10 text-emerald-800 dark:border-emerald-500/35 dark:text-emerald-300",
  },
  "3xx": {
    label: "3xx",
    bar: "bg-sky-500",
    badge:
      "border-sky-600/30 bg-sky-500/10 text-sky-800 dark:border-sky-500/35 dark:text-sky-300",
  },
  "4xx": {
    label: "4xx",
    bar: "bg-amber-500",
    badge:
      "border-amber-600/35 bg-amber-500/15 text-amber-900 dark:border-amber-500/40 dark:text-amber-300",
  },
  "5xx": {
    label: "5xx",
    bar: "bg-rose-500",
    badge:
      "border-rose-600/35 bg-rose-500/15 text-rose-800 dark:border-rose-500/40 dark:text-rose-300",
  },
  errors: {
    label: "Errors",
    bar: "bg-rose-700 dark:bg-rose-600",
    badge:
      "border-rose-600/35 bg-rose-500/15 text-rose-800 dark:border-rose-500/40 dark:text-rose-300",
  },
  ok: {
    label: "OK",
    bar: "bg-emerald-500/70",
    badge:
      "border-emerald-600/25 bg-emerald-500/10 text-emerald-800 dark:border-emerald-500/35 dark:text-emerald-300",
  },
}

export function WebsiteStatusBreakdownCard({
  buckets,
  range,
}: {
  buckets: WebsiteStatusBucket[]
  range: HistoryRange
}) {
  const total = buckets.reduce((sum, item) => sum + item.count, 0)
  return (
    <section
      data-testid="status-breakdown"
      className="rounded-xl border border-border bg-card p-4"
    >
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h2 className="font-display text-sm font-semibold">
          HTTP status breakdown
        </h2>
        <span className="text-xs text-muted-foreground tabular-nums">
          {total} {total === 1 ? "check" : "checks"} in {range}
        </span>
      </div>

      {total === 0 ? (
        <p className="text-sm text-muted-foreground">
          No HTTP responses recorded in this range.
        </p>
      ) : (
        <div className="space-y-3">
          <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted">
            {buckets.map((item) => (
              <div
                key={item.bucket}
                className={cn("h-full", STATUS_BUCKET_META[item.bucket].bar)}
                style={{ width: `${(item.count / total) * 100}%` }}
                title={`${STATUS_BUCKET_META[item.bucket].label}: ${item.count}`}
              />
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {buckets.map((item) => {
              const meta = STATUS_BUCKET_META[item.bucket]
              const pct = Math.round((item.count / total) * 100)
              return (
                <span
                  key={item.bucket}
                  className={cn(
                    "inline-flex items-baseline gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium tabular-nums",
                    meta.badge,
                  )}
                >
                  <span>{meta.label}</span>
                  <span className="font-semibold">{item.count}</span>
                  <span className="opacity-75">({pct}%)</span>
                </span>
              )
            })}
          </div>
        </div>
      )}
    </section>
  )
}

const CHECK_STATUS_LABEL: Record<string, string> = {
  queued: "Queued",
  in_progress: "In progress",
  waiting: "Waiting",
  requested: "Requested",
  pending: "Pending",
  completed: "Completed",
}

const CHECK_CONCLUSION_META: Record<
  string,
  { label: string; tone: "ok" | "down" | "warning" | "muted" }
> = {
  success: { label: "Passed", tone: "ok" },
  failure: { label: "Failed", tone: "down" },
  timed_out: { label: "Timed out", tone: "down" },
  action_required: { label: "Action required", tone: "warning" },
  neutral: { label: "Neutral", tone: "muted" },
  cancelled: { label: "Cancelled", tone: "muted" },
  skipped: { label: "Skipped", tone: "muted" },
}

function checkRunBadge(run: GithubCheckRunSummary): {
  label: string
  tone: "ok" | "down" | "warning" | "muted" | "running"
} {
  if (run.status !== "completed") {
    return {
      label: CHECK_STATUS_LABEL[run.status] ?? run.status,
      tone: "running",
    }
  }
  const conclusion = CHECK_CONCLUSION_META[run.conclusion ?? ""]
  if (conclusion) return conclusion
  return { label: "Completed", tone: "muted" }
}

const CHECK_BADGE_CLASS: Record<
  "ok" | "down" | "warning" | "muted" | "running",
  string
> = {
  ok: "border-emerald-600/25 bg-emerald-500/10 text-emerald-800 dark:border-emerald-500/35 dark:text-emerald-300",
  down: "border-rose-600/35 bg-rose-500/15 text-rose-800 dark:border-rose-500/40 dark:text-rose-300",
  warning:
    "border-amber-600/35 bg-amber-500/15 text-amber-900 dark:border-amber-500/40 dark:text-amber-300",
  running:
    "border-sky-600/30 bg-sky-500/10 text-sky-800 dark:border-sky-500/35 dark:text-sky-300",
  muted:
    "border-stone-500/35 bg-stone-500/10 text-stone-700 dark:border-stone-500/40 dark:text-stone-300",
}

function formatRunDuration(run: GithubCheckRunSummary): string {
  if (run.startedAt && run.completedAt) {
    const start = toDate(run.startedAt)
    const end = toDate(run.completedAt)
    const diffSec = Math.max(
      0,
      Math.round((end.getTime() - start.getTime()) / 1000),
    )
    return formatSeconds(diffSec)
  }
  if (run.startedAt && run.status !== "completed") {
    return "In progress"
  }
  return "—"
}

export function GithubCommitHistoryCard({
  commits,
  repo,
  range,
  hydrated,
}: {
  commits: GithubCommitSummary[]
  repo: string
  range: HistoryRange
  hydrated: boolean
}) {
  return (
    <section
      data-testid="github-commit-history"
      className="rounded-xl border border-border bg-card p-4"
    >
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h2 className="font-display text-sm font-semibold">
          Recent commits & check history
        </h2>
        <span className="text-xs text-muted-foreground">Last {range}</span>
      </div>

      {commits.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No commit check history recorded in this range.
        </p>
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">
          {commits.map((commit) => {
            const href = githubCommitUrl(repo, commit.commitHash)
            return (
              <div
                key={commit.commitHash}
                data-testid="github-commit-row"
                className="flex flex-col gap-1.5 px-3 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded bg-muted px-2 py-0.5 font-mono text-xs font-semibold text-foreground hover:underline"
                  >
                    <GitCommitHorizontal aria-hidden className="size-3.5" />
                    {commit.commitHash.slice(0, 7)}
                    <ExternalLink aria-hidden className="size-3 opacity-70" />
                  </a>
                  <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                    {commit.passed > 0 ? (
                      <span className="rounded-full border border-emerald-600/25 bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-800 dark:border-emerald-500/35 dark:text-emerald-300">
                        {commit.passed} passed
                      </span>
                    ) : null}
                    {commit.failed > 0 ? (
                      <span className="rounded-full border border-rose-600/35 bg-rose-500/15 px-2 py-0.5 font-medium text-rose-800 dark:border-rose-500/40 dark:text-rose-300">
                        {commit.failed} failed
                      </span>
                    ) : null}
                    {commit.running > 0 ? (
                      <span className="rounded-full border border-sky-600/30 bg-sky-500/10 px-2 py-0.5 font-medium text-sky-800 dark:border-sky-500/35 dark:text-sky-300">
                        {commit.running} running
                      </span>
                    ) : null}
                    {commit.other > 0 ? (
                      <span className="rounded-full border border-stone-500/35 bg-stone-500/10 px-2 py-0.5 font-medium text-stone-700 dark:border-stone-500/40 dark:text-stone-300">
                        {commit.other} other
                      </span>
                    ) : null}
                  </div>
                </div>
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {formatExactTimestamp(commit.latestTimestamp, hydrated)}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

export function TypeTelemetrySection({
  config,
  details,
  now,
  hydrated,
  reboots,
  range,
}: {
  config: PublicMonitorTile
  details: MonitorDetails
  now: Date
  hydrated: boolean
  reboots: AgentRebootEvent[] | null
  range: HistoryRange
}) {
  if (config.type === "host" && details.type === "host") {
    return (
      <section aria-label="Current telemetry" data-testid="telemetry-section">
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <MetricCard
            label="Latest latency"
            value={formatLatency(details.latency) ?? "—"}
          />
          <MetricCard label="Target address" value={config.address} />
        </dl>
      </section>
    )
  }

  if (config.type === "website" && details.type === "website") {
    const redirectHref = safeHttpUrl(details.redirectLocation, config.url)
    const certDays = details.certExpiresAt
      ? Math.floor(
          (toDate(details.certExpiresAt).getTime() - now.getTime()) / DAY_MS,
        )
      : null
    const certProgress =
      certDays === null
        ? null
        : Math.min(100, Math.max(0, (certDays / CERT_SCALE_DAYS) * 100))

    return (
      <section
        aria-label="Current telemetry"
        data-testid="telemetry-section"
        className="space-y-3"
      >
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <MetricCard
            label="HTTP status"
            value={
              details.statusCode !== null ? String(details.statusCode) : "—"
            }
            emphasis={
              details.statusCode !== null && details.statusCode >= 400
                ? "down"
                : details.statusCode !== null && details.statusCode < 300
                  ? "ok"
                  : undefined
            }
          />
          <MetricCard
            label="Response time"
            value={formatLatency(details.latency) ?? "—"}
          />
          <MetricCard
            label="HTTP method"
            value={config.method}
            detail="Request method"
          />
          <MetricCard
            label="TLS certificate"
            value={
              certDays === null
                ? "—"
                : certDays < 0
                  ? "Expired"
                  : `${certDays} ${certDays === 1 ? "day" : "days"}`
            }
            detail={
              details.certExpiresAt
                ? `Expires ${formatExactDate(details.certExpiresAt, hydrated)}`
                : undefined
            }
            emphasis={
              certDays !== null
                ? certDays < 0
                  ? "down"
                  : certDays < CERT_WARNING_DAYS
                    ? "warning"
                    : "ok"
                : undefined
            }
          >
            {certProgress !== null ? (
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className={cn(
                    "h-full rounded-full",
                    certDays !== null && certDays < 0
                      ? "bg-rose-500"
                      : certDays !== null && certDays < CERT_WARNING_DAYS
                        ? "bg-amber-500"
                        : "bg-emerald-500",
                  )}
                  style={{ width: `${certProgress}%` }}
                />
              </div>
            ) : null}
          </MetricCard>
        </dl>

        {details.redirectLocation ? (
          <div
            data-testid="website-redirect"
            className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-4 py-3 text-xs"
          >
            <span className="font-medium text-muted-foreground">
              Redirect location
            </span>
            {redirectHref ? (
              <a
                href={redirectHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-w-0 items-center gap-1 font-mono text-emerald-700 underline-offset-4 hover:underline dark:text-emerald-400"
              >
                <span className="break-all">{details.redirectLocation}</span>
                <ExternalLink aria-hidden className="size-3.5 shrink-0" />
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            ) : (
              <span className="font-mono break-all text-foreground">
                {details.redirectLocation}
              </span>
            )}
          </div>
        ) : null}
      </section>
    )
  }

  if (config.type === "container" && details.type === "container") {
    const running = details.state === "running"
    const showExitCard =
      details.oomKilled === true ||
      (details.exitCode !== null && (!running || details.exitCode !== 0))

    return (
      <section
        aria-label="Current telemetry"
        data-testid="telemetry-section"
        className="space-y-3"
      >
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <MetricCard
            label="State"
            value={details.state ?? "—"}
            detail={details.health ? `Health: ${details.health}` : undefined}
            emphasis={
              details.state && details.state !== "running"
                ? "down"
                : details.health === "unhealthy"
                  ? "warning"
                  : details.state === "running"
                    ? "ok"
                    : undefined
            }
          />
          <MetricCard
            label="Uptime"
            value={
              running && details.startedAt
                ? formatDuration(toDate(details.startedAt), now)
                : "—"
            }
            detail={
              details.startedAt
                ? `Started ${formatExactTimestamp(details.startedAt, hydrated)}`
                : undefined
            }
          />
          <MetricCard
            label="Restarts"
            value={
              details.restartCount !== null ? String(details.restartCount) : "—"
            }
            detail={
              details.restarts24h !== null
                ? `${details.restarts24h} in last 24 h`
                : "No 24 h baseline yet"
            }
            emphasis={
              details.restarts24h !== null && details.restarts24h > 0
                ? "warning"
                : undefined
            }
          />
          <MetricCard
            label="CPU"
            value={running ? (formatPercent(details.cpu) ?? "—") : "—"}
          />
        </dl>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <div className="rounded-xl border border-border bg-card p-4">
            <h2 className="mb-3 font-display text-sm font-semibold">Memory</h2>
            {details.memory !== null && details.memoryLimit ? (
              <CapacityBar
                label="Container memory"
                used={details.memory}
                total={details.memoryLimit}
                testId="container-memory-bar"
              />
            ) : details.memory !== null ? (
              <p className="font-display text-lg font-semibold tabular-nums">
                {formatBytes(details.memory)}{" "}
                <span className="text-xs font-normal text-muted-foreground">
                  (no memory limit configured)
                </span>
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">
                No memory usage reported.
              </p>
            )}
          </div>

          <div className="space-y-2 rounded-xl border border-border bg-card p-4">
            <h2 className="font-display text-sm font-semibold">
              Container details
            </h2>
            <dl className="space-y-1.5 text-xs">
              <div className="flex items-baseline justify-between gap-3">
                <dt className="shrink-0 text-muted-foreground">Image</dt>
                <dd
                  data-testid="container-image"
                  className="min-w-0 truncate font-mono text-foreground"
                  title={details.image ?? undefined}
                >
                  {details.image ?? "—"}
                </dd>
              </div>
              {details.imageVersion ? (
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="shrink-0 text-muted-foreground">Version</dt>
                  <dd className="font-mono text-foreground">
                    {details.imageVersion}
                  </dd>
                </div>
              ) : null}
              {showExitCard ? (
                <div
                  data-testid="container-exit-telemetry"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-600/35 bg-amber-500/10 px-2.5 py-1.5 text-amber-900 dark:border-amber-500/40 dark:text-amber-300"
                >
                  <dt className="inline-flex items-center gap-1.5 font-medium">
                    <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
                    Last exit
                  </dt>
                  <dd className="font-mono font-semibold">
                    {details.exitCode !== null
                      ? `code ${details.exitCode}`
                      : "OOM"}
                    {details.oomKilled ? " · OOM killed" : ""}
                  </dd>
                </div>
              ) : null}
            </dl>
          </div>
        </div>
      </section>
    )
  }

  if (config.type === "agent" && details.type === "agent") {
    const rebootCount = reboots?.length ?? 0
    return (
      <section
        aria-label="Current telemetry"
        data-testid="telemetry-section"
        className="space-y-3"
      >
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <MetricCard label="CPU" value={formatPercent(details.cpu) ?? "—"} />
          <MetricCard
            label="Uptime"
            value={
              details.uptimeSeconds !== null
                ? formatSeconds(details.uptimeSeconds)
                : "—"
            }
            detail={
              rebootCount > 0
                ? `${rebootCount} ${rebootCount === 1 ? "reboot" : "reboots"} detected in ${range}`
                : `No reboots detected in ${range}`
            }
            emphasis={rebootCount > 0 ? "warning" : undefined}
          />
          <div className="rounded-xl border border-border bg-card p-3.5">
            <dt className="mb-2 text-xs font-medium text-muted-foreground">
              Memory
            </dt>
            {details.memory !== null && details.memoryTotal ? (
              <CapacityBar
                label="RAM"
                used={details.memory}
                total={details.memoryTotal}
                testId="agent-memory-bar"
              />
            ) : (
              <dd className="font-display text-lg font-semibold">—</dd>
            )}
          </div>
        </dl>

        {details.disks.length > 0 || details.missingDisks.length > 0 ? (
          <div
            data-testid="agent-disks-capacity"
            className="rounded-xl border border-border bg-card p-4"
          >
            <h2 className="mb-3 font-display text-sm font-semibold">
              Disk capacity
            </h2>
            <div className="space-y-3">
              {details.disks.map((disk) => (
                <CapacityBar
                  key={disk.name}
                  label={diskLabel(disk.name)}
                  used={disk.used}
                  total={disk.total}
                  testId="agent-disk-bar"
                />
              ))}
              {details.missingDisks.map((name) => (
                <div
                  key={name}
                  className="flex items-center gap-2 rounded-lg border border-amber-600/35 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-900 dark:border-amber-500/40 dark:text-amber-300"
                >
                  <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
                  <span>
                    {diskLabel(name)} was not included in latest report
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {reboots && reboots.length > 0 ? (
          <div
            data-testid="agent-reboots"
            className="rounded-xl border border-amber-600/35 bg-amber-500/10 p-3.5 text-xs text-amber-950 dark:border-amber-500/40 dark:text-amber-200"
          >
            <div className="mb-2 flex items-center gap-1.5 font-semibold">
              <RotateCcw aria-hidden className="size-3.5 shrink-0" />
              <span>
                {reboots.length} {reboots.length === 1 ? "reboot" : "reboots"}{" "}
                detected in {range}
              </span>
            </div>
            <ul className="space-y-1">
              {reboots.slice(0, 5).map((event, index) => (
                <li
                  key={`${String(event.detectedAt)}-${index}`}
                  className="flex flex-wrap items-center justify-between gap-2 tabular-nums"
                >
                  <span className="font-mono">
                    {formatExactTimestamp(event.detectedAt, hydrated)}
                  </span>
                  <span className="opacity-85">
                    Uptime reset from{" "}
                    {formatSeconds(event.previousUptimeSeconds)} →{" "}
                    {formatSeconds(event.newUptimeSeconds)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
    )
  }

  if (config.type === "github" && details.type === "github") {
    const commitHref = details.commitHash
      ? githubCommitUrl(config.repo, details.commitHash)
      : null

    return (
      <section
        aria-label="Current telemetry"
        data-testid="telemetry-section"
        className="space-y-3"
      >
        <div
          data-testid="github-check-runs"
          className="rounded-xl border border-border bg-card p-4"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-sm font-semibold">
              Latest check runs
            </h2>
            {details.commitHash && commitHref ? (
              <a
                href={commitHref}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="github-commit-link"
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/50 px-2.5 py-1 font-mono text-xs font-semibold text-foreground transition-colors hover:bg-muted"
              >
                <GitCommitHorizontal aria-hidden className="size-3.5" />
                <span>{details.commitHash.slice(0, 7)}</span>
                <ExternalLink aria-hidden className="size-3 opacity-70" />
                <span className="sr-only"> (opens commit on GitHub)</span>
              </a>
            ) : null}
          </div>

          {details.checks.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No check runs recorded for the latest check.
            </p>
          ) : (
            <>
              {/* Desktop table */}
              <div className="hidden overflow-hidden rounded-lg border border-border sm:block">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border bg-muted/40 text-muted-foreground">
                      <th scope="col" className="px-3 py-2 font-medium">
                        Check
                      </th>
                      <th scope="col" className="w-36 px-3 py-2 font-medium">
                        Status
                      </th>
                      <th scope="col" className="w-28 px-3 py-2 font-medium">
                        Duration
                      </th>
                      <th
                        scope="col"
                        className="w-28 px-3 py-2 text-right font-medium"
                      >
                        Run
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {details.checks.map((run, index) => {
                      const badge = checkRunBadge(run)
                      const detailsHref = safeHttpUrl(run.detailsUrl)
                      return (
                        <tr
                          key={`${run.name}-${index}`}
                          data-testid="github-check-row"
                          className="hover:bg-muted/40"
                        >
                          <td className="px-3 py-2.5 font-medium text-foreground">
                            {run.name}
                          </td>
                          <td className="px-3 py-2.5">
                            <span
                              className={cn(
                                "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap",
                                CHECK_BADGE_CLASS[badge.tone],
                              )}
                            >
                              {badge.tone === "ok" ? (
                                <CheckCircle2
                                  aria-hidden
                                  className="size-3 shrink-0"
                                />
                              ) : badge.tone === "down" ? (
                                <CircleX
                                  aria-hidden
                                  className="size-3 shrink-0"
                                />
                              ) : badge.tone === "warning" ? (
                                <TriangleAlert
                                  aria-hidden
                                  className="size-3 shrink-0"
                                />
                              ) : (
                                <CircleDashed
                                  aria-hidden
                                  className="size-3 shrink-0"
                                />
                              )}
                              {badge.label}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-muted-foreground tabular-nums">
                            <span className="inline-flex items-center gap-1">
                              <Clock aria-hidden className="size-3" />
                              {formatRunDuration(run)}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            {detailsHref ? (
                              <a
                                href={detailsHref}
                                target="_blank"
                                rel="noopener noreferrer"
                                data-testid="github-check-details-link"
                                className="inline-flex items-center gap-1 font-medium text-emerald-700 underline-offset-4 hover:underline dark:text-emerald-400"
                              >
                                <span>Actions</span>
                                <ExternalLink
                                  aria-hidden
                                  className="size-3 shrink-0"
                                />
                              </a>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              {/* Phone stacked cards */}
              <div className="divide-y divide-border overflow-hidden rounded-lg border border-border sm:hidden">
                {details.checks.map((run, index) => {
                  const badge = checkRunBadge(run)
                  const detailsHref = safeHttpUrl(run.detailsUrl)
                  return (
                    <div
                      key={`${run.name}-${index}`}
                      className="flex flex-col gap-1.5 px-3 py-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-foreground">
                          {run.name}
                        </span>
                        <span
                          className={cn(
                            "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium",
                            CHECK_BADGE_CLASS[badge.tone],
                          )}
                        >
                          {badge.label}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-muted-foreground">
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <Clock aria-hidden className="size-3" />
                          {formatRunDuration(run)}
                        </span>
                        {detailsHref ? (
                          <a
                            href={detailsHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400"
                          >
                            <span>Actions</span>
                            <ExternalLink aria-hidden className="size-3" />
                          </a>
                        ) : null}
                      </div>
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </div>
      </section>
    )
  }

  return null
}
