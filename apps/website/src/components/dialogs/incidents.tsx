"use client"

import dayjs from "dayjs"
import relativeTime from "dayjs/plugin/relativeTime"
import { useSyncExternalStore } from "react"

import { formatDuration } from "@/lib/client/format"
import type { Incident } from "@/lib/server/monitors"
import type { HistoryRange } from "@/lib/server/monitors/history"

dayjs.extend(relativeTime)

const emptySubscribe = () => () => undefined

const RANGE_LABEL: Record<HistoryRange, string> = {
  "24h": "24 hours",
  "7d": "7 days",
  "30d": "30 days",
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value)
}

function formatUtc(date: Date): string {
  return `${date.toISOString().slice(0, 19).replace("T", " ")} UTC`
}

export function Incidents({
  incidents,
  range,
}: {
  incidents: Incident[]
  range: HistoryRange
}) {
  const hydrated = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  )

  if (incidents.length === 0) {
    return (
      <div className="font-display text-neutral-600 dark:text-neutral-500">
        No incidents in the last {RANGE_LABEL[range]}.
      </div>
    )
  }

  return (
    <div className="p-2 sm:p-3">
      {incidents.map((incident, index) => {
        const start = toDate(incident.start)
        const end = toDate(incident.end)
        const duration = formatDuration(start, end)
        const summary = hydrated
          ? `Started ${dayjs(start).fromNow()} and lasted ${duration}`
          : `Lasted ${duration}`
        const rangeText = hydrated
          ? `${dayjs(start).format("YYYY-MM-DD HH:mm:ss")} - ${dayjs(end).format("YYYY-MM-DD HH:mm:ss")}`
          : `${formatUtc(start)} - ${formatUtc(end)}`

        return (
          <div
            key={`${start.getTime()}-${index}`}
            className="mb-2 flex flex-col gap-1 rounded-xl border border-red-200 bg-red-50 p-3.5 last:mb-0 dark:border-red-700/50 dark:bg-red-900/30"
          >
            <div className="flex flex-col justify-between gap-1 font-display text-sm text-neutral-600 sm:flex-row sm:items-center sm:gap-4 dark:text-neutral-400">
              <div className="text-left text-xs">{summary}</div>
              <div className="font-mono text-xs tabular-nums sm:text-right">
                {rangeText}
              </div>
            </div>
            <div className="text-left font-display text-sm text-red-900 dark:text-red-300">
              {incident.error}
            </div>
          </div>
        )
      })}
    </div>
  )
}
