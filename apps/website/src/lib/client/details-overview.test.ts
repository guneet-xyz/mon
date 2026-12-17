import { describe, expect, test } from "bun:test"

import type {
  BoardSnapshot,
  MonitorTileInfo,
} from "@/lib/server/monitors/snapshot"

import {
  buildDetailsRows,
  filterDetailsRows,
  fleetHealthPill,
  formatCheckedAge,
  formatInlineMetrics,
  formatUpdatedAge,
  getMonitorGroupContext,
} from "./details-overview"

const NOW = new Date("2026-12-17T12:00:00.000Z")
const DAY_MS = 24 * 60 * 60 * 1000

function makeSnapshot(): BoardSnapshot {
  const recent = new Date(NOW.getTime() - 20_000)
  const staleTime = new Date(NOW.getTime() - 25 * 60_000)

  const monitors: Record<string, MonitorTileInfo> = {
    "host:router": {
      status: "online",
      lastCheck: { timestamp: recent, error: null },
      stale: false,
      details: { type: "host", latency: 12.4 },
      warnings: [],
      config: {
        type: "host",
        key: "router",
        name: "Router",
        address: "192.0.2.1",
      },
    },
    "website:site-down": {
      status: "offline",
      lastCheck: { timestamp: recent, error: "HTTP 503" },
      stale: false,
      details: {
        type: "website",
        latency: null,
        statusCode: 503,
        redirectLocation: null,
        certExpiresAt: new Date(NOW.getTime() + 40 * DAY_MS),
      },
      warnings: [],
      config: {
        type: "website",
        key: "site-down",
        name: "Down site",
        url: "https://down.example.com",
        method: "GET",
      },
    },
    "website:site-cert": {
      status: "online",
      lastCheck: { timestamp: recent, error: null },
      stale: false,
      details: {
        type: "website",
        latency: 48,
        statusCode: 200,
        redirectLocation: null,
        certExpiresAt: new Date(NOW.getTime() + 5 * DAY_MS),
      },
      warnings: ["Certificate expires in 5 days"],
      config: {
        type: "website",
        key: "site-cert",
        name: "Expiring cert",
        url: "https://cert.example.com",
        method: "GET",
      },
    },
    "container:ctr-cache": {
      status: "online",
      lastCheck: { timestamp: recent, error: null },
      stale: false,
      details: {
        type: "container",
        state: "running",
        health: "unhealthy",
        restartCount: 3,
        restarts24h: 2,
        startedAt: new Date(NOW.getTime() - 3 * DAY_MS),
        exitCode: 0,
        oomKilled: false,
        image: "redis:7.4",
        imageVersion: "7.4",
        cpu: 1.4,
        memory: 40e6,
        memoryLimit: 2e9,
      },
      warnings: ["Health check failing", "Restarted 2 times in 24 h"],
      config: {
        type: "container",
        key: "ctr-cache",
        name: "Cache",
        container_name: "redis-cache",
      },
    },
    "agent:agent-alpha": {
      status: "online",
      lastCheck: { timestamp: recent, error: null },
      stale: false,
      details: {
        type: "agent",
        cpu: 18.2,
        memory: 3.8e9,
        memoryTotal: 8e9,
        uptimeSeconds: 5 * 86_400 + 3 * 3600,
        disks: [
          { name: "/", used: 71e9, total: 100e9 },
          { name: "/mnt", used: 39e9, total: 100e9 },
        ],
        missingDisks: [],
      },
      warnings: [],
      config: {
        type: "agent",
        key: "agent-alpha",
        name: "Alpha",
        disks: [
          { path: "/", name: "/" },
          { path: "/mnt", name: "/mnt" },
        ],
      },
    },
    "github:gh-mon": {
      status: "unknown",
      lastCheck: { timestamp: staleTime, error: null },
      stale: true,
      details: {
        type: "github",
        commitHash: "a".repeat(40),
        checks: [
          {
            name: "build",
            status: "completed",
            conclusion: "success",
            detailsUrl: null,
            startedAt: null,
            completedAt: null,
          },
          {
            name: "e2e",
            status: "completed",
            conclusion: "failure",
            detailsUrl: null,
            startedAt: null,
            completedAt: null,
          },
        ],
      },
      warnings: ["Check e2e failed"],
      config: {
        type: "github",
        key: "gh-mon",
        name: "mon CI",
        repo: "guneet-xyz/mon",
      },
    },
  }

  return {
    config: {
      options: {
        ping_interval_ms: 60_000,
        max_retries: 3,
        retry_delay_ms: 1000,
        default_tile: "empty",
        hide_grouped_tiles: true,
        desktop: { rows: 8, columns: 5 },
      },
      tiles: [],
      groups: {},
    },
    configError: null,
    monitors,
    groups: {
      "grp-services": {
        config: {
          type: "group",
          key: "grp-services",
          name: "Services",
          members: [{ key: "grp-cache" }],
          initial_state: "collapsed",
        },
        status: "online",
        tone: "warning",
        summary: { total: 1, up: 1, down: 0, unknown: 0, warnings: 1 },
        members: [
          {
            config: {
              type: "group",
              key: "grp-cache",
              name: "Cache Tier",
              members: [{ key: "ctr-cache" }],
              initial_state: "collapsed",
            },
            status: "online",
            tone: "warning",
            summary: { total: 1, up: 1, down: 0, unknown: 0, warnings: 1 },
          },
        ],
      },
      "grp-cache": {
        config: {
          type: "group",
          key: "grp-cache",
          name: "Cache Tier",
          members: [{ key: "ctr-cache" }],
          initial_state: "collapsed",
        },
        status: "online",
        tone: "warning",
        summary: { total: 1, up: 1, down: 0, unknown: 0, warnings: 1 },
        members: [
          {
            config: monitors["container:ctr-cache"]!.config,
            status: "online",
            tone: "warning",
            summary: { total: 1, up: 1, down: 0, unknown: 0, warnings: 1 },
          },
        ],
      },
      "grp-web": {
        config: {
          type: "group",
          key: "grp-web",
          name: "Websites",
          members: [{ key: "site-down" }, { key: "site-cert" }],
          initial_state: "expanded",
        },
        status: "offline",
        tone: "down",
        summary: { total: 2, up: 1, down: 1, unknown: 0, warnings: 1 },
        members: [
          {
            config: monitors["website:site-down"]!.config,
            status: "offline",
            tone: "down",
            summary: { total: 1, up: 0, down: 1, unknown: 0, warnings: 0 },
          },
          {
            config: monitors["website:site-cert"]!.config,
            status: "online",
            tone: "warning",
            summary: { total: 1, up: 1, down: 0, unknown: 0, warnings: 1 },
          },
        ],
      },
    },
    generatedAt: NOW.toISOString(),
  }
}

describe("buildDetailsRows", () => {
  test("pins problems to top (down -> warning -> unknown -> ok) then sorts alphabetically", () => {
    const { rows, counts, availableTypes } = buildDetailsRows(
      makeSnapshot(),
      NOW,
    )

    expect(rows.map((r) => `${r.tone}:${r.name}`)).toEqual([
      "down:Down site",
      "warning:Cache",
      "warning:Expiring cert",
      "unknown:mon CI",
      "ok:Alpha",
      "ok:Router",
    ])

    expect(counts).toEqual({
      total: 6,
      down: 1,
      warning: 2,
      unknown: 1,
      ok: 2,
      problems: 4,
    })

    expect(availableTypes).toEqual([
      "host",
      "website",
      "container",
      "agent",
      "github",
    ])
  })

  test("resolves nested group paths and transitive group keys", () => {
    const { rows, groupOptions } = buildDetailsRows(makeSnapshot(), NOW)
    const cacheRow = rows.find((r) => r.key === "ctr-cache")!

    expect(cacheRow.groups).toEqual([
      { key: "grp-cache", name: "Cache Tier", path: "Services / Cache Tier" },
    ])
    expect(cacheRow.groupKeys).toEqual(["grp-services", "grp-cache"])

    expect(groupOptions.map((g) => g.path)).toEqual([
      "Services",
      "Services / Cache Tier",
      "Websites",
    ])
  })
})

describe("filterDetailsRows", () => {
  const { rows } = buildDetailsRows(makeSnapshot(), NOW)
  const base = {
    search: "",
    status: "all" as const,
    type: "all" as const,
    group: "all",
  }

  test("filters by status (all, problems, down, warning, unknown, ok)", () => {
    expect(filterDetailsRows(rows, base)).toHaveLength(6)
    expect(
      filterDetailsRows(rows, { ...base, status: "problems" }).map(
        (r) => r.key,
      ),
    ).toEqual(["site-down", "ctr-cache", "site-cert", "gh-mon"])
    expect(
      filterDetailsRows(rows, { ...base, status: "down" }).map((r) => r.key),
    ).toEqual(["site-down"])
    expect(
      filterDetailsRows(rows, { ...base, status: "warning" }).map((r) => r.key),
    ).toEqual(["ctr-cache", "site-cert"])
    expect(
      filterDetailsRows(rows, { ...base, status: "unknown" }).map((r) => r.key),
    ).toEqual(["gh-mon"])
    expect(
      filterDetailsRows(rows, { ...base, status: "ok" }).map((r) => r.key),
    ).toEqual(["agent-alpha", "router"])
  })

  test("filters by monitor type and transitive group membership", () => {
    expect(
      filterDetailsRows(rows, { ...base, type: "website" }).map((r) => r.key),
    ).toEqual(["site-down", "site-cert"])

    expect(
      filterDetailsRows(rows, { ...base, group: "grp-services" }).map(
        (r) => r.key,
      ),
    ).toEqual(["ctr-cache"])
  })

  test("searches across name, key, target, group path, and problem/warning text", () => {
    expect(
      filterDetailsRows(rows, { ...base, search: "192.0.2.1" }).map(
        (r) => r.key,
      ),
    ).toEqual(["router"])
    expect(
      filterDetailsRows(rows, { ...base, search: "503" }).map((r) => r.key),
    ).toEqual(["site-down"])
    expect(
      filterDetailsRows(rows, { ...base, search: "services" }).map(
        (r) => r.key,
      ),
    ).toEqual(["ctr-cache"])
    expect(
      filterDetailsRows(rows, { ...base, search: "certificate" }).map(
        (r) => r.key,
      ),
    ).toEqual(["site-cert"])
    expect(
      filterDetailsRows(rows, { ...base, search: "guneet-xyz/mon" }).map(
        (r) => r.key,
      ),
    ).toEqual(["gh-mon"])
  })
})

describe("formatInlineMetrics", () => {
  test("formats host, website, container, agent, and github live telemetry", () => {
    expect(formatInlineMetrics({ type: "host", latency: 12.4 }, NOW)).toEqual([
      { label: "Latency", value: "12 ms" },
    ])

    expect(
      formatInlineMetrics(
        {
          type: "website",
          statusCode: 200,
          latency: 48,
          redirectLocation: null,
          certExpiresAt: new Date(NOW.getTime() + 62 * DAY_MS),
        },
        NOW,
      ),
    ).toEqual([
      { label: "HTTP", value: "200" },
      { label: "Latency", value: "48 ms" },
      { label: "TLS", value: "62 d" },
    ])

    expect(
      formatInlineMetrics(
        {
          type: "container",
          state: "running",
          health: "healthy",
          restartCount: 2,
          restarts24h: 1,
          startedAt: null,
          exitCode: 0,
          oomKilled: false,
          image: "app:1.4.2",
          imageVersion: "1.4.2",
          cpu: 12,
          memory: 350e6,
          memoryLimit: 2e9,
        },
        NOW,
      ),
    ).toEqual([
      { value: "running · healthy" },
      { label: "CPU", value: "12%" },
      { label: "MEM", value: "350 MB / 2.0 GB" },
      { label: "Restarts", value: "1/24h", emphasis: "warning" },
      { label: "Image", value: "1.4.2" },
    ])

    expect(
      formatInlineMetrics(
        {
          type: "agent",
          cpu: 18,
          memory: 3.8e9,
          memoryTotal: 8e9,
          uptimeSeconds: 5 * 86_400,
          disks: [
            { name: "/", used: 71e9, total: 100e9 },
            { name: "/mnt", used: 39e9, total: 100e9 },
          ],
          missingDisks: [],
        },
        NOW,
      ),
    ).toEqual([
      { label: "CPU", value: "18%" },
      { label: "MEM", value: "3.8 GB / 8.0 GB" },
      { label: "Disk", value: "/: 71%" },
      { label: "Up", value: "5 d" },
    ])

    expect(
      formatInlineMetrics(
        {
          type: "github",
          commitHash: "a".repeat(40),
          checks: [
            {
              name: "build",
              status: "completed",
              conclusion: "success",
              detailsUrl: null,
              startedAt: null,
              completedAt: null,
            },
            {
              name: "lint",
              status: "completed",
              conclusion: "success",
              detailsUrl: null,
              startedAt: null,
              completedAt: null,
            },
          ],
        },
        NOW,
      ),
    ).toEqual([{ value: "2/2 passed" }])

    expect(
      formatInlineMetrics(
        {
          type: "github",
          commitHash: "b".repeat(40),
          checks: [
            {
              name: "build",
              status: "completed",
              conclusion: "success",
              detailsUrl: null,
              startedAt: null,
              completedAt: null,
            },
            {
              name: "e2e",
              status: "completed",
              conclusion: "failure",
              detailsUrl: null,
              startedAt: null,
              completedAt: null,
            },
          ],
        },
        NOW,
      ),
    ).toEqual([{ value: "1 failed · 1 passed", emphasis: "warning" }])
  })
})

describe("fleetHealthPill & relative time formatting", () => {
  test("summarizes fleet health cleanly", () => {
    expect(
      fleetHealthPill({
        total: 8,
        down: 0,
        warning: 0,
        unknown: 0,
        ok: 8,
        problems: 0,
      }),
    ).toEqual({ tone: "ok", label: "All 8 up" })

    expect(
      fleetHealthPill({
        total: 8,
        down: 2,
        warning: 3,
        unknown: 0,
        ok: 3,
        problems: 5,
      }),
    ).toEqual({ tone: "down", label: "2 down · 3 warnings" })
  })

  test("formats checked and updated ages", () => {
    expect(formatCheckedAge(null, NOW)).toBe("Never")
    expect(
      formatCheckedAge(
        { timestamp: new Date(NOW.getTime() - 18_000), error: null },
        NOW,
      ),
    ).toBe("18s ago")
    expect(
      formatCheckedAge(
        { timestamp: new Date(NOW.getTime() - 25 * 60_000), error: null },
        NOW,
      ),
    ).toBe("25m ago")

    expect(formatUpdatedAge(new Date(NOW.getTime() - 4_000), NOW)).toBe(
      "Updated just now",
    )
    expect(formatUpdatedAge(new Date(NOW.getTime() - 18_000), NOW)).toBe(
      "Updated 18s ago",
    )
  })

  test("resolves monitor group breadcrumbs and same-group siblings", () => {
    const snapshot = makeSnapshot()
    const webCtx = getMonitorGroupContext(snapshot, "website", "site-down")
    expect(webCtx.primaryGroup).toEqual({
      key: "grp-web",
      name: "Websites",
      path: "Websites",
    })
    expect(webCtx.siblings.map((s) => `${s.type}:${s.key}:${s.tone}`)).toEqual([
      "website:site-down:down",
      "website:site-cert:warning",
    ])

    const nestedCtx = getMonitorGroupContext(snapshot, "container", "ctr-cache")
    expect(nestedCtx.primaryGroup?.path).toBe("Services / Cache Tier")
    expect(nestedCtx.siblings).toHaveLength(1)

    const ungroupedCtx = getMonitorGroupContext(snapshot, "host", "host-router")
    expect(ungroupedCtx.primaryGroup).toBeNull()
    expect(ungroupedCtx.siblings).toEqual([])
  })
})
