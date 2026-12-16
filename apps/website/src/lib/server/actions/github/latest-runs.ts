"use server"

import { findMonitor } from "@mon/config"

import { getCachedConfig } from "@/lib/server/config-cache"
import { getLatestGithubPingAndRuns } from "@/lib/server/monitors/github"

// Check runs from a GitHub tile's latest commit. Only answers for GitHub tiles
// in this board's config.
export async function getLatestRuns(key: string) {
  // The cached config, so an invalid config file keeps the last good board.
  const config = findMonitor(await getCachedConfig(), "github", key)
  if (!config) return null

  const { runs } = await getLatestGithubPingAndRuns(key)
  return runs
}
