import { mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test"

import { ConfigSchema, toPublicTile } from "@mon/config/schema"
import {
  containerPings,
  githubCheckRun,
  githubPings,
  hostPings,
  systemPings,
  websitePings,
} from "@mon/db/schema"
import { createTestDb, type TestDb } from "@mon/test-utils"

import { env } from "@/env"
import type * as GroupAction from "@/lib/server/actions/get-group-tile-info"
import type * as MonitorAction from "@/lib/server/actions/get-monitor-tile-info"
import type * as ConfigCache from "@/lib/server/config-cache"

import type * as Snapshot from "./snapshot"
import type * as State from "./state"

type PlanNode = {
  "Node Type": string
  "Relation Name"?: string
  "Index Name"?: string
  "Actual Rows": number
  "Actual Loops": number
  Plans?: PlanNode[]
}

function collectPlanNodes(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(collectPlanNodes)]
}

const mutableEnv: { CONFIG_PATH: string } = env

let testDb: TestDb
let configDir: string
let originalConfigPath: string
let snapshot: typeof Snapshot
let state: typeof State
let configCache: typeof ConfigCache
let monitorAction: typeof MonitorAction
let groupAction: typeof GroupAction

const SECRET_GH_TOKEN = "ghp_snapshot_super_secret_token_12345"
const AGENT_TOKEN_HASH = "a".repeat(64)

// Relative to current time so getMonitorTileInfo()/getGroupTileInfo() (which
// use `new Date()`) agree identically with buildBoardSnapshot(..., now).
const now = new Date()
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000)
const daysFromNow = (d: number) => new Date(now.getTime() + d * 86_400_000)

const BOARD_TOML = `
[options]
hide_grouped_tiles = true

[agents.default]
token_hash = "${AGENT_TOKEN_HASH}"
description = "Primary agent"

[agents.edge]
token_hash = "${"b".repeat(64)}"

[[tiles]]
type = "logo"

[[tiles]]
type = "theme"

[[tiles]]
type = "group"
key = "grp-all"
name = "Everything"
members = ["grp-web", "grp-infra", "host-ok"]

[[tiles]]
type = "group"
key = "grp-web"
name = "Web"
members = ["site-ok", "site-cert", "site-down"]

[[tiles]]
type = "group"
key = "grp-infra"
name = "Infra"
members = ["host-ok", "ctr-restarts", "ctr-unhealthy", "agent-warn", "gh-partial"]

[[tiles]]
type = "group"
key = "grp-empty-data"
name = "Fresh"
members = ["host-missing", "site-missing", "ctr-missing", "agent-missing", "gh-empty"]

[[tiles]]
type = "host"
key = "host-ok"
name = "Router"
address = "192.0.2.1"
agent = "edge"

[[tiles]]
type = "host"
key = "host-down"
name = "Broken Host"
address = "192.0.2.2"

[[tiles]]
type = "host"
key = "host-stale"
name = "Stale Host"
address = "192.0.2.3"

[[tiles]]
type = "host"
key = "host-missing"
name = "No Data Host"
address = "192.0.2.4"

[[tiles]]
type = "host"
key = "shared-key"
name = "Shared Host"
address = "192.0.2.5"

[[tiles]]
type = "website"
key = "shared-key"
name = "Shared Website"
url = "https://shared.example.com"

[[tiles]]
type = "website"
key = "site-ok"
name = "OK Site"
url = "https://ok.example.com"

[[tiles]]
type = "website"
key = "site-cert"
name = "Cert Warning"
url = "https://cert.example.com"

[[tiles]]
type = "website"
key = "site-down"
name = "Down Site"
url = "https://down.example.com"

[[tiles]]
type = "website"
key = "site-missing"
name = "Missing Site"
url = "https://missing.example.com"

[[tiles]]
type = "container"
key = "ctr-restarts"
name = "App Container"
container_name = "app"
docker_socket = "unix:///custom/docker.sock"

[[tiles]]
type = "container"
key = "ctr-recreated"
name = "Recreated Container"
container_name = "recreated"

[[tiles]]
type = "container"
key = "ctr-unhealthy"
name = "Unhealthy Container"
container_name = "cache"

[[tiles]]
type = "container"
key = "ctr-missing"
name = "Missing Container"
container_name = "none"

[[tiles]]
type = "agent"
key = "agent-warn"
name = "Warn Machine"
agent = "edge"
disks = [{ path = "/", name = "/" }, { path = "/mnt", name = "/mnt" }, { path = "/missing", name = "/missing" }]

[[tiles]]
type = "agent"
key = "agent-silent"
name = "Silent Machine"
agent = "default"

[[tiles]]
type = "agent"
key = "agent-error"
name = "Errored Machine"
agent = "default"

[[tiles]]
type = "agent"
key = "agent-missing"
name = "Missing Machine"
agent = "default"

[[tiles]]
type = "github"
key = "gh-partial"
name = "Partial CI"
repo = "owner/partial"
github_token = "${SECRET_GH_TOKEN}"

[[tiles]]
type = "github"
key = "gh-rerun-partial"
name = "Rerun CI"
repo = "owner/rerun"
github_token = "${SECRET_GH_TOKEN}"

[[tiles]]
type = "github"
key = "gh-error-latest"
name = "Error CI"
repo = "owner/error"
github_token = "${SECRET_GH_TOKEN}"

[[tiles]]
type = "github"
key = "gh-error-recovery"
name = "Recovery CI"
repo = "owner/recovery"
github_token = "${SECRET_GH_TOKEN}"

[[tiles]]
type = "github"
key = "gh-new-commit"
name = "New Commit CI"
repo = "owner/new-commit"
github_token = "${SECRET_GH_TOKEN}"

[[tiles]]
type = "github"
key = "gh-empty"
name = "Empty CI"
repo = "owner/empty"
github_token = "${SECRET_GH_TOKEN}"
`

beforeAll(async () => {
  testDb = await createTestDb()
  await mock.module("@/lib/server/db", () => ({ db: testDb.db }))

  configDir = mkdtempSync(join(tmpdir(), "mon-snapshot-db-test-"))
  const configPath = join(configDir, "config.toml")
  writeFileSync(configPath, BOARD_TOML)
  originalConfigPath = env.CONFIG_PATH
  mutableEnv.CONFIG_PATH = configPath

  configCache = await import("@/lib/server/config-cache")
  configCache._resetCache()
  snapshot = await import("./snapshot")
  state = await import("./state")
  monitorAction = await import("@/lib/server/actions/get-monitor-tile-info")
  groupAction = await import("@/lib/server/actions/get-group-tile-info")

  // Host pings
  await testDb.db.insert(hostPings).values([
    { key: "host-ok", timestamp: minutesAgo(10), latency: 9.5 },
    { key: "host-ok", timestamp: minutesAgo(1), latency: 2.25 },
    {
      key: "host-down",
      timestamp: minutesAgo(1),
      latency: null,
      error: "timeout",
    },
    { key: "host-stale", timestamp: minutesAgo(15), latency: 4.5 },
    { key: "shared-key", timestamp: minutesAgo(1), latency: 1.5 },
  ])

  // Website pings
  await testDb.db.insert(websitePings).values([
    {
      key: "shared-key",
      timestamp: minutesAgo(1),
      latency: 42,
      statusCode: 200,
      certExpiresAt: daysFromNow(90),
    },
    {
      key: "site-ok",
      timestamp: minutesAgo(1),
      latency: 85,
      statusCode: 302,
      redirectLocation: "/dashboard",
      certExpiresAt: daysFromNow(60),
    },
    {
      key: "site-cert",
      timestamp: minutesAgo(1),
      latency: 110,
      statusCode: 200,
      certExpiresAt: daysFromNow(5.5),
    },
    {
      key: "site-down",
      timestamp: minutesAgo(1),
      latency: null,
      statusCode: 503,
      error: "HTTP 503",
    },
  ])

  // Container pings (latest + 24h baseline + recreated reset + unhealthy)
  await testDb.db.insert(containerPings).values([
    // Outside 24h window: ignored for baseline
    {
      key: "ctr-restarts",
      timestamp: new Date(now.getTime() - 30 * 3_600_000),
      state: "running",
      health: "healthy",
      restartCount: 0,
    },
    // Oldest inside 24h window: restartCount = 2
    {
      key: "ctr-restarts",
      timestamp: new Date(now.getTime() - 12 * 3_600_000),
      state: "running",
      health: "healthy",
      restartCount: 2,
    },
    // Latest: restartCount = 5 -> restarts24h = 3
    {
      key: "ctr-restarts",
      timestamp: minutesAgo(1),
      state: "running",
      health: "healthy",
      restartCount: 5,
      startedAt: new Date(now.getTime() - 6 * 3_600_000),
      exitCode: 0,
      oomKilled: false,
      image: "ghcr.io/example/app:1.2.3",
      imageVersion: "1.2.3",
      cpuPercent: 12.5,
      memoryBytes: 3_500_000_000,
      memoryLimitBytes: 8_000_000_000,
    },
    // Recreated container: restart counter dropped from 4 to 0 -> restarts24h = null
    {
      key: "ctr-recreated",
      timestamp: minutesAgo(60),
      state: "running",
      restartCount: 4,
    },
    {
      key: "ctr-recreated",
      timestamp: minutesAgo(1),
      state: "running",
      health: "healthy",
      restartCount: 0,
      memoryBytes: 256_000_000,
      memoryLimitBytes: 1_000_000_000,
    },
    // Unhealthy + restarting container
    {
      key: "ctr-unhealthy",
      timestamp: minutesAgo(1),
      state: "restarting",
      health: "unhealthy",
      restartCount: 1,
      exitCode: 137,
      oomKilled: true,
    },
  ])

  // Agent (system) pings
  await testDb.db.insert(systemPings).values([
    {
      key: "agent-warn",
      timestamp: minutesAgo(1),
      cpuPercent: 24.5,
      memoryBytes: 7_500_000_000,
      memoryTotalBytes: 8_000_000_000,
      uptimeSeconds: 123_456,
      disks: [
        { name: "/", usedBytes: 94_000_000_000, totalBytes: 100_000_000_000 },
        {
          name: "/mnt",
          usedBytes: 20_000_000_000,
          totalBytes: 100_000_000_000,
        },
      ],
    },
    {
      key: "agent-silent",
      timestamp: minutesAgo(15),
      cpuPercent: 5,
      memoryBytes: 2_000_000_000,
      memoryTotalBytes: 8_000_000_000,
      uptimeSeconds: 600,
      disks: [],
    },
    {
      key: "agent-error",
      timestamp: minutesAgo(1),
      error: "disk read failed",
    },
  ])

  // GitHub check runs & pings covering partial-poll, re-run, error, recovery, new commit
  await testDb.db.insert(githubCheckRun).values([
    {
      id: 9001,
      name: "build",
      status: "completed",
      conclusion: "success",
      startedAt: minutesAgo(5),
      completedAt: minutesAgo(4),
    },
    {
      id: 9002,
      name: "test",
      status: "completed",
      conclusion: "failure",
      startedAt: minutesAgo(5),
      completedAt: minutesAgo(4),
    },
    {
      id: 9003,
      name: "test",
      status: "completed",
      conclusion: "success",
      startedAt: minutesAgo(2),
      completedAt: minutesAgo(1),
    },
    {
      id: 9004,
      name: "lint",
      status: "in_progress",
      conclusion: null,
      startedAt: minutesAgo(1),
      completedAt: null,
    },
  ])

  await testDb.db.insert(githubPings).values([
    // Partial poll mid-update
    {
      key: "gh-partial",
      timestamp: minutesAgo(2),
      commitHash: "sha-p1",
      checkRunId: 9001,
    },
    {
      key: "gh-partial",
      timestamp: minutesAgo(2),
      commitHash: "sha-p1",
      checkRunId: 9002,
    },
    {
      key: "gh-partial",
      timestamp: minutesAgo(1),
      commitHash: "sha-p1",
      checkRunId: 9001,
    },

    // Partial re-run: "test" replaced by 9003 at t2 while "build" stays from t1
    {
      key: "gh-rerun-partial",
      timestamp: minutesAgo(2),
      commitHash: "sha-r1",
      checkRunId: 9001,
    },
    {
      key: "gh-rerun-partial",
      timestamp: minutesAgo(2),
      commitHash: "sha-r1",
      checkRunId: 9002,
    },
    {
      key: "gh-rerun-partial",
      timestamp: minutesAgo(1),
      commitHash: "sha-r1",
      checkRunId: 9003,
    },

    // Latest ping is an error
    {
      key: "gh-error-latest",
      timestamp: minutesAgo(2),
      commitHash: "sha-e1",
      checkRunId: 9001,
    },
    {
      key: "gh-error-latest",
      timestamp: minutesAgo(1),
      error: "GitHub API 503",
    },

    // Error ping between two polls of the same commit, latest partial
    {
      key: "gh-error-recovery",
      timestamp: minutesAgo(3),
      commitHash: "sha-rec",
      checkRunId: 9001,
    },
    {
      key: "gh-error-recovery",
      timestamp: minutesAgo(3),
      commitHash: "sha-rec",
      checkRunId: 9002,
    },
    {
      key: "gh-error-recovery",
      timestamp: minutesAgo(2),
      error: "GitHub API 502",
    },
    {
      key: "gh-error-recovery",
      timestamp: minutesAgo(1),
      commitHash: "sha-rec",
      checkRunId: 9001,
    },

    // New commit supersedes old commit completely
    {
      key: "gh-new-commit",
      timestamp: minutesAgo(2),
      commitHash: "sha-old",
      checkRunId: 9001,
    },
    {
      key: "gh-new-commit",
      timestamp: minutesAgo(2),
      commitHash: "sha-old",
      checkRunId: 9002,
    },
    {
      key: "gh-new-commit",
      timestamp: minutesAgo(1),
      commitHash: "sha-new",
      checkRunId: 9004,
    },
  ])

  // Historical rows on extra host & GitHub keys so Postgres prefers index probes.
  await testDb.db.$client.unsafe(`
    INSERT INTO mon_host_ping (key, timestamp, latency)
    SELECT 'host-hist', timestamptz '2026-11-01T00:00:00Z' + (g * interval '1 minute'), 5.0
    FROM generate_series(1, 2000) AS g
  `)
  await testDb.db.$client.unsafe(`
    INSERT INTO mon_github_ping (key, timestamp, commit_hash, check_run_id)
    SELECT
      'gh-hist',
      timestamptz '2026-11-01T00:00:00Z' + (g * interval '1 minute'),
      'sha-hist',
      c.id
    FROM generate_series(1, 2000) AS g
    CROSS JOIN (VALUES (9001), (9002)) AS c(id)
  `)
  await testDb.db.$client.unsafe(
    "ANALYZE mon_host_ping; ANALYZE mon_website_ping; ANALYZE mon_container_ping; ANALYZE mon_system_ping; ANALYZE mon_github_ping; ANALYZE mon_github_check_run;",
  )
}, 120_000)

afterAll(() => {
  mutableEnv.CONFIG_PATH = originalConfigPath
  if (configDir) rmSync(configDir, { recursive: true, force: true })
  testDb?.stop()
})

async function countQueries<T>(fn: () => Promise<T>) {
  const spy = spyOn(testDb.db.$client, "unsafe")
  try {
    const value = await fn()
    return { value, queries: spy.mock.calls.length }
  } finally {
    spy.mockRestore()
  }
}

describe("getBoardSnapshot batched SQL snapshot", () => {
  it("matches getMonitorTileInfo() identically across all 5 monitor types and edge cases", async () => {
    const { config } = await configCache.getConfigState()
    if (!config) throw new Error("expected valid config")

    const board = await snapshot.buildBoardSnapshot(config, null, now)
    expect(board.generatedAt).toBe(now.toISOString())
    expect(board.configError).toBeNull()

    for (const tile of config.tiles) {
      if (
        tile.type !== "host" &&
        tile.type !== "website" &&
        tile.type !== "container" &&
        tile.type !== "agent" &&
        tile.type !== "github"
      ) {
        continue
      }

      const id = snapshot.monitorSnapshotKey(tile.type, tile.key)
      const expected = {
        ...(await state.getMonitorState(tile, 60, now)),
        config: toPublicTile(tile),
      }
      expect(board.monitors[id]).toEqual(expected)

      // Also verify exact parity with the public Server Action.
      const fromAction = await monitorAction.getMonitorTileInfo(
        tile.type,
        tile.key,
      )
      expect(board.monitors[id]).toEqual(fromAction!)
    }

    // Spot-check key derived fields & bigint number parsing
    expect(board.monitors["host:shared-key"]?.details).toEqual({
      type: "host",
      latency: 1.5,
    })
    expect(board.monitors["website:shared-key"]?.details).toMatchObject({
      type: "website",
      latency: 42,
      statusCode: 200,
    })
    expect(board.monitors["container:ctr-restarts"]?.details).toMatchObject({
      restartCount: 5,
      restarts24h: 3,
      memory: 3_500_000_000,
      memoryLimit: 8_000_000_000,
    })
    expect(board.monitors["container:ctr-recreated"]?.details).toMatchObject({
      restartCount: 0,
      restarts24h: null,
    })
    expect(board.monitors["agent:agent-warn"]?.warnings).toEqual([
      "Disk (/) 94% full",
      "Disk (/missing) not reported",
      "Memory 94% used",
    ])
    expect(board.monitors["agent:agent-silent"]?.status).toBe("offline")
    expect(board.monitors["agent:agent-silent"]?.stale).toBe(true)
    expect(board.monitors["github:gh-partial"]?.warnings).toEqual([
      "Check test failed",
    ])
    expect(board.monitors["github:gh-rerun-partial"]?.warnings).toEqual([])
    expect(board.monitors["github:gh-error-latest"]?.status).toBe("offline")
    expect(board.monitors["github:gh-error-latest"]?.details).toEqual({
      type: "github",
      commitHash: null,
      checks: [],
    })
    expect(board.monitors["github:gh-error-recovery"]?.warnings).toEqual([
      "Check test failed",
    ])
    expect(board.monitors["github:gh-new-commit"]?.details).toEqual({
      type: "github",
      commitHash: "sha-new",
      checks: [
        {
          name: "lint",
          status: "in_progress",
          conclusion: null,
          detailsUrl: null,
          startedAt: minutesAgo(1),
          completedAt: null,
        },
      ],
    })
  })

  it("computes group and nested group rollups identically to getGroupTileInfo()", async () => {
    const { config } = await configCache.getConfigState()
    if (!config) throw new Error("expected valid config")

    const board = await snapshot.buildBoardSnapshot(config, null, now)

    for (const key of ["grp-all", "grp-web", "grp-infra", "grp-empty-data"]) {
      const expected = await groupAction.getGroupTileInfo(key)
      expect(board.groups[key]).toEqual(expected!)
    }

    // host-ok appears in both grp-all and grp-infra; counted once in grp-all.
    // grp-all distinct monitors: site-ok, site-cert, site-down (3) +
    // host-ok, ctr-restarts, ctr-unhealthy, agent-warn, gh-partial (5) = 8.
    expect(board.groups["grp-all"]?.summary.total).toBe(8)
    expect(board.groups["grp-all"]?.tone).toBe("down")
  })

  it("executes O(1) batched SQL queries regardless of monitor and group count", async () => {
    const { config } = await configCache.getConfigState()
    if (!config) throw new Error("expected valid config")

    // 23 monitors across all 5 types + 4 groups (nested) -> 6 SQL queries total:
    // 1 host + 1 website + 2 container (latest + 24h baseline) + 1 agent + 1 github,
    // and 0 queries for group rollups!
    const full = await countQueries(() =>
      snapshot.buildBoardSnapshot(config, null, now),
    )
    expect(full.queries).toBe(6)

    // Only hosts (even with multiple hosts) -> 1 SQL query.
    const hostsOnly = ConfigSchema.parse({
      tiles: [
        { type: "host", key: "host-ok", address: "192.0.2.1" },
        { type: "host", key: "host-down", address: "192.0.2.2" },
        { type: "host", key: "host-stale", address: "192.0.2.3" },
        { type: "group", key: "g1", members: ["host-ok", "host-down"] },
      ],
    })
    const hostResult = await countQueries(() =>
      snapshot.buildBoardSnapshot(hostsOnly, null, now),
    )
    expect(hostResult.queries).toBe(1)

    // Empty / chrome-only board -> 0 SQL queries.
    const emptyBoard = ConfigSchema.parse({
      tiles: [{ type: "logo" }, { type: "theme" }],
    })
    const emptyResult = await countQueries(() =>
      snapshot.buildBoardSnapshot(emptyBoard, null, now),
    )
    expect(emptyResult.queries).toBe(0)
    expect(emptyResult.value.monitors).toEqual({})
    expect(emptyResult.value.groups).toEqual({})
  })

  it("never leaks server-only or secret config fields into BoardSnapshot", async () => {
    const board = await snapshot.getBoardSnapshot(now)
    const serialized = JSON.stringify(board)

    expect(serialized).not.toContain(SECRET_GH_TOKEN)
    expect(serialized).not.toContain(AGENT_TOKEN_HASH)
    expect(serialized).not.toContain("docker_socket")
    expect(serialized).not.toContain("github_token")
    expect(serialized).not.toContain("token_hash")
    expect(serialized).not.toContain("interval_seconds")
    expect(serialized).not.toContain("/custom/docker.sock")
    expect("agents" in board.config).toBe(false)
    expect("notifications" in board.config).toBe(false)
    for (const info of Object.values(board.monitors)) {
      expect("agent" in info.config).toBe(false)
      expect("github_token" in info.config).toBe(false)
      expect("docker_socket" in info.config).toBe(false)
      expect("interval_seconds" in info.config).toBe(false)
    }
  })

  it("excludes ungrouped hidden monitors and unreachable hidden groups while keeping hidden members of visible groups", async () => {
    const visibilityConfig = ConfigSchema.parse({
      tiles: [
        // Ungrouped hidden monitors (e.g. alert-only): never queried or exposed.
        {
          type: "host",
          key: "secret-alert-host",
          name: "Secret Alert Host",
          address: "10.99.99.99",
          hidden: true,
        },
        {
          type: "website",
          key: "site-ok",
          name: "Secret Alert Website",
          url: "https://internal-secret.example.com",
          hidden: true,
        },
        // Unreachable hidden group + hidden monitor only referenced by it.
        {
          type: "container",
          key: "ctr-restarts",
          name: "Secret Hidden Container",
          container_name: "secret-ctr",
          hidden: true,
        },
        {
          type: "group",
          key: "grp-secret-hidden",
          name: "Secret Hidden Group",
          hidden: true,
          members: ["ctr-restarts"],
        },
        // Visible on-grid group containing a direct hidden monitor AND a
        // hidden nested group whose member is also hidden.
        {
          type: "host",
          key: "host-ok",
          name: "Grouped Hidden Host",
          address: "192.0.2.1",
          hidden: true,
        },
        {
          type: "host",
          key: "host-down",
          name: "Nested Hidden Host",
          address: "192.0.2.2",
          hidden: true,
        },
        {
          type: "group",
          key: "grp-nested-hidden",
          name: "Nested Hidden Group",
          hidden: true,
          members: ["host-down"],
        },
        {
          type: "group",
          key: "grp-visible",
          name: "Visible Group",
          members: ["host-ok", "grp-nested-hidden"],
        },
      ],
    })

    // Only the reachable host monitors should be queried (1 query); neither the
    // ungrouped hidden website nor the unreachable hidden group's container
    // should trigger SQL queries!
    const { value: board, queries } = await countQueries(() =>
      snapshot.buildBoardSnapshot(visibilityConfig, null, now),
    )
    expect(queries).toBe(1)

    // Unreachable hidden monitors and groups are absent from BoardSnapshot.
    expect(Object.keys(board.monitors).sort()).toEqual([
      "host:host-down",
      "host:host-ok",
    ])
    expect(Object.keys(board.groups).sort()).toEqual([
      "grp-nested-hidden",
      "grp-visible",
    ])
    expect(Object.keys(board.config.groups).sort()).toEqual([
      "grp-nested-hidden",
      "grp-visible",
    ])

    const serialized = JSON.stringify(board)
    expect(serialized).not.toContain("secret-alert-host")
    expect(serialized).not.toContain("Secret Alert Host")
    expect(serialized).not.toContain("10.99.99.99")
    expect(serialized).not.toContain("Secret Alert Website")
    expect(serialized).not.toContain("internal-secret.example.com")
    expect(serialized).not.toContain("grp-secret-hidden")
    expect(serialized).not.toContain("Secret Hidden Group")
    expect(serialized).not.toContain("Secret Hidden Container")

    // Reachable hidden members (direct and nested) have live data and rollups.
    expect(board.monitors["host:host-ok"]?.status).toBe("online")
    expect(board.monitors["host:host-down"]?.status).toBe("offline")
    expect(board.groups["grp-nested-hidden"]?.summary).toMatchObject({
      total: 1,
      down: 1,
    })
    expect(board.groups["grp-visible"]?.summary).toMatchObject({
      total: 2,
      up: 1,
      down: 1,
    })
  })

  it("uses composite index probes for UNNEST LATERAL queries without sequential scans", async () => {
    const explainSql = async (query: unknown) => {
      // Compile via Drizzle dialect to inspect the exact SQL & params.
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

    const hostNodes = await explainSql(
      snapshot.buildBatchedHostQuery(["host-ok", "host-hist"]),
    )
    const hostScans = hostNodes.filter(
      (n) => n["Relation Name"] === "mon_host_ping",
    )
    expect(hostScans.length).toBeGreaterThan(0)
    expect(hostScans.some((n) => n["Node Type"] === "Seq Scan")).toBe(false)
    expect(
      hostScans.some((n) => n["Index Name"] === "hosts_key_timestamp_idx"),
    ).toBe(true)

    const githubNodes = await explainSql(
      snapshot.buildBatchedGithubQuery(["gh-partial", "gh-hist"]),
    )
    const githubScans = githubNodes.filter(
      (n) => n["Relation Name"] === "mon_github_ping",
    )
    expect(githubScans.length).toBeGreaterThan(0)
    expect(githubScans.some((n) => n["Node Type"] === "Seq Scan")).toBe(false)
    expect(
      githubScans.some(
        (n) => n["Index Name"] === "github_ping_key_timestamp_idx",
      ),
    ).toBe(true)
    expect(
      githubScans.some(
        (n) => n["Index Name"] === "github_ping_key_commit_timestamp_idx",
      ),
    ).toBe(true)
  })

  it("preserves last-good snapshot and populates configError when config breaks", async () => {
    const brokenPath = join(configDir, "broken-fallback.toml")
    writeFileSync(brokenPath, BOARD_TOML)
    mutableEnv.CONFIG_PATH = brokenPath
    configCache._resetCache()

    const initial = await snapshot.getBoardSnapshot(now)
    expect(initial.configError).toBeNull()
    expect(initial.monitors["host:host-ok"]?.status).toBe("online")

    // Break the config file on the secret line and force a cache re-check.
    const brokenToml = BOARD_TOML.replace(
      `"${SECRET_GH_TOKEN}"`,
      `"${SECRET_GH_TOKEN}`,
    )
    writeFileSync(brokenPath, brokenToml)
    // Simulate cache TTL expiry by passing an older checkedAt via fresh path test
    // or directly invoking buildBoardSnapshot with error + testing getConfigState.
    const globalCache = globalThis as {
      __monConfigCache?: { checkedAt: number; checkedMtime: number | null }
    }
    if (globalCache.__monConfigCache) {
      globalCache.__monConfigCache.checkedAt = 0
      globalCache.__monConfigCache.checkedMtime = 0
    }

    const fallback = await snapshot.getBoardSnapshot(now)
    expect(fallback.configError).not.toBeNull()
    expect(fallback.configError?.summary).toMatch(/Invalid TOML/)
    expect(JSON.stringify(fallback)).not.toContain(SECRET_GH_TOKEN)
    expect(fallback.monitors["host:host-ok"]?.status).toBe("online")

    // Also verify ConfigUnavailableError when no valid config has ever loaded.
    const neverValidPath = join(configDir, "never-valid.toml")
    writeFileSync(neverValidPath, "[[tiles]\n")
    mutableEnv.CONFIG_PATH = neverValidPath
    configCache._resetCache()
    let unavailableErr: unknown = null
    try {
      await snapshot.getBoardSnapshot(now)
    } catch (err) {
      unavailableErr = err
    }
    expect(unavailableErr).toBeInstanceOf(configCache.ConfigUnavailableError)

    // Restore valid config path
    mutableEnv.CONFIG_PATH = join(configDir, "config.toml")
    configCache._resetCache()
  })
})
