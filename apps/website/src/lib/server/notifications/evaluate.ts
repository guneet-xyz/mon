import {
  monitorIntervalSeconds,
  type Config,
  type MonitorTile,
} from "@mon/config"
import { and, eq, sql } from "@mon/db/drizzle"
import {
  notificationState,
  type DbSelectNotificationState,
} from "@mon/db/schema"

import { db } from "@/lib/server/db"
import { getLatestCheck, statusFromCheck } from "@/lib/server/monitors"
import { getMonitorState } from "@/lib/server/monitors/state"
import type { MonitorStatus } from "@/lib/server/monitors/status"

import { deliver, type Channel, type DeliveryOptions } from "./channels"
import {
  decide,
  describeEvent,
  sameState,
  selectMonitors,
  type NotificationEvent,
  type NotificationState,
  type Observation,
} from "./rules"

const STATUSES = new Set<MonitorStatus>(["online", "offline", "unknown"])

// Bounded parallelism for monitor evaluation: fast on large boards while
// staying comfortably below the Postgres connection pool limit.
export const EVALUATION_CONCURRENCY = 6

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return []
  const limit = Math.max(1, Math.min(Math.floor(concurrency), items.length))
  const results = new Array<R>(items.length)
  let nextIndex = 0

  const worker = async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++
      results[index] = await fn(items[index]!, index)
    }
  }

  await Promise.all(Array.from({ length: limit }, worker))
  return results
}

function toState(row: DbSelectNotificationState): NotificationState {
  const notified = row.notifiedStatus
  return {
    notifiedStatus:
      notified === "online" || notified === "offline" ? notified : null,
    observedStatus: STATUSES.has(row.observedStatus as MonitorStatus)
      ? (row.observedStatus as MonitorStatus)
      : "unknown",
    observedSince: row.observedSince,
    warnings: row.warnings,
  }
}

async function observe(
  tile: MonitorTile,
  intervalSeconds: number,
  withWarnings: boolean,
  now: Date,
): Promise<Observation> {
  if (!withWarnings) {
    const lastCheck = await getLatestCheck(tile.type, tile.key)
    return {
      status: statusFromCheck(tile.type, lastCheck, intervalSeconds, now),
      warnings: null,
    }
  }
  const { status, warnings } = await getMonitorState(tile, intervalSeconds, now)
  return { status, warnings }
}

// Records one observation. Returns false when another website instance
// changed the row since it was read, in which case that instance has sent
// (or will send) whatever this change would have.
async function record(
  tile: MonitorTile,
  row: DbSelectNotificationState | undefined,
  next: NotificationState,
  now: Date,
): Promise<boolean> {
  if (!row) {
    await db
      .insert(notificationState)
      .values({ type: tile.type, key: tile.key, ...next, updatedAt: now })
      .onConflictDoNothing()
    return true
  }
  if (sameState(toState(row), next)) return true
  const updated = await db
    .update(notificationState)
    .set({
      ...next,
      revision: sql`${notificationState.revision} + 1`,
      updatedAt: now,
    })
    .where(
      and(
        eq(notificationState.type, tile.type),
        eq(notificationState.key, tile.key),
        eq(notificationState.revision, row.revision),
      ),
    )
    .returning({ revision: notificationState.revision })
  return updated.length > 0
}

// Builds a deep-link URL to a monitor's detail page from `board_url`.
// Preserves optional subpath prefixes on `board_url`, avoids double slashes,
// and returns undefined when `board_url` is unset.
export function monitorDeepLink(
  boardUrl: string | undefined,
  type: MonitorTile["type"],
  key: string,
): string | undefined {
  if (!boardUrl) return undefined
  const url = new URL(boardUrl)
  const basePath = url.pathname.replace(/\/+$/, "")
  url.pathname = `${basePath}/monitors/${type}/${encodeURIComponent(key)}`
  url.search = ""
  url.hash = ""
  return url.toString()
}

export type EvaluateOptions = {
  config: Config
  channels: Channel[]
  now?: Date
  delivery?: DeliveryOptions
  concurrency?: number
}

// One pass over every monitor: observe it, store what changed and send the
// alerts that are due. Returns the events it sent (or tried to send).
export async function evaluateNotifications({
  config,
  channels,
  now = new Date(),
  delivery,
  concurrency = EVALUATION_CONCURRENCY,
}: EvaluateOptions): Promise<NotificationEvent[]> {
  const settings = config.notifications
  if (!settings.enabled || channels.length === 0) return []

  const rows = new Map(
    (await db.select().from(notificationState)).map((row) => [
      `${row.type}:${row.key}`,
      row,
    ]),
  )

  const perMonitor = await mapWithConcurrency(
    selectMonitors(config),
    concurrency,
    async (tile): Promise<NotificationEvent[]> => {
      try {
        const observation = await observe(
          tile,
          monitorIntervalSeconds(config, tile),
          settings.warnings,
          now,
        )
        const row = rows.get(`${tile.type}:${tile.key}`)
        const { next, events: due } = decide(
          row && toState(row),
          observation,
          settings.grace_period_seconds * 1000,
          now,
        )
        if (!(await record(tile, row, next, now))) return []
        const monitor = {
          type: tile.type,
          key: tile.key,
          name: tile.name ?? tile.key,
        }
        const url = monitorDeepLink(settings.board_url, tile.type, tile.key)
        return due.map((event) => ({
          ...event,
          ...describeEvent(event, monitor, next.observedSince),
          monitor,
          status: observation.status,
          since: next.observedSince,
          at: now,
          url,
        }))
      } catch (err) {
        console.error(
          `[notifications] could not evaluate ${tile.type} "${tile.key}":`,
          err,
        )
        return []
      }
    },
  )

  const events = perMonitor.flat()

  await Promise.all(
    events.flatMap((event) =>
      channels.map((channel) => deliver(channel, event, delivery)),
    ),
  )
  return events
}
