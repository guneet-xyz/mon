"use client"

import { TileGrid } from "@/app/tile-grid"
import {
  BoardSnapshotProvider,
  useCurrentBoardSnapshot,
} from "@/lib/client/hooks/board-snapshot"
import type { BoardSnapshot } from "@/lib/server/monitors/snapshot"

import { ConfigErrorBanner } from "./config-error-banner"
import { EmptyBoard } from "./config-status"

function BoardView({ configPath }: { configPath: string }) {
  const { snapshot } = useCurrentBoardSnapshot()
  return (
    <>
      {snapshot.config.tiles.length === 0 ? (
        <EmptyBoard configPath={configPath} />
      ) : (
        <TileGrid config={snapshot.config} />
      )}
      <ConfigErrorBanner />
    </>
  )
}

export function Board({
  initialSnapshot,
  configPath,
}: {
  initialSnapshot: BoardSnapshot
  configPath: string
}) {
  return (
    <BoardSnapshotProvider initialSnapshot={initialSnapshot}>
      <BoardView configPath={configPath} />
    </BoardSnapshotProvider>
  )
}
