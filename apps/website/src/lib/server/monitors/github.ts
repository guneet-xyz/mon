import { and, asc, desc, eq, gte, lte, sql } from "@mon/db/drizzle"
import {
  githubCheckRun,
  githubPings,
  type DbSelectGithubCheckRun,
} from "@mon/db/schema"

import { db } from "@/lib/server/db"

import { staleAfterMs, statusFromLatestPing, type LatestCheck } from "./status"

export async function getGithubStatus(dbKey: string, intervalSeconds?: number) {
  const pings = await db
    .select({ timestamp: githubPings.timestamp, error: githubPings.error })
    .from(githubPings)
    .where(eq(githubPings.key, dbKey))
    .orderBy(desc(githubPings.timestamp))
    .limit(1)

  return statusFromLatestPing(
    pings[0],
    new Date(),
    staleAfterMs(intervalSeconds),
  )
}

export type LatestGithubPingAndRuns = {
  lastCheck: LatestCheck | null
  commitHash: string | null
  runs: DbSelectGithubCheckRun[]
}

// Single-query lookup of a GitHub monitor's latest ping and its commit's
// latest check run per name.
//
// Agents push one ping per check run sequentially with the same recordedAt.
// Requiring every run to share the single newest timestamp would drop not-yet-
// pushed runs during an in-flight poll; scanning all historical pings for
// (key, commit_hash) would grow linearly while HEAD stays unchanged.
//
// Instead, we bound the scan to the last two distinct poll timestamps for
// (key, commit_hash): latest_ping.timestamp (the current, possibly in-flight
// poll) and the immediately preceding poll timestamp for the same commit (if
// any). Using a correlated LIMIT 1 subquery allows Postgres to satisfy both
// the previous-poll lookup and the bounded range scan via
// github_ping_key_commit_timestamp_idx in O(log H + check runs) regardless of
// commit age or poll interval.
export function buildLatestGithubPingAndRunsQuery(key: string) {
  const latestPing = db.$with("latest_ping").as(
    db
      .select({
        timestamp: githubPings.timestamp,
        error: githubPings.error,
        commitHash: githubPings.commitHash,
      })
      .from(githubPings)
      .where(eq(githubPings.key, key))
      .orderBy(desc(githubPings.timestamp))
      .limit(1),
  )

  const pollWindow = db.$with("poll_window").as(
    db
      .select({
        timestamp: latestPing.timestamp,
        error: latestPing.error,
        commitHash: latestPing.commitHash,
        minTimestamp: sql<Date>`coalesce(
          (
            select p.timestamp
            from ${githubPings} as p
            where "latest_ping"."commit_hash" is not null
              and p.key = ${key}
              and p.commit_hash = "latest_ping"."commit_hash"
              and p.timestamp < "latest_ping"."timestamp"
            order by p.timestamp desc
            limit 1
          ),
          "latest_ping"."timestamp"
        )`.as("min_timestamp"),
      })
      .from(latestPing),
  )

  const recentRuns = db.$with("recent_runs").as(
    db
      .select({
        checkRunId: githubCheckRun.id,
        timestamp: githubPings.timestamp,
        latestTimestamp:
          sql<Date>`max(${githubPings.timestamp}) over (partition by ${githubCheckRun.name})`.as(
            "latest_timestamp",
          ),
      })
      .from(pollWindow)
      .innerJoin(
        githubPings,
        and(
          eq(githubPings.key, key),
          eq(githubPings.commitHash, pollWindow.commitHash),
          gte(githubPings.timestamp, pollWindow.minTimestamp),
          lte(githubPings.timestamp, pollWindow.timestamp),
        ),
      )
      .innerJoin(githubCheckRun, eq(githubCheckRun.id, githubPings.checkRunId)),
  )

  const latestRunIds = db.$with("latest_run_ids").as(
    db
      .selectDistinct({
        id: recentRuns.checkRunId,
      })
      .from(recentRuns)
      .where(eq(recentRuns.timestamp, recentRuns.latestTimestamp)),
  )

  return db
    .with(latestPing, pollWindow, recentRuns, latestRunIds)
    .select({
      timestamp: pollWindow.timestamp,
      error: pollWindow.error,
      commitHash: pollWindow.commitHash,
      run: githubCheckRun,
    })
    .from(pollWindow)
    .leftJoin(latestRunIds, sql`true`)
    .leftJoin(githubCheckRun, eq(githubCheckRun.id, latestRunIds.id))
    .orderBy(asc(githubCheckRun.name), asc(githubCheckRun.id))
}

export async function getLatestGithubPingAndRuns(
  key: string,
): Promise<LatestGithubPingAndRuns> {
  const rows = await buildLatestGithubPingAndRunsQuery(key)
  const first = rows[0]
  return {
    lastCheck: first
      ? { timestamp: new Date(first.timestamp), error: first.error }
      : null,
    commitHash: first?.commitHash ?? null,
    runs: rows.flatMap((row) => (row.run ? [row.run] : [])),
  }
}
