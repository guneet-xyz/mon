import type { MonitorTile } from "@mon/config/schema"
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

import { db } from "@/lib/server/db"

import { NO_REPORT, STALE_AFTER_MS, type Incident } from "./status"

const HOUR_MS = 60 * 60 * 1000

// Cap returned incidents per range so memory and response payloads stay
// O(incidents) even for flapping monitors over 30 days.
export const MAX_INCIDENTS = 200

// Each range is downsampled to roughly 300 points.
export const HISTORY_RANGES = {
  "24h": { ms: 24 * HOUR_MS, bucket: "5 minutes" },
  "7d": { ms: 7 * 24 * HOUR_MS, bucket: "30 minutes" },
  "30d": { ms: 30 * 24 * HOUR_MS, bucket: "2 hours" },
} as const

export type HistoryRange = keyof typeof HISTORY_RANGES

export function isHistoryRange(value: unknown): value is HistoryRange {
  return typeof value === "string" && value in HISTORY_RANGES
}

const TABLES = {
  host: hostPings,
  website: websitePings,
  container: containerPings,
  github: githubPings,
  agent: systemPings,
}

// Raw SQL parameters must be strings for postgres-js; cast them back.
const since = (range: HistoryRange, now: Date) =>
  sql`${new Date(now.getTime() - HISTORY_RANGES[range].ms).toISOString()}::timestamptz`

export type SeriesPoint = {
  timestamp: Date
  latency: number | null
  cpu: number | null
  memory: number | null
  memoryLimit: number | null
  // Agents: percent used per disk name.
  disks: Record<string, number> | null
}

// Bucketed averages for charts. Hosts and websites chart latency; containers
// chart CPU % and memory. GitHub monitors have no series.
export async function getSeries(
  type: MonitorTile["type"],
  key: string,
  range: HistoryRange,
  now = new Date(),
): Promise<SeriesPoint[] | null> {
  const bucket = HISTORY_RANGES[range].bucket
  const from = since(range, now)
  const binned = (timestamp: unknown) =>
    sql`date_bin(${bucket}::interval, ${timestamp}, timestamp with time zone '2000-01-01')`

  if (type === "host" || type === "website") {
    const t = type === "host" ? hostPings : websitePings
    const rows = await db.execute<{ bucket: Date; latency: number | null }>(sql`
      select ${binned(t.timestamp)} as bucket, avg(${t.latency})::float8 as latency
      from ${t}
      where ${t.key} = ${key} and ${t.timestamp} >= ${from}
      group by 1 order by 1`)
    return rows.map((row) => ({
      timestamp: new Date(row.bucket),
      latency: row.latency,
      cpu: null,
      memory: null,
      memoryLimit: null,
      disks: null,
    }))
  }

  if (type === "container") {
    const t = containerPings
    const rows = await db.execute<{
      bucket: Date
      cpu: number | null
      memory: number | null
      memory_limit: number | null
    }>(sql`
      select ${binned(t.timestamp)} as bucket,
        avg(${t.cpuPercent})::float8 as cpu,
        avg(${t.memoryBytes})::float8 as memory,
        max(${t.memoryLimitBytes})::float8 as memory_limit
      from ${t}
      where ${t.key} = ${key} and ${t.timestamp} >= ${from}
      group by 1 order by 1`)
    return rows.map((row) => ({
      timestamp: new Date(row.bucket),
      latency: null,
      cpu: row.cpu,
      memory: row.memory,
      memoryLimit: row.memory_limit,
      disks: null,
    }))
  }

  if (type === "agent") {
    const t = systemPings
    const [rows, diskRows] = await Promise.all([
      db.execute<{
        bucket: Date
        cpu: number | null
        memory: number | null
        memory_limit: number | null
      }>(sql`
        select ${binned(t.timestamp)} as bucket,
          avg(${t.cpuPercent})::float8 as cpu,
          avg(${t.memoryBytes})::float8 as memory,
          max(${t.memoryTotalBytes})::float8 as memory_limit
        from ${t}
        where ${t.key} = ${key} and ${t.timestamp} >= ${from}
        group by 1 order by 1`),
      db.execute<{ bucket: Date; name: string; percent: number | null }>(sql`
        select ${binned(t.timestamp)} as bucket, disk->>'name' as name,
          avg((disk->>'usedBytes')::float8 / nullif((disk->>'totalBytes')::float8, 0) * 100)::float8 as percent
        from ${t} cross join lateral jsonb_array_elements(${t.disks}) as disk
        where ${t.key} = ${key} and ${t.timestamp} >= ${from}
        group by 1, 2 order by 1, 2`),
    ])
    const disks = new Map<number, Record<string, number>>()
    for (const row of diskRows) {
      if (row.percent === null) continue
      const at = new Date(row.bucket).getTime()
      disks.set(at, { ...disks.get(at), [row.name]: row.percent })
    }
    return rows.map((row) => {
      const timestamp = new Date(row.bucket)
      return {
        timestamp,
        latency: null,
        cpu: row.cpu,
        memory: row.memory,
        memoryLimit: row.memory_limit,
        disks: disks.get(timestamp.getTime()) ?? null,
      }
    })
  }

  return null
}

// Periods with no report for longer than `staleAfter`, computed directly in
// SQL using LAG over the (key, timestamp DESC) index so 30-day queries never
// stream every raw timestamp into Node.js. Silence before the first report in
// the range is not counted: the agent may not have existed yet.
export async function getAgentReportGaps(
  key: string,
  range: HistoryRange,
  now = new Date(),
  staleAfter = STALE_AFTER_MS,
  limit = MAX_INCIDENTS,
): Promise<Array<Incident>> {
  const t = systemPings
  const from = since(range, now)
  const until = sql`${now.toISOString()}::timestamptz`
  const staleInterval = sql`${`${staleAfter} milliseconds`}::interval`
  const maxRows = Math.max(0, Math.floor(limit))
  const rows = await db.execute<{ start: Date; end: Date }>(sql`
    select start, "end"
    from (
      select
        ${t.timestamp} as start,
        coalesce(
          lag(${t.timestamp}) over (order by ${t.timestamp} desc),
          ${until}
        ) as "end"
      from ${t}
      where ${t.key} = ${key} and ${t.timestamp} >= ${from}
    ) gaps
    where "end" - start > ${staleInterval}
    order by start desc
    limit ${maxRows}::int`)
  return rows.map((row) => ({
    start: new Date(row.start),
    end: new Date(row.end),
    error: NO_REPORT,
  }))
}

const BUCKET_ORIGIN_MS = Date.UTC(2000, 0, 1)

// An agent's uptime: the share of completed 5-minute intervals (or two check
// intervals, if longer) with a successful report, since its first report in
// the range (a dead machine records nothing, so counting its reports alone
// would always say 100%).
async function getAgentUptime(
  key: string,
  now: Date,
  intervalSeconds: number,
): Promise<Uptime> {
  const t = systemPings
  const bucketMs = Math.max(5 * 60, 2 * intervalSeconds) * 1000
  const bucket = `${bucketMs / 1000} seconds`
  // Buckets start from the same origin as date_bin's below.
  const bucketStart = (ms: number) => ms - ((ms - BUCKET_ORIGIN_MS) % bucketMs)
  // The interval in progress has not had its chance to report yet.
  const current = bucketStart(now.getTime())
  const cutoff = sql`${new Date(current).toISOString()}::timestamptz`
  const ranges = Object.keys(HISTORY_RANGES) as HistoryRange[]
  const result: Partial<Uptime> = {}
  for (const range of ranges) {
    const [row] = await db.execute<{
      seen: number
      seen_now: boolean
      first: Date | null
    }>(sql`
      select
        count(distinct date_bin(${bucket}::interval, ${t.timestamp}, timestamp with time zone '2000-01-01'))
          filter (where ${t.error} is null and ${t.timestamp} < ${cutoff})::int as seen,
        bool_or(${t.error} is null and ${t.timestamp} >= ${cutoff}) as seen_now,
        min(${t.timestamp}) as first
      from ${t}
      where ${t.key} = ${key} and ${t.timestamp} >= ${since(range, now)}`)
    if (!row?.first) {
      result[range] = null
      continue
    }
    const first = new Date(row.first).getTime()
    const start = bucketStart(first)
    const expected = Math.floor((current - start) / bucketMs)
    // An agent that only started reporting in this interval.
    if (expected === 0) {
      result[range] = row.seen_now ? 1 : 0
      continue
    }
    result[range] = Math.min(1, row.seen / expected)
  }
  return result as Uptime
}

export type Uptime = Record<HistoryRange, number | null>

// The oldest check in the longest range, so the dialog can say when a range
// is not covered yet (a monitor added yesterday has no 7-day uptime).
export async function getFirstCheck(
  type: MonitorTile["type"],
  key: string,
  now = new Date(),
): Promise<Date | null> {
  const t = TABLES[type]
  const [row] = await db.execute<{ first: Date | null }>(sql`
    select min(${t.timestamp}) as first from ${t}
    where ${t.key} = ${key} and ${t.timestamp} >= ${since("30d", now)}`)
  return row?.first ? new Date(row.first) : null
}

// Share of checks that succeeded in each range, or null without checks.
export async function getUptime(
  type: MonitorTile["type"],
  key: string,
  now = new Date(),
  intervalSeconds = 60,
): Promise<Uptime> {
  if (type === "agent") return getAgentUptime(key, now, intervalSeconds)
  const t = TABLES[type]
  const result = await db.execute<{
    total_24h: number
    up_24h: number
    total_7d: number
    up_7d: number
    total_30d: number
    up_30d: number
  }>(sql`
    select
      count(*) filter (where ${t.timestamp} >= ${since("24h", now)})::int as total_24h,
      count(*) filter (where ${t.timestamp} >= ${since("24h", now)} and ${t.error} is null)::int as up_24h,
      count(*) filter (where ${t.timestamp} >= ${since("7d", now)})::int as total_7d,
      count(*) filter (where ${t.timestamp} >= ${since("7d", now)} and ${t.error} is null)::int as up_7d,
      count(*)::int as total_30d,
      count(*) filter (where ${t.error} is null)::int as up_30d
    from ${t}
    where ${t.key} = ${key} and ${t.timestamp} >= ${since("30d", now)}`)
  const totals = result[0]
  const ratio = (up: number | undefined, total: number | undefined) =>
    total ? (up ?? 0) / total : null
  return {
    "24h": ratio(totals?.up_24h, totals?.total_24h),
    "7d": ratio(totals?.up_7d, totals?.total_7d),
    "30d": ratio(totals?.up_30d, totals?.total_30d),
  }
}

// Consecutive failed checks with the same error grouped into incident runs
// directly in SQL (gaps-and-islands via window functions), bounded to the most
// recent `limit` incidents. Matches `groupFailures()` semantics: pings merge
// when `error` matches and `ts - prev_ts < 3 * stepMs`, and each incident ends
// `stepMs` (at least 60 s) after its last failing ping.
export async function getFailureIncidents(
  type: MonitorTile["type"],
  key: string,
  range: HistoryRange,
  intervalSeconds = 60,
  now = new Date(),
  limit = MAX_INCIDENTS,
): Promise<Array<Incident>> {
  const t = TABLES[type]
  const from = since(range, now)
  const stepMs = Math.max(60, intervalSeconds) * 1000
  const stepInterval = sql`${`${stepMs} milliseconds`}::interval`
  const maxGapInterval = sql`${`${3 * stepMs} milliseconds`}::interval`
  const maxRows = Math.max(0, Math.floor(limit))
  const rows = await db.execute<{ start: Date; end: Date; error: string }>(sql`
    with failed as (
      select
        ${t.timestamp} as ts,
        ${t.error} as error,
        ${t.pingId} as ping_id,
        lag(${t.timestamp}) over (
          order by ${t.timestamp}, ${t.error}, ${t.pingId}
        ) as prev_ts,
        lag(${t.error}) over (
          order by ${t.timestamp}, ${t.error}, ${t.pingId}
        ) as prev_error
      from ${t}
      where ${t.key} = ${key}
        and ${t.error} is not null
        and ${t.timestamp} >= ${from}
    ),
    marked as (
      select
        ts,
        error,
        sum(
          case
            when prev_ts is null
              or prev_error is distinct from error
              or ts - prev_ts >= ${maxGapInterval}
            then 1
            else 0
          end
        ) over (
          order by ts, error, ping_id
          rows between unbounded preceding and current row
        ) as run_id
      from failed
    )
    select
      min(ts) as start,
      max(ts) + ${stepInterval} as "end",
      min(error) as error
    from marked
    group by run_id
    order by start desc, error asc
    limit ${maxRows}::int`)
  return rows.map((row) => ({
    start: new Date(row.start),
    end: new Date(row.end),
    error: row.error,
  }))
}

export const MAX_RECENT_CHECKS = 50
export const MAX_COMMIT_HISTORY = 20
export const MAX_REBOOTS = 20

const RIBBON_CONFIG: Record<
  HistoryRange,
  { count: number; bucket: string; bucketMs: number }
> = {
  "24h": { count: 48, bucket: "30 minutes", bucketMs: 30 * 60_000 },
  "7d": { count: 56, bucket: "3 hours", bucketMs: 3 * HOUR_MS },
  "30d": { count: 60, bucket: "12 hours", bucketMs: 12 * HOUR_MS },
}

export type UptimeRibbonStatus = "up" | "degraded" | "down" | "no-data"

export type UptimeRibbonBucket = {
  start: Date
  end: Date
  status: UptimeRibbonStatus
  availability: number | null
  total: number
  up: number
}

// Time-bucketed availability ribbon across the selected range (48–60 buckets).
// Uses the composite (key, timestamp DESC NULLS FIRST) index on each table.
export async function getUptimeRibbon(
  type: MonitorTile["type"],
  key: string,
  range: HistoryRange,
  intervalSeconds = 60,
  now = new Date(),
): Promise<UptimeRibbonBucket[]> {
  const { count, bucket, bucketMs } = RIBBON_CONFIG[range]
  const nowMs = now.getTime()
  const lastBucketStart = nowMs - ((nowMs - BUCKET_ORIGIN_MS) % bucketMs)
  const firstBucketStart = lastBucketStart - (count - 1) * bucketMs
  const from = sql`${new Date(firstBucketStart).toISOString()}::timestamptz`
  const until = sql`${now.toISOString()}::timestamptz`

  if (type === "agent") {
    const t = systemPings
    const subMs = Math.max(5 * 60, 2 * intervalSeconds) * 1000
    const subBucket = `${subMs / 1000} seconds`
    const subBucketStart = (ms: number) =>
      ms - ((ms - BUCKET_ORIGIN_MS) % subMs)
    const currentSubStart = subBucketStart(nowMs)
    const cutoff = sql`${new Date(currentSubStart).toISOString()}::timestamptz`

    const [rows, [firstRow]] = await Promise.all([
      db.execute<{
        bucket: Date
        total: number
        ok_pings: number
        seen_completed: number
      }>(sql`
        select
          date_bin(${bucket}::interval, ${t.timestamp}, timestamp with time zone '2000-01-01') as bucket,
          count(*)::int as total,
          count(*) filter (where ${t.error} is null)::int as ok_pings,
          count(distinct date_bin(${subBucket}::interval, ${t.timestamp}, timestamp with time zone '2000-01-01'))
            filter (where ${t.error} is null and ${t.timestamp} < ${cutoff})::int as seen_completed
        from ${t}
        where ${t.key} = ${key}
          and ${t.timestamp} >= ${from}
          and ${t.timestamp} <= ${until}
        group by 1
        order by 1`),
      db.execute<{ first: Date | null }>(sql`
        select min(${t.timestamp}) as first
        from ${t}
        where ${t.key} = ${key}
          and ${t.timestamp} >= ${from}
          and ${t.timestamp} <= ${until}`),
    ])

    const byBucket = new Map(
      rows.map((row) => [new Date(row.bucket).getTime(), row]),
    )
    const firstMs = firstRow?.first ? new Date(firstRow.first).getTime() : null
    const firstSubStart = firstMs !== null ? subBucketStart(firstMs) : null

    const result: UptimeRibbonBucket[] = []
    for (let i = 0; i < count; i++) {
      const bStart = firstBucketStart + i * bucketMs
      const bEnd = Math.min(bStart + bucketMs, nowMs)
      const row = byBucket.get(bStart)

      if (firstSubStart === null || bStart + bucketMs <= firstSubStart) {
        result.push({
          start: new Date(bStart),
          end: new Date(bEnd),
          status: "no-data",
          availability: null,
          total: 0,
          up: 0,
        })
        continue
      }

      const effectiveStart = Math.max(bStart, firstSubStart)
      const effectiveEnd = Math.min(bStart + bucketMs, currentSubStart)
      const expected =
        effectiveEnd > effectiveStart
          ? Math.floor((effectiveEnd - effectiveStart) / subMs)
          : 0

      if (expected === 0) {
        if (row && row.total > 0) {
          const availability = row.ok_pings / row.total
          const status: UptimeRibbonStatus =
            row.ok_pings === row.total
              ? "up"
              : row.ok_pings === 0
                ? "down"
                : "degraded"
          result.push({
            start: new Date(bStart),
            end: new Date(bEnd),
            status,
            availability,
            total: row.total,
            up: row.ok_pings,
          })
        } else {
          result.push({
            start: new Date(bStart),
            end: new Date(bEnd),
            status: "no-data",
            availability: null,
            total: 0,
            up: 0,
          })
        }
        continue
      }

      const seen = Math.min(expected, row?.seen_completed ?? 0)
      const availability = seen / expected
      const status: UptimeRibbonStatus =
        availability >= 1 ? "up" : availability <= 0 ? "down" : "degraded"
      result.push({
        start: new Date(bStart),
        end: new Date(bEnd),
        status,
        availability,
        total: expected,
        up: seen,
      })
    }
    return result
  }

  const t = TABLES[type]
  const rows = await db.execute<{ bucket: Date; total: number; up: number }>(
    sql`
      select
        date_bin(${bucket}::interval, ${t.timestamp}, timestamp with time zone '2000-01-01') as bucket,
        count(*)::int as total,
        count(*) filter (where ${t.error} is null)::int as up
      from ${t}
      where ${t.key} = ${key}
        and ${t.timestamp} >= ${from}
        and ${t.timestamp} <= ${until}
      group by 1
      order by 1`,
  )
  const byBucket = new Map(
    rows.map((row) => [new Date(row.bucket).getTime(), row]),
  )

  const result: UptimeRibbonBucket[] = []
  for (let i = 0; i < count; i++) {
    const bStart = firstBucketStart + i * bucketMs
    const bEnd = Math.min(bStart + bucketMs, nowMs)
    const row = byBucket.get(bStart)
    if (!row || row.total === 0) {
      result.push({
        start: new Date(bStart),
        end: new Date(bEnd),
        status: "no-data",
        availability: null,
        total: 0,
        up: 0,
      })
      continue
    }
    const availability = row.up / row.total
    const status: UptimeRibbonStatus =
      row.up === row.total ? "up" : row.up === 0 ? "down" : "degraded"
    result.push({
      start: new Date(bStart),
      end: new Date(bEnd),
      status,
      availability,
      total: row.total,
      up: row.up,
    })
  }
  return result
}

export type LatencyStats = {
  count: number
  min: number
  avg: number
  p95: number
  max: number
}

// Bounded SQL latency summary stats (min / avg / p95 / max) for host & website.
export async function getLatencyStats(
  type: "host" | "website",
  key: string,
  range: HistoryRange,
  now = new Date(),
): Promise<LatencyStats | null> {
  const t = type === "host" ? hostPings : websitePings
  const from = since(range, now)
  const [row] = await db.execute<{
    count: number
    min: number | null
    avg: number | null
    p95: number | null
    max: number | null
  }>(sql`
    select
      count(${t.latency})::int as count,
      min(${t.latency})::float8 as min,
      avg(${t.latency})::float8 as avg,
      percentile_cont(0.95) within group (order by ${t.latency})::float8 as p95,
      max(${t.latency})::float8 as max
    from ${t}
    where ${t.key} = ${key}
      and ${t.timestamp} >= ${from}
      and ${t.latency} is not null`)
  if (
    !row ||
    row.count === 0 ||
    row.min === null ||
    row.avg === null ||
    row.p95 === null ||
    row.max === null
  ) {
    return null
  }
  return {
    count: row.count,
    min: row.min,
    avg: row.avg,
    p95: row.p95,
    max: row.max,
  }
}

export type WebsiteStatusBucketKey =
  "200" | "2xx" | "3xx" | "4xx" | "5xx" | "errors" | "ok"

export type WebsiteStatusBucket = {
  bucket: WebsiteStatusBucketKey
  count: number
}

const STATUS_BUCKET_ORDER: WebsiteStatusBucketKey[] = [
  "200",
  "2xx",
  "3xx",
  "4xx",
  "5xx",
  "errors",
  "ok",
]

// Compact HTTP status-code breakdown over the selected range.
export async function getWebsiteStatusBreakdown(
  key: string,
  range: HistoryRange,
  now = new Date(),
): Promise<WebsiteStatusBucket[]> {
  const t = websitePings
  const from = since(range, now)
  const rows = await db.execute<{
    bucket: WebsiteStatusBucketKey
    count: number
  }>(sql`
    select
      case
        when ${t.statusCode} = 200 and ${t.error} is null then '200'
        when ${t.statusCode} between 201 and 299 and ${t.error} is null then '2xx'
        when ${t.statusCode} between 300 and 399 and ${t.error} is null then '3xx'
        when ${t.statusCode} between 400 and 499 then '4xx'
        when ${t.statusCode} >= 500 then '5xx'
        when ${t.error} is not null then 'errors'
        else 'ok'
      end as bucket,
      count(*)::int as count
    from ${t}
    where ${t.key} = ${key} and ${t.timestamp} >= ${from}
    group by 1`)

  const counts = new Map(rows.map((row) => [row.bucket, row.count]))
  return STATUS_BUCKET_ORDER.flatMap((bucket) => {
    const count = counts.get(bucket) ?? 0
    return count > 0 ? [{ bucket, count }] : []
  })
}

export type AgentRebootEvent = {
  detectedAt: Date
  previousUptimeSeconds: number
  newUptimeSeconds: number
}

// Detects machine reboots via drops in uptime_seconds using SQL LAG().
export async function getAgentReboots(
  key: string,
  range: HistoryRange,
  now = new Date(),
  limit = MAX_REBOOTS,
): Promise<AgentRebootEvent[]> {
  const t = systemPings
  const from = since(range, now)
  const maxRows = Math.max(0, Math.floor(limit))
  const rows = await db.execute<{
    detected_at: Date
    prev_uptime: number
    new_uptime: number
  }>(sql`
    with ordered as (
      select
        ${t.timestamp} as ts,
        ${t.uptimeSeconds} as uptime,
        lag(${t.uptimeSeconds}) over (order by ${t.timestamp} asc, ${t.pingId} asc) as prev_uptime
      from ${t}
      where ${t.key} = ${key}
        and ${t.timestamp} >= ${from}
        and ${t.uptimeSeconds} is not null
    )
    select
      ts as detected_at,
      prev_uptime,
      uptime as new_uptime
    from ordered
    where prev_uptime is not null
      and uptime < prev_uptime
    order by ts desc
    limit ${maxRows}::int`)

  return rows.map((row) => ({
    detectedAt: new Date(row.detected_at),
    previousUptimeSeconds: row.prev_uptime,
    newUptimeSeconds: row.new_uptime,
  }))
}

export type GithubCommitSummary = {
  commitHash: string
  latestTimestamp: Date
  total: number
  passed: number
  failed: number
  running: number
  other: number
}

// Builds the bounded commit-history query for a GitHub monitor.
//
// Scanning all mon_github_ping rows in a 30d window and joining them to
// mon_github_check_run before LIMIT 20 creates an unbounded join and external
// disk sort (10-20 check runs/min = 430k-860k rows/30d). Instead:
// 1. A recursive loose index scan over github_ping_key_commit_timestamp_idx
//    (key, commit_hash, timestamp DESC NULLS FIRST) visits 1 index entry per
//    distinct commit (Index Only Scan) to find each commit's latest timestamp.
// 2. recent_commits filters to the requested range and caps to `limit` commits
//    BEFORE touching check runs.
// 3. commit_windows bounds each selected commit to its last two distinct poll
//    timestamps within the range (preserving partial-poll checks, matching
//    buildLatestGithubPingAndRunsQuery) so mon_github_check_run is only joined
//    against O(limit * check runs) rows.
export function buildGithubCommitHistoryQuery(
  key: string,
  range: HistoryRange,
  now = new Date(),
  limit = MAX_COMMIT_HISTORY,
) {
  const from = since(range, now)
  const maxRows = Math.max(0, Math.floor(limit))
  return sql`
    with recursive distinct_commits as (
      (
        select p.commit_hash, p.timestamp as latest_timestamp
        from ${githubPings} as p
        where p.key = ${key}
          and p.commit_hash is not null
        order by p.commit_hash asc, p.timestamp desc nulls first
        limit 1
      )
      union all
      select next_commit.commit_hash, next_commit.latest_timestamp
      from distinct_commits as dc
      cross join lateral (
        select p.commit_hash, p.timestamp as latest_timestamp
        from ${githubPings} as p
        where p.key = ${key}
          and p.commit_hash > dc.commit_hash
        order by p.commit_hash asc, p.timestamp desc nulls first
        limit 1
      ) as next_commit
    ),
    recent_commits as (
      select commit_hash, latest_timestamp
      from distinct_commits
      where latest_timestamp >= ${from}
      order by latest_timestamp desc, commit_hash asc
      limit ${maxRows}::int
    ),
    commit_windows as (
      select
        rc.commit_hash,
        rc.latest_timestamp,
        coalesce(
          (
            select p.timestamp
            from ${githubPings} as p
            where p.key = ${key}
              and p.commit_hash = rc.commit_hash
              and p.timestamp < rc.latest_timestamp
              and p.timestamp >= ${from}
            order by p.timestamp desc nulls first
            limit 1
          ),
          rc.latest_timestamp
        ) as min_timestamp
      from recent_commits as rc
    ),
    latest_per_check as (
      select distinct on (cw.commit_hash, r.name)
        cw.commit_hash,
        p.timestamp as ts,
        r.status,
        r.conclusion
      from commit_windows as cw
      inner join ${githubPings} as p
        on p.key = ${key}
        and p.commit_hash = cw.commit_hash
        and p.timestamp >= cw.min_timestamp
        and p.timestamp <= cw.latest_timestamp
      inner join ${githubCheckRun} as r on r.id = p.check_run_id
      order by cw.commit_hash, r.name, p.timestamp desc, r.id desc
    )
    select
      commit_hash,
      max(ts) as latest_timestamp,
      count(*)::int as total,
      count(*) filter (
        where status = 'completed' and conclusion in ('success', 'neutral', 'skipped')
      )::int as passed,
      count(*) filter (
        where status = 'completed' and conclusion in ('failure', 'timed_out', 'action_required')
      )::int as failed,
      count(*) filter (where status <> 'completed')::int as running,
      count(*) filter (
        where status = 'completed'
          and (conclusion is null or conclusion not in ('success', 'neutral', 'skipped', 'failure', 'timed_out', 'action_required'))
      )::int as other
    from latest_per_check
    group by commit_hash
    order by latest_timestamp desc, commit_hash asc`
}

// Recent commits and their latest per-check-name run counts in the selected range.
export async function getGithubCommitHistory(
  key: string,
  range: HistoryRange,
  now = new Date(),
  limit = MAX_COMMIT_HISTORY,
): Promise<GithubCommitSummary[]> {
  const maxRows = Math.max(0, Math.floor(limit))
  if (maxRows === 0) return []
  const rows = await db.execute<{
    commit_hash: string
    latest_timestamp: Date
    total: number
    passed: number
    failed: number
    running: number
    other: number
  }>(buildGithubCommitHistoryQuery(key, range, now, maxRows))

  return rows.map((row) => ({
    commitHash: row.commit_hash,
    latestTimestamp: new Date(row.latest_timestamp),
    total: row.total,
    passed: row.passed,
    failed: row.failed,
    running: row.running,
    other: row.other,
  }))
}

export type RecentCheck =
  | {
      type: "host"
      timestamp: Date
      error: string | null
      latency: number | null
    }
  | {
      type: "website"
      timestamp: Date
      error: string | null
      latency: number | null
      statusCode: number | null
      redirectLocation: string | null
    }
  | {
      type: "container"
      timestamp: Date
      error: string | null
      state: string | null
      health: string | null
      cpu: number | null
      memory: number | null
      memoryLimit: number | null
      restartCount: number | null
      exitCode: number | null
      oomKilled: boolean | null
    }
  | {
      type: "agent"
      timestamp: Date
      error: string | null
      cpu: number | null
      memory: number | null
      memoryTotal: number | null
      uptimeSeconds: number | null
      worstDiskPercent: number | null
      worstDiskName: string | null
    }
  | {
      type: "github"
      timestamp: Date
      error: string | null
      commitHash: string | null
      totalChecks: number
      passedChecks: number
      failedChecks: number
      runningChecks: number
    }

function toNumberOrNull(
  value: string | number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null
  return typeof value === "number" ? value : Number(value)
}

// Bounded latest raw checks (ORDER BY timestamp DESC LIMIT N) using each
// table's composite (key, timestamp DESC NULLS FIRST) index. Strictly omits
// internal `agent_id` to preserve the public status-page privacy boundary.
export async function getRecentChecks(
  type: MonitorTile["type"],
  key: string,
  limit = MAX_RECENT_CHECKS,
): Promise<RecentCheck[]> {
  const maxRows = Math.max(0, Math.floor(limit))
  if (maxRows === 0) return []

  if (type === "host") {
    const t = hostPings
    const rows = await db.execute<{
      timestamp: Date
      error: string | null
      latency: number | null
    }>(sql`
      select
        ${t.timestamp} as timestamp,
        ${t.error} as error,
        ${t.latency} as latency
      from ${t}
      where ${t.key} = ${key}
      order by ${t.timestamp} desc
      limit ${maxRows}::int`)
    return rows.map((row) => ({
      type: "host",
      timestamp: new Date(row.timestamp),
      error: row.error,
      latency: row.latency,
    }))
  }

  if (type === "website") {
    const t = websitePings
    const rows = await db.execute<{
      timestamp: Date
      error: string | null
      latency: number | null
      status_code: number | null
      redirect_location: string | null
    }>(sql`
      select
        ${t.timestamp} as timestamp,
        ${t.error} as error,
        ${t.latency} as latency,
        ${t.statusCode} as status_code,
        ${t.redirectLocation} as redirect_location
      from ${t}
      where ${t.key} = ${key}
      order by ${t.timestamp} desc
      limit ${maxRows}::int`)
    return rows.map((row) => ({
      type: "website",
      timestamp: new Date(row.timestamp),
      error: row.error,
      latency: row.latency,
      statusCode: row.status_code,
      redirectLocation: row.redirect_location,
    }))
  }

  if (type === "container") {
    const t = containerPings
    const rows = await db.execute<{
      timestamp: Date
      error: string | null
      state: string | null
      health: string | null
      cpu_percent: number | null
      memory_bytes: string | number | null
      memory_limit_bytes: string | number | null
      restart_count: number | null
      exit_code: number | null
      oom_killed: boolean | null
    }>(sql`
      select
        ${t.timestamp} as timestamp,
        ${t.error} as error,
        ${t.state} as state,
        ${t.health} as health,
        ${t.cpuPercent} as cpu_percent,
        ${t.memoryBytes} as memory_bytes,
        ${t.memoryLimitBytes} as memory_limit_bytes,
        ${t.restartCount} as restart_count,
        ${t.exitCode} as exit_code,
        ${t.oomKilled} as oom_killed
      from ${t}
      where ${t.key} = ${key}
      order by ${t.timestamp} desc
      limit ${maxRows}::int`)
    return rows.map((row) => ({
      type: "container",
      timestamp: new Date(row.timestamp),
      error: row.error,
      state: row.state,
      health: row.health,
      cpu: row.cpu_percent,
      memory: toNumberOrNull(row.memory_bytes),
      memoryLimit: toNumberOrNull(row.memory_limit_bytes),
      restartCount: row.restart_count,
      exitCode: row.exit_code,
      oomKilled: row.oom_killed,
    }))
  }

  if (type === "agent") {
    const t = systemPings
    const rows = await db.execute<{
      timestamp: Date
      error: string | null
      cpu_percent: number | null
      memory_bytes: string | number | null
      memory_total_bytes: string | number | null
      uptime_seconds: number | null
      disks: SystemDisk[] | null
    }>(sql`
      select
        ${t.timestamp} as timestamp,
        ${t.error} as error,
        ${t.cpuPercent} as cpu_percent,
        ${t.memoryBytes} as memory_bytes,
        ${t.memoryTotalBytes} as memory_total_bytes,
        ${t.uptimeSeconds} as uptime_seconds,
        ${t.disks} as disks
      from ${t}
      where ${t.key} = ${key}
      order by ${t.timestamp} desc
      limit ${maxRows}::int`)
    return rows.map((row) => {
      let worstDiskPercent: number | null = null
      let worstDiskName: string | null = null
      for (const disk of row.disks ?? []) {
        const pct =
          disk.totalBytes > 0 ? (disk.usedBytes / disk.totalBytes) * 100 : 0
        if (worstDiskPercent === null || pct > worstDiskPercent) {
          worstDiskPercent = pct
          worstDiskName = disk.name
        }
      }
      return {
        type: "agent",
        timestamp: new Date(row.timestamp),
        error: row.error,
        cpu: row.cpu_percent,
        memory: toNumberOrNull(row.memory_bytes),
        memoryTotal: toNumberOrNull(row.memory_total_bytes),
        uptimeSeconds: row.uptime_seconds,
        worstDiskPercent,
        worstDiskName,
      }
    })
  }

  // GitHub: one poll inserts N rows (one per check run) with the same timestamp.
  // Collapse recent distinct poll timestamps so each entry represents one poll.
  const rows = await db.execute<{
    timestamp: Date
    error: string | null
    commit_hash: string | null
    total_checks: number
    passed_checks: number
    failed_checks: number
    running_checks: number
  }>(sql`
    with recent_timestamps as (
      select distinct ${githubPings.timestamp} as ts
      from ${githubPings}
      where ${githubPings.key} = ${key}
      order by ${githubPings.timestamp} desc
      limit ${maxRows}::int
    )
    select
      p.timestamp as timestamp,
      max(p.error) as error,
      max(p.commit_hash) as commit_hash,
      count(r.id)::int as total_checks,
      count(r.id) filter (
        where r.status = 'completed' and r.conclusion in ('success', 'neutral', 'skipped')
      )::int as passed_checks,
      count(r.id) filter (
        where r.status = 'completed' and r.conclusion in ('failure', 'timed_out', 'action_required')
      )::int as failed_checks,
      count(r.id) filter (where r.status <> 'completed')::int as running_checks
    from recent_timestamps as rt
    inner join ${githubPings} as p
      on p.key = ${key} and p.timestamp = rt.ts
    left join ${githubCheckRun} as r
      on r.id = p.check_run_id
    group by p.timestamp
    order by p.timestamp desc`)

  return rows.map((row) => ({
    type: "github",
    timestamp: new Date(row.timestamp),
    error: row.error,
    commitHash: row.commit_hash,
    totalChecks: row.total_checks,
    passedChecks: row.passed_checks,
    failedChecks: row.failed_checks,
    runningChecks: row.running_checks,
  }))
}
