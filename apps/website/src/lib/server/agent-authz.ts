import {
  getAgentAssignments,
  type Config,
  type MonitorTile,
} from "@mon/config/schema"

// Verify that a monitor tile of the expected type and key is assigned to the agent.
export function isTileAssignedToAgent(
  config: Config,
  agentId: string,
  tileType: MonitorTile["type"],
  key: string,
): boolean {
  return getAgentAssignments(config, agentId).some(
    (tile) => tile.type === tileType && tile.key === key,
  )
}

// Authorize an authenticated agent to ingest a ping for a specific tile.
export function isAuthorizedForTilePing(
  config: Config,
  authenticatedAgentId: string,
  tileType: MonitorTile["type"],
  dto: { agent_id: string; key: string },
): boolean {
  return (
    dto.agent_id === authenticatedAgentId &&
    isTileAssignedToAgent(config, authenticatedAgentId, tileType, dto.key)
  )
}
