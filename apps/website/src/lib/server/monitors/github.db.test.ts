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

import { githubCheckRun, githubPings } from "@mon/db/schema"
import { createTestDb, type TestDb } from "@mon/test-utils"

import { env } from "@/env"
import type * as LatestRunsAction from "@/lib/server/actions/github/latest-runs"

import type * as Details from "./details"
import type * as GithubMonitor from "./github"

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
let latestRunsAction: typeof LatestRunsAction
let details: typeof Details
let githubMonitor: typeof GithubMonitor

const baseTime = new Date("2026-11-15T12:00:00.000Z")
const atSeconds = (secondsOffset: number) =>
  new Date(baseTime.getTime() + secondsOffset * 1000)

beforeAll(async () => {
  testDb = await createTestDb()
  await mock.module("@/lib/server/db", () => ({ db: testDb.db }))

  configDir = mkdtempSync(join(tmpdir(), "mon-github-monitor-db-test-"))
  const configPath = join(configDir, "config.toml")
  const keys = [
    "gh-partial",
    "gh-long-interval",
    "gh-rerun",
    "gh-rerun-partial",
    "gh-error-latest",
    "gh-error-recovery",
    "gh-new-commit",
    "gh-empty",
    "gh-perf-steady",
    "gh-perf-new-commit",
    "gh-perf-error",
  ]
  writeFileSync(
    configPath,
    keys
      .map((key) =>
        [
          "[[tiles]]",
          'type = "github"',
          `key = "${key}"`,
          'repo = "owner/repo"',
          'github_token = "ghp_test"',
        ].join("\n"),
      )
      .join("\n\n"),
  )
  originalConfigPath = env.CONFIG_PATH
  mutableEnv.CONFIG_PATH = configPath

  latestRunsAction = await import("@/lib/server/actions/github/latest-runs")
  details = await import("./details")
  githubMonitor = await import("./github")

  await testDb.db.insert(githubCheckRun).values([
    {
      id: 1001,
      name: "build",
      status: "completed",
      conclusion: "success",
      detailsUrl: "https://github.com/owner/repo/runs/1001",
      startedAt: atSeconds(-120),
      completedAt: atSeconds(-60),
    },
    {
      id: 1002,
      name: "test",
      status: "completed",
      conclusion: "failure",
      detailsUrl: "https://github.com/owner/repo/runs/1002",
      startedAt: atSeconds(-120),
      completedAt: atSeconds(-60),
    },
    {
      id: 1003,
      name: "lint",
      status: "completed",
      conclusion: "success",
      detailsUrl: "https://github.com/owner/repo/runs/1003",
      startedAt: atSeconds(-120),
      completedAt: atSeconds(-60),
    },
    {
      id: 1004,
      name: "e2e",
      status: "completed",
      conclusion: "success",
      detailsUrl: "https://github.com/owner/repo/runs/1004",
      startedAt: atSeconds(-120),
      completedAt: atSeconds(-60),
    },
    // Re-run of "test" with a new GitHub check run id on the same commit.
    {
      id: 2002,
      name: "test",
      status: "completed",
      conclusion: "success",
      detailsUrl: "https://github.com/owner/repo/runs/2002",
      startedAt: atSeconds(10),
      completedAt: atSeconds(50),
    },
    // Check run on a newer commit.
    {
      id: 3001,
      name: "build",
      status: "in_progress",
      conclusion: null,
      detailsUrl: "https://github.com/owner/repo/runs/3001",
      startedAt: atSeconds(100),
      completedAt: null,
    },
  ])

  await testDb.db.insert(githubPings).values([
    // 1. Partial poll mid-update: t1 has build + test; t2 has build only.
    {
      key: "gh-partial",
      timestamp: atSeconds(0),
      commitHash: "sha-partial",
      checkRunId: 1001,
    },
    {
      key: "gh-partial",
      timestamp: atSeconds(0),
      commitHash: "sha-partial",
      checkRunId: 1002,
    },
    {
      key: "gh-partial",
      timestamp: atSeconds(60),
      commitHash: "sha-partial",
      checkRunId: 1001,
    },

    // 2. Partial poll across a long (1-hour) poll interval.
    {
      key: "gh-long-interval",
      timestamp: atSeconds(0),
      commitHash: "sha-long-int",
      checkRunId: 1001,
    },
    {
      key: "gh-long-interval",
      timestamp: atSeconds(0),
      commitHash: "sha-long-int",
      checkRunId: 1002,
    },
    {
      key: "gh-long-interval",
      timestamp: atSeconds(3600),
      commitHash: "sha-long-int",
      checkRunId: 1001,
    },

    // 3. Complete re-run: "test" switches from id 1002 -> id 2002 on same commit.
    {
      key: "gh-rerun",
      timestamp: atSeconds(0),
      commitHash: "sha-rerun",
      checkRunId: 1001,
    },
    {
      key: "gh-rerun",
      timestamp: atSeconds(0),
      commitHash: "sha-rerun",
      checkRunId: 1002,
    },
    {
      key: "gh-rerun",
      timestamp: atSeconds(60),
      commitHash: "sha-rerun",
      checkRunId: 1001,
    },
    {
      key: "gh-rerun",
      timestamp: atSeconds(60),
      commitHash: "sha-rerun",
      checkRunId: 2002,
    },

    // 4. Mid-poll re-run: new "test" (2002) landed at t2; "build" (1001) still at t1.
    {
      key: "gh-rerun-partial",
      timestamp: atSeconds(0),
      commitHash: "sha-rerun-p",
      checkRunId: 1001,
    },
    {
      key: "gh-rerun-partial",
      timestamp: atSeconds(0),
      commitHash: "sha-rerun-p",
      checkRunId: 1002,
    },
    {
      key: "gh-rerun-partial",
      timestamp: atSeconds(60),
      commitHash: "sha-rerun-p",
      checkRunId: 2002,
    },

    // 5. Latest ping is an error after earlier valid polls.
    {
      key: "gh-error-latest",
      timestamp: atSeconds(0),
      commitHash: "sha-ok",
      checkRunId: 1001,
    },
    {
      key: "gh-error-latest",
      timestamp: atSeconds(60),
      error: "GitHub API request failed with status 503",
    },

    // 6. Error ping between two polls of the same commit, with latest poll partial.
    {
      key: "gh-error-recovery",
      timestamp: atSeconds(0),
      commitHash: "sha-rec",
      checkRunId: 1001,
    },
    {
      key: "gh-error-recovery",
      timestamp: atSeconds(0),
      commitHash: "sha-rec",
      checkRunId: 1002,
    },
    {
      key: "gh-error-recovery",
      timestamp: atSeconds(60),
      error: "GitHub API request failed with status 502",
    },
    {
      key: "gh-error-recovery",
      timestamp: atSeconds(120),
      commitHash: "sha-rec",
      checkRunId: 1001,
    },

    // 7. New commit completely supersedes previous commit.
    {
      key: "gh-new-commit",
      timestamp: atSeconds(0),
      commitHash: "sha-v1",
      checkRunId: 1001,
    },
    {
      key: "gh-new-commit",
      timestamp: atSeconds(0),
      commitHash: "sha-v1",
      checkRunId: 1002,
    },
    {
      key: "gh-new-commit",
      timestamp: atSeconds(60),
      commitHash: "sha-v2",
      checkRunId: 3001,
    },
  ])

  // Populate large historical datasets for EXPLAIN ANALYZE plan verification:
  // - gh-perf-steady: 2,500 polls x 4 checks = 10,000 rows on unchanged HEAD
  // - gh-perf-new-commit: 1,500 polls x 4 checks on old HEAD + 1 poll on new HEAD
  // - gh-perf-error: 1,500 polls x 4 checks + 1 trailing error ping
  await testDb.db.$client.unsafe(`
    INSERT INTO mon_github_ping (key, timestamp, commit_hash, check_run_id)
    SELECT
      'gh-perf-steady',
      timestamptz '2026-11-01T00:00:00Z' + (g * interval '1 minute'),
      'sha-steady',
      c.id
    FROM generate_series(1, 2500) AS g
    CROSS JOIN (VALUES (1001), (1002), (1003), (1004)) AS c(id)
  `)

  await testDb.db.$client.unsafe(`
    INSERT INTO mon_github_ping (key, timestamp, commit_hash, check_run_id)
    SELECT
      'gh-perf-new-commit',
      timestamptz '2026-11-01T00:00:00Z' + (g * interval '1 minute'),
      'sha-old-head',
      c.id
    FROM generate_series(1, 1500) AS g
    CROSS JOIN (VALUES (1001), (1002), (1003), (1004)) AS c(id)
  `)
  await testDb.db.insert(githubPings).values({
    key: "gh-perf-new-commit",
    timestamp: new Date("2026-11-03T00:00:00.000Z"),
    commitHash: "sha-brand-new",
    checkRunId: 3001,
  })

  await testDb.db.$client.unsafe(`
    INSERT INTO mon_github_ping (key, timestamp, commit_hash, check_run_id)
    SELECT
      'gh-perf-error',
      timestamptz '2026-11-01T00:00:00Z' + (g * interval '1 minute'),
      'sha-before-err',
      c.id
    FROM generate_series(1, 1500) AS g
    CROSS JOIN (VALUES (1001), (1002), (1003), (1004)) AS c(id)
  `)
  await testDb.db.insert(githubPings).values({
    key: "gh-perf-error",
    timestamp: new Date("2026-11-03T00:00:00.000Z"),
    error: "GitHub API 503",
  })

  await testDb.db.$client.unsafe(
    "ANALYZE mon_github_ping; ANALYZE mon_github_check_run;",
  )
}, 120_000)

afterAll(() => {
  mutableEnv.CONFIG_PATH = originalConfigPath
  if (configDir) rmSync(configDir, { recursive: true, force: true })
  testDb?.stop()
})

async function explainQuery(key: string) {
  const { sql: queryText, params } = githubMonitor
    .buildLatestGithubPingAndRunsQuery(key)
    .toSQL()
  const rows = await testDb.db.$client.unsafe<
    Array<{ "QUERY PLAN": Array<{ Plan: PlanNode }> }>
  >(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${queryText}`, params as never[])
  const root = rows[0]!["QUERY PLAN"][0]!.Plan
  return collectPlanNodes(root)
}

async function countQueries<T>(fn: () => Promise<T>) {
  const spy = spyOn(testDb.db.$client, "unsafe")
  try {
    const value = await fn()
    return { value, queries: spy.mock.calls.length }
  } finally {
    spy.mockRestore()
  }
}

describe("github latest-runs bounded query semantics", () => {
  it("preserves all checks during a partial poll mid-update (short and long intervals)", async () => {
    for (const key of ["gh-partial", "gh-long-interval"]) {
      const runs = await latestRunsAction.getLatestRuns(key)
      expect(runs?.map((r) => ({ id: r.id, name: r.name }))).toEqual([
        { id: 1001, name: "build" },
        { id: 1002, name: "test" },
      ])
      expect(runs?.[0]?.startedAt).toBeInstanceOf(Date)
      expect(runs?.[0]?.completedAt).toBeInstanceOf(Date)

      const state = await details.getLatestCheckAndDetails("github", key)
      expect(state.details).toEqual({
        type: "github",
        commitHash: key === "gh-partial" ? "sha-partial" : "sha-long-int",
        checks: [
          {
            name: "build",
            status: "completed",
            conclusion: "success",
            detailsUrl: "https://github.com/owner/repo/runs/1001",
            startedAt: atSeconds(-120),
            completedAt: atSeconds(-60),
          },
          {
            name: "test",
            status: "completed",
            conclusion: "failure",
            detailsUrl: "https://github.com/owner/repo/runs/1002",
            startedAt: atSeconds(-120),
            completedAt: atSeconds(-60),
          },
        ],
      })
    }
  })

  it("supersedes re-run checks by latest timestamp without duplicates", async () => {
    for (const key of ["gh-rerun", "gh-rerun-partial"]) {
      const runs = await latestRunsAction.getLatestRuns(key)
      expect(
        runs?.map((r) => ({
          id: r.id,
          name: r.name,
          conclusion: r.conclusion,
        })),
      ).toEqual([
        { id: 1001, name: "build", conclusion: "success" },
        { id: 2002, name: "test", conclusion: "success" },
      ])

      const state = await details.getLatestCheckAndDetails("github", key)
      expect(state.details).toEqual({
        type: "github",
        commitHash: key === "gh-rerun" ? "sha-rerun" : "sha-rerun-p",
        checks: [
          {
            name: "build",
            status: "completed",
            conclusion: "success",
            detailsUrl: "https://github.com/owner/repo/runs/1001",
            startedAt: atSeconds(-120),
            completedAt: atSeconds(-60),
          },
          {
            name: "test",
            status: "completed",
            conclusion: "success",
            detailsUrl: "https://github.com/owner/repo/runs/2002",
            startedAt: atSeconds(10),
            completedAt: atSeconds(50),
          },
        ],
      })
    }
  })

  it("returns empty check runs when the latest ping is an error", async () => {
    expect(await latestRunsAction.getLatestRuns("gh-error-latest")).toEqual([])

    const state = await details.getLatestCheckAndDetails(
      "github",
      "gh-error-latest",
    )
    expect(state).toEqual({
      lastCheck: {
        timestamp: atSeconds(60),
        error: "GitHub API request failed with status 503",
      },
      details: { type: "github", commitHash: null, checks: [] },
    })
  })

  it("keeps prior commit checks visible during a partial recovery poll after errors", async () => {
    const runs = await latestRunsAction.getLatestRuns("gh-error-recovery")
    expect(runs?.map((r) => ({ id: r.id, name: r.name }))).toEqual([
      { id: 1001, name: "build" },
      { id: 1002, name: "test" },
    ])

    const state = await details.getLatestCheckAndDetails(
      "github",
      "gh-error-recovery",
    )
    expect(state.lastCheck).toEqual({
      timestamp: atSeconds(120),
      error: null,
    })
    expect(state.details).toEqual({
      type: "github",
      commitHash: "sha-rec",
      checks: [
        {
          name: "build",
          status: "completed",
          conclusion: "success",
          detailsUrl: "https://github.com/owner/repo/runs/1001",
          startedAt: atSeconds(-120),
          completedAt: atSeconds(-60),
        },
        {
          name: "test",
          status: "completed",
          conclusion: "failure",
          detailsUrl: "https://github.com/owner/repo/runs/1002",
          startedAt: atSeconds(-120),
          completedAt: atSeconds(-60),
        },
      ],
    })
  })

  it("supersedes prior commit completely when a new commit arrives", async () => {
    const runs = await latestRunsAction.getLatestRuns("gh-new-commit")
    expect(runs?.map((r) => ({ id: r.id, name: r.name }))).toEqual([
      { id: 3001, name: "build" },
    ])
    expect(runs?.[0]?.completedAt).toBeNull()

    const state = await details.getLatestCheckAndDetails(
      "github",
      "gh-new-commit",
    )
    expect(state.details).toEqual({
      type: "github",
      commitHash: "sha-v2",
      checks: [
        {
          name: "build",
          status: "in_progress",
          conclusion: null,
          detailsUrl: "https://github.com/owner/repo/runs/3001",
          startedAt: atSeconds(100),
          completedAt: null,
        },
      ],
    })
  })

  it("returns empty results for a monitor with no pings yet", async () => {
    expect(await latestRunsAction.getLatestRuns("gh-empty")).toEqual([])
    expect(
      await details.getLatestCheckAndDetails("github", "gh-empty"),
    ).toEqual({
      lastCheck: null,
      details: { type: "github", commitHash: null, checks: [] },
    })
  })

  it("executes in a single SQL query for both latest-runs and monitor details", async () => {
    const latestRunsResult = await countQueries(() =>
      latestRunsAction.getLatestRuns("gh-partial"),
    )
    expect(latestRunsResult.queries).toBe(1)

    const detailsResult = await countQueries(() =>
      details.getLatestCheckAndDetails("github", "gh-partial"),
    )
    expect(detailsResult.queries).toBe(1)
  })
})

describe("github latest-runs bounded query plans", () => {
  it("uses composite index scans and touches O(check runs) rows on 10,000-row unchanged HEAD history", async () => {
    const runs = await latestRunsAction.getLatestRuns("gh-perf-steady")
    expect(runs?.map((r) => r.name)).toEqual(["build", "e2e", "lint", "test"])

    const nodes = await explainQuery("gh-perf-steady")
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
    // 1 row for latest_ping + 1 row for prev_ping + 8 rows for the 2 latest
    // polls (2 x 4 checks) = 10 rows out of 10,000 historical rows.
    expect(totalPingRows).toBeLessThanOrEqual(20)
  })

  it("bounds scans on a brand-new commit preceded by 6,000 historical rows", async () => {
    const runs = await latestRunsAction.getLatestRuns("gh-perf-new-commit")
    expect(runs?.map((r) => ({ id: r.id, name: r.name }))).toEqual([
      { id: 3001, name: "build" },
    ])

    const nodes = await explainQuery("gh-perf-new-commit")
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
    // 1 row for latest_ping + 0 rows for prev_ping + 1 row for recent_runs.
    expect(totalPingRows).toBeLessThanOrEqual(10)
  })

  it("short-circuits history scans when the latest ping is an error", async () => {
    const state = await details.getLatestCheckAndDetails(
      "github",
      "gh-perf-error",
    )
    expect(state.lastCheck?.error).toBe("GitHub API 503")
    expect(state.details).toEqual({
      type: "github",
      commitHash: null,
      checks: [],
    })

    const nodes = await explainQuery("gh-perf-error")
    const pingScans = nodes.filter(
      (n) => n["Relation Name"] === "mon_github_ping",
    )
    expect(pingScans.length).toBeGreaterThan(0)
    expect(pingScans.some((n) => n["Node Type"] === "Seq Scan")).toBe(false)

    const totalPingRows = pingScans.reduce(
      (sum, n) => sum + n["Actual Rows"] * n["Actual Loops"],
      0,
    )
    expect(totalPingRows).toBeLessThanOrEqual(2)
  })
})
