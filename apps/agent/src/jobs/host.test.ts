import { beforeEach, describe, expect, it, mock } from "bun:test"

import type { HostJobTile } from "@mon/contracts"

import { PING_TIMEOUT_MS, pingHost } from "./host"

describe("pingHost", () => {
  let mockExeca: any
  let tile: HostJobTile

  beforeEach(() => {
    tile = {
      kind: "host",
      id: "test-host",
      cron: "0 * * * * *",
      address: "example.com",
    }
  })

  it("returns DTO with latency_ms on successful ping", async () => {
    mockExeca = mock(async () => ({
      stdout:
        "PING example.com (1.2.3.4): 56 data bytes\n64 bytes from 1.2.3.4: icmp_seq=0 ttl=64 time=42.5 ms",
      exitCode: 0,
    }))

    const result = await pingHost(tile, {
      execa: mockExeca,
      agentId: "test-agent",
    })

    expect(result.kind).toBe("host")
    expect(result.error).toBeNull()
    expect(result.latency_ms).toBe(42.5)
    expect(result.ping_id).toMatch(/^[0-9a-f-]{36}$/)
    expect(result.agent_id).toBe("test-agent")
    expect(result.recorded_at).toBeDefined()
    expect(result.key).toBe("test-host")
  })

  it("returns DTO with error on unreachable host (exit code 2)", async () => {
    mockExeca = mock(async () => ({
      stdout: "",
      exitCode: 2,
    }))

    const result = await pingHost(tile, {
      execa: mockExeca,
      agentId: "test-agent",
    })

    expect(result.kind).toBe("host")
    expect(result.error).toBe("unreachable")
    expect(result.latency_ms).toBeNull()
  })

  it("returns DTO with error on timeout (exit code 68)", async () => {
    mockExeca = mock(async () => ({
      stdout: "",
      exitCode: 68,
    }))

    const result = await pingHost(tile, {
      execa: mockExeca,
      agentId: "test-agent",
    })

    expect(result.kind).toBe("host")
    expect(result.error).toBe("timeout")
    expect(result.latency_ms).toBeNull()
  })

  it("returns DTO with error on other exit codes", async () => {
    mockExeca = mock(async () => ({
      stdout: "",
      exitCode: 1,
    }))

    const result = await pingHost(tile, {
      execa: mockExeca,
      agentId: "test-agent",
    })

    expect(result.kind).toBe("host")
    expect(result.error).toContain("exit code 1")
    expect(result.latency_ms).toBeNull()
  })

  it("returns DTO with error when output cannot be parsed", async () => {
    mockExeca = mock(async () => ({
      stdout: "some unparseable output",
      exitCode: 0,
    }))

    const result = await pingHost(tile, {
      execa: mockExeca,
      agentId: "test-agent",
    })

    expect(result.kind).toBe("host")
    expect(result.error).toBe("couldn't parse output")
    expect(result.latency_ms).toBeNull()
  })

  it("returns DTO with error on execa exception", async () => {
    mockExeca = mock(async () => {
      throw new Error("command not found")
    })

    const result = await pingHost(tile, {
      execa: mockExeca,
      agentId: "test-agent",
    })

    expect(result.kind).toBe("host")
    expect(result.error).toContain("command not found")
    expect(result.latency_ms).toBeNull()
  })

  it("passes an explicit timeout option to execa", async () => {
    mockExeca = mock(async () => ({
      stdout: "time=12.3 ms",
      exitCode: 0,
      timedOut: false,
    }))

    await pingHost(tile, {
      execa: mockExeca,
      agentId: "test-agent",
    })

    expect(mockExeca).toHaveBeenCalledWith("ping", ["-c", "1", "example.com"], {
      reject: false,
      timeout: PING_TIMEOUT_MS,
    })
  })

  it("returns DTO with timeout error when execa reports timedOut=true", async () => {
    mockExeca = mock(async () => ({
      stdout: "",
      exitCode: undefined,
      timedOut: true,
    }))

    const result = await pingHost(tile, {
      execa: mockExeca,
      agentId: "test-agent",
    })

    expect(result.kind).toBe("host")
    expect(result.error).toBe("timeout")
    expect(result.latency_ms).toBeNull()
  })

  it("returns DTO with timeout error when execa rejects with a timeout error", async () => {
    mockExeca = mock(async () => {
      throw Object.assign(new Error("Command timed out after 15000ms"), {
        timedOut: true,
      })
    })

    const result = await pingHost(tile, {
      execa: mockExeca,
      agentId: "test-agent",
    })

    expect(result.kind).toBe("host")
    expect(result.error).toBe("timeout")
    expect(result.latency_ms).toBeNull()
  })
})
