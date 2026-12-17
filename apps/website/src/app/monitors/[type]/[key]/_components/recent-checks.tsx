"use client"

import {
  CheckCircle2,
  CircleX,
  ExternalLink,
  TriangleAlert,
} from "lucide-react"

import {
  formatBytes,
  formatLatency,
  formatPercent,
  formatSeconds,
} from "@/lib/client/format"
import { githubCommitUrl, safeHttpUrl } from "@/lib/client/monitor-link"
import type { RecentCheck } from "@/lib/server/monitors/history"
import { cn } from "@/lib/utils"

import { formatExactTimestamp } from "./format-time"

type CheckStatusTone = "ok" | "warning" | "down"

function checkStatus(check: RecentCheck): {
  tone: CheckStatusTone
  label: string
} {
  if (check.error) return { tone: "down", label: "Failed" }
  if (check.type === "container") {
    if (check.state && check.state !== "running") {
      return { tone: "down", label: check.state }
    }
    if (check.oomKilled) return { tone: "warning", label: "OOM" }
    if (check.health === "unhealthy") {
      return { tone: "warning", label: "Unhealthy" }
    }
  }
  if (check.type === "github") {
    if (check.failedChecks > 0)
      return { tone: "warning", label: "Checks failed" }
    if (check.runningChecks > 0) return { tone: "ok", label: "Running" }
  }
  if (check.type === "website" && check.statusCode !== null) {
    if (check.statusCode >= 400) {
      return { tone: "down", label: `HTTP ${check.statusCode}` }
    }
    return { tone: "ok", label: `HTTP ${check.statusCode}` }
  }
  return { tone: "ok", label: "OK" }
}

const BADGE_CLASS: Record<CheckStatusTone, string> = {
  ok: "border-emerald-600/25 bg-emerald-500/10 text-emerald-800 dark:border-emerald-500/35 dark:bg-emerald-500/15 dark:text-emerald-300",
  warning:
    "border-amber-600/35 bg-amber-500/15 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300",
  down: "border-rose-600/35 bg-rose-500/15 text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300",
}

const BADGE_ICON: Record<CheckStatusTone, typeof CheckCircle2> = {
  ok: CheckCircle2,
  warning: TriangleAlert,
  down: CircleX,
}

function CheckTelemetry({
  check,
  websiteUrl,
  githubRepo,
}: {
  check: RecentCheck
  websiteUrl?: string
  githubRepo?: string
}) {
  if (check.type === "host") {
    return (
      <span className="tabular-nums">
        {formatLatency(check.latency) ?? "—"}
      </span>
    )
  }

  if (check.type === "website") {
    const redirectHref = safeHttpUrl(check.redirectLocation, websiteUrl)
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 tabular-nums">
        {check.latency !== null ? (
          <span>{formatLatency(check.latency)}</span>
        ) : null}
        {check.redirectLocation ? (
          redirectHref ? (
            <a
              href={redirectHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex max-w-xs items-center gap-1 truncate text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              <span className="truncate">→ {check.redirectLocation}</span>
              <ExternalLink aria-hidden className="size-3 shrink-0" />
            </a>
          ) : (
            <span className="max-w-xs truncate text-muted-foreground">
              → {check.redirectLocation}
            </span>
          )
        ) : null}
        {check.latency === null && !check.redirectLocation ? (
          <span className="text-muted-foreground">—</span>
        ) : null}
      </div>
    )
  }

  if (check.type === "container") {
    const parts: string[] = []
    if (check.state) {
      parts.push(
        check.health ? `${check.state} · ${check.health}` : check.state,
      )
    }
    if (check.cpu !== null) parts.push(`CPU ${formatPercent(check.cpu)}`)
    if (check.memory !== null) {
      parts.push(
        check.memoryLimit
          ? `MEM ${formatBytes(check.memory)} / ${formatBytes(check.memoryLimit)}`
          : `MEM ${formatBytes(check.memory)}`,
      )
    }
    if (check.oomKilled) parts.push("OOM killed")
    else if (check.exitCode !== null && check.exitCode !== 0) {
      parts.push(`exit ${check.exitCode}`)
    }
    return (
      <span className="tabular-nums">
        {parts.length > 0 ? parts.join(" · ") : "—"}
      </span>
    )
  }

  if (check.type === "agent") {
    const parts: string[] = []
    if (check.cpu !== null) parts.push(`CPU ${formatPercent(check.cpu)}`)
    if (check.memory !== null && check.memoryTotal) {
      parts.push(
        `MEM ${formatBytes(check.memory)} / ${formatBytes(check.memoryTotal)}`,
      )
    }
    if (check.worstDiskName && check.worstDiskPercent !== null) {
      parts.push(
        `${check.worstDiskName} ${formatPercent(check.worstDiskPercent)}`,
      )
    }
    if (check.uptimeSeconds !== null) {
      parts.push(`Up ${formatSeconds(check.uptimeSeconds)}`)
    }
    return (
      <span className="tabular-nums">
        {parts.length > 0 ? parts.join(" · ") : "—"}
      </span>
    )
  }

  // GitHub
  const shortSha = check.commitHash ? check.commitHash.slice(0, 7) : null
  const commitHref =
    check.commitHash && githubRepo
      ? githubCommitUrl(githubRepo, check.commitHash)
      : null
  const counts: string[] = []
  if (check.failedChecks > 0) counts.push(`${check.failedChecks} failed`)
  if (check.runningChecks > 0) counts.push(`${check.runningChecks} running`)
  if (check.passedChecks > 0 || check.totalChecks > 0) {
    counts.push(`${check.passedChecks}/${check.totalChecks} passed`)
  }
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 tabular-nums">
      {shortSha ? (
        commitHref ? (
          <a
            href={commitHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground hover:underline"
          >
            {shortSha}
            <ExternalLink aria-hidden className="size-3" />
          </a>
        ) : (
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
            {shortSha}
          </code>
        )
      ) : null}
      {counts.length > 0 ? <span>{counts.join(" · ")}</span> : null}
      {!shortSha && counts.length === 0 ? (
        <span className="text-muted-foreground">—</span>
      ) : null}
    </div>
  )
}

export function RecentChecksTable({
  checks,
  hydrated,
  websiteUrl,
  githubRepo,
}: {
  checks: RecentCheck[]
  hydrated: boolean
  websiteUrl?: string
  githubRepo?: string
}) {
  if (checks.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">No checks recorded yet.</p>
    )
  }

  return (
    <div data-testid="recent-checks">
      {/* Desktop / tablet table */}
      <div className="hidden max-h-[26rem] overflow-y-auto rounded-lg border border-border sm:block">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 bg-muted/95 backdrop-blur">
            <tr className="border-b border-border text-muted-foreground">
              <th scope="col" className="w-44 px-3 py-2 font-medium">
                Timestamp
              </th>
              <th scope="col" className="w-28 px-3 py-2 font-medium">
                Status
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                Telemetry
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                Error
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {checks.map((check, index) => {
              const status = checkStatus(check)
              const Icon = BADGE_ICON[status.tone]
              return (
                <tr
                  key={`${String(check.timestamp)}-${index}`}
                  data-testid="recent-check-row"
                  className={cn(
                    "transition-colors hover:bg-muted/40",
                    status.tone === "down" && "bg-rose-500/[0.04]",
                  )}
                >
                  <td className="px-3 py-2 font-mono whitespace-nowrap text-muted-foreground tabular-nums">
                    {formatExactTimestamp(check.timestamp, hydrated)}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium",
                        BADGE_CLASS[status.tone],
                      )}
                    >
                      <Icon aria-hidden className="size-3 shrink-0" />
                      {status.label}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-foreground">
                    <CheckTelemetry
                      check={check}
                      websiteUrl={websiteUrl}
                      githubRepo={githubRepo}
                    />
                  </td>
                  <td className="px-3 py-2 text-rose-800 dark:text-rose-300">
                    {check.error ?? (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Phone compact list */}
      <div className="max-h-[26rem] divide-y divide-border overflow-y-auto rounded-lg border border-border sm:hidden">
        {checks.map((check, index) => {
          const status = checkStatus(check)
          const Icon = BADGE_ICON[status.tone]
          return (
            <div
              key={`${String(check.timestamp)}-${index}`}
              data-testid="recent-check-mobile-row"
              className={cn(
                "space-y-1 px-3 py-2.5 text-xs",
                status.tone === "down" && "bg-rose-500/[0.04]",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium",
                    BADGE_CLASS[status.tone],
                  )}
                >
                  <Icon aria-hidden className="size-3 shrink-0" />
                  {status.label}
                </span>
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {formatExactTimestamp(check.timestamp, hydrated)}
                </span>
              </div>
              {!check.error ||
              (check.type === "host" && check.latency !== null) ||
              (check.type === "website" &&
                (check.latency !== null || check.redirectLocation !== null)) ||
              check.type === "container" ||
              check.type === "agent" ||
              (check.type === "github" && check.commitHash !== null) ? (
                <div className="text-foreground">
                  <CheckTelemetry
                    check={check}
                    websiteUrl={websiteUrl}
                    githubRepo={githubRepo}
                  />
                </div>
              ) : null}
              {check.error ? (
                <p className="font-medium text-rose-800 dark:text-rose-300">
                  {check.error}
                </p>
              ) : null}
            </div>
          )
        })}
      </div>
    </div>
  )
}
