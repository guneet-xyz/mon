import type { GithubCheckRunDTO, GithubPingDTO } from "@mon/contracts"
import type { Db } from "@mon/db"
import { eq, sql } from "@mon/db/drizzle"
import { githubCheckRun, githubCommits, githubPings } from "@mon/db/schema"

import { db as defaultDb } from "@/lib/server/db"

// Check runs are keyed by GitHub's id. A run is reported on every poll while
// its status changes (queued → in_progress → completed), so later reports
// update the stored row instead of being rejected by the unique id.
// Updates are restricted to rows owned by the reporting agent so a compromised
// agent cannot overwrite check runs belonging to another agent's repository.
// If an existing row belongs to a different agent (including after a tile is
// reassigned to another agent), the update is skipped as a no-op and treated
// as deduplicated so the existing row stays intact without breaking polling.
export async function insertGithubCheckRun(
  dto: GithubCheckRunDTO,
  deps: { db?: Db } = {},
): Promise<{ ok: true; deduplicated: boolean }> {
  const db = deps.db ?? defaultDb
  const fields = {
    name: dto.name,
    status: dto.status,
    conclusion: dto.conclusion ?? null,
    detailsUrl: dto.details_url ?? null,
    startedAt: dto.started_at ? new Date(dto.started_at) : null,
    completedAt: dto.completed_at ? new Date(dto.completed_at) : null,
  }
  const rows = await db
    .insert(githubCheckRun)
    .values({
      pingId: dto.ping_id,
      agentId: dto.agent_id,
      id: dto.id,
      ...fields,
    })
    .onConflictDoUpdate({
      target: githubCheckRun.id,
      set: fields,
      setWhere: eq(githubCheckRun.agentId, dto.agent_id),
    })
    .returning({ pingId: githubCheckRun.pingId })
  return { ok: true, deduplicated: rows[0]?.pingId !== dto.ping_id }
}

export async function insertGithubPing(
  dto: GithubPingDTO,
  deps: { db?: Db } = {},
): Promise<{ ok: true; deduplicated: boolean }> {
  const db = deps.db ?? defaultDb
  const timestamp = new Date(dto.recorded_at)
  const commitHash = dto.commit_hash ?? null
  const pingValues = {
    pingId: dto.ping_id,
    agentId: dto.agent_id,
    key: dto.key,
    timestamp,
    commitHash,
    checkRunId: dto.check_run_id ?? null,
    error: dto.error ?? null,
  }

  // Error pings carry no commit_hash and never touch mon_github_commit.
  if (commitHash === null) {
    const rows = await db
      .insert(githubPings)
      .values(pingValues)
      .onConflictDoNothing({ target: githubPings.pingId })
      .returning({ pingId: githubPings.pingId })
    return { ok: true, deduplicated: rows.length === 0 }
  }

  return db.transaction(async (tx) => {
    const rows = await tx
      .insert(githubPings)
      .values(pingValues)
      .onConflictDoNothing({ target: githubPings.pingId })
      .returning({ pingId: githubPings.pingId })

    if (rows.length === 0) {
      return { ok: true, deduplicated: true }
    }

    await tx
      .insert(githubCommits)
      .values({
        key: dto.key,
        commitHash,
        latestTimestamp: timestamp,
      })
      .onConflictDoUpdate({
        target: [githubCommits.key, githubCommits.commitHash],
        set: {
          latestTimestamp: sql`greatest(${githubCommits.latestTimestamp}, excluded.latest_timestamp)`,
        },
        setWhere: sql`${githubCommits.latestTimestamp} < excluded.latest_timestamp`,
      })

    return { ok: true, deduplicated: false }
  })
}
