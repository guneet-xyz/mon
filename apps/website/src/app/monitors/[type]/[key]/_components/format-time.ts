import dayjs from "dayjs"

import type { HistoryRange } from "@/lib/server/monitors/history"

export function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value)
}

// Hydration-safe exact timestamp: deterministic UTC during SSR & hydration,
// user's local timezone once hydrated in the browser.
export function formatExactTimestamp(
  value: Date | string,
  hydrated: boolean,
): string {
  const date = toDate(value)
  if (!hydrated) {
    return `${date.toISOString().slice(0, 19).replace("T", " ")} UTC`
  }
  return dayjs(date).format("YYYY-MM-DD HH:mm:ss")
}

export function formatExactDate(
  value: Date | string,
  hydrated: boolean,
): string {
  const date = toDate(value)
  if (!hydrated) {
    return date.toISOString().slice(0, 10)
  }
  return dayjs(date).format("YYYY-MM-DD")
}

export function formatBucketWindow(
  startValue: Date | string,
  endValue: Date | string,
  range: HistoryRange,
  hydrated: boolean,
): string {
  const start = toDate(startValue)
  const end = toDate(endValue)
  if (!hydrated) {
    const s = start.toISOString().slice(0, 16).replace("T", " ")
    const e = end.toISOString().slice(11, 16)
    return `${s} – ${e} UTC`
  }
  if (range === "24h") {
    return `${dayjs(start).format("MMM D, HH:mm")} – ${dayjs(end).format("HH:mm")}`
  }
  return `${dayjs(start).format("MMM D HH:mm")} – ${dayjs(end).format("MMM D HH:mm")}`
}
