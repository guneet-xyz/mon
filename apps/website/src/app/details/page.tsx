import type { Metadata } from "next"

import { ConfigUnavailable } from "@/app/_components/config-status"
import { env } from "@/env"
import { ConfigUnavailableError } from "@/lib/server/config-cache"
import {
  getBoardSnapshot,
  type BoardSnapshot,
} from "@/lib/server/monitors/snapshot"

import { DetailsOverview } from "./_components/details-overview"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Details · mon",
}

export default async function DetailsPage() {
  let initialSnapshot: BoardSnapshot
  try {
    initialSnapshot = await getBoardSnapshot()
  } catch (err) {
    if (err instanceof ConfigUnavailableError) {
      return <ConfigUnavailable summary={err.summary} />
    }
    throw err
  }

  return (
    <DetailsOverview
      initialSnapshot={initialSnapshot}
      configPath={env.CONFIG_PATH}
    />
  )
}
