"use server"

import { monitorIntervalSeconds } from "@mon/config"
import type { MonitorTile } from "@mon/config/schema"

import { getCachedConfig } from "@/lib/server/config-cache"
import { getIncidents } from "@/lib/server/monitors"
import {
  getFirstCheck,
  getSeries,
  getUptime,
  isHistoryRange,
  type HistoryRange,
} from "@/lib/server/monitors/history"
import {
  findReachableMonitor,
  isMonitorType,
} from "@/lib/server/monitors/snapshot"

// History for a monitor's dialog. Only answers for grid-reachable monitors in
// this board's config.
export async function getMonitorHistory(
  type: MonitorTile["type"],
  dbKey: string,
  range: HistoryRange,
) {
  if (!isMonitorType(type) || !isHistoryRange(range)) return null
  const board = await getCachedConfig()
  const config = findReachableMonitor(board, type, dbKey)
  if (!config) return null
  const intervalSeconds = monitorIntervalSeconds(board, config)
  const now = new Date()

  const [series, uptime, incidents, firstCheck] = await Promise.all([
    getSeries(type, dbKey, range, now),
    getUptime(type, dbKey, now, intervalSeconds),
    getIncidents(type, dbKey, range, intervalSeconds, now),
    getFirstCheck(type, dbKey, now),
  ])
  return { series, uptime, incidents, firstCheck }
}
