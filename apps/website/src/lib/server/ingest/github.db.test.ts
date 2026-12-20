import { mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { afterAll, beforeAll, describe, expect, it, mock } from "bun:test"

import type { GithubCheckRunDTO, GithubPingDTO } from "@mon/contracts"
import { and, eq } from "@mon/db/drizzle"
import { githubCheckRun, githubCommits } from "@mon/db/schema"
import { createTestDb, type TestDb } from "@mon/test-utils"

import { env } from "@/env"

import { insertGithubCheckRun, insertGithubPing } from "./github"

// Exercises the real schema (FK from github_ping.check_run_id to
// github_check_run.id, unique ids) with the order the agent pushes in.

// With SKIP_ENV_VALIDATION (test-setup.ts) env is a plain, writable object.
const mutableEnv: { CONFIG_PATH: string } = env

let testDb: TestDb
let configDir: string
let originalConfigPath: string

beforeAll(async () => {
  testDb = await createTestDb()
  await mock.module("@/lib/server/db", () => ({ db: testDb.db }))

  configDir = mkdtempSync(join(tmpdir(), "mon-github-db-test-"))
  const configPath = join(configDir, "config.toml")
  writeFileSync(
    configPath,
    [
      "[[tiles]]",
      'type = "github"',
      'key = "repo"',
      'repo = "owner/repo"',
      'github_token = "ghp_test"',
      "",
      "[[tiles]]",
      'type = "host"',
      'key = "host-only"',
      'address = "127.0.0.1"',
    ].join("\n"),
  )
  originalConfigPath = env.CONFIG_PATH
  mutableEnv.CONFIG_PATH = configPath
}, 120_000)

afterAll(() => {
  mutableEnv.CONFIG_PATH = originalConfigPath
  if (configDir) rmSync(configDir, { recursive: true, force: true })
  testDb?.stop()
})

function poll(
  status: GithubCheckRunDTO["status"],
  conclusion: GithubCheckRunDTO["conclusion"],
  recordedAt: string,
  key = "repo",
  firstId = 9001,
) {
  const runs = [
    { id: firstId, name: "build" },
    { id: firstId + 1, name: "test" },
  ]
  const checkRuns: GithubCheckRunDTO[] = runs.map((run) => ({
    kind: "github_check_run",
    ping_id: crypto.randomUUID(),
    agent_id: "agent-1",
    recorded_at: recordedAt,
    key,
    id: run.id,
    name: run.name,
    status,
    conclusion,
    details_url: `https://github.com/owner/repo/runs/${run.id}`,
    started_at: "2026-11-10T11:59:00.000Z",
    completed_at: status === "completed" ? recordedAt : null,
  }))
  const pings: GithubPingDTO[] = runs.map((run) => ({
    kind: "github_ping",
    ping_id: crypto.randomUUID(),
    agent_id: "agent-1",
    recorded_at: recordedAt,
    key,
    commit_hash: "abc123",
    check_run_id: run.id,
    error: null,
  }))
  return { checkRuns, pings }
}

async function ingest({ checkRuns, pings }: ReturnType<typeof poll>) {
  for (const run of checkRuns)
    await insertGithubCheckRun(run, { db: testDb.db })
  for (const ping of pings) await insertGithubPing(ping, { db: testDb.db })
}

describe("github ingest against Postgres", () => {
  it("stores every check run and a ping per run, across repeated polls", async () => {
    await ingest(poll("in_progress", null, "2026-11-10T12:00:00.000Z"))
    await ingest(poll("completed", "failure", "2026-11-10T12:01:00.000Z"))

    const { getLatestRuns } = await import("../actions/github/latest-runs")
    const runs = await getLatestRuns("repo")

    expect(runs?.map((r) => r.name)).toEqual(["build", "test"])
    for (const run of runs ?? []) {
      expect(run.status).toBe("completed")
      expect(run.conclusion).toBe("failure")
    }

    const { getGithubStatus } = await import("../monitors/github")
    expect(typeof (await getGithubStatus("repo"))).toBe("string")
  }, 60_000)

  it("returns no runs for keys without a GitHub tile in the config", async () => {
    await ingest(
      poll(
        "completed",
        "success",
        "2026-11-10T12:03:00.000Z",
        "unlisted",
        9101,
      ),
    )
    await ingest(
      poll(
        "completed",
        "success",
        "2026-11-10T12:03:00.000Z",
        "host-only",
        9201,
      ),
    )

    const { getLatestRuns } = await import("../actions/github/latest-runs")
    expect(await getLatestRuns("unlisted")).toBeNull()
    expect(await getLatestRuns("host-only")).toBeNull()
    expect(await getLatestRuns("repo")).not.toBeNull()
  })

  it("reports an already-stored check run as deduplicated", async () => {
    const { checkRuns } = poll(
      "completed",
      "success",
      "2026-11-10T12:02:00.000Z",
    )
    const result = await insertGithubCheckRun(checkRuns[0]!, {
      db: testDb.db,
    })
    expect(result).toEqual({ ok: true, deduplicated: true })
  })

  it("does not allow a different agent to overwrite an existing check run", async () => {
    const checkRunId = 9301
    const original: GithubCheckRunDTO = {
      kind: "github_check_run",
      ping_id: crypto.randomUUID(),
      agent_id: "agent-1",
      recorded_at: "2026-11-10T12:10:00.000Z",
      key: "repo",
      id: checkRunId,
      name: "build",
      status: "in_progress",
      conclusion: null,
      details_url: "https://github.com/owner/repo/runs/9301",
      started_at: "2026-11-10T12:09:00.000Z",
      completed_at: null,
    }
    const inserted = await insertGithubCheckRun(original, { db: testDb.db })
    expect(inserted).toEqual({ ok: true, deduplicated: false })

    // A different agent attempts to overwrite the same GitHub check-run id.
    const spoofed: GithubCheckRunDTO = {
      ...original,
      ping_id: crypto.randomUUID(),
      agent_id: "agent-2",
      name: "spoofed",
      status: "completed",
      conclusion: "failure",
      details_url: "https://evil.example/runs/9301",
      completed_at: "2026-11-10T12:11:00.000Z",
    }
    const crossAgentResult = await insertGithubCheckRun(spoofed, {
      db: testDb.db,
    })
    expect(crossAgentResult).toEqual({ ok: true, deduplicated: true })

    const [afterCrossAgent] = await testDb.db
      .select()
      .from(githubCheckRun)
      .where(eq(githubCheckRun.id, checkRunId))
    expect(afterCrossAgent).toBeDefined()
    expect(afterCrossAgent?.agentId).toBe("agent-1")
    expect(afterCrossAgent?.name).toBe("build")
    expect(afterCrossAgent?.status).toBe("in_progress")
    expect(afterCrossAgent?.conclusion).toBeNull()
    expect(afterCrossAgent?.detailsUrl).toBe(
      "https://github.com/owner/repo/runs/9301",
    )

    // The owning agent can still legitimately update its own check run.
    const ownerUpdate: GithubCheckRunDTO = {
      ...original,
      ping_id: crypto.randomUUID(),
      status: "completed",
      conclusion: "success",
      completed_at: "2026-11-10T12:12:00.000Z",
    }
    const ownerResult = await insertGithubCheckRun(ownerUpdate, {
      db: testDb.db,
    })
    expect(ownerResult).toEqual({ ok: true, deduplicated: true })

    const [afterOwnerUpdate] = await testDb.db
      .select()
      .from(githubCheckRun)
      .where(eq(githubCheckRun.id, checkRunId))
    expect(afterOwnerUpdate?.agentId).toBe("agent-1")
    expect(afterOwnerUpdate?.name).toBe("build")
    expect(afterOwnerUpdate?.status).toBe("completed")
    expect(afterOwnerUpdate?.conclusion).toBe("success")
  })

  it("maintains mon_github_commit latest_timestamp on ingest with GREATEST, dedup, and error-ping isolation", async () => {
    const commitKey = "repo-commit-summary"
    const commitHash = "deadbeef1234567890abcdef1234567890abcdef"
    const checkRunId = 9401
    await insertGithubCheckRun(
      {
        kind: "github_check_run",
        ping_id: crypto.randomUUID(),
        agent_id: "agent-1",
        recorded_at: "2026-11-10T13:00:00.000Z",
        key: commitKey,
        id: checkRunId,
        name: "build",
        status: "completed",
        conclusion: "success",
        details_url: "https://github.com/owner/repo/runs/9401",
        started_at: "2026-11-10T12:59:00.000Z",
        completed_at: "2026-11-10T13:00:00.000Z",
      },
      { db: testDb.db },
    )

    // 1. Initial ping populates mon_github_commit.
    const firstPingId = crypto.randomUUID()
    const t1 = "2026-11-10T13:00:00.000Z"
    expect(
      await insertGithubPing(
        {
          kind: "github_ping",
          ping_id: firstPingId,
          agent_id: "agent-1",
          recorded_at: t1,
          key: commitKey,
          commit_hash: commitHash,
          check_run_id: checkRunId,
          error: null,
        },
        { db: testDb.db },
      ),
    ).toEqual({ ok: true, deduplicated: false })

    const readSummary = () =>
      testDb.db
        .select()
        .from(githubCommits)
        .where(
          and(
            eq(githubCommits.key, commitKey),
            eq(githubCommits.commitHash, commitHash),
          ),
        )

    expect((await readSummary())[0]?.latestTimestamp).toEqual(new Date(t1))

    // 2. Newer ping advances latest_timestamp.
    const t2 = "2026-11-10T13:05:00.000Z"
    expect(
      await insertGithubPing(
        {
          kind: "github_ping",
          ping_id: crypto.randomUUID(),
          agent_id: "agent-1",
          recorded_at: t2,
          key: commitKey,
          commit_hash: commitHash,
          check_run_id: checkRunId,
          error: null,
        },
        { db: testDb.db },
      ),
    ).toEqual({ ok: true, deduplicated: false })
    expect((await readSummary())[0]?.latestTimestamp).toEqual(new Date(t2))

    // 3. Out-of-order older ping does NOT regress latest_timestamp (GREATEST).
    const tOlder = "2026-11-10T12:55:00.000Z"
    expect(
      await insertGithubPing(
        {
          kind: "github_ping",
          ping_id: crypto.randomUUID(),
          agent_id: "agent-1",
          recorded_at: tOlder,
          key: commitKey,
          commit_hash: commitHash,
          check_run_id: checkRunId,
          error: null,
        },
        { db: testDb.db },
      ),
    ).toEqual({ ok: true, deduplicated: false })
    expect((await readSummary())[0]?.latestTimestamp).toEqual(new Date(t2))

    // 4. Duplicate ping_id stays idempotent and returns deduplicated: true.
    expect(
      await insertGithubPing(
        {
          kind: "github_ping",
          ping_id: firstPingId,
          agent_id: "agent-1",
          recorded_at: "2026-11-10T14:00:00.000Z",
          key: commitKey,
          commit_hash: commitHash,
          check_run_id: checkRunId,
          error: null,
        },
        { db: testDb.db },
      ),
    ).toEqual({ ok: true, deduplicated: true })
    expect((await readSummary())[0]?.latestTimestamp).toEqual(new Date(t2))

    // 5. Error ping (commit_hash: null) does NOT insert into mon_github_commit.
    const errorKey = "repo-error-only"
    expect(
      await insertGithubPing(
        {
          kind: "github_ping",
          ping_id: crypto.randomUUID(),
          agent_id: "agent-1",
          recorded_at: "2026-11-10T13:10:00.000Z",
          key: errorKey,
          commit_hash: null,
          check_run_id: null,
          error: "GitHub API 503",
        },
        { db: testDb.db },
      ),
    ).toEqual({ ok: true, deduplicated: false })
    const errorKeyRows = await testDb.db
      .select()
      .from(githubCommits)
      .where(eq(githubCommits.key, errorKey))
    expect(errorKeyRows).toEqual([])
  })
})
