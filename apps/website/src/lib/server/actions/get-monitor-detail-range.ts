"use server"

import { monitorIntervalSeconds, type MonitorTile } from "@mon/config"

import { getCachedConfig } from "@/lib/server/config-cache"
import {
  getMonitorRangeData,
  type MonitorRangeData,
} from "@/lib/server/monitors/detail"
import {
  isHistoryRange,
  type HistoryRange,
} from "@/lib/server/monitors/history"
import {
  findReachableMonitor,
  isMonitorType,
} from "@/lib/server/monitors/snapshot"

// Range-isolated server action for `/monitors/[type]/[key]`. Only queries
// range-dependent data (series, uptime ribbon, incidents, range stats) and
// enforces the same public reachability boundary as BoardSnapshot so ungrouped
// hidden alert-only monitors are never exposed.
export async function getMonitorDetailRange(
  type: MonitorTile["type"],
  dbKey: string,
  range: HistoryRange,
): Promise<MonitorRangeData | null> {
  if (!isMonitorType(type) || !isHistoryRange(range)) return null
  const board = await getCachedConfig()
  const config = findReachableMonitor(board, type, dbKey)
  if (!config) return null

  const intervalSeconds = monitorIntervalSeconds(board, config)
  return await getMonitorRangeData(type, dbKey, range, intervalSeconds)
}
