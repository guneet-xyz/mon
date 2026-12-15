"use server"

import { findMonitor } from "@mon/config"
import { and, asc, desc, eq, sql } from "@mon/db/drizzle"
import { githubCheckRun, githubPings } from "@mon/db/schema"

import { getCachedConfig } from "@/lib/server/config-cache"
import { db } from "@/lib/server/db"

// Check runs from a GitHub tile's latest commit. Only answers for GitHub tiles
// in this board's config.
export async function getLatestRuns(key: string) {
  // The cached config, so an invalid config file keeps the last good board.
  const config = findMonitor(await getCachedConfig(), "github", key)
  if (!config) return null

  // Commit of the most recent ping (null when that ping recorded an error,
  // which yields an empty list through the inner join below).
  const latestPing = db.$with("latest_ping").as(
    db
      .select({
        commitHash: githubPings.commitHash,
      })
      .from(githubPings)
      .where(eq(githubPings.key, key))
      .orderBy(desc(githubPings.timestamp))
      .limit(1),
  )

  // Agents push one ping per check run sequentially with the same recordedAt.
  // Requiring every run to share the single newest timestamp would drop not-yet-
  // pushed runs during an in-flight poll. Taking each check name's latest ping
  // on the current commit keeps earlier runs visible mid-poll while still
  // letting a re-run (new check_run id, same name) supersede its predecessor.
  const latestByName = db.$with("latest_by_name").as(
    db
      .select({
        name: githubCheckRun.name,
        commitHash: latestPing.commitHash,
        latestTimestamp: sql<Date>`max(${githubPings.timestamp})`.as(
          "latest_timestamp",
        ),
      })
      .from(githubPings)
      .innerJoin(latestPing, eq(githubPings.commitHash, latestPing.commitHash))
      .innerJoin(githubCheckRun, eq(githubCheckRun.id, githubPings.checkRunId))
      .where(eq(githubPings.key, key))
      .groupBy(githubCheckRun.name, latestPing.commitHash),
  )

  const latestCheckRuns = await db
    .with(latestPing, latestByName)
    .selectDistinct({
      run: githubCheckRun,
    })
    .from(githubPings)
    .innerJoin(githubCheckRun, eq(githubCheckRun.id, githubPings.checkRunId))
    .innerJoin(
      latestByName,
      and(
        eq(githubCheckRun.name, latestByName.name),
        eq(githubPings.commitHash, latestByName.commitHash),
        eq(githubPings.timestamp, latestByName.latestTimestamp),
      ),
    )
    .where(eq(githubPings.key, key))
    .orderBy(asc(githubCheckRun.name), asc(githubCheckRun.id))

  return latestCheckRuns.map((row) => row.run)
}
