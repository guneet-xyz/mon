import { QueryClient, QueryObserver } from "@tanstack/react-query"
import { describe, expect, test } from "bun:test"

import {
  MONITOR_DETAIL_STALE_TIME_MS,
  monitorDetailMetaQueryOptions,
  monitorDetailRangeQueryOptions,
} from "@/lib/client/monitor-detail-queries"
import type {
  MonitorOverviewMeta,
  MonitorRangeData,
} from "@/lib/server/monitors/detail"

const INITIAL_META: MonitorOverviewMeta = {
  uptime: { "24h": 100, "7d": 99.9, "30d": 99.8 },
  firstCheck: new Date("2026-01-01T00:00:00.000Z"),
  recentChecks: [],
}

const INITIAL_RANGE_DATA: MonitorRangeData = {
  range: "24h",
  series: [],
  uptimeRibbon: [],
  incidents: [],
  latencyStats: null,
  statusBreakdown: null,
  commitHistory: null,
  reboots: null,
}

function createProviderLikeQueryClient(refetchInterval = 60_000) {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        refetchInterval,
        refetchOnWindowFocus: true,
      },
    },
  })
}

describe("monitorDetail query options", () => {
  test("overrides QueryProvider global refetchInterval, focus, and reconnect defaults", () => {
    const queryClient = createProviderLikeQueryClient(60_000)
    const now = Date.now()

    const metaDefaults = queryClient.defaultQueryOptions(
      monitorDetailMetaQueryOptions({
        type: "website",
        dbKey: "site-a",
        initialMeta: INITIAL_META,
        initialDataUpdatedAt: now,
        queryFn: async () => INITIAL_META,
      }),
    )

    expect(metaDefaults.refetchInterval).toBe(false)
    expect(metaDefaults.refetchOnWindowFocus).toBe(false)
    expect(metaDefaults.refetchOnReconnect).toBe(false)
    expect(metaDefaults.staleTime).toBe(MONITOR_DETAIL_STALE_TIME_MS)

    for (const range of ["24h", "7d", "30d"] as const) {
      const rangeDefaults = queryClient.defaultQueryOptions(
        monitorDetailRangeQueryOptions({
          type: "website",
          dbKey: "site-a",
          range,
          initialRangeData: INITIAL_RANGE_DATA,
          initialDataUpdatedAt: now,
          queryFn: async () => ({ ...INITIAL_RANGE_DATA, range }),
        }),
      )

      expect(rangeDefaults.refetchInterval).toBe(false)
      expect(rangeDefaults.refetchOnWindowFocus).toBe(false)
      expect(rangeDefaults.refetchOnReconnect).toBe(false)
      expect(rangeDefaults.staleTime).toBe(MONITOR_DETAIL_STALE_TIME_MS)
      expect(rangeDefaults.initialData).toEqual(
        range === "24h" ? INITIAL_RANGE_DATA : undefined,
      )
      expect(rangeDefaults.initialDataUpdatedAt).toBe(
        range === "24h" ? now : undefined,
      )
    }

    queryClient.clear()
  })

  test("does not fire initial or periodic interval refetches even when QueryClient sets a global refetchInterval", async () => {
    const queryClient = createProviderLikeQueryClient(20)
    const now = Date.now()
    let metaFetches = 0
    let rangeFetches = 0

    const metaObserver = new QueryObserver(
      queryClient,
      monitorDetailMetaQueryOptions({
        type: "website",
        dbKey: "site-a",
        initialMeta: INITIAL_META,
        initialDataUpdatedAt: now,
        queryFn: async () => {
          metaFetches++
          return INITIAL_META
        },
      }),
    )

    const rangeObserver = new QueryObserver(
      queryClient,
      monitorDetailRangeQueryOptions({
        type: "website",
        dbKey: "site-a",
        range: "24h",
        initialRangeData: INITIAL_RANGE_DATA,
        initialDataUpdatedAt: now,
        queryFn: async () => {
          rangeFetches++
          return INITIAL_RANGE_DATA
        },
      }),
    )

    const unsubMeta = metaObserver.subscribe(() => undefined)
    const unsubRange = rangeObserver.subscribe(() => undefined)

    try {
      // Wait well past the QueryClient's 20 ms default refetchInterval.
      await new Promise((resolve) => setTimeout(resolve, 90))
      expect(metaFetches).toBe(0)
      expect(rangeFetches).toBe(0)

      // Switching range fetches only the new range once and never schedules a
      // periodic interval timer or re-fetches range-independent metadata.
      rangeObserver.setOptions(
        monitorDetailRangeQueryOptions({
          type: "website",
          dbKey: "site-a",
          range: "7d",
          initialRangeData: INITIAL_RANGE_DATA,
          initialDataUpdatedAt: now,
          queryFn: async () => {
            rangeFetches++
            return { ...INITIAL_RANGE_DATA, range: "7d" }
          },
        }),
      )

      await new Promise((resolve) => setTimeout(resolve, 90))
      expect(metaFetches).toBe(0)
      expect(rangeFetches).toBe(1)

      // Explicit BoardSnapshot-coordinated refetch executes each query once.
      await Promise.all([metaObserver.refetch(), rangeObserver.refetch()])
      expect(metaFetches).toBe(1)
      expect(rangeFetches).toBe(2)

      // No subsequent automatic interval fetches occur after explicit refetch.
      await new Promise((resolve) => setTimeout(resolve, 90))
      expect(metaFetches).toBe(1)
      expect(rangeFetches).toBe(2)
    } finally {
      unsubMeta()
      unsubRange()
      queryClient.clear()
    }
  })
})
