import { describe, expect, it } from "bun:test"

import type { Config } from "@mon/config"

import { hashToken } from "@/lib/server/agent-auth"
import {
  isAuthorizedForTilePing,
  isTileAssignedToAgent,
} from "@/lib/server/agent-authz"

const TOKEN = "super-secret-agent-token-with-enough-entropy-1234"

function makeConfig(): Config {
  return {
    options: {
      ping_interval_ms: 6000,
      max_retries: 3,
      retry_delay_ms: 1000,
      default_tile: "empty",
      hide_grouped_tiles: false,
      desktop: { rows: 8, columns: 5 },
    },
    notifications: {
      enabled: true,
      grace_period_seconds: 0,
      warnings: true,
      mute: [],
    },
    agents: {
      default: { token_hash: hashToken(TOKEN) },
      "other-agent": { token_hash: hashToken("other-agent-token-1234567890") },
    },
    tiles: [
      {
        type: "host",
        key: "host-1",
        address: "127.0.0.1",
        agent: "default",
      },
      {
        type: "host",
        key: "host-other",
        address: "10.0.0.1",
        agent: "other-agent",
      },
      {
        type: "website",
        key: "site-1",
        url: "https://example.com",
        method: "GET",
        agent: "default",
      },
      {
        type: "agent",
        key: "agent-self",
        agent: "default",
        disks: [],
      },
      {
        type: "group",
        key: "group-1",
        members: [{ key: "host-1" }],
        initial_state: "collapsed",
      },
    ],
  }
}

describe("isTileAssignedToAgent", () => {
  it("returns true when the agent owns a tile of the expected type and key", () => {
    const config = makeConfig()
    expect(isTileAssignedToAgent(config, "default", "host", "host-1")).toBe(
      true,
    )
    expect(
      isTileAssignedToAgent(config, "default", "agent", "agent-self"),
    ).toBe(true)
  })

  it("returns false for an unknown key", () => {
    const config = makeConfig()
    expect(isTileAssignedToAgent(config, "default", "host", "missing")).toBe(
      false,
    )
  })

  it("returns false when the key belongs to another agent", () => {
    const config = makeConfig()
    expect(isTileAssignedToAgent(config, "default", "host", "host-other")).toBe(
      false,
    )
  })

  it("returns false when the key belongs to the same agent with a different tile type", () => {
    const config = makeConfig()
    expect(isTileAssignedToAgent(config, "default", "host", "site-1")).toBe(
      false,
    )
  })

  it("returns false for non-monitor keyed tiles such as groups", () => {
    const config = makeConfig()
    expect(isTileAssignedToAgent(config, "default", "host", "group-1")).toBe(
      false,
    )
  })
})

describe("isAuthorizedForTilePing", () => {
  it("returns true when agent_id matches and the tile is assigned", () => {
    const config = makeConfig()
    expect(
      isAuthorizedForTilePing(config, "default", "host", {
        agent_id: "default",
        key: "host-1",
      }),
    ).toBe(true)
  })

  it("returns false when dto.agent_id mismatches the authenticated agent", () => {
    const config = makeConfig()
    expect(
      isAuthorizedForTilePing(config, "default", "host", {
        agent_id: "other-agent",
        key: "host-1",
      }),
    ).toBe(false)
  })

  it("returns false when the tile is unassigned or wrong type", () => {
    const config = makeConfig()
    expect(
      isAuthorizedForTilePing(config, "default", "host", {
        agent_id: "default",
        key: "site-1",
      }),
    ).toBe(false)
    expect(
      isAuthorizedForTilePing(config, "default", "host", {
        agent_id: "default",
        key: "host-other",
      }),
    ).toBe(false)
  })
})
