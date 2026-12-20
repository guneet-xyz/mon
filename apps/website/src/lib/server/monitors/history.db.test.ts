import { readFileSync } from "fs"
import { dirname, resolve } from "path"
import { fileURLToPath } from "url"
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test"

import { ConfigSchema } from "@mon/config/schema"
import { asc, eq } from "@mon/db/drizzle"
import {
  containerPings,
  githubCheckRun,
  githubCommits,
  githubPings,
  hostPings,
  systemPings,
  websitePings,
} from "@mon/db/schema"
import { createTestDb, type TestDb } from "@mon/test-utils"

import type * as Monitors from "."
import type * as Detail from "./detail"
import type * as Details from "./details"
import type * as History from "./history"
import type * as State from "./state"

let testDb: TestDb
let history: typeof History
let detail: typeof Detail
let details: typeof Details
let monitors: typeof Monitors
let state: typeof State

const now = new Date("2026-11-13T12:00:00.000Z")
const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000)
const DAY = 24 * 60

beforeAll(async () => {
  testDb = await createTestDb()
  await mock.module("@/lib/server/db", () => ({ db: testDb.db }))
  history = await import("./history")
  detail = await import("./detail")
  details = await import("./details")
  monitors = await import(".")
  state = await import("./state")

  await testDb.db.insert(hostPings).values([
    // One 5-minute bucket (11:50) averaging 20 ms, then one at 11:55.
    { key: "h", timestamp: at(10), latency: 10 },
    { key: "h", timestamp: at(9), latency: 20 },
    { key: "h", timestamp: at(8), latency: 30 },
    { key: "h", timestamp: at(4), latency: 40 },
    { key: "h", timestamp: at(2), latency: null, error: "timeout" },
    // Older failures, outside 24 h but inside 7 d.
    { key: "h", timestamp: at(3 * DAY), latency: null, error: "timeout" },
    { key: "h", timestamp: at(3 * DAY - 1), latency: null, error: "timeout" },
    // Outside every range.
    { key: "h", timestamp: at(40 * DAY), latency: 999 },
  ])

  await testDb.db.insert(websitePings).values([
    { key: "w", timestamp: at(5), latency: 100, statusCode: 200 },
    {
      key: "w",
      timestamp: at(1),
      latency: 120,
      statusCode: 302,
      redirectLocation: "/login",
      certExpiresAt: new Date("2026-11-20T00:00:00.000Z"),
    },
  ])

  const container = (
    minutesAgo: number,
    restartCount: number,
    cpu: number,
  ) => ({
    key: "c",
    timestamp: at(minutesAgo),
    state: "running",
    health: "healthy",
    restartCount,
    cpuPercent: cpu,
    memoryBytes: 200_000_000,
    memoryLimitBytes: 1_000_000_000,
  })
  await testDb.db
    .insert(containerPings)
    .values([
      container(20 * 60, 3, 10),
      container(9, 5, 20),
      container(8, 5, 40),
    ])
  // A recreated container: its restart counter went back to 0.
  await testDb.db.insert(containerPings).values([
    { key: "c2", timestamp: at(60), restartCount: 4, state: "running" },
    { key: "c2", timestamp: at(1), restartCount: 0, state: "running" },
  ])

  // An agent reporting every minute for the last 30 minutes, except for a
  // 10-minute silence (20 to 10 minutes ago).
  const reports = []
  for (let m = 30; m >= 1; m--) {
    if (m < 20 && m > 10) continue
    reports.push({
      key: "a",
      timestamp: at(m),
      cpuPercent: m <= 5 ? 50 : 10,
      memoryBytes: 4_000_000_000,
      memoryTotalBytes: 8_000_000_000,
      uptimeSeconds: 100_000 + (30 - m) * 60,
      disks: [
        { name: "/", usedBytes: 93, totalBytes: 100 },
        { name: "/mnt", usedBytes: 25, totalBytes: 100 },
      ],
    })
  }
  await testDb.db.insert(systemPings).values(reports)

  // Additional agent fixtures for SQL report-gap boundary cases.
  await testDb.db.insert(systemPings).values([
    // Single report exactly at the 3-minute stale boundary: not stale yet.
    { key: "a-single-fresh", timestamp: at(3), cpuPercent: 10 },
    // Single report 1 ms past the 3-minute stale boundary: trailing gap to now.
    {
      key: "a-single-stale",
      timestamp: new Date(at(3).getTime() - 1),
      cpuPercent: 10,
    },
    // Multiple silences + ongoing trailing outage + an explicit error ping.
    { key: "a-multi", timestamp: at(50), cpuPercent: 10 },
    { key: "a-multi", timestamp: at(49), cpuPercent: 10 },
    { key: "a-multi", timestamp: at(35), cpuPercent: 10 },
    { key: "a-multi", timestamp: at(34), error: "disk read failed" },
    { key: "a-multi", timestamp: at(20), cpuPercent: 10 },
  ])

  // Additional host fixture for incident grouping, split boundaries, and caps.
  await testDb.db.insert(hostPings).values([
    // Run 1: two failures 2m59.999s apart (< 3m) -> merged into one incident.
    { key: "h-inc", timestamp: at(60), error: "timeout" },
    {
      key: "h-inc",
      timestamp: new Date(at(60).getTime() + 179_999),
      error: "timeout",
    },
    // Run 2: starts exactly 3m after the previous failure -> new incident.
    {
      key: "h-inc",
      timestamp: new Date(at(60).getTime() + 179_999 + 180_000),
      error: "timeout",
    },
    // Run 3 & 4: two different errors at the exact same timestamp -> 2 incidents.
    { key: "h-inc", timestamp: at(30), error: "dns" },
    { key: "h-inc", timestamp: at(30), error: "refused" },
    // Run 5: recovery gap then a fresh failure.
    { key: "h-inc", timestamp: at(15), latency: 10 },
    { key: "h-inc", timestamp: at(5), error: "timeout" },
  ])

  // GitHub monitor fixtures: one healthy with 2 checks, one with a latest error.
  await testDb.db.insert(githubCheckRun).values([
    {
      id: 8001,
      name: "build",
      status: "completed",
      conclusion: "success",
    },
    {
      id: 8002,
      name: "lint",
      status: "completed",
      conclusion: "failure",
    },
  ])
  await testDb.db.insert(githubPings).values([
    {
      key: "gh-ok",
      timestamp: at(1),
      commitHash: "abc123",
      checkRunId: 8001,
    },
    {
      key: "gh-ok",
      timestamp: at(1),
      commitHash: "abc123",
      checkRunId: 8002,
    },
    {
      key: "gh-err",
      timestamp: at(10),
      commitHash: "old123",
      checkRunId: 8001,
    },
    {
      key: "gh-err",
      timestamp: at(1),
      error: "GitHub API 503",
    },
  ])
  await testDb.db.insert(githubCommits).values([
    { key: "gh-ok", commitHash: "abc123", latestTimestamp: at(1) },
    { key: "gh-err", commitHash: "old123", latestTimestamp: at(10) },
  ])
}, 120_000)

afterAll(() => {
  testDb?.stop()
})

describe("monitor history", () => {
  it("averages latency into 5-minute buckets over 24 hours", async () => {
    const series = await history.getSeries("host", "h", "24h", now)
    expect(series?.map((p) => [p.timestamp.toISOString(), p.latency])).toEqual([
      ["2026-11-13T11:50:00.000Z", 20],
      ["2026-11-13T11:55:00.000Z", 40],
    ])
  })

  it("uses 30-minute buckets over 7 days", async () => {
    const series = await history.getSeries("host", "h", "7d", now)
    expect(series?.map((p) => p.timestamp.toISOString())).toEqual([
      "2026-11-10T12:00:00.000Z",
      "2026-11-13T11:30:00.000Z",
    ])
  })

  it("charts container CPU and memory", async () => {
    const series = await history.getSeries("container", "c", "24h", now)
    expect(series?.at(-1)).toMatchObject({
      cpu: 30,
      memory: 200_000_000,
      memoryLimit: 1_000_000_000,
    })
  })

  it("computes uptime per range", async () => {
    expect(await history.getUptime("host", "h", now)).toEqual({
      "24h": 0.8,
      "7d": 4 / 7,
      "30d": 4 / 7,
    })
    expect(await history.getUptime("host", "missing", now)).toEqual({
      "24h": null,
      "7d": null,
      "30d": null,
    })
  })

  it("groups and lists incidents in SQL for the chosen range", async () => {
    const day = await history.getFailureIncidents("host", "h", "24h", 60, now)
    const week = await history.getFailureIncidents("host", "h", "7d", 60, now)
    expect(day).toEqual([{ start: at(2), end: at(1), error: "timeout" }])
    // The two consecutive failures 3 days ago collapse into one incident.
    expect(week).toEqual([
      { start: at(2), end: at(1), error: "timeout" },
      { start: at(3 * DAY), end: at(3 * DAY - 2), error: "timeout" },
    ])
    expect(
      await history.getFailureIncidents("host", "missing", "30d", 60, now),
    ).toEqual([])
    expect(await monitors.getIncidents("host", "h", "7d", 60, now)).toEqual(
      week,
    )
  })

  it("handles incident merge boundaries, different errors, and caps in SQL", async () => {
    const all = await history.getFailureIncidents(
      "host",
      "h-inc",
      "24h",
      60,
      now,
    )
    expect(all).toEqual([
      { start: at(5), end: at(4), error: "timeout" },
      { start: at(30), end: at(29), error: "dns" },
      { start: at(30), end: at(29), error: "refused" },
      {
        start: new Date(at(60).getTime() + 179_999 + 180_000),
        end: new Date(at(60).getTime() + 179_999 + 180_000 + 60_000),
        error: "timeout",
      },
      {
        start: at(60),
        end: new Date(at(60).getTime() + 179_999 + 60_000),
        error: "timeout",
      },
    ])

    // Capped limit returns only the most recent N incidents.
    const capped = await history.getFailureIncidents(
      "host",
      "h-inc",
      "24h",
      60,
      now,
      2,
    )
    expect(capped).toEqual(all.slice(0, 2))

    // GitHub error pings group into incidents too.
    expect(
      await monitors.getIncidents("github", "gh-err", "24h", 60, now),
    ).toEqual([{ start: at(1), end: at(0), error: "GitHub API 503" }])
  })
})

describe("monitor details", () => {
  it("reports the latest website check", async () => {
    expect(await details.getMonitorDetails("website", "w", now)).toEqual({
      type: "website",
      latency: 120,
      statusCode: 302,
      redirectLocation: "/login",
      certExpiresAt: new Date("2026-11-20T00:00:00.000Z"),
    })
  })

  it("counts container restarts in the last 24 hours", async () => {
    expect(
      await details.getMonitorDetails("container", "c", now),
    ).toMatchObject({
      restartCount: 5,
      restarts24h: 2,
      cpu: 40,
      health: "healthy",
    })
    // A recreated container's counter reset is not a restart.
    expect(
      await details.getMonitorDetails("container", "c2", now),
    ).toMatchObject({ restartCount: 0, restarts24h: null })
  })

  it("reports null fields for monitors without details yet", async () => {
    expect(await details.getMonitorDetails("host", "missing", now)).toEqual({
      type: "host",
      latency: null,
    })
  })
})

describe("agent tiles", () => {
  it("charts CPU, memory and each disk", async () => {
    const series = await history.getSeries("agent", "a", "24h", now)
    expect(series?.at(-1)).toMatchObject({
      cpu: 50,
      memory: 4_000_000_000,
      memoryLimit: 8_000_000_000,
      disks: { "/": 93, "/mnt": 25 },
    })
  })

  it("counts silent 5-minute intervals against uptime", async () => {
    const uptime = await history.getUptime("agent", "a", now)
    // First report at 11:30; intervals 11:30-11:55 = 6, the silence leaves
    // 11:45 empty.
    expect(uptime["24h"]).toBeCloseTo(5 / 6)
    expect(uptime["7d"]).toBe(uptime["24h"])
    expect(await history.getUptime("agent", "nobody", now)).toEqual({
      "24h": null,
      "7d": null,
      "30d": null,
    })
  })

  it("counts uptime in buckets of two check intervals when they are longer", async () => {
    // 20-minute buckets from 11:20: both have a report, so the 10-minute
    // silence is within what a 10-minute interval allows.
    expect((await history.getUptime("agent", "a", now, 600))["24h"]).toBe(1)
  })

  it("finds silences between reports directly in SQL", async () => {
    const { NO_REPORT, staleAfterMs } = await import("./status")
    expect(await history.getAgentReportGaps("a", "24h", now)).toEqual([
      { start: at(20), end: at(10), error: NO_REPORT },
    ])
    // Zero rows and single fresh report produce no gaps.
    expect(await history.getAgentReportGaps("nobody", "30d", now)).toEqual([])
    expect(
      await history.getAgentReportGaps("a-single-fresh", "24h", now),
    ).toEqual([])
    // Single stale report produces a trailing gap to now.
    expect(
      await history.getAgentReportGaps("a-single-stale", "24h", now),
    ).toEqual([
      {
        start: new Date(at(3).getTime() - 1),
        end: now,
        error: NO_REPORT,
      },
    ])
    // Multiple silences + ongoing trailing outage, sorted most recent first.
    const multiGaps = await history.getAgentReportGaps("a-multi", "24h", now)
    expect(multiGaps).toEqual([
      { start: at(20), end: now, error: NO_REPORT },
      { start: at(34), end: at(20), error: NO_REPORT },
      { start: at(49), end: at(35), error: NO_REPORT },
    ])
    // Longer stale threshold filters out shorter silences.
    expect(
      await history.getAgentReportGaps(
        "a-multi",
        "24h",
        now,
        staleAfterMs(300),
      ),
    ).toEqual([{ start: at(20), end: now, error: NO_REPORT }])
    // Limit returns only the most recent N gaps.
    expect(
      await history.getAgentReportGaps(
        "a-multi",
        "24h",
        now,
        staleAfterMs(60),
        2,
      ),
    ).toEqual(multiGaps.slice(0, 2))
    // getIncidents merges agent failure pings and silence gaps, sorted & capped.
    expect(
      await monitors.getIncidents("agent", "a-multi", "24h", 60, now, 3),
    ).toEqual([
      { start: at(20), end: now, error: NO_REPORT },
      { start: at(34), end: at(33), error: "disk read failed" },
      { start: at(34), end: at(20), error: NO_REPORT },
    ])
  })

  it("reports the latest machine state and missing disks", async () => {
    expect(
      await details.getMonitorDetails("agent", "a", now, {
        disks: ["/", "/mnt", "/data"],
      }),
    ).toEqual({
      type: "agent",
      cpu: 50,
      memory: 4_000_000_000,
      memoryTotal: 8_000_000_000,
      uptimeSeconds: 100_000 + 29 * 60,
      disks: [
        { name: "/", used: 93, total: 100 },
        { name: "/mnt", used: 25, total: 100 },
      ],
      missingDisks: ["/data"],
    })
  })
})

describe("getMonitorState unified single-query lookup", () => {
  const countQueries = async <T>(fn: () => Promise<T>) => {
    const spy = spyOn(testDb.db.$client, "unsafe")
    try {
      const value = await fn()
      return { value, queries: spy.mock.calls.length }
    } finally {
      spy.mockRestore()
    }
  }

  const tile = (input: Record<string, unknown>) =>
    ConfigSchema.parse({ tiles: [input] }).tiles[0]!

  it("fetches latest check and details in one query for host, website, agent, and github", async () => {
    const hostTile = tile({ type: "host", key: "h", address: "10.0.0.1" })
    if (hostTile.type !== "host") throw new Error("expected host")
    const hostResult = await countQueries(() =>
      state.getMonitorState(hostTile, 60, now),
    )
    expect(hostResult.queries).toBe(1)
    expect(hostResult.value).toMatchObject({
      status: "offline",
      lastCheck: { timestamp: at(2), error: "timeout" },
      details: { type: "host", latency: null },
    })

    const websiteTile = tile({
      type: "website",
      key: "w",
      url: "https://example.com",
    })
    if (websiteTile.type !== "website") throw new Error("expected website")
    const websiteResult = await countQueries(() =>
      state.getMonitorState(websiteTile, 60, now),
    )
    expect(websiteResult.queries).toBe(1)
    expect(websiteResult.value).toMatchObject({
      status: "online",
      lastCheck: { timestamp: at(1), error: null },
      details: { type: "website", latency: 120, statusCode: 302 },
    })

    const agentTile = tile({
      type: "agent",
      key: "a",
      disks: [{ path: "/", name: "/" }],
    })
    if (agentTile.type !== "agent") throw new Error("expected agent")
    const agentResult = await countQueries(() =>
      state.getMonitorState(agentTile, 60, now),
    )
    expect(agentResult.queries).toBe(1)
    expect(agentResult.value).toMatchObject({
      status: "online",
      lastCheck: { timestamp: at(1), error: null },
      details: { type: "agent", cpu: 50 },
    })

    const ghOk = tile({
      type: "github",
      key: "gh-ok",
      repo: "owner/repo",
      github_token: "ghp_test",
    })
    if (ghOk.type !== "github") throw new Error("expected github")
    const ghOkResult = await countQueries(() =>
      state.getMonitorState(ghOk, 60, now),
    )
    expect(ghOkResult.queries).toBe(1)
    expect(ghOkResult.value).toMatchObject({
      status: "online",
      lastCheck: { timestamp: at(1), error: null },
      details: {
        type: "github",
        checks: [
          { name: "build", status: "completed", conclusion: "success" },
          { name: "lint", status: "completed", conclusion: "failure" },
        ],
      },
      warnings: ["Check lint failed"],
    })

    const ghErr = tile({
      type: "github",
      key: "gh-err",
      repo: "owner/repo",
      github_token: "ghp_test",
    })
    if (ghErr.type !== "github") throw new Error("expected github")
    const ghErrResult = await countQueries(() =>
      state.getMonitorState(ghErr, 60, now),
    )
    expect(ghErrResult.queries).toBe(1)
    expect(ghErrResult.value).toMatchObject({
      status: "offline",
      lastCheck: { timestamp: at(1), error: "GitHub API 503" },
      details: { type: "github", checks: [] },
      warnings: [],
    })

    const ghMissing = tile({
      type: "github",
      key: "gh-missing",
      repo: "owner/repo",
      github_token: "ghp_test",
    })
    if (ghMissing.type !== "github") throw new Error("expected github")
    const ghMissingResult = await countQueries(() =>
      state.getMonitorState(ghMissing, 60, now),
    )
    expect(ghMissingResult.queries).toBe(1)
    expect(ghMissingResult.value).toMatchObject({
      status: "unknown",
      lastCheck: null,
      details: { type: "github", checks: [] },
    })
  })

  it("avoids duplicate latest-row queries for containers", async () => {
    const containerTile = tile({
      type: "container",
      key: "c",
      container_name: "app",
    })
    if (containerTile.type !== "container")
      throw new Error("expected container")
    const result = await countQueries(() =>
      state.getMonitorState(containerTile, 60, now),
    )
    // 1 latest-row query + 1 oldest-24h restart count query (no duplicate latest query).
    expect(result.queries).toBe(2)
    expect(result.value).toMatchObject({
      status: "unknown",
      lastCheck: { timestamp: at(8), error: null },
      details: { type: "container", restartCount: 5, restarts24h: 2 },
    })
  })
})

describe("monitor detail page SQL queries (unlocked telemetry, ribbon, recent checks, range isolation)", () => {
  it("computes bounded SQL latency min / avg / p95 / max for host and website", async () => {
    const hostStats = await history.getLatencyStats("host", "h", "24h", now)
    expect(hostStats).not.toBeNull()
    expect(hostStats?.count).toBe(4)
    expect(hostStats?.min).toBe(10)
    expect(hostStats?.avg).toBeCloseTo(25)
    // percentile_cont(0.95) on [10, 20, 30, 40] = 30 + 0.85 * 10 = 38.5
    expect(hostStats?.p95).toBeCloseTo(38.5)
    expect(hostStats?.max).toBe(40)

    const websiteStats = await history.getLatencyStats(
      "website",
      "w",
      "24h",
      now,
    )
    expect(websiteStats).toMatchObject({
      count: 2,
      min: 100,
      avg: 110,
      max: 120,
    })
    expect(
      await history.getLatencyStats("host", "missing", "24h", now),
    ).toBeNull()
  })

  it("computes website HTTP status-code breakdown over selected range", async () => {
    await testDb.db.insert(websitePings).values([
      { key: "w-status", timestamp: at(10), latency: 50, statusCode: 200 },
      { key: "w-status", timestamp: at(9), latency: 55, statusCode: 200 },
      { key: "w-status", timestamp: at(8), latency: 60, statusCode: 302 },
      {
        key: "w-status",
        timestamp: at(7),
        latency: null,
        statusCode: 404,
        error: "HTTP 404",
      },
      {
        key: "w-status",
        timestamp: at(6),
        latency: null,
        statusCode: 503,
        error: "HTTP 503",
      },
      {
        key: "w-status",
        timestamp: at(5),
        latency: null,
        statusCode: null,
        error: "DNS lookup failed",
      },
    ])

    expect(
      await history.getWebsiteStatusBreakdown("w-status", "24h", now),
    ).toEqual([
      { bucket: "200", count: 2 },
      { bucket: "3xx", count: 1 },
      { bucket: "4xx", count: 1 },
      { bucket: "5xx", count: 1 },
      { bucket: "errors", count: 1 },
    ])
    expect(
      await history.getWebsiteStatusBreakdown("missing", "24h", now),
    ).toEqual([])
  })

  it("builds 48/56/60-bucket uptime ribbons for regular monitors and silent agents", async () => {
    const ribbon24h = await history.getUptimeRibbon("host", "h", "24h", 60, now)
    expect(ribbon24h).toHaveLength(48)
    // All 5 pings in the last 24h fall into the 11:30–12:00 bucket (4 up, 1 timeout).
    const degraded = ribbon24h.filter((b) => b.status === "degraded")
    expect(degraded).toHaveLength(1)
    expect(degraded[0]).toMatchObject({ total: 5, up: 4, availability: 0.8 })
    expect(ribbon24h.filter((b) => b.status === "no-data")).toHaveLength(47)

    const ribbon7d = await history.getUptimeRibbon("host", "h", "7d", 60, now)
    expect(ribbon7d).toHaveLength(56)
    expect(ribbon7d.some((b) => b.status === "down")).toBe(true)

    const ribbon30d = await history.getUptimeRibbon("host", "h", "30d", 60, now)
    expect(ribbon30d).toHaveLength(60)

    // Silent agent: 11:30..12:00 had a 10-min silence leaving 5/6 intervals up.
    const agentRibbon = await history.getUptimeRibbon(
      "agent",
      "a",
      "24h",
      60,
      now,
    )
    expect(agentRibbon).toHaveLength(48)
    const agentDegraded = agentRibbon.filter((b) => b.status === "degraded")
    expect(agentDegraded).toHaveLength(1)
    expect(agentDegraded[0]!.availability).toBeCloseTo(5 / 6)

    // Long agent poll intervals where expected === 0 inside a ribbon bucket:
    // 1) intervalSeconds = 600 (subMs = 20m, partial sub-interval at bucket edge)
    // 2) intervalSeconds = 1200 (subMs = 40m > 30m ribbon bucket on every 24h bucket)
    await testDb.db.insert(systemPings).values([
      // Bucket 10:00..10:30: all healthy
      { key: "a-long-int", timestamp: at(110), cpuPercent: 10 },
      // Bucket 10:30..11:00: mixed (1 ok, 1 error) -> degraded (50%)
      { key: "a-long-int", timestamp: at(80), cpuPercent: 12 },
      { key: "a-long-int", timestamp: at(70), error: "disk read failed" },
      // Bucket 11:00..11:30: all failed -> down (0%)
      { key: "a-long-int", timestamp: at(45), error: "agent error" },
      // Bucket 11:30..12:00: healthy
      { key: "a-long-int", timestamp: at(10), cpuPercent: 15 },
    ])

    const ribbon600 = await history.getUptimeRibbon(
      "agent",
      "a-long-int",
      "24h",
      600,
      now,
    )
    expect(ribbon600).toHaveLength(48)
    const bucket600 = (isoStart: string) =>
      ribbon600.find((b) => b.start.toISOString() === isoStart)
    // 10:00..10:30 (first report at 10:10 -> subStart 10:00, expected = 1) -> up
    expect(bucket600("2026-11-13T10:00:00.000Z")).toMatchObject({
      status: "up",
      availability: 1,
    })
    // 11:30..12:00 (currentSubStart = 12:00, effectiveEnd - effectiveStart = 30m,
    // subMs = 20m -> expected = 1) -> up
    expect(bucket600("2026-11-13T11:30:00.000Z")).toMatchObject({
      status: "up",
      availability: 1,
    })

    // Historical partial sub-interval case with intervalSeconds = 600 (subMs = 20m):
    // first report at 11:25 -> firstSubStart = 11:20;
    // bucket 11:00..11:30 has effectiveStart = 11:20, effectiveEnd = 11:30 (10m < 20m) ->
    // expected = 0 even though it's a historical bucket (< currentSubStart 12:00)!
    // Must report "up" (not "down") for healthy pings, and bucket 12:00..12:30
    // (in-progress, expected = 0) must also report "up".
    await testDb.db.insert(systemPings).values([
      {
        key: "a-partial-600",
        timestamp: new Date("2026-11-13T11:25:00.000Z"),
        cpuPercent: 10,
      },
      {
        key: "a-partial-600",
        timestamp: new Date("2026-11-13T11:50:00.000Z"),
        cpuPercent: 11,
      },
      {
        key: "a-partial-600",
        timestamp: new Date("2026-11-13T12:05:00.000Z"),
        cpuPercent: 12,
      },
    ])
    const ribbonPartial600 = await history.getUptimeRibbon(
      "agent",
      "a-partial-600",
      "24h",
      600,
      new Date("2026-11-13T12:15:00.000Z"),
    )
    expect(
      ribbonPartial600.find(
        (b) => b.start.toISOString() === "2026-11-13T11:00:00.000Z",
      ),
    ).toMatchObject({
      status: "up",
      availability: 1,
      total: 1,
      up: 1,
    })
    expect(
      ribbonPartial600.find(
        (b) => b.start.toISOString() === "2026-11-13T12:00:00.000Z",
      ),
    ).toMatchObject({
      status: "up",
      availability: 1,
      total: 1,
      up: 1,
    })

    // intervalSeconds = 1200 (subMs = 40m > 30m bucket -> expected === 0 on EVERY 24h bucket!)
    const ribbon1200 = await history.getUptimeRibbon(
      "agent",
      "a-long-int",
      "24h",
      1200,
      now,
    )
    expect(ribbon1200).toHaveLength(48)
    const bucket1200 = (isoStart: string) =>
      ribbon1200.find((b) => b.start.toISOString() === isoStart)
    expect(bucket1200("2026-11-13T10:00:00.000Z")).toMatchObject({
      status: "up",
      availability: 1,
      total: 1,
      up: 1,
    })
    expect(bucket1200("2026-11-13T10:30:00.000Z")).toMatchObject({
      status: "degraded",
      availability: 0.5,
      total: 2,
      up: 1,
    })
    expect(bucket1200("2026-11-13T11:00:00.000Z")).toMatchObject({
      status: "down",
      availability: 0,
      total: 1,
      up: 0,
    })
    expect(bucket1200("2026-11-13T11:30:00.000Z")).toMatchObject({
      status: "up",
      availability: 1,
      total: 1,
      up: 1,
    })
    // Bucket with no pings when expected === 0 stays no-data.
    expect(bucket1200("2026-11-13T09:30:00.000Z")).toMatchObject({
      status: "no-data",
      availability: null,
      total: 0,
      up: 0,
    })
  })

  it("returns bounded recent checks without leaking agent_id", async () => {
    const hostChecks = await history.getRecentChecks("host", "h", 3)
    expect(hostChecks).toHaveLength(3)
    expect(hostChecks[0]).toEqual({
      type: "host",
      timestamp: at(2),
      error: "timeout",
      latency: null,
    })
    expect(hostChecks[1]).toEqual({
      type: "host",
      timestamp: at(4),
      error: null,
      latency: 40,
    })
    expect(JSON.stringify(hostChecks)).not.toContain("agentId")
    expect(JSON.stringify(hostChecks)).not.toContain("agent_id")

    const ghChecks = await history.getRecentChecks("github", "gh-ok", 10)
    expect(ghChecks).toEqual([
      {
        type: "github",
        timestamp: at(1),
        error: null,
        commitHash: "abc123",
        totalChecks: 2,
        passedChecks: 1,
        failedChecks: 1,
        runningChecks: 0,
      },
    ])
  })

  it("detects agent reboots from uptime_seconds drops via SQL LAG", async () => {
    await testDb.db.insert(systemPings).values([
      { key: "a-reboot", timestamp: at(40), uptimeSeconds: 50_000 },
      { key: "a-reboot", timestamp: at(30), uptimeSeconds: 50_600 },
      // Reboot 1: uptime dropped from 50600 -> 120
      { key: "a-reboot", timestamp: at(25), uptimeSeconds: 120 },
      { key: "a-reboot", timestamp: at(15), uptimeSeconds: 720 },
      // Reboot 2: uptime dropped from 720 -> 30
      { key: "a-reboot", timestamp: at(5), uptimeSeconds: 30 },
    ])

    const reboots = await history.getAgentReboots("a-reboot", "24h", now)
    expect(reboots).toEqual([
      {
        detectedAt: at(5),
        previousUptimeSeconds: 720,
        newUptimeSeconds: 30,
      },
      {
        detectedAt: at(25),
        previousUptimeSeconds: 50_600,
        newUptimeSeconds: 120,
      },
    ])
    expect(await history.getAgentReboots("a", "24h", now)).toEqual([])
  })

  it("aggregates GitHub recent commits and check run history over range", async () => {
    await testDb.db.insert(githubCheckRun).values([
      {
        id: 8901,
        name: "build",
        status: "completed",
        conclusion: "success",
        detailsUrl: "https://github.com/owner/repo/runs/8901",
        startedAt: at(35),
        completedAt: at(33),
      },
      {
        id: 8902,
        name: "test",
        status: "in_progress",
        conclusion: null,
        detailsUrl: "https://github.com/owner/repo/runs/8902",
        startedAt: at(3),
        completedAt: null,
      },
    ])
    await testDb.db.insert(githubPings).values([
      {
        key: "gh-hist",
        timestamp: at(30),
        commitHash: "1111111aaa",
        checkRunId: 8001,
      },
      {
        key: "gh-hist",
        timestamp: at(30),
        commitHash: "1111111aaa",
        checkRunId: 8002,
      },
      // Re-poll of same commit shouldn't double-count checks!
      {
        key: "gh-hist",
        timestamp: at(25),
        commitHash: "1111111aaa",
        checkRunId: 8001,
      },
      {
        key: "gh-hist",
        timestamp: at(2),
        commitHash: "2222222bbb",
        checkRunId: 8901,
      },
      {
        key: "gh-hist",
        timestamp: at(2),
        commitHash: "2222222bbb",
        checkRunId: 8902,
      },
    ])
    await testDb.db.insert(githubCommits).values([
      { key: "gh-hist", commitHash: "1111111aaa", latestTimestamp: at(25) },
      { key: "gh-hist", commitHash: "2222222bbb", latestTimestamp: at(2) },
    ])

    const commits = await history.getGithubCommitHistory("gh-hist", "24h", now)
    expect(commits).toEqual([
      {
        commitHash: "2222222bbb",
        latestTimestamp: at(2),
        total: 2,
        passed: 1,
        failed: 0,
        running: 1,
        other: 0,
      },
      {
        commitHash: "1111111aaa",
        latestTimestamp: at(25),
        total: 2,
        passed: 1,
        failed: 1,
        running: 0,
        other: 0,
      },
    ])
  })

  it("isolates range queries so switching ranges never re-queries uptime or firstCheck", async () => {
    const spy = spyOn(testDb.db.$client, "unsafe")
    try {
      const rangeData = await detail.getMonitorRangeData(
        "host",
        "h",
        "7d",
        60,
        now,
      )
      expect(rangeData.range).toBe("7d")
      expect(rangeData.uptimeRibbon).toHaveLength(56)
      expect(rangeData.latencyStats?.count).toBe(4)
      // Host range query runs: getSeries (1) + getUptimeRibbon (1) +
      // getFailureIncidents (1) + getLatencyStats (1) = 4 queries; never
      // getUptime (total_24h/total_7d/total_30d) or getFirstCheck (min(timestamp)).
      expect(spy.mock.calls.length).toBe(4)
      const allSql = spy.mock.calls.map((call) => String(call[0])).join("\n")
      expect(allSql).not.toContain("total_24h")
      expect(allSql).not.toContain("total_30d")
    } finally {
      spy.mockRestore()
    }
  })
})

describe("getGithubCommitHistory bounded query semantics and plans", () => {
  type PlanNode = {
    "Node Type": string
    "Relation Name"?: string
    "Index Name"?: string
    "Sort Method"?: string
    "Actual Rows": number
    "Actual Loops": number
    "Temp Written Blocks"?: number
    Plans?: PlanNode[]
  }

  function collectPlanNodes(node: PlanNode): PlanNode[] {
    return [node, ...(node.Plans ?? []).flatMap(collectPlanNodes)]
  }

  function hasRelation(node: PlanNode, relation: string): boolean {
    return collectPlanNodes(node).some((n) => n["Relation Name"] === relation)
  }

  function checkRunJoinRows(nodes: PlanNode[]): number {
    const joinNodes = nodes.filter(
      (n) =>
        (n["Node Type"] === "Nested Loop" ||
          n["Node Type"] === "Hash Join" ||
          n["Node Type"] === "Merge Join") &&
        (n.Plans ?? []).some((child) =>
          hasRelation(child, "mon_github_check_run"),
        ),
    )
    expect(joinNodes.length).toBeGreaterThan(0)
    return Math.max(
      ...joinNodes.map((n) => n["Actual Rows"] * n["Actual Loops"]),
    )
  }

  async function explainCommitHistory(
    key: string,
    range: History.HistoryRange,
    limit = 20,
  ) {
    const query = history.buildGithubCommitHistoryQuery(key, range, now, limit)
    const compiled = (
      testDb.db as unknown as {
        dialect: {
          sqlToQuery: (q: unknown) => { sql: string; params: unknown[] }
        }
      }
    ).dialect.sqlToQuery(query)
    const rows = await testDb.db.$client.unsafe<
      Array<{ "QUERY PLAN": Array<{ Plan: PlanNode }> }>
    >(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${compiled.sql}`,
      compiled.params as never[],
    )
    return collectPlanNodes(rows[0]!["QUERY PLAN"][0]!.Plan)
  }

  beforeAll(async () => {
    await testDb.db.insert(githubCheckRun).values([
      {
        id: 9101,
        name: "build",
        status: "completed",
        conclusion: "success",
      },
      {
        id: 9102,
        name: "test",
        status: "completed",
        conclusion: "failure",
      },
      {
        id: 9103,
        name: "lint",
        status: "completed",
        conclusion: "skipped",
      },
      {
        id: 9104,
        name: "deploy",
        status: "completed",
        conclusion: "cancelled",
      },
      {
        id: 9105,
        name: "e2e",
        status: "in_progress",
        conclusion: null,
      },
      {
        id: 9106,
        name: "typecheck",
        status: "completed",
        conclusion: "neutral",
      },
      // Re-run of "test" with a higher GitHub check run id that succeeded.
      {
        id: 9202,
        name: "test",
        status: "completed",
        conclusion: "success",
      },
    ])

    await testDb.db.insert(githubPings).values([
      // Commit A: partial poll at at(40) after full poll at at(45) with an
      // interleaved error ping at at(42) and a cancelled ("other") check.
      {
        key: "gh-ch-sem",
        timestamp: at(45),
        commitHash: "aaaa111",
        checkRunId: 9101,
      },
      {
        key: "gh-ch-sem",
        timestamp: at(45),
        commitHash: "aaaa111",
        checkRunId: 9102,
      },
      {
        key: "gh-ch-sem",
        timestamp: at(45),
        commitHash: "aaaa111",
        checkRunId: 9104,
      },
      {
        key: "gh-ch-sem",
        timestamp: at(42),
        error: "GitHub API 502",
      },
      {
        key: "gh-ch-sem",
        timestamp: at(40),
        commitHash: "aaaa111",
        checkRunId: 9101,
      },

      // Commit B: cross-poll partial re-run ("test" switches 9102 -> 9202 at
      // at(30) while "build" stays at at(35)).
      {
        key: "gh-ch-sem",
        timestamp: at(35),
        commitHash: "bbbb222",
        checkRunId: 9101,
      },
      {
        key: "gh-ch-sem",
        timestamp: at(35),
        commitHash: "bbbb222",
        checkRunId: 9102,
      },
      {
        key: "gh-ch-sem",
        timestamp: at(30),
        commitHash: "bbbb222",
        checkRunId: 9202,
      },

      // Commit C: same-timestamp re-run tie-break (r.id DESC picks 9202 over 9102).
      {
        key: "gh-ch-sem",
        timestamp: at(20),
        commitHash: "cccc333",
        checkRunId: 9102,
      },
      {
        key: "gh-ch-sem",
        timestamp: at(20),
        commitHash: "cccc333",
        checkRunId: 9202,
      },

      // Commit D: older than 30d -> excluded from all ranges.
      {
        key: "gh-ch-sem",
        timestamp: at(40 * DAY),
        commitHash: "dddd444",
        checkRunId: 9101,
      },

      // Trailing error ping after commits must not drop commit history.
      {
        key: "gh-ch-sem",
        timestamp: at(5),
        error: "GitHub API 503",
      },

      // Range-boundary partial poll: full poll 26h ago (outside 24h, inside 7d),
      // partial poll 1h ago (inside 24h).
      {
        key: "gh-ch-boundary",
        timestamp: at(26 * 60),
        commitHash: "edge111",
        checkRunId: 9101,
      },
      {
        key: "gh-ch-boundary",
        timestamp: at(26 * 60),
        commitHash: "edge111",
        checkRunId: 9102,
      },
      {
        key: "gh-ch-boundary",
        timestamp: at(60),
        commitHash: "edge111",
        checkRunId: 9101,
      },
    ])

    // Large multi-thousand-row 30d datasets for EXPLAIN ANALYZE verification:
    // 1. Single commit polled 2,500 times x 6 checks = 15,000 rows over 30d.
    await testDb.db.$client.unsafe(`
      INSERT INTO mon_github_ping (key, timestamp, commit_hash, check_run_id)
      SELECT
        'gh-ch-perf-single',
        timestamptz '2026-10-15T00:00:00Z' + (g * interval '15 minutes'),
        'single0000000000000000000000000000000001',
        c.id
      FROM generate_series(1, 2500) AS g
      CROSS JOIN (VALUES (9101), (9102), (9103), (9104), (9105), (9106)) AS c(id)
    `)

    // 2. 30 distinct commits (> limit 20) x 100 polls x 6 checks = 18,000 rows over 30d.
    await testDb.db.$client.unsafe(`
      INSERT INTO mon_github_ping (key, timestamp, commit_hash, check_run_id)
      SELECT
        'gh-ch-perf-multi',
        timestamptz '2026-10-15T00:00:00Z' + (((cm - 1) * 100 + g) * interval '10 minutes'),
        'multi' || lpad(cm::text, 35, '0'),
        c.id
      FROM generate_series(1, 30) AS cm
      CROSS JOIN generate_series(1, 100) AS g
      CROSS JOIN (VALUES (9101), (9102), (9103), (9104), (9105), (9106)) AS c(id)
    `)

    // 3. 1,000 error-only pings (commit_hash IS NULL).
    await testDb.db.$client.unsafe(`
      INSERT INTO mon_github_ping (key, timestamp, error)
      SELECT
        'gh-ch-perf-err',
        timestamptz '2026-11-01T00:00:00Z' + (g * interval '1 minute'),
        'GitHub API 503'
      FROM generate_series(1, 1000) AS g
    `)

    // 4. 5,000 lifetime commits (4,980 older than 30d + 20 within 24h) x 2 checks = 10,000 rows.
    // Proves recent_commits is O(limit) rather than O(C_all_time).
    await testDb.db.$client.unsafe(`
      INSERT INTO mon_github_ping (key, timestamp, commit_hash, check_run_id)
      SELECT
        'gh-ch-perf-5k',
        CASE
          WHEN cm <= 4980 THEN timestamptz '2025-01-01T00:00:00Z' + (cm * interval '1 hour')
          ELSE timestamptz '2026-11-13T00:00:00Z' + ((cm - 4980) * interval '30 minutes')
        END,
        md5(cm::text) || lpad(cm::text, 8, '0'),
        c.id
      FROM generate_series(1, 5000) AS cm
      CROSS JOIN (VALUES (9101), (9102)) AS c(id)
    `)

    // Populate mon_github_commit summary table for all seeded commit-history keys.
    await testDb.db.$client.unsafe(`
      INSERT INTO mon_github_commit (key, commit_hash, latest_timestamp)
      SELECT key, commit_hash, MAX(timestamp)
      FROM mon_github_ping
      WHERE key IN (
        'gh-ch-sem',
        'gh-ch-boundary',
        'gh-ch-perf-single',
        'gh-ch-perf-multi',
        'gh-ch-perf-err',
        'gh-ch-perf-5k'
      )
        AND commit_hash IS NOT NULL
      GROUP BY key, commit_hash
      ON CONFLICT (key, commit_hash)
      DO UPDATE SET latest_timestamp = GREATEST(mon_github_commit.latest_timestamp, EXCLUDED.latest_timestamp)
    `)

    await testDb.db.$client.unsafe("VACUUM ANALYZE mon_github_ping")
    await testDb.db.$client.unsafe("VACUUM ANALYZE mon_github_commit")
    await testDb.db.$client.unsafe("VACUUM ANALYZE mon_github_check_run")
  })

  it("handles ordering, limits, re-runs, partial polls, error pings, range boundaries, and 0 rows", async () => {
    expect(
      await history.getGithubCommitHistory("gh-ch-missing", "30d", now),
    ).toEqual([])
    expect(
      await history.getGithubCommitHistory("gh-ch-sem", "24h", now, 0),
    ).toEqual([])
    expect(
      await history.getGithubCommitHistory("gh-ch-perf-err", "30d", now),
    ).toEqual([])

    const all = await history.getGithubCommitHistory("gh-ch-sem", "30d", now)
    expect(all).toEqual([
      {
        commitHash: "cccc333",
        latestTimestamp: at(20),
        total: 1,
        passed: 1,
        failed: 0,
        running: 0,
        other: 0,
      },
      {
        commitHash: "bbbb222",
        latestTimestamp: at(30),
        total: 2,
        passed: 2,
        failed: 0,
        running: 0,
        other: 0,
      },
      {
        commitHash: "aaaa111",
        latestTimestamp: at(40),
        total: 3,
        passed: 1,
        failed: 1,
        running: 0,
        other: 1,
      },
    ])

    // Limit returns only the most recent N commits.
    expect(
      await history.getGithubCommitHistory("gh-ch-sem", "30d", now, 2),
    ).toEqual(all.slice(0, 2))

    // Range boundary: 24h excludes the 26h-old poll; 7d includes both polls.
    expect(
      await history.getGithubCommitHistory("gh-ch-boundary", "24h", now),
    ).toEqual([
      {
        commitHash: "edge111",
        latestTimestamp: at(60),
        total: 1,
        passed: 1,
        failed: 0,
        running: 0,
        other: 0,
      },
    ])
    expect(
      await history.getGithubCommitHistory("gh-ch-boundary", "7d", now),
    ).toEqual([
      {
        commitHash: "edge111",
        latestTimestamp: at(60),
        total: 2,
        passed: 1,
        failed: 1,
        running: 0,
        other: 0,
      },
    ])
  })

  it("bounds scans, joins, and sorts on 15,000-row single-commit 30d history", async () => {
    const commits = await history.getGithubCommitHistory(
      "gh-ch-perf-single",
      "30d",
      now,
      20,
    )
    expect(commits).toEqual([
      {
        commitHash: "single0000000000000000000000000000000001",
        latestTimestamp: new Date(
          new Date("2026-10-15T00:00:00.000Z").getTime() + 2500 * 15 * 60_000,
        ),
        total: 6,
        passed: 3,
        failed: 1,
        running: 1,
        other: 1,
      },
    ])

    const nodes = await explainCommitHistory("gh-ch-perf-single", "30d", 20)
    const pingScans = nodes.filter(
      (n) => n["Relation Name"] === "mon_github_ping",
    )
    expect(pingScans.length).toBeGreaterThan(0)
    expect(pingScans.some((n) => n["Node Type"] === "Seq Scan")).toBe(false)
    expect(
      pingScans.some(
        (n) => n["Index Name"] === "github_ping_key_commit_timestamp_idx",
      ),
    ).toBe(true)

    const totalPingRows = pingScans.reduce(
      (sum, n) => sum + n["Actual Rows"] * n["Actual Loops"],
      0,
    )
    // 1 prev-poll seek + 12 rows (2 polls x 6 checks) = 13 rows out of 15,000.
    expect(totalPingRows).toBeLessThanOrEqual(40)
    // Join to mon_github_check_run processes only the 2-poll window (12 rows), never 15,000.
    expect(checkRunJoinRows(nodes)).toBeLessThanOrEqual(24)

    const commitScans = nodes.filter(
      (n) => n["Relation Name"] === "mon_github_commit",
    )
    expect(commitScans.length).toBeGreaterThan(0)
    expect(
      commitScans.every(
        (n) =>
          (n["Node Type"] === "Index Scan" ||
            n["Node Type"] === "Index Only Scan") &&
          n["Index Name"] === "github_commit_key_latest_timestamp_idx",
      ),
    ).toBe(true)
    expect(
      commitScans.reduce(
        (sum, n) => sum + n["Actual Rows"] * n["Actual Loops"],
        0,
      ),
    ).toBeLessThanOrEqual(1)
    expect(
      nodes.some(
        (n) =>
          n["Node Type"] === "Recursive Union" ||
          n["Node Type"] === "WorkTable Scan",
      ),
    ).toBe(false)

    const sortNodes = nodes.filter((n) => n["Node Type"] === "Sort")
    expect(
      sortNodes.some((n) =>
        (n["Sort Method"] ?? "").toLowerCase().includes("external"),
      ),
    ).toBe(false)
    expect(nodes.some((n) => (n["Temp Written Blocks"] ?? 0) > 0)).toBe(false)
    const maxSortRows = Math.max(
      0,
      ...sortNodes.map((n) => n["Actual Rows"] * n["Actual Loops"]),
    )
    expect(maxSortRows).toBeLessThanOrEqual(24)
  })

  it("caps commit selection and bounds joins/sorts on 18,000-row 30-commit 30d history", async () => {
    const commits = await history.getGithubCommitHistory(
      "gh-ch-perf-multi",
      "30d",
      now,
      20,
    )
    expect(commits).toHaveLength(20)
    expect(commits[0]).toMatchObject({
      commitHash: `multi${"30".padStart(35, "0")}`,
      total: 6,
      passed: 3,
      failed: 1,
      running: 1,
      other: 1,
    })
    expect(commits[19]).toMatchObject({
      commitHash: `multi${"11".padStart(35, "0")}`,
      total: 6,
      passed: 3,
      failed: 1,
      running: 1,
      other: 1,
    })

    const nodes = await explainCommitHistory("gh-ch-perf-multi", "30d", 20)
    const pingScans = nodes.filter(
      (n) => n["Relation Name"] === "mon_github_ping",
    )
    expect(pingScans.length).toBeGreaterThan(0)
    expect(pingScans.some((n) => n["Node Type"] === "Seq Scan")).toBe(false)
    expect(
      pingScans.some(
        (n) => n["Index Name"] === "github_ping_key_commit_timestamp_idx",
      ),
    ).toBe(true)

    const commitScans = nodes.filter(
      (n) => n["Relation Name"] === "mon_github_commit",
    )
    expect(commitScans.length).toBeGreaterThan(0)
    expect(
      commitScans.every(
        (n) =>
          (n["Node Type"] === "Index Scan" ||
            n["Node Type"] === "Index Only Scan") &&
          n["Index Name"] === "github_commit_key_latest_timestamp_idx",
      ),
    ).toBe(true)
    expect(
      commitScans.reduce(
        (sum, n) => sum + n["Actual Rows"] * n["Actual Loops"],
        0,
      ),
    ).toBeLessThanOrEqual(20)
    expect(
      nodes.some(
        (n) =>
          n["Node Type"] === "Recursive Union" ||
          n["Node Type"] === "WorkTable Scan",
      ),
    ).toBe(false)

    const totalPingRows = pingScans.reduce(
      (sum, n) => sum + n["Actual Rows"] * n["Actual Loops"],
      0,
    )
    // 20 prev-poll seeks + 240 rows (20 commits x 2 polls x 6 checks) = 260 rows out of 18,000.
    expect(totalPingRows).toBeLessThanOrEqual(300)
    // Join to mon_github_check_run processes at most limit * 2 * checks (240 rows), never 18,000.
    expect(checkRunJoinRows(nodes)).toBeLessThanOrEqual(300)

    const sortNodes = nodes.filter((n) => n["Node Type"] === "Sort")
    expect(
      sortNodes.some((n) =>
        (n["Sort Method"] ?? "").toLowerCase().includes("external"),
      ),
    ).toBe(false)
    expect(nodes.some((n) => (n["Temp Written Blocks"] ?? 0) > 0)).toBe(false)
    // Sort feeding DISTINCT ON receives at most limit * 2 * checks (240 rows), never 18,000.
    const maxSortRows = Math.max(
      0,
      ...sortNodes.map((n) => n["Actual Rows"] * n["Actual Loops"]),
    )
    expect(maxSortRows).toBeLessThanOrEqual(300)
  })

  it("stays O(limit) over 5,000 lifetime commits with Index Only Scan, 0 recursive CTE, and 0 commit-selection sort", async () => {
    const commits20 = await history.getGithubCommitHistory(
      "gh-ch-perf-5k",
      "24h",
      now,
      20,
    )
    expect(commits20).toHaveLength(20)
    expect(commits20[0]).toMatchObject({
      latestTimestamp: new Date("2026-11-13T10:00:00.000Z"),
      total: 2,
      passed: 1,
      failed: 1,
      running: 0,
      other: 0,
    })
    expect(commits20[19]).toMatchObject({
      latestTimestamp: new Date("2026-11-13T00:30:00.000Z"),
      total: 2,
      passed: 1,
      failed: 1,
      running: 0,
      other: 0,
    })

    for (const limit of [20, 5]) {
      const nodes = await explainCommitHistory("gh-ch-perf-5k", "24h", limit)

      // Zero recursive CTE or worktable scans over lifetime commits.
      expect(
        nodes.some(
          (n) =>
            n["Node Type"] === "Recursive Union" ||
            n["Node Type"] === "WorkTable Scan",
        ),
      ).toBe(false)

      // Zero sequential scans on mon_github_commit or mon_github_ping.
      expect(
        nodes.some(
          (n) =>
            n["Node Type"] === "Seq Scan" &&
            (n["Relation Name"] === "mon_github_commit" ||
              n["Relation Name"] === "mon_github_ping"),
        ),
      ).toBe(false)

      // mon_github_commit uses the composite index directly and reads at most `limit` rows (NOT 5,000!).
      const commitScans = nodes.filter(
        (n) => n["Relation Name"] === "mon_github_commit",
      )
      expect(commitScans.length).toBeGreaterThan(0)
      expect(
        commitScans.every(
          (n) =>
            (n["Node Type"] === "Index Scan" ||
              n["Node Type"] === "Index Only Scan") &&
            n["Index Name"] === "github_commit_key_latest_timestamp_idx",
        ),
      ).toBe(true)
      const totalCommitRows = commitScans.reduce(
        (sum, n) => sum + n["Actual Rows"] * n["Actual Loops"],
        0,
      )
      expect(totalCommitRows).toBeLessThanOrEqual(limit)

      // The Limit node over mon_github_commit must NOT wrap a Sort / Incremental Sort.
      const commitLimits = nodes.filter(
        (n) =>
          n["Node Type"] === "Limit" && hasRelation(n, "mon_github_commit"),
      )
      expect(commitLimits.length).toBeGreaterThan(0)
      expect(
        commitLimits.some((limitNode) =>
          collectPlanNodes(limitNode).some(
            (child) =>
              child["Node Type"] === "Sort" ||
              child["Node Type"] === "Incremental Sort",
          ),
        ),
      ).toBe(false)

      // Downstream ping scan and check-run join stay strictly O(limit).
      const pingScans = nodes.filter(
        (n) => n["Relation Name"] === "mon_github_ping",
      )
      const totalPingRows = pingScans.reduce(
        (sum, n) => sum + n["Actual Rows"] * n["Actual Loops"],
        0,
      )
      expect(totalPingRows).toBeLessThanOrEqual(limit * 4)
      expect(checkRunJoinRows(nodes)).toBeLessThanOrEqual(limit * 4)

      // Zero external/temp disk sorts.
      const sortNodes = nodes.filter(
        (n) =>
          n["Node Type"] === "Sort" || n["Node Type"] === "Incremental Sort",
      )
      expect(
        sortNodes.some((n) =>
          (n["Sort Method"] ?? "").toLowerCase().includes("external"),
        ),
      ).toBe(false)
      expect(nodes.some((n) => (n["Temp Written Blocks"] ?? 0) > 0)).toBe(false)
    }
  })

  it("short-circuits error-only histories via composite index without scanning error pings", async () => {
    const nodes = await explainCommitHistory("gh-ch-perf-err", "30d", 20)
    const commitScans = nodes.filter(
      (n) => n["Relation Name"] === "mon_github_commit",
    )
    expect(commitScans.length).toBeGreaterThan(0)
    expect(
      commitScans.every(
        (n) =>
          (n["Node Type"] === "Index Scan" ||
            n["Node Type"] === "Index Only Scan") &&
          n["Index Name"] === "github_commit_key_latest_timestamp_idx",
      ),
    ).toBe(true)
    expect(
      commitScans.reduce(
        (sum, n) => sum + n["Actual Rows"] * n["Actual Loops"],
        0,
      ),
    ).toBe(0)

    const pingScans = nodes.filter(
      (n) => n["Relation Name"] === "mon_github_ping",
    )
    expect(pingScans.length).toBeGreaterThan(0)
    expect(pingScans.some((n) => n["Node Type"] === "Seq Scan")).toBe(false)
    const totalPingRows = pingScans.reduce(
      (sum, n) => sum + n["Actual Rows"] * n["Actual Loops"],
      0,
    )
    expect(totalPingRows).toBe(0)
  })

  it("migration 0006 backfill populates mon_github_commit with MAX(timestamp), ignores NULL commit_hash, and is idempotent", async () => {
    const backfillKey = "gh-backfill-0006"
    await testDb.db.insert(githubPings).values([
      {
        key: backfillKey,
        timestamp: at(90),
        commitHash: "bf11111",
        checkRunId: 9101,
      },
      {
        key: backfillKey,
        timestamp: at(30),
        commitHash: "bf11111",
        checkRunId: 9102,
      },
      {
        key: backfillKey,
        timestamp: at(60),
        commitHash: "bf11111",
        checkRunId: 9101,
      },
      {
        key: backfillKey,
        timestamp: at(45),
        commitHash: "bf22222",
        checkRunId: 9101,
      },
      {
        key: backfillKey,
        timestamp: at(50),
        commitHash: "bf33333",
        checkRunId: 9101,
      },
      // Error ping with commit_hash IS NULL must be ignored by backfill.
      {
        key: backfillKey,
        timestamp: at(5),
        error: "GitHub API 503",
      },
    ])
    // Pre-existing newer row for bf33333 must not regress when backfill runs.
    await testDb.db.insert(githubCommits).values({
      key: backfillKey,
      commitHash: "bf33333",
      latestTimestamp: at(10),
    })

    const migrationPath = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../../../packages/db/drizzle/0006_github_commit_summary.sql",
    )
    const migrationSql = readFileSync(migrationPath, "utf8")
    const statements = migrationSql
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean)
    const backfillSql = statements.find((s) =>
      s.toUpperCase().startsWith("INSERT INTO"),
    )
    expect(backfillSql).toBeDefined()

    // Run twice to verify full idempotency.
    await testDb.db.$client.unsafe(backfillSql!)
    await testDb.db.$client.unsafe(backfillSql!)

    const rows = await testDb.db
      .select()
      .from(githubCommits)
      .where(eq(githubCommits.key, backfillKey))
      .orderBy(asc(githubCommits.commitHash))

    expect(rows).toEqual([
      {
        key: backfillKey,
        commitHash: "bf11111",
        latestTimestamp: at(30),
      },
      {
        key: backfillKey,
        commitHash: "bf22222",
        latestTimestamp: at(45),
      },
      {
        key: backfillKey,
        commitHash: "bf33333",
        latestTimestamp: at(10),
      },
    ])
  })
})
