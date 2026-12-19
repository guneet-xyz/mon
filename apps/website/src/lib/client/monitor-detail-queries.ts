import { keepPreviousData, queryOptions } from "@tanstack/react-query"

import type { MonitorTile } from "@mon/config/schema"

import type {
  MonitorOverviewMeta,
  MonitorRangeData,
} from "@/lib/server/monitors/detail"
import type { HistoryRange } from "@/lib/server/monitors/history"

export const MONITOR_DETAIL_STALE_TIME_MS = 60_000

// Range-independent metadata (24h/7d/30d uptime, firstCheck, recent checks).
// Disables QueryProvider's global 60 s refetchInterval, window-focus, and
// reconnect refetches so refreshes stay coordinated solely through
// BoardSnapshot updates.
export function monitorDetailMetaQueryOptions({
  type,
  dbKey,
  initialMeta,
  initialDataUpdatedAt,
  queryFn,
}: {
  type: MonitorTile["type"]
  dbKey: string
  initialMeta: MonitorOverviewMeta
  initialDataUpdatedAt: number
  queryFn: () => Promise<MonitorOverviewMeta | null>
}) {
  return queryOptions({
    queryKey: ["monitor-detail-meta", type, dbKey] as const,
    queryFn,
    initialData: initialMeta,
    initialDataUpdatedAt,
    staleTime: MONITOR_DETAIL_STALE_TIME_MS,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}

// Range-isolated query for `/monitors/[type]/[key]` (series, uptime ribbon,
// incidents, range stats). Switching 24h / 7d / 30d only fetches range data,
// while periodic, focus, and reconnect refreshes remain coordinated solely
// through BoardSnapshot updates.
export function monitorDetailRangeQueryOptions({
  type,
  dbKey,
  range,
  initialRangeData,
  initialDataUpdatedAt,
  queryFn,
}: {
  type: MonitorTile["type"]
  dbKey: string
  range: HistoryRange
  initialRangeData: MonitorRangeData
  initialDataUpdatedAt: number
  queryFn: () => Promise<MonitorRangeData | null>
}) {
  const isInitialRange = range === initialRangeData.range
  return queryOptions({
    queryKey: ["monitor-detail-range", type, dbKey, range] as const,
    queryFn,
    initialData: isInitialRange ? initialRangeData : undefined,
    initialDataUpdatedAt: isInitialRange ? initialDataUpdatedAt : undefined,
    placeholderData: keepPreviousData,
    staleTime: MONITOR_DETAIL_STALE_TIME_MS,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}
