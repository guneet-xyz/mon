import type { Metadata } from "next"
import { notFound } from "next/navigation"

import { monitorIntervalSeconds } from "@mon/config"

import { ConfigUnavailable } from "@/app/_components/config-status"
import { getConfigState } from "@/lib/server/config-cache"
import {
  getMonitorOverviewMeta,
  getMonitorRangeData,
} from "@/lib/server/monitors/detail"
import {
  buildBoardSnapshot,
  findReachableMonitor,
  isMonitorType,
} from "@/lib/server/monitors/snapshot"

import { MonitorDetail } from "./_components/monitor-detail"

export const dynamic = "force-dynamic"

type PageProps = {
  params: Promise<{ type: string; key: string }>
}

function decodeKey(raw: string): string | null {
  try {
    return decodeURIComponent(raw)
  } catch {
    return null
  }
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { type, key: rawKey } = await params
  const key = decodeKey(rawKey)
  if (!isMonitorType(type) || !key) {
    return { title: "Monitor · mon" }
  }
  const { config } = await getConfigState()
  if (!config) return { title: "Monitor · mon" }
  const monitor = findReachableMonitor(config, type, key)
  if (!monitor) return { title: "Monitor · mon" }
  return {
    title: `${monitor.name ?? monitor.key} · mon`,
  }
}

export default async function MonitorDetailPage({ params }: PageProps) {
  const { type, key: rawKey } = await params
  const key = decodeKey(rawKey)
  if (!isMonitorType(type) || !key) {
    notFound()
  }

  const { config, error } = await getConfigState()
  if (!config) {
    return <ConfigUnavailable summary={error.summary} />
  }

  const monitor = findReachableMonitor(config, type, key)
  if (!monitor) {
    notFound()
  }

  const intervalSeconds = monitorIntervalSeconds(config, monitor)
  const now = new Date()

  const [initialSnapshot, initialMeta, initialRangeData] = await Promise.all([
    buildBoardSnapshot(config, error, now),
    getMonitorOverviewMeta(type, key, intervalSeconds, now),
    getMonitorRangeData(type, key, "24h", intervalSeconds, now),
  ])

  return (
    <MonitorDetail
      type={type}
      dbKey={key}
      initialSnapshot={initialSnapshot}
      initialMeta={initialMeta}
      initialRangeData={initialRangeData}
    />
  )
}
