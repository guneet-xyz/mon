"use client"

import { useState } from "react"

import { formatUptime } from "@/lib/client/format"
import type {
  HistoryRange,
  UptimeRibbonBucket,
  UptimeRibbonStatus,
} from "@/lib/server/monitors/history"
import { cn } from "@/lib/utils"

import { formatBucketWindow } from "./format-time"

const SEGMENT_CLASS: Record<UptimeRibbonStatus, string> = {
  up: "bg-emerald-500/90 hover:bg-emerald-500 dark:bg-emerald-500/85 dark:hover:bg-emerald-400",
  degraded:
    "bg-amber-500/90 hover:bg-amber-500 dark:bg-amber-400/90 dark:hover:bg-amber-300",
  down: "bg-rose-500/90 hover:bg-rose-500 dark:bg-rose-500/85 dark:hover:bg-rose-400",
  "no-data":
    "bg-neutral-200 hover:bg-neutral-300 dark:bg-neutral-800 dark:hover:bg-neutral-700",
}

const RANGE_START_LABEL: Record<HistoryRange, string> = {
  "24h": "24 h ago",
  "7d": "7 d ago",
  "30d": "30 d ago",
}

function describeBucket(
  bucket: UptimeRibbonBucket,
  range: HistoryRange,
  hydrated: boolean,
  isAgent: boolean,
): string {
  const windowLabel = formatBucketWindow(
    bucket.start,
    bucket.end,
    range,
    hydrated,
  )
  if (bucket.status === "no-data" || bucket.availability === null) {
    return `${windowLabel} · No data`
  }
  const pct = formatUptime(bucket.availability) ?? "—"
  const unit = isAgent
    ? bucket.total === 1
      ? "interval"
      : "intervals"
    : bucket.total === 1
      ? "check"
      : "checks"
  return `${windowLabel} · ${pct} (${bucket.up}/${bucket.total} ${unit} up)`
}

export function UptimeRibbon({
  buckets,
  range,
  hydrated,
  isAgent = false,
}: {
  buckets: UptimeRibbonBucket[]
  range: HistoryRange
  hydrated: boolean
  isAgent?: boolean
}) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const activeBucket =
    activeIndex !== null && activeIndex < buckets.length
      ? (buckets[activeIndex] ?? null)
      : null

  return (
    <div data-testid="uptime-ribbon" className="space-y-2">
      <div
        role="list"
        aria-label={`Availability ribbon over the last ${range}`}
        className="flex h-7 w-full items-stretch gap-[2px] sm:h-8"
        onMouseLeave={() => setActiveIndex(null)}
      >
        {buckets.map((bucket, index) => {
          const isActive = activeIndex === index
          const description = describeBucket(bucket, range, hydrated, isAgent)
          return (
            <button
              key={index}
              type="button"
              role="listitem"
              data-testid="uptime-ribbon-bucket"
              data-status={bucket.status}
              aria-label={description}
              title={description}
              onMouseEnter={() => setActiveIndex(index)}
              onFocus={() => setActiveIndex(index)}
              onBlur={() =>
                setActiveIndex((prev) => (prev === index ? null : prev))
              }
              className={cn(
                "h-full min-w-0 flex-1 cursor-pointer rounded-[2px] transition-opacity outline-none focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                SEGMENT_CLASS[bucket.status],
                isActive && "ring-2 ring-foreground/60 ring-offset-1",
              )}
            />
          )
        })}
      </div>

      <div className="space-y-1.5 text-xs text-muted-foreground">
        {activeBucket ? (
          <div
            data-testid="uptime-ribbon-tooltip"
            className="font-medium text-foreground tabular-nums"
          >
            {describeBucket(activeBucket, range, hydrated, isAgent)}
          </div>
        ) : (
          <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center justify-between gap-2 sm:contents">
              <span className="sm:order-1">{RANGE_START_LABEL[range]}</span>
              <span className="sm:order-3">Now</span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] sm:order-2">
              <span className="inline-flex items-center gap-1">
                <span
                  aria-hidden
                  className="size-2 rounded-xs bg-emerald-500"
                />
                100% up
              </span>
              <span className="inline-flex items-center gap-1">
                <span aria-hidden className="size-2 rounded-xs bg-amber-500" />
                Degraded
              </span>
              <span className="inline-flex items-center gap-1">
                <span aria-hidden className="size-2 rounded-xs bg-rose-500" />
                Down
              </span>
              <span className="inline-flex items-center gap-1">
                <span
                  aria-hidden
                  className="size-2 rounded-xs bg-neutral-300 dark:bg-neutral-700"
                />
                No data
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
