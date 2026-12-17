import type { MonitorTile, PublicMonitorTile } from "@mon/config/schema"

import {
  formatBytes,
  formatLatency,
  formatPercent,
  formatSeconds,
} from "@/lib/client/format"
import { monitorState } from "@/lib/client/monitor-state"
import type { MonitorDetails } from "@/lib/server/monitors/details"
import type {
  BoardSnapshot,
  GroupTileInfo,
  MonitorTileInfo,
} from "@/lib/server/monitors/snapshot"
import type { LatestCheck, MonitorStatus } from "@/lib/server/monitors/status"
import {
  CERT_WARNING_DAYS,
  groupMessage,
  toneOf,
  USAGE_WARNING_PERCENT,
  type GroupSummary,
  type Tone,
} from "@/lib/tile-state"

const DAY_MS = 24 * 60 * 60 * 1000
const PASSED_CONCLUSIONS = new Set(["success", "neutral", "skipped"])
const FAILED_CONCLUSIONS = new Set(["failure", "timed_out", "action_required"])

export const MONITOR_TYPE_ORDER: MonitorTile["type"][] = [
  "host",
  "website",
  "container",
  "agent",
  "github",
]

export const MONITOR_TYPE_LABELS: Record<MonitorTile["type"], string> = {
  host: "Host",
  website: "Website",
  container: "Container",
  agent: "Machine",
  github: "GitHub",
}

export const TONE_PRIORITY: Record<Tone, number> = {
  down: 0,
  warning: 1,
  unknown: 2,
  ok: 3,
}

export type StatusFilter =
  "all" | "problems" | "down" | "warning" | "unknown" | "ok"

export type InlineMetric = {
  label?: string
  value: string
  emphasis?: "down" | "warning" | "muted"
}

export type MonitorGroupBadge = {
  key: string
  name: string
  path: string
}

export type GroupFilterOption = {
  key: string
  name: string
  path: string
  count: number
}

export type DetailsMonitorRow = {
  id: string
  type: MonitorTile["type"]
  key: string
  name: string
  target: string | null
  tone: Tone
  status: MonitorStatus
  stale: boolean
  lastCheck: LatestCheck | null
  checkedAge: string
  problem: string | null
  warnings: string[]
  metrics: InlineMetric[]
  groups: MonitorGroupBadge[]
  groupKeys: string[]
}

export type FleetCounts = {
  total: number
  down: number
  warning: number
  unknown: number
  ok: number
  problems: number
}

export type DetailsFilterState = {
  search: string
  status: StatusFilter
  type: MonitorTile["type"] | "all"
  group: string
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value)
}

export function monitorTarget(config: PublicMonitorTile): string | null {
  if (config.type === "host") return config.address
  if (config.type === "website") return config.url
  if (config.type === "container") return config.container_name
  if (config.type === "github") return config.repo
  return null
}

export function formatCheckedAge(
  lastCheck: LatestCheck | null,
  now: Date,
): string {
  if (!lastCheck) return "Never"
  const diffSec = Math.max(
    0,
    Math.floor((now.getTime() - toDate(lastCheck.timestamp).getTime()) / 1000),
  )
  if (diffSec < 5) return "just now"
  if (diffSec < 60) return `${diffSec}s ago`
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h ago`
  return `${Math.floor(diffSec / 86_400)}d ago`
}

export function formatUpdatedAge(generatedAt: Date, now: Date): string {
  const diffSec = Math.max(
    0,
    Math.floor((now.getTime() - generatedAt.getTime()) / 1000),
  )
  if (diffSec < 10) return "Updated just now"
  if (diffSec < 60) return `Updated ${diffSec}s ago`
  if (diffSec < 3600) return `Updated ${Math.floor(diffSec / 60)}m ago`
  return `Updated ${Math.floor(diffSec / 3600)}h ago`
}

export function formatInlineMetrics(
  details: MonitorDetails,
  now: Date,
): InlineMetric[] {
  const metrics: InlineMetric[] = []
  const push = (
    value: string | null,
    label?: string,
    emphasis?: InlineMetric["emphasis"],
  ) => {
    if (!value) return
    metrics.push({
      ...(label ? { label } : {}),
      value,
      ...(emphasis ? { emphasis } : {}),
    })
  }

  if (details.type === "host") {
    push(formatLatency(details.latency), "Latency")
    return metrics
  }

  if (details.type === "website") {
    if (details.statusCode !== null) {
      push(
        String(details.statusCode),
        "HTTP",
        details.statusCode >= 400 ? "down" : undefined,
      )
    }
    push(formatLatency(details.latency), "Latency")
    if (details.certExpiresAt) {
      const days = Math.floor(
        (toDate(details.certExpiresAt).getTime() - now.getTime()) / DAY_MS,
      )
      if (days < 0) {
        push("expired", "TLS", "warning")
      } else {
        push(
          `${days} d`,
          "TLS",
          days < CERT_WARNING_DAYS ? "warning" : undefined,
        )
      }
    }
    return metrics
  }

  if (details.type === "container") {
    if (details.state) {
      const stateText = details.health
        ? `${details.state} · ${details.health}`
        : details.state
      const emphasis =
        details.state !== "running"
          ? "down"
          : details.health === "unhealthy"
            ? "warning"
            : undefined
      push(stateText, undefined, emphasis)
    }
    if (details.state === "running") {
      push(formatPercent(details.cpu), "CPU")
      if (details.memory !== null) {
        const memText = details.memoryLimit
          ? `${formatBytes(details.memory)} / ${formatBytes(details.memoryLimit)}`
          : formatBytes(details.memory)
        push(memText, "MEM")
      }
    }
    if (details.restarts24h !== null && details.restarts24h > 0) {
      push(`${details.restarts24h}/24h`, "Restarts", "warning")
    }
    if (details.imageVersion) {
      push(details.imageVersion, "Image")
    }
    return metrics
  }

  if (details.type === "agent") {
    push(formatPercent(details.cpu), "CPU")
    if (details.memory !== null && details.memoryTotal) {
      const pct = (details.memory / details.memoryTotal) * 100
      push(
        `${formatBytes(details.memory)} / ${formatBytes(details.memoryTotal)}`,
        "MEM",
        pct >= USAGE_WARNING_PERCENT ? "warning" : undefined,
      )
    }
    if (details.disks.length > 0) {
      let worst = details.disks[0]!
      let worstPct = worst.total > 0 ? (worst.used / worst.total) * 100 : 0
      for (const disk of details.disks.slice(1)) {
        const pct = disk.total > 0 ? (disk.used / disk.total) * 100 : 0
        if (pct > worstPct) {
          worst = disk
          worstPct = pct
        }
      }
      push(
        `${worst.name}: ${formatPercent(worstPct)}`,
        "Disk",
        worstPct >= USAGE_WARNING_PERCENT ? "warning" : undefined,
      )
    }
    if (details.uptimeSeconds !== null) {
      push(formatSeconds(details.uptimeSeconds), "Up")
    }
    return metrics
  }

  if (details.type === "github") {
    const total = details.checks.length
    if (total === 0) return metrics
    const failed = details.checks.filter((check) =>
      FAILED_CONCLUSIONS.has(check.conclusion ?? ""),
    ).length
    const running = details.checks.filter(
      (check) => check.status !== "completed",
    ).length
    const passed = details.checks.filter(
      (check) =>
        check.status === "completed" &&
        PASSED_CONCLUSIONS.has(check.conclusion ?? ""),
    ).length

    if (failed > 0 || running > 0) {
      const parts: string[] = []
      if (failed > 0) parts.push(`${failed} failed`)
      if (running > 0) parts.push(`${running} running`)
      if (passed > 0) parts.push(`${passed} passed`)
      push(parts.join(" · "), undefined, failed > 0 ? "warning" : undefined)
    } else {
      push(`${passed}/${total} passed`)
    }
    return metrics
  }

  return metrics
}

function problemSummary(info: MonitorTileInfo, now: Date): string | null {
  const tone = toneOf(info.status, info.warnings.length)
  if (tone === "ok") return null
  if (tone === "warning") return info.warnings.join(" · ")
  return monitorState(info, info.config.type, now).message
}

function buildGroupHierarchy(groups: Record<string, GroupTileInfo>): {
  monitorBadges: Map<string, MonitorGroupBadge[]>
  monitorGroupKeys: Map<string, Set<string>>
  groupOptions: GroupFilterOption[]
} {
  const childGroupKeys = new Set<string>()
  for (const group of Object.values(groups)) {
    for (const member of group.members) {
      if (member.config.type === "group") {
        childGroupKeys.add(member.config.key)
      }
    }
  }

  const rootKeys = Object.keys(groups).filter((key) => !childGroupKeys.has(key))
  const startKeys = rootKeys.length > 0 ? rootKeys : Object.keys(groups)

  const monitorBadges = new Map<string, MonitorGroupBadge[]>()
  const monitorGroupKeys = new Map<string, Set<string>>()
  const groupPathByKey = new Map<string, string>()

  const visit = (
    groupKey: string,
    ancestorKeys: string[],
    ancestorNames: string[],
  ) => {
    const group = groups[groupKey]
    if (!group || ancestorKeys.includes(groupKey)) return

    const groupName = group.config.name ?? group.config.key
    const keys = [...ancestorKeys, groupKey]
    const names = [...ancestorNames, groupName]
    const path = names.join(" / ")

    if (!groupPathByKey.has(groupKey)) {
      groupPathByKey.set(groupKey, path)
    }

    for (const member of group.members) {
      if (member.config.type === "group") {
        visit(member.config.key, keys, names)
        continue
      }
      const monitorId = `${member.config.type}:${member.config.key}`
      let keySet = monitorGroupKeys.get(monitorId)
      if (!keySet) {
        keySet = new Set<string>()
        monitorGroupKeys.set(monitorId, keySet)
      }
      for (const k of keys) keySet.add(k)

      const badges = monitorBadges.get(monitorId) ?? []
      if (!badges.some((badge) => badge.path === path)) {
        badges.push({ key: groupKey, name: groupName, path })
        monitorBadges.set(monitorId, badges)
      }
    }
  }

  for (const key of startKeys) {
    visit(key, [], [])
  }
  // Cover any groups that might not have been reached from roots.
  for (const key of Object.keys(groups)) {
    if (!groupPathByKey.has(key)) {
      visit(key, [], [])
    }
  }

  const groupOptions: GroupFilterOption[] = Object.values(groups)
    .map((group) => ({
      key: group.config.key,
      name: group.config.name ?? group.config.key,
      path:
        groupPathByKey.get(group.config.key) ??
        group.config.name ??
        group.config.key,
      count: group.summary.total,
    }))
    .sort((a, b) =>
      a.path.localeCompare(b.path, undefined, { sensitivity: "base" }),
    )

  return { monitorBadges, monitorGroupKeys, groupOptions }
}

export function buildDetailsRows(
  snapshot: BoardSnapshot,
  now: Date = new Date(snapshot.generatedAt),
): {
  rows: DetailsMonitorRow[]
  counts: FleetCounts
  groupOptions: GroupFilterOption[]
  availableTypes: MonitorTile["type"][]
} {
  const { monitorBadges, monitorGroupKeys, groupOptions } = buildGroupHierarchy(
    snapshot.groups,
  )

  const counts: FleetCounts = {
    total: 0,
    down: 0,
    warning: 0,
    unknown: 0,
    ok: 0,
    problems: 0,
  }

  const presentTypes = new Set<MonitorTile["type"]>()
  const rows: DetailsMonitorRow[] = []

  for (const [id, info] of Object.entries(snapshot.monitors)) {
    const tone = toneOf(info.status, info.warnings.length)
    counts.total++
    counts[tone]++
    if (tone !== "ok") counts.problems++
    presentTypes.add(info.config.type)

    rows.push({
      id,
      type: info.config.type,
      key: info.config.key,
      name: info.config.name ?? info.config.key,
      target: monitorTarget(info.config),
      tone,
      status: info.status,
      stale: info.stale,
      lastCheck: info.lastCheck,
      checkedAge: formatCheckedAge(info.lastCheck, now),
      problem: problemSummary(info, now),
      warnings: info.warnings,
      metrics: formatInlineMetrics(info.details, now),
      groups: monitorBadges.get(id) ?? [],
      groupKeys: [...(monitorGroupKeys.get(id) ?? [])],
    })
  }

  rows.sort(
    (a, b) =>
      TONE_PRIORITY[a.tone] - TONE_PRIORITY[b.tone] ||
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
      a.key.localeCompare(b.key) ||
      a.type.localeCompare(b.type),
  )

  const availableTypes = MONITOR_TYPE_ORDER.filter((type) =>
    presentTypes.has(type),
  )

  return { rows, counts, groupOptions, availableTypes }
}

export function fleetHealthPill(counts: FleetCounts): {
  tone: Tone
  label: string
} {
  if (counts.total === 0) return { tone: "unknown", label: "No monitors" }
  if (counts.problems === 0) {
    return { tone: "ok", label: `All ${counts.total} up` }
  }
  const summary: GroupSummary = {
    total: counts.total,
    up: counts.ok + counts.warning,
    down: counts.down,
    unknown: counts.unknown,
    warnings: counts.warning,
  }
  const tone: Tone =
    counts.down > 0 ? "down" : counts.warning > 0 ? "warning" : "unknown"
  return { tone, label: groupMessage(summary) }
}

export function filterDetailsRows(
  rows: DetailsMonitorRow[],
  filters: DetailsFilterState,
): DetailsMonitorRow[] {
  const query = filters.search.trim().toLowerCase()

  return rows.filter((row) => {
    if (filters.status === "problems" && row.tone === "ok") return false
    if (
      filters.status !== "all" &&
      filters.status !== "problems" &&
      row.tone !== filters.status
    ) {
      return false
    }

    if (filters.type !== "all" && row.type !== filters.type) return false

    if (filters.group !== "all" && !row.groupKeys.includes(filters.group)) {
      return false
    }

    if (query.length > 0) {
      const haystacks = [
        row.name,
        row.key,
        row.type,
        MONITOR_TYPE_LABELS[row.type],
        row.target ?? "",
        row.problem ?? "",
        ...row.warnings,
        ...row.groups.flatMap((group) => [group.name, group.path, group.key]),
      ]
      if (!haystacks.some((text) => text.toLowerCase().includes(query))) {
        return false
      }
    }

    return true
  })
}

export type SiblingMonitor = {
  type: MonitorTile["type"]
  key: string
  name: string
  status: MonitorStatus
  warning: boolean
  tone: Tone
}

export type MonitorGroupContext = {
  breadcrumbs: MonitorGroupBadge[]
  primaryGroup: MonitorGroupBadge | null
  siblings: SiblingMonitor[]
}

// Resolves group breadcrumb path(s) and same-group sibling monitors for a
// monitor detail page from the already-loaded BoardSnapshot.
export function getMonitorGroupContext(
  snapshot: BoardSnapshot,
  type: MonitorTile["type"],
  key: string,
): MonitorGroupContext {
  const { monitorBadges } = buildGroupHierarchy(snapshot.groups)
  const monitorId = `${type}:${key}`
  const breadcrumbs = monitorBadges.get(monitorId) ?? []
  const primaryGroup = breadcrumbs[0] ?? null
  if (!primaryGroup) {
    return { breadcrumbs: [], primaryGroup: null, siblings: [] }
  }

  const group = snapshot.groups[primaryGroup.key]
  if (!group) {
    return { breadcrumbs, primaryGroup, siblings: [] }
  }

  const siblings: SiblingMonitor[] = []
  for (const member of group.members) {
    if (member.config.type === "group") continue
    const memberId = `${member.config.type}:${member.config.key}`
    const info = snapshot.monitors[memberId]
    const status = info?.status ?? member.status
    const warning = (info?.warnings.length ?? 0) > 0
    siblings.push({
      type: member.config.type,
      key: member.config.key,
      name: member.config.name ?? member.config.key,
      status,
      warning,
      tone: toneOf(status, warning ? 1 : 0),
    })
  }

  return { breadcrumbs, primaryGroup, siblings }
}
