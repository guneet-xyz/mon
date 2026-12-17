import { describe, expect, it } from "bun:test"

import { monitorSummary, uptimeStats } from "./monitor-summary"

const now = new Date("2026-11-13T12:00:00.000Z")

const container = {
  type: "container" as const,
  state: "running",
  health: "healthy",
  restartCount: 5,
  restarts24h: 2,
  startedAt: new Date("2026-11-07T09:00:00.000Z"),
  exitCode: 0,
  oomKilled: false,
  image: "cr.guneet.dev/mon/agent:v0.8.0",
  imageVersion: "0.8.0",
  cpu: 3.2,
  memory: 250_000_000,
  memoryLimit: 8_000_000_000,
}

describe("monitorSummary", () => {
  it("summarises a website", () => {
    expect(
      monitorSummary(
        {
          type: "website",
          latency: 140,
          statusCode: 302,
          redirectLocation: "/login",
          certExpiresAt: new Date("2026-12-22T06:38:07.000Z"),
        },
        now,
      ),
    ).toEqual([
      { label: "HTTP status", value: "302", detail: "→ /login" },
      { label: "Response time", value: "140 ms" },
      {
        label: "Certificate",
        value: "Expires in 38 days",
        detail: "2026-12-22",
      },
    ])
  })

  it("summarises a running container", () => {
    expect(monitorSummary(container, now)).toEqual([
      { label: "State", value: "running", detail: "health: healthy" },
      { label: "Up for", value: "6 d 3 h" },
      { label: "Restarts", value: "5", detail: "2 in 24 h" },
      { label: "CPU", value: "3%" },
      { label: "Memory", value: "250 MB", detail: "of 8.0 GB" },
      {
        label: "Image",
        value: "cr.guneet.dev/mon/agent:v0.8.0",
        detail: "0.8.0",
      },
    ])
  })

  it("shows how a stopped container exited", () => {
    const stats = monitorSummary(
      {
        ...container,
        state: "exited",
        health: null,
        exitCode: 137,
        oomKilled: true,
      },
      now,
    )
    expect(stats.map((s) => s.label)).toEqual([
      "State",
      "Restarts",
      "Image",
      "Last exit code",
    ])
    expect(stats.at(-1)).toEqual({
      label: "Last exit code",
      value: "137",
      detail: "killed: out of memory",
    })
  })

  it("surfaces OOM kill and non-zero exit code even when container is running", () => {
    const oomRunning = monitorSummary(
      { ...container, state: "running", exitCode: 137, oomKilled: true },
      now,
    )
    expect(oomRunning.at(-1)).toEqual({
      label: "Last exit code",
      value: "137",
      detail: "killed: out of memory",
    })

    const nonZeroRunning = monitorSummary(
      { ...container, state: "running", exitCode: 1, oomKilled: false },
      now,
    )
    expect(nonZeroRunning.at(-1)).toEqual({
      label: "Last exit code",
      value: "1",
    })
  })

  it("leaves out values that were not recorded", () => {
    expect(monitorSummary({ type: "host", latency: null }, now)).toEqual([])
    expect(
      monitorSummary({ type: "github", commitHash: null, checks: [] }, now),
    ).toEqual([])
  })
})

describe("monitorSummary for agents", () => {
  it("summarises the machine", () => {
    expect(
      monitorSummary(
        {
          type: "agent",
          cpu: 12.3,
          memory: 4_000_000_000,
          memoryTotal: 8_000_000_000,
          uptimeSeconds: 6 * 86_400 + 3 * 3600,
          disks: [{ name: "/", used: 26_000_000_000, total: 28_000_000_000 }],
          missingDisks: [],
        },
        now,
      ),
    ).toEqual([
      { label: "CPU", value: "12%" },
      { label: "Memory", value: "50%", detail: "4.0 GB of 8.0 GB" },
      { label: "Up for", value: "6 d 3 h" },
      { label: "Disk (/)", value: "93%", detail: "26 GB of 28 GB" },
    ])
  })
})

describe("uptimeStats", () => {
  it("says when a range is only partly covered", () => {
    const first = new Date(now.getTime() - 26 * 60 * 60 * 1000)
    expect(
      uptimeStats({ "24h": 1, "7d": 0.995, "30d": 0.995 }, first, now),
    ).toEqual([
      { label: "24 h", value: "100%" },
      { label: "7 d", value: "99.50%", detail: "Only 26 h of data" },
      { label: "30 d", value: "99.50%", detail: "Only 26 h of data" },
    ])
  })

  it("shows a dash without checks", () => {
    expect(uptimeStats(undefined, null, now).map((s) => s.value)).toEqual([
      "—",
      "—",
      "—",
    ])
  })
})
