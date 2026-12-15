import { execa } from "execa"

import type { HostJobTile, HostPingDTO } from "@mon/contracts"

import { env } from "../env"

export const PING_TIMEOUT_MS = 15_000

export async function pingHost(
  tile: HostJobTile,
  deps?: { execa?: typeof execa; agentId?: string; timeoutMs?: number },
): Promise<HostPingDTO> {
  const pingId = crypto.randomUUID()
  const agentId = deps?.agentId ?? env.AGENT_ID
  const recordedAt = new Date().toISOString()
  const key = tile.id

  try {
    const execaFn = deps?.execa ?? execa
    const { stdout, exitCode, timedOut } = await execaFn(
      "ping",
      ["-c", "1", tile.address],
      {
        reject: false,
        timeout: deps?.timeoutMs ?? PING_TIMEOUT_MS,
      },
    )

    if (timedOut) {
      return {
        kind: "host",
        ping_id: pingId,
        agent_id: agentId,
        recorded_at: recordedAt,
        key,
        latency_ms: null,
        error: "timeout",
      }
    }

    if (exitCode === 2) {
      return {
        kind: "host",
        ping_id: pingId,
        agent_id: agentId,
        recorded_at: recordedAt,
        key,
        latency_ms: null,
        error: "unreachable",
      }
    }
    if (exitCode === 68) {
      return {
        kind: "host",
        ping_id: pingId,
        agent_id: agentId,
        recorded_at: recordedAt,
        key,
        latency_ms: null,
        error: "timeout",
      }
    }
    if (exitCode !== 0) {
      return {
        kind: "host",
        ping_id: pingId,
        agent_id: agentId,
        recorded_at: recordedAt,
        key,
        latency_ms: null,
        error: `ping failed with exit code ${exitCode}`,
      }
    }

    const match = stdout.match(/time=(\d+(\.\d+)?) ms/)
    if (match) {
      const latencyMs = parseFloat(match[1]!)
      return {
        kind: "host",
        ping_id: pingId,
        agent_id: agentId,
        recorded_at: recordedAt,
        key,
        latency_ms: latencyMs,
        error: null,
      }
    }

    return {
      kind: "host",
      ping_id: pingId,
      agent_id: agentId,
      recorded_at: recordedAt,
      key,
      latency_ms: null,
      error: "couldn't parse output",
    }
  } catch (error) {
    const timedOut =
      error !== null &&
      typeof error === "object" &&
      "timedOut" in error &&
      error.timedOut === true
    return {
      kind: "host",
      ping_id: pingId,
      agent_id: agentId,
      recorded_at: recordedAt,
      key,
      latency_ms: null,
      error: timedOut ? "timeout" : String(error),
    }
  }
}
