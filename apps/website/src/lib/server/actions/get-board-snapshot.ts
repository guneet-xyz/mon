"use server"

import {
  getBoardSnapshot as loadBoardSnapshot,
  type BoardSnapshot,
} from "@/lib/server/monitors/snapshot"

export async function getBoardSnapshot(): Promise<BoardSnapshot> {
  return loadBoardSnapshot()
}
