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
import {
  containerPings,
  githubCheckRun,
  githubPings,
  hostPings,
  systemPings,
  websitePings,
} from "@mon/db/schema"
import { createTestDb, type TestDb } from "@mon/test-utils"

import type * as Monitors from "."
import type * as Details from "./details"
import type * as History from "./history"
import type * as State from "./state"

let testDb: TestDb
let history: typeof History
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
