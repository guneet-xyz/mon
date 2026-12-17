import {
  getGroupMembers,
  isMonitorTile,
  isTileOnGrid,
  monitorIntervalSeconds,
  toPublicConfig,
  toPublicTile,
  type Config,
  type GroupTile,
  type MonitorTile,
  type PublicConfig,
  type PublicMonitorTile,
} from "@mon/config"
import { sql } from "@mon/db/drizzle"
import {
  containerPings,
  githubCheckRun,
  githubPings,
  hostPings,
  systemPings,
  websitePings,
  type SystemDisk,
} from "@mon/db/schema"

import {
  ConfigUnavailableError,
  getConfigState,
  type ConfigLoadError,
} from "@/lib/server/config-cache"
import { db } from "@/lib/server/db"
import {
  groupTone,
  summarize,
  toneOf,
  type GroupSummary,
  type Tone,
} from "@/lib/tile-state"

import {
  monitorWarnings,
  type GithubCheckRunSummary,
  type MonitorDetails,
} from "./details"
import { isStale, statusFromCheck } from "./index"
import { groupStatus, type LatestCheck, type MonitorStatus } from "./status"

const DAY_MS = 24 * 60 * 60 * 1000

export type ConfigErrorSummary = {
  summary: string
  since: string
}

export type MonitorTileInfo<
  T extends MonitorTile["type"] = MonitorTile["type"],
> = {
  status: MonitorStatus
  lastCheck: LatestCheck | null
  stale: boolean
  details: MonitorDetails
  warnings: string[]
  config: PublicMonitorTile & { type: T }
}

export type GroupMemberInfo = {
  config: ReturnType<typeof toPublicTile<MonitorTile | GroupTile>>
  status: MonitorStatus
  tone: Tone
  summary: GroupSummary
}

export type GroupTileInfo = {
  config: ReturnType<typeof toPublicTile<GroupTile>>
  status: MonitorStatus
  tone: Tone
  summary: GroupSummary
  members: GroupMemberInfo[]
}

export type BoardSnapshot = {
  config: PublicConfig
  configError: ConfigErrorSummary | null
  // Keyed by `${type}:${key}` so tiles of different types may share a key.
  monitors: Record<string, MonitorTileInfo>
  // Keyed by group `key` (groups have unique keys enforced by ConfigSchema).
  groups: Record<string, GroupTileInfo>
  generatedAt: string
}

export const MONITOR_TYPES = [
  "host",
  "website",
  "container",
  "agent",
  "github",
] as const

export function isMonitorType(value: unknown): value is MonitorTile["type"] {
  return (
    typeof value === "string" &&
    (MONITOR_TYPES as readonly string[]).includes(value)
  )
}

export function monitorSnapshotKey(
  type: MonitorTile["type"],
  key: string,
): string {
  return `${type}:${key}`
}

function toNumberOrNull(
  value: string | number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null
  return typeof value === "number" ? value : Number(value)
}

function textArray(keys: string[]) {
  return sql`array[${sql.join(
    keys.map((key) => sql`${key}`),
    sql`, `,
  )}]::text[]`
}

type HostRow = {
  key: string
  timestamp: Date | string
  error: string | null
  latency: number | null
}

type WebsiteRow = {
  key: string
  timestamp: Date | string
  error: string | null
  latency: number | null
  status_code: number | null
  redirect_location: string | null
  cert_expires_at: Date | string | null
}

type ContainerLatestRow = {
  key: string
  timestamp: Date | string
  error: string | null
  state: string | null
  health: string | null
  restart_count: number | null
  started_at: Date | string | null
  exit_code: number | null
  oom_killed: boolean | null
  image: string | null
  image_version: string | null
  cpu_percent: number | null
  memory_bytes: string | number | null
  memory_limit_bytes: string | number | null
}

type ContainerBaselineRow = {
  key: string
  restart_count: number
}

type AgentRow = {
  key: string
  timestamp: Date | string
  error: string | null
  cpu_percent: number | null
  memory_bytes: string | number | null
  memory_total_bytes: string | number | null
  uptime_seconds: number | null
  disks: SystemDisk[] | null
}

type GithubRow = {
  key: string
  timestamp: Date | string
  error: string | null
  commit_hash: string | null
  run_name: string | null
  run_status: string | null
  run_conclusion: string | null
  run_details_url: string | null
  run_started_at: Date | string | null
  run_completed_at: Date | string | null
}

export function buildBatchedHostQuery(keys: string[]) {
  return sql`
    select
      k.key as key,
      p.timestamp as timestamp,
      p.error as error,
      p.latency as latency
    from unnest(${textArray(keys)}) as k(key)
    cross join lateral (
      select
        ${hostPings.timestamp} as timestamp,
        ${hostPings.error} as error,
        ${hostPings.latency} as latency
      from ${hostPings}
      where ${hostPings.key} = k.key
      order by ${hostPings.timestamp} desc
      limit 1
    ) as p`
}

export function buildBatchedWebsiteQuery(keys: string[]) {
  return sql`
    select
      k.key as key,
      p.timestamp as timestamp,
      p.error as error,
      p.latency as latency,
      p.status_code as status_code,
      p.redirect_location as redirect_location,
      p.cert_expires_at as cert_expires_at
    from unnest(${textArray(keys)}) as k(key)
    cross join lateral (
      select
        ${websitePings.timestamp} as timestamp,
        ${websitePings.error} as error,
        ${websitePings.latency} as latency,
        ${websitePings.statusCode} as status_code,
        ${websitePings.redirectLocation} as redirect_location,
        ${websitePings.certExpiresAt} as cert_expires_at
      from ${websitePings}
      where ${websitePings.key} = k.key
      order by ${websitePings.timestamp} desc
      limit 1
    ) as p`
}

export function buildBatchedContainerLatestQuery(keys: string[]) {
  return sql`
    select
      k.key as key,
      p.timestamp as timestamp,
      p.error as error,
      p.state as state,
      p.health as health,
      p.restart_count as restart_count,
      p.started_at as started_at,
      p.exit_code as exit_code,
      p.oom_killed as oom_killed,
      p.image as image,
      p.image_version as image_version,
      p.cpu_percent as cpu_percent,
      p.memory_bytes as memory_bytes,
      p.memory_limit_bytes as memory_limit_bytes
    from unnest(${textArray(keys)}) as k(key)
    cross join lateral (
      select
        ${containerPings.timestamp} as timestamp,
        ${containerPings.error} as error,
        ${containerPings.state} as state,
        ${containerPings.health} as health,
        ${containerPings.restartCount} as restart_count,
        ${containerPings.startedAt} as started_at,
        ${containerPings.exitCode} as exit_code,
        ${containerPings.oomKilled} as oom_killed,
        ${containerPings.image} as image,
        ${containerPings.imageVersion} as image_version,
        ${containerPings.cpuPercent} as cpu_percent,
        ${containerPings.memoryBytes} as memory_bytes,
        ${containerPings.memoryLimitBytes} as memory_limit_bytes
      from ${containerPings}
      where ${containerPings.key} = k.key
      order by ${containerPings.timestamp} desc
      limit 1
    ) as p`
}

export function buildBatchedContainerRestartBaselineQuery(
  keys: string[],
  cutoff: Date,
) {
  const cutoffIso = cutoff.toISOString()
  return sql`
    select
      k.key as key,
      p.restart_count as restart_count
    from unnest(${textArray(keys)}) as k(key)
    cross join lateral (
      select ${containerPings.restartCount} as restart_count
      from ${containerPings}
      where ${containerPings.key} = k.key
        and ${containerPings.restartCount} is not null
        and ${containerPings.timestamp} >= ${cutoffIso}::timestamptz
      order by ${containerPings.timestamp} asc
      limit 1
    ) as p`
}

export function buildBatchedAgentQuery(keys: string[]) {
  return sql`
    select
      k.key as key,
      p.timestamp as timestamp,
      p.error as error,
      p.cpu_percent as cpu_percent,
      p.memory_bytes as memory_bytes,
      p.memory_total_bytes as memory_total_bytes,
      p.uptime_seconds as uptime_seconds,
      p.disks as disks
    from unnest(${textArray(keys)}) as k(key)
    cross join lateral (
      select
        ${systemPings.timestamp} as timestamp,
        ${systemPings.error} as error,
        ${systemPings.cpuPercent} as cpu_percent,
        ${systemPings.memoryBytes} as memory_bytes,
        ${systemPings.memoryTotalBytes} as memory_total_bytes,
        ${systemPings.uptimeSeconds} as uptime_seconds,
        ${systemPings.disks} as disks
      from ${systemPings}
      where ${systemPings.key} = k.key
      order by ${systemPings.timestamp} desc
      limit 1
    ) as p`
}

// Batched equivalent of buildLatestGithubPingAndRunsQuery() in ./github.ts:
// for every configured GitHub monitor key, probes its latest ping via
// github_ping_key_timestamp_idx, bounds the scan to the last two distinct poll
// timestamps for that (key, commit_hash) via
// github_ping_key_commit_timestamp_idx, and keeps the newest check run per
// (key, name).
export function buildBatchedGithubQuery(keys: string[]) {
  return sql`
    with latest_ping as (
      select
        k.key as key,
        p.timestamp as timestamp,
        p.error as error,
        p.commit_hash as commit_hash
      from unnest(${textArray(keys)}) as k(key)
      cross join lateral (
        select
          gp.timestamp as timestamp,
          gp.error as error,
          gp.commit_hash as commit_hash
        from ${githubPings} as gp
        where gp.key = k.key
        order by gp.timestamp desc
        limit 1
      ) as p
    ),
    poll_window as (
      select
        lp.key as key,
        lp.timestamp as timestamp,
        lp.error as error,
        lp.commit_hash as commit_hash,
        coalesce(
          (
            select p.timestamp
            from ${githubPings} as p
            where lp.commit_hash is not null
              and p.key = lp.key
              and p.commit_hash = lp.commit_hash
              and p.timestamp < lp.timestamp
            order by p.timestamp desc
            limit 1
          ),
          lp.timestamp
        ) as min_timestamp
      from latest_ping as lp
    ),
    recent_runs as (
      select
        pw.key as key,
        r.id as check_run_id,
        p.timestamp as timestamp,
        max(p.timestamp) over (partition by pw.key, r.name) as latest_timestamp
      from poll_window as pw
      inner join ${githubPings} as p
        on p.key = pw.key
        and p.commit_hash = pw.commit_hash
        and p.timestamp >= pw.min_timestamp
        and p.timestamp <= pw.timestamp
      inner join ${githubCheckRun} as r
        on r.id = p.check_run_id
    ),
    latest_run_ids as (
      select distinct
        key,
        check_run_id as id
      from recent_runs
      where timestamp = latest_timestamp
    )
    select
      pw.key as key,
      pw.timestamp as timestamp,
      pw.error as error,
      pw.commit_hash as commit_hash,
      r.name as run_name,
      r.status as run_status,
      r.conclusion as run_conclusion,
      r.details_url as run_details_url,
      r.started_at as run_started_at,
      r.completed_at as run_completed_at
    from poll_window as pw
    left join latest_run_ids as lr
      on lr.key = pw.key
    left join ${githubCheckRun} as r
      on r.id = lr.id
    order by pw.key asc, r.name asc, r.id asc`
}

async function fetchHostRows(keys: string[]): Promise<Map<string, HostRow>> {
  if (keys.length === 0) return new Map()
  const rows = await db.execute<HostRow>(buildBatchedHostQuery(keys))
  return new Map(rows.map((row) => [row.key, row]))
}

async function fetchWebsiteRows(
  keys: string[],
): Promise<Map<string, WebsiteRow>> {
  if (keys.length === 0) return new Map()
  const rows = await db.execute<WebsiteRow>(buildBatchedWebsiteQuery(keys))
  return new Map(rows.map((row) => [row.key, row]))
}

async function fetchContainerRows(
  keys: string[],
  now: Date,
): Promise<{
  latest: Map<string, ContainerLatestRow>
  baseline: Map<string, number>
}> {
  if (keys.length === 0) return { latest: new Map(), baseline: new Map() }
  const cutoff = new Date(now.getTime() - DAY_MS)
  const [latestRows, baselineRows] = await Promise.all([
    db.execute<ContainerLatestRow>(buildBatchedContainerLatestQuery(keys)),
    db.execute<ContainerBaselineRow>(
      buildBatchedContainerRestartBaselineQuery(keys, cutoff),
    ),
  ])
  return {
    latest: new Map(latestRows.map((row) => [row.key, row])),
    baseline: new Map(baselineRows.map((row) => [row.key, row.restart_count])),
  }
}

async function fetchAgentRows(keys: string[]): Promise<Map<string, AgentRow>> {
  if (keys.length === 0) return new Map()
  const rows = await db.execute<AgentRow>(buildBatchedAgentQuery(keys))
  return new Map(rows.map((row) => [row.key, row]))
}

type GithubCheckData = {
  lastCheck: LatestCheck
  commitHash: string | null
  checks: GithubCheckRunSummary[]
}

async function fetchGithubRows(
  keys: string[],
): Promise<Map<string, GithubCheckData>> {
  if (keys.length === 0) return new Map()
  const rows = await db.execute<GithubRow>(buildBatchedGithubQuery(keys))
  const byKey = new Map<string, GithubCheckData>()
  for (const row of rows) {
    let entry = byKey.get(row.key)
    if (!entry) {
      entry = {
        lastCheck: { timestamp: new Date(row.timestamp), error: row.error },
        commitHash: row.commit_hash,
        checks: [],
      }
      byKey.set(row.key, entry)
    }
    if (row.run_name !== null && row.run_status !== null) {
      entry.checks.push({
        name: row.run_name,
        status: row.run_status,
        conclusion: row.run_conclusion,
        detailsUrl: row.run_details_url,
        startedAt: row.run_started_at ? new Date(row.run_started_at) : null,
        completedAt: row.run_completed_at
          ? new Date(row.run_completed_at)
          : null,
      })
    }
  }
  return byKey
}

function buildMonitorState(
  config: Config,
  tile: MonitorTile,
  lastCheck: LatestCheck | null,
  details: MonitorDetails,
  now: Date,
): MonitorTileInfo {
  const intervalSeconds = monitorIntervalSeconds(config, tile)
  return {
    status: statusFromCheck(tile.type, lastCheck, intervalSeconds, now),
    lastCheck,
    stale: isStale(lastCheck, intervalSeconds, now),
    details,
    warnings: monitorWarnings(details, now),
    config: toPublicTile(tile),
  }
}

// Walks from on-grid tiles through group membership transitively so only
// monitors and groups reachable on the public board are queried and returned.
// Ungrouped `hidden = true` monitors (e.g. alert-only) and unreachable
// `hidden = true` groups are excluded from DB queries and BoardSnapshot.
export function collectReachableBoardTiles(config: Config): {
  monitors: MonitorTile[]
  groups: GroupTile[]
} {
  const reachableMonitors = new Map<string, MonitorTile>()
  const reachableGroups = new Map<string, GroupTile>()

  const visit = (tile: MonitorTile | GroupTile) => {
    if (tile.type === "group") {
      if (reachableGroups.has(tile.key)) return
      reachableGroups.set(tile.key, tile)
      for (const member of getGroupMembers(config, tile)) {
        visit(member)
      }
      return
    }
    const id = monitorSnapshotKey(tile.type, tile.key)
    // Match findMonitor() first-match semantics if duplicate (type, key) exist.
    if (!reachableMonitors.has(id)) {
      reachableMonitors.set(id, tile)
    }
  }

  for (const tile of config.tiles) {
    if (!isTileOnGrid(config, tile)) continue
    if (isMonitorTile(tile) || tile.type === "group") {
      visit(tile)
    }
  }

  return {
    monitors: [...reachableMonitors.values()],
    groups: [...reachableGroups.values()],
  }
}

export function findReachableMonitor<T extends MonitorTile["type"]>(
  config: Config,
  type: T,
  key: string,
): Extract<MonitorTile, { type: T }> | undefined {
  const { monitors } = collectReachableBoardTiles(config)
  return monitors.find((tile) => tile.type === type && tile.key === key) as
    Extract<MonitorTile, { type: T }> | undefined
}

function computeGroupRollups(
  config: Config,
  reachableGroups: GroupTile[],
  monitors: Record<string, MonitorTileInfo>,
): Record<string, GroupTileInfo> {
  // The distinct monitors in a group, nested groups included. The schema
  // rejects cycles.
  const monitorsIn = (tile: MonitorTile | GroupTile): MonitorTile[] => {
    if (tile.type !== "group") return [tile]
    const seen = new Map<string, MonitorTile>()
    for (const member of getGroupMembers(config, tile)) {
      for (const monitor of monitorsIn(member)) {
        seen.set(monitorSnapshotKey(monitor.type, monitor.key), monitor)
      }
    }
    return [...seen.values()]
  }

  const summaryOf = (
    tile: MonitorTile | GroupTile,
  ): { status: MonitorStatus; tone: Tone; summary: GroupSummary } => {
    const results = monitorsIn(tile).map((monitor) => {
      const info = monitors[monitorSnapshotKey(monitor.type, monitor.key)]
      return {
        status: info?.status ?? "unknown",
        warnings: info?.warnings.length ?? 0,
      }
    })
    const summary = summarize(results)
    if (tile.type !== "group") {
      const [result] = results
      return {
        status: result!.status,
        tone: toneOf(result!.status, result!.warnings),
        summary,
      }
    }
    return {
      status: groupStatus(results.map((result) => result.status)),
      tone: groupTone(summary),
      summary,
    }
  }

  const groups: Record<string, GroupTileInfo> = {}
  for (const tile of reachableGroups) {
    groups[tile.key] = {
      config: toPublicTile(tile),
      ...summaryOf(tile),
      members: getGroupMembers(config, tile).map((member) => ({
        config: toPublicTile(member),
        ...summaryOf(member),
      })),
    }
  }
  return groups
}

// Builds the entire public board snapshot in O(1) batched SQL queries (at most
// 1 query per non-empty monitor type + 1 batched 24h baseline query for
// containers) and computes all group rollups atomically in memory.
export async function buildBoardSnapshot(
  config: Config,
  error: ConfigLoadError | null,
  now = new Date(),
): Promise<BoardSnapshot> {
  const { monitors: monitorTiles, groups: reachableGroups } =
    collectReachableBoardTiles(config)

  const uniqueKeys = (type: MonitorTile["type"]): string[] => [
    ...new Set(
      monitorTiles.filter((tile) => tile.type === type).map((tile) => tile.key),
    ),
  ]

  const [hostRows, websiteRows, containerRows, agentRows, githubRows] =
    await Promise.all([
      fetchHostRows(uniqueKeys("host")),
      fetchWebsiteRows(uniqueKeys("website")),
      fetchContainerRows(uniqueKeys("container"), now),
      fetchAgentRows(uniqueKeys("agent")),
      fetchGithubRows(uniqueKeys("github")),
    ])

  const monitors: Record<string, MonitorTileInfo> = {}

  for (const tile of monitorTiles) {
    const id = monitorSnapshotKey(tile.type, tile.key)
    // Match findMonitor() first-match semantics if duplicate (type, key) exist.
    if (id in monitors) continue

    if (tile.type === "host") {
      const row = hostRows.get(tile.key)
      const lastCheck = row
        ? { timestamp: new Date(row.timestamp), error: row.error }
        : null
      monitors[id] = buildMonitorState(
        config,
        tile,
        lastCheck,
        { type: "host", latency: row?.latency ?? null },
        now,
      )
      continue
    }

    if (tile.type === "website") {
      const row = websiteRows.get(tile.key)
      const lastCheck = row
        ? { timestamp: new Date(row.timestamp), error: row.error }
        : null
      monitors[id] = buildMonitorState(
        config,
        tile,
        lastCheck,
        {
          type: "website",
          latency: row?.latency ?? null,
          statusCode: row?.status_code ?? null,
          redirectLocation: row?.redirect_location ?? null,
          certExpiresAt: row?.cert_expires_at
            ? new Date(row.cert_expires_at)
            : null,
        },
        now,
      )
      continue
    }

    if (tile.type === "container") {
      const row = containerRows.latest.get(tile.key)
      const lastCheck = row
        ? { timestamp: new Date(row.timestamp), error: row.error }
        : null
      const latest = row?.restart_count ?? null
      const first = containerRows.baseline.get(tile.key) ?? null
      monitors[id] = buildMonitorState(
        config,
        tile,
        lastCheck,
        {
          type: "container",
          state: row?.state ?? null,
          health: row?.health ?? null,
          restartCount: latest,
          // A recreated container starts counting from 0 again.
          restarts24h:
            latest !== null && first !== null && latest >= first
              ? latest - first
              : null,
          startedAt: row?.started_at ? new Date(row.started_at) : null,
          exitCode: row?.exit_code ?? null,
          oomKilled: row?.oom_killed ?? null,
          image: row?.image ?? null,
          imageVersion: row?.image_version ?? null,
          cpu: row?.cpu_percent ?? null,
          memory: toNumberOrNull(row?.memory_bytes),
          memoryLimit: toNumberOrNull(row?.memory_limit_bytes),
        },
        now,
      )
      continue
    }

    if (tile.type === "agent") {
      const row = agentRows.get(tile.key)
      const lastCheck = row
        ? { timestamp: new Date(row.timestamp), error: row.error }
        : null
      const disks = (row?.disks ?? []).map((disk) => ({
        name: disk.name,
        used: disk.usedBytes,
        total: disk.totalBytes,
      }))
      const reported = new Set(disks.map((disk) => disk.name))
      monitors[id] = buildMonitorState(
        config,
        tile,
        lastCheck,
        {
          type: "agent",
          cpu: row?.cpu_percent ?? null,
          memory: toNumberOrNull(row?.memory_bytes),
          memoryTotal: toNumberOrNull(row?.memory_total_bytes),
          uptimeSeconds: row?.uptime_seconds ?? null,
          disks,
          missingDisks: row
            ? tile.disks
                .map((disk) => disk.name)
                .filter((name) => !reported.has(name))
            : [],
        },
        now,
      )
      continue
    }

    if (tile.type === "github") {
      const entry = githubRows.get(tile.key)
      monitors[id] = buildMonitorState(
        config,
        tile,
        entry?.lastCheck ?? null,
        {
          type: "github",
          commitHash: entry?.commitHash ?? null,
          checks: entry?.checks ?? [],
        },
        now,
      )
      continue
    }

    throw new Error(`Unsupported monitor type`)
  }

  const groups = computeGroupRollups(config, reachableGroups, monitors)
  const publicConfig = toPublicConfig(config)
  const reachableGroupKeys = new Set(reachableGroups.map((group) => group.key))
  const publicGroups = Object.fromEntries(
    Object.entries(publicConfig.groups).filter(([key]) =>
      reachableGroupKeys.has(key),
    ),
  )

  return {
    config: {
      ...publicConfig,
      groups: publicGroups,
    },
    configError: error
      ? { summary: error.summary, since: error.since.toISOString() }
      : null,
    monitors,
    groups,
    generatedAt: now.toISOString(),
  }
}

export async function getBoardSnapshot(
  now = new Date(),
): Promise<BoardSnapshot> {
  const { config, error } = await getConfigState()
  if (!config) throw new ConfigUnavailableError(error.summary)
  return buildBoardSnapshot(config, error, now)
}
