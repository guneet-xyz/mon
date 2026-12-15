import type { MonitorTile } from "@mon/config/schema"
import { sql } from "@mon/db/drizzle"
import {
  containerPings,
  githubPings,
  hostPings,
  systemPings,
  websitePings,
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
