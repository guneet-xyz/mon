import { env } from "@/env"
import { ConfigUnavailableError } from "@/lib/server/config-cache"
import {
  getBoardSnapshot,
  type BoardSnapshot,
} from "@/lib/server/monitors/snapshot"

import { Board } from "./_components/board"
import { ConfigUnavailable } from "./_components/config-status"

export const dynamic = "force-dynamic"

export default async function HomePage() {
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
    <Board initialSnapshot={initialSnapshot} configPath={env.CONFIG_PATH} />
  )
}
