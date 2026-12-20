import { describe, expect, it, mock } from "bun:test"

import type { GithubCheckRunDTO, GithubPingDTO } from "@mon/contracts"
import type { Db } from "@mon/db"
import { eq } from "@mon/db/drizzle"
import { githubCheckRun, githubCommits, githubPings } from "@mon/db/schema"

import { insertGithubCheckRun, insertGithubPing } from "./github"

function makePingMockDb(returning: () => Promise<{ pingId: string }[]>) {
  const commitOnConflictDoUpdate = mock(async (_config: unknown) => undefined)
  const insertedTables: unknown[] = []
  const insert = mock((table: unknown) => {
    insertedTables.push(table)
    if (table === githubCommits) {
      return {
        values: mock(() => ({
          onConflictDoUpdate: commitOnConflictDoUpdate,
        })),
      }
    }
    return {
      values: mock(() => ({
        onConflictDoNothing: mock(() => ({
          returning: mock(returning),
        })),
      })),
    }
  })
  const transaction = mock(
    async <T>(fn: (tx: { insert: typeof insert }) => Promise<T>) =>
      fn({ insert }),
  )
  const db = { insert, transaction } as unknown as Db
  return { db, insert, transaction, insertedTables, commitOnConflictDoUpdate }
}

const checkRunDto: GithubCheckRunDTO = {
  kind: "github_check_run",
  ping_id: "test-id",
  agent_id: "agent-1",
  recorded_at: "2026-05-18T12:00:00Z",
  key: "github-1",
  id: 123456,
  name: "test-check",
  status: "completed",
  conclusion: "success",
  details_url: "https://github.com/test",
  started_at: "2026-05-18T11:00:00Z",
  completed_at: "2026-05-18T12:00:00Z",
}

const pingDto: GithubPingDTO = {
  kind: "github_ping",
  ping_id: "test-id",
  agent_id: "agent-1",
  recorded_at: "2026-05-18T12:00:00Z",
  key: "github-1",
  commit_hash: "abc123",
  check_run_id: 123456,
  error: null,
}

function makeUpsertDb(rows: { pingId: string }[]) {
  const onConflictDoUpdate = mock((_config: unknown) => ({
    returning: mock(async () => rows),
  }))
  const db = {
    insert: mock(() => ({
      values: mock(() => ({
        onConflictDoUpdate,
      })),
    })),
  } as unknown as Db
  return { db, onConflictDoUpdate }
}

describe("insertGithubCheckRun", () => {
  it("returns deduplicated: false when the run is new", async () => {
    const { db, onConflictDoUpdate } = makeUpsertDb([
      { pingId: checkRunDto.ping_id },
    ])
    const result = await insertGithubCheckRun(checkRunDto, { db })
    expect(result).toEqual({ ok: true, deduplicated: false })
    expect(onConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        target: githubCheckRun.id,
        setWhere: eq(githubCheckRun.agentId, checkRunDto.agent_id),
      }),
    )
  })

  it("returns deduplicated: true when the run was already stored by the same agent", async () => {
    const { db } = makeUpsertDb([{ pingId: "earlier-ping-id" }])
    const result = await insertGithubCheckRun(checkRunDto, { db })
    expect(result).toEqual({ ok: true, deduplicated: true })
  })

  it("returns deduplicated: true without throwing when a conflict is owned by another agent", async () => {
    const { db, onConflictDoUpdate } = makeUpsertDb([])
    const otherAgentDto: GithubCheckRunDTO = {
      ...checkRunDto,
      agent_id: "agent-2",
    }
    const result = await insertGithubCheckRun(otherAgentDto, { db })
    expect(result).toEqual({ ok: true, deduplicated: true })
    expect(onConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        target: githubCheckRun.id,
        setWhere: eq(githubCheckRun.agentId, "agent-2"),
      }),
    )
  })
})

describe("insertGithubPing", () => {
  it("inserts the ping and upserts mon_github_commit in a transaction on first insert", async () => {
    const { db, transaction, insertedTables, commitOnConflictDoUpdate } =
      makePingMockDb(async () => [{ pingId: "test-id" }])
    const result = await insertGithubPing(pingDto, { db })
    expect(result).toEqual({ ok: true, deduplicated: false })
    expect(transaction).toHaveBeenCalledTimes(1)
    expect(insertedTables).toEqual([githubPings, githubCommits])
    expect(commitOnConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        target: [githubCommits.key, githubCommits.commitHash],
      }),
    )
  })

  it("returns deduplicated: true and skips mon_github_commit on duplicate ping_id", async () => {
    const { db, transaction, insertedTables, commitOnConflictDoUpdate } =
      makePingMockDb(async () => [])
    const result = await insertGithubPing(pingDto, { db })
    expect(result).toEqual({ ok: true, deduplicated: true })
    expect(transaction).toHaveBeenCalledTimes(1)
    expect(insertedTables).toEqual([githubPings])
    expect(commitOnConflictDoUpdate).not.toHaveBeenCalled()
  })

  it("skips transaction and mon_github_commit for error pings without commit_hash", async () => {
    const errorPingDto: GithubPingDTO = {
      ...pingDto,
      commit_hash: null,
      check_run_id: null,
      error: "GitHub API 503",
    }
    const { db, transaction, insertedTables, commitOnConflictDoUpdate } =
      makePingMockDb(async () => [{ pingId: "test-id" }])
    const result = await insertGithubPing(errorPingDto, { db })
    expect(result).toEqual({ ok: true, deduplicated: false })
    expect(transaction).not.toHaveBeenCalled()
    expect(insertedTables).toEqual([githubPings])
    expect(commitOnConflictDoUpdate).not.toHaveBeenCalled()
  })
})
