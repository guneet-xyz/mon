import type { MonitorTile } from "@mon/config/schema"
import { and, asc, desc, eq, gte, isNotNull, sql } from "@mon/db/drizzle"
import {
  containerPings,
  githubCheckRun,
  githubPings,
  hostPings,
  systemPings,
  websitePings,
} from "@mon/db/schema"

import { db } from "@/lib/server/db"
import { diskLabel } from "@/lib/tile-state"

import type { LatestCheck } from "./status"

export const CERT_WARNING_DAYS = 14
export const USAGE_WARNING_PERCENT = 90
const DAY_MS = 24 * 60 * 60 * 1000
const FAILED_CONCLUSIONS = new Set(["failure", "timed_out", "action_required"])

export type MonitorDetails =
  | { type: "host"; latency: number | null }
  | {
      type: "website"
      latency: number | null
      statusCode: number | null
      redirectLocation: string | null
      certExpiresAt: Date | null
    }
  | {
      type: "container"
      state: string | null
      health: string | null
      restartCount: number | null
      // Restarts since the oldest check in the last 24 hours.
      restarts24h: number | null
      startedAt: Date | null
      exitCode: number | null
      oomKilled: boolean | null
      image: string | null
      imageVersion: string | null
      cpu: number | null
      memory: number | null
      memoryLimit: number | null
    }
  | {
      type: "agent"
      cpu: number | null
      memory: number | null
      memoryTotal: number | null
      uptimeSeconds: number | null
      disks: Array<{ name: string; used: number; total: number }>
      // Disks the tile configures that the latest report did not include.
      missingDisks: string[]
    }
  | {
      type: "github"
      // The check runs on the latest commit, by name.
      checks: Array<{
        name: string
        status: string
        conclusion: string | null
      }>
    }

export type LatestCheckAndDetails = {
  lastCheck: LatestCheck | null
  details: MonitorDetails
}

// Fetches the latest ping row once per monitor and derives both check metadata
// (timestamp, error) and display details from that single read.
export async function getLatestCheckAndDetails(
  type: MonitorTile["type"],
  key: string,
  now = new Date(),
  expected: { disks?: string[] } = {},
): Promise<LatestCheckAndDetails> {
  if (type === "agent") {
    const [row] = await db
      .select()
      .from(systemPings)
      .where(eq(systemPings.key, key))
      .orderBy(desc(systemPings.timestamp))
      .limit(1)
    const disks = (row?.disks ?? []).map((disk) => ({
      name: disk.name,
      used: disk.usedBytes,
      total: disk.totalBytes,
    }))
    const reported = new Set(disks.map((disk) => disk.name))
    return {
      lastCheck: row ? { timestamp: row.timestamp, error: row.error } : null,
      details: {
        type,
        cpu: row?.cpuPercent ?? null,
        memory: row?.memoryBytes ?? null,
        memoryTotal: row?.memoryTotalBytes ?? null,
        uptimeSeconds: row?.uptimeSeconds ?? null,
        disks,
        missingDisks: row
          ? (expected.disks ?? []).filter((name) => !reported.has(name))
          : [],
      },
    }
  }

  if (type === "host") {
    const [row] = await db
      .select({
        timestamp: hostPings.timestamp,
        error: hostPings.error,
        latency: hostPings.latency,
      })
      .from(hostPings)
      .where(eq(hostPings.key, key))
      .orderBy(desc(hostPings.timestamp))
      .limit(1)
    return {
      lastCheck: row ? { timestamp: row.timestamp, error: row.error } : null,
      details: { type, latency: row?.latency ?? null },
    }
  }

  if (type === "website") {
    const [row] = await db
      .select()
      .from(websitePings)
      .where(eq(websitePings.key, key))
      .orderBy(desc(websitePings.timestamp))
      .limit(1)
    return {
      lastCheck: row ? { timestamp: row.timestamp, error: row.error } : null,
      details: {
        type,
        latency: row?.latency ?? null,
        statusCode: row?.statusCode ?? null,
        redirectLocation: row?.redirectLocation ?? null,
        certExpiresAt: row?.certExpiresAt ?? null,
      },
    }
  }

  if (type === "container") {
    const [[row], [oldest]] = await Promise.all([
      db
        .select()
        .from(containerPings)
        .where(eq(containerPings.key, key))
        .orderBy(desc(containerPings.timestamp))
        .limit(1),
      db
        .select({ restartCount: containerPings.restartCount })
        .from(containerPings)
        .where(
          and(
            eq(containerPings.key, key),
            isNotNull(containerPings.restartCount),
            gte(containerPings.timestamp, new Date(now.getTime() - DAY_MS)),
          ),
        )
        .orderBy(asc(containerPings.timestamp))
        .limit(1),
    ])
    const latest = row?.restartCount ?? null
    const first = oldest?.restartCount ?? null
    return {
      lastCheck: row ? { timestamp: row.timestamp, error: row.error } : null,
      details: {
        type,
        state: row?.state ?? null,
        health: row?.health ?? null,
        restartCount: latest,
        // A recreated container starts counting from 0 again.
        restarts24h:
          latest !== null && first !== null && latest >= first
            ? latest - first
            : null,
        startedAt: row?.startedAt ?? null,
        exitCode: row?.exitCode ?? null,
        oomKilled: row?.oomKilled ?? null,
        image: row?.image ?? null,
        imageVersion: row?.imageVersion ?? null,
        cpu: row?.cpuPercent ?? null,
        memory: row?.memoryBytes ?? null,
        memoryLimit: row?.memoryLimitBytes ?? null,
      },
    }
  }

  // GitHub: fetch the latest ping and its commit's latest check run per name
  // in a single query. When the latest ping is an error (commit_hash IS NULL),
  // the LEFT JOIN still returns that ping with no check runs.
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

  const latestRuns = db.$with("latest_runs").as(
    db
      .selectDistinct({
        id: githubCheckRun.id,
        name: githubCheckRun.name,
        status: githubCheckRun.status,
        conclusion: githubCheckRun.conclusion,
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
      .where(eq(githubPings.key, key)),
  )

  const rows = await db
    .with(latestPing, latestByName, latestRuns)
    .select({
      timestamp: latestPing.timestamp,
      error: latestPing.error,
      name: latestRuns.name,
      status: latestRuns.status,
      conclusion: latestRuns.conclusion,
    })
    .from(latestPing)
    .leftJoin(latestRuns, sql`true`)
    .orderBy(asc(latestRuns.name), asc(latestRuns.id))

  const first = rows[0]
  return {
    lastCheck: first
      ? { timestamp: new Date(first.timestamp), error: first.error }
      : null,
    details: {
      type,
      checks: rows.flatMap((row) =>
        row.name !== null && row.status !== null
          ? [
              {
                name: row.name,
                status: row.status,
                conclusion: row.conclusion,
              },
            ]
          : [],
      ),
    },
  }
}

// What the latest check recorded. Fields stay null until an agent from
// v0.8.0 or later has checked the monitor.
export async function getMonitorDetails(
  type: MonitorTile["type"],
  key: string,
  now = new Date(),
  expected: { disks?: string[] } = {},
): Promise<MonitorDetails> {
  return (await getLatestCheckAndDetails(type, key, now, expected)).details
}

// Problems worth flagging on a tile even while the monitor is up.
export function monitorWarnings(
  details: MonitorDetails,
  now = new Date(),
): string[] {
  const warnings: string[] = []
  if (details.type === "website" && details.certExpiresAt) {
    const days = Math.floor(
      (details.certExpiresAt.getTime() - now.getTime()) / DAY_MS,
    )
    if (days < 0) warnings.push("Certificate expired")
    else if (days < CERT_WARNING_DAYS)
      warnings.push(
        `Certificate expires in ${days} ${days === 1 ? "day" : "days"}`,
      )
  }
  if (details.type === "container") {
    if (details.health === "unhealthy") warnings.push("Health check failing")
    if (details.state === "restarting") warnings.push("Restarting")
    if (details.restarts24h)
      warnings.push(
        `Restarted ${details.restarts24h} ${details.restarts24h === 1 ? "time" : "times"} in 24 h`,
      )
  }
  if (details.type === "github") {
    const failed = details.checks.filter((check) =>
      FAILED_CONCLUSIONS.has(check.conclusion ?? ""),
    )
    if (failed.length === 1) warnings.push(`Check ${failed[0]!.name} failed`)
    else if (failed.length > 1)
      warnings.push(
        `${failed.length} of ${details.checks.length} checks failed`,
      )
  }
  if (details.type === "agent") {
    for (const disk of details.disks) {
      const percent = disk.total > 0 ? (disk.used / disk.total) * 100 : 0
      if (percent >= USAGE_WARNING_PERCENT)
        warnings.push(`${diskLabel(disk.name)} ${Math.round(percent)}% full`)
    }
    for (const name of details.missingDisks)
      warnings.push(`${diskLabel(name)} not reported`)
    if (details.memory !== null && details.memoryTotal) {
      const percent = (details.memory / details.memoryTotal) * 100
      if (percent >= USAGE_WARNING_PERCENT)
        warnings.push(`Memory ${Math.round(percent)}% used`)
    }
  }
  return warnings
}
