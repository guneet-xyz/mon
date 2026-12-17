import type { MonitorTile } from "@mon/config/schema"

import {
  getAgentReboots,
  getFirstCheck,
  getGithubCommitHistory,
  getLatencyStats,
  getRecentChecks,
  getSeries,
  getUptime,
  getUptimeRibbon,
  getWebsiteStatusBreakdown,
  type AgentRebootEvent,
  type GithubCommitSummary,
  type HistoryRange,
  type LatencyStats,
  type RecentCheck,
  type SeriesPoint,
  type Uptime,
  type UptimeRibbonBucket,
  type WebsiteStatusBucket,
} from "./history"
import { getIncidents, type Incident } from "./index"

export type MonitorOverviewMeta = {
  uptime: Uptime
  firstCheck: Date | null
  recentChecks: RecentCheck[]
}

export type MonitorRangeData = {
  range: HistoryRange
  series: SeriesPoint[] | null
  uptimeRibbon: UptimeRibbonBucket[]
  incidents: Incident[]
  latencyStats: LatencyStats | null
  statusBreakdown: WebsiteStatusBucket[] | null
  commitHistory: GithubCommitSummary[] | null
  reboots: AgentRebootEvent[] | null
}

// Range-independent monitor metadata (24h/7d/30d uptime ratios, oldest check
// in 30d for coverage caveats, and the latest 50 raw checks). Loaded once on
// SSR and NOT re-queried when the user switches history range.
export async function getMonitorOverviewMeta(
  type: MonitorTile["type"],
  key: string,
  intervalSeconds: number,
  now = new Date(),
): Promise<MonitorOverviewMeta> {
  const [uptime, firstCheck, recentChecks] = await Promise.all([
    getUptime(type, key, now, intervalSeconds),
    getFirstCheck(type, key, now),
    getRecentChecks(type, key),
  ])
  return { uptime, firstCheck, recentChecks }
}

// Range-dependent monitor telemetry (series, uptime ribbon, incidents, and
// type-specific aggregations). Never re-queries uptime or firstCheck.
export async function getMonitorRangeData(
  type: MonitorTile["type"],
  key: string,
  range: HistoryRange,
  intervalSeconds: number,
  now = new Date(),
): Promise<MonitorRangeData> {
  const [
    series,
    uptimeRibbon,
    incidents,
    latencyStats,
    statusBreakdown,
    commitHistory,
    reboots,
  ] = await Promise.all([
    getSeries(type, key, range, now),
    getUptimeRibbon(type, key, range, intervalSeconds, now),
    getIncidents(type, key, range, intervalSeconds, now),
    type === "host" || type === "website"
      ? getLatencyStats(type, key, range, now)
      : Promise.resolve(null),
    type === "website"
      ? getWebsiteStatusBreakdown(key, range, now)
      : Promise.resolve(null),
    type === "github"
      ? getGithubCommitHistory(key, range, now)
      : Promise.resolve(null),
    type === "agent" ? getAgentReboots(key, range, now) : Promise.resolve(null),
  ])

  return {
    range,
    series,
    uptimeRibbon,
    incidents,
    latencyStats,
    statusBreakdown,
    commitHistory,
    reboots,
  }
}
