"use server"

import { monitorIntervalSeconds, type MonitorTile } from "@mon/config"

import { getCachedConfig } from "@/lib/server/config-cache"
import {
  getMonitorOverviewMeta,
  type MonitorOverviewMeta,
} from "@/lib/server/monitors/detail"
import {
  findReachableMonitor,
  isMonitorType,
} from "@/lib/server/monitors/snapshot"

// Range-independent metadata action (24h/7d/30d uptime, firstCheck, latest 50
// recent checks). Used only on explicit refresh; never called on range switch.
export async function getMonitorDetailMeta(
  type: MonitorTile["type"],
  dbKey: string,
): Promise<MonitorOverviewMeta | null> {
  if (!isMonitorType(type)) return null
  const board = await getCachedConfig()
  const config = findReachableMonitor(board, type, dbKey)
  if (!config) return null

  const intervalSeconds = monitorIntervalSeconds(board, config)
  return await getMonitorOverviewMeta(type, dbKey, intervalSeconds)
}
