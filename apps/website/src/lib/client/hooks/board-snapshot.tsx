"use client"

import { useQuery } from "@tanstack/react-query"
import { createContext, useContext, useMemo, useState } from "react"

import type { MonitorTile } from "@mon/config/schema"

import { getBoardSnapshot } from "@/lib/server/actions/get-board-snapshot"
import type {
  BoardSnapshot,
  GroupTileInfo,
  MonitorTileInfo,
} from "@/lib/server/monitors/snapshot"

export const BOARD_SNAPSHOT_QUERY_KEY = ["board-snapshot"] as const

type BoardSnapshotContextValue = {
  snapshot: BoardSnapshot
  generatedAt: Date
  isFetching: boolean
  refetch: () => Promise<unknown>
}

const BoardSnapshotContext = createContext<BoardSnapshotContextValue | null>(
  null,
)

export function useBoardSnapshot(initialSnapshot: BoardSnapshot) {
  // Anchor initialDataUpdatedAt to client arrival time so the SSR snapshot
  // stays fresh for `staleTime` even under server/browser clock skew.
  const [initialDataUpdatedAt] = useState(() => Date.now())

  return useQuery({
    queryKey: BOARD_SNAPSHOT_QUERY_KEY,
    queryFn: () => getBoardSnapshot(),
    initialData: initialSnapshot,
    initialDataUpdatedAt,
    staleTime: 15_000,
    refetchInterval: 60_000,
    // Always refresh when returning to the tab (visibilitychange) so config
    // changes and fresh pings show up immediately even within staleTime.
    refetchOnWindowFocus: "always",
  })
}

export function BoardSnapshotProvider({
  initialSnapshot,
  children,
}: {
  initialSnapshot: BoardSnapshot
  children: React.ReactNode
}) {
  const {
    data: snapshot,
    isFetching,
    refetch,
  } = useBoardSnapshot(initialSnapshot)
  const value = useMemo(
    () => ({
      snapshot,
      generatedAt: new Date(snapshot.generatedAt),
      isFetching,
      refetch,
    }),
    [snapshot, isFetching, refetch],
  )
  return (
    <BoardSnapshotContext.Provider value={value}>
      {children}
    </BoardSnapshotContext.Provider>
  )
}

export function useCurrentBoardSnapshot(): BoardSnapshotContextValue {
  const ctx = useContext(BoardSnapshotContext)
  if (!ctx) {
    throw new Error(
      "useCurrentBoardSnapshot must be used inside BoardSnapshotProvider",
    )
  }
  return ctx
}

function isMonitorTileInfoOfType<T extends MonitorTile["type"]>(
  info: MonitorTileInfo | undefined,
  type: T,
): info is MonitorTileInfo<T> {
  return info?.config.type === type
}

export function useMonitorTileInfo<T extends MonitorTile["type"]>(
  type: T,
  dbKey: string,
): { data: MonitorTileInfo<T> | null; generatedAt: Date } {
  const { snapshot, generatedAt } = useCurrentBoardSnapshot()
  const id = `${type}:${dbKey}`
  const raw = Object.hasOwn(snapshot.monitors, id)
    ? snapshot.monitors[id]
    : undefined
  return {
    data: isMonitorTileInfoOfType(raw, type) ? raw : null,
    generatedAt,
  }
}

export function useGroupTileInfo(dbKey: string): GroupTileInfo | null {
  const { snapshot } = useCurrentBoardSnapshot()
  return Object.hasOwn(snapshot.groups, dbKey)
    ? (snapshot.groups[dbKey] ?? null)
    : null
}
