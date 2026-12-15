import { describe, expect, it, mock } from "bun:test"

import {
  parseJobs,
  UnauthorizedError,
  UnreachableError,
  WebsiteApiClient,
} from "./api-client"

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
  })
}

describe("WebsiteApiClient.getJobs", () => {
  it("sends Authorization, X-Agent-Id headers, and a timeout signal", async () => {
    const fetchMock = mock(async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>
      expect(headers["Authorization"]).toBe("Bearer tok-123")
      expect(headers["X-Agent-Id"]).toBe("agent-A")
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      return jsonResponse({ tiles: [] })
    })
    const client = new WebsiteApiClient(
      "https://x.test",
      "agent-A",
      "tok-123",
      fetchMock as unknown as typeof fetch,
    )
    const res = await client.getJobs()
    expect(res.tiles).toEqual([])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("throws UnauthorizedError on 401", async () => {
    const fetchMock = mock(async () => new Response("nope", { status: 401 }))
    const client = new WebsiteApiClient(
      "https://x.test",
      "d",
      "t",
      fetchMock as unknown as typeof fetch,
    )
    await expect(client.getJobs()).rejects.toBeInstanceOf(UnauthorizedError)
  })

  it("throws UnreachableError on network failure", async () => {
    const fetchMock = mock(async () => {
      throw new Error("ECONNREFUSED")
    })
    const client = new WebsiteApiClient(
      "https://x.test",
      "d",
      "t",
      fetchMock as unknown as typeof fetch,
    )
    await expect(client.getJobs()).rejects.toBeInstanceOf(UnreachableError)
  })

  it("aborts and throws UnreachableError when the request times out", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return new Promise(() => {})
      },
    })
    try {
      const client = new WebsiteApiClient(
        server.url.origin,
        "d",
        "t",
        globalThis.fetch,
        50,
      )
      await expect(client.getJobs()).rejects.toBeInstanceOf(UnreachableError)
    } finally {
      server.stop(true)
    }
  })
})

describe("WebsiteApiClient.pushHostPing", () => {
  it("parses { ok: true, deduplicated: true } on 409", async () => {
    const fetchMock = mock(async () =>
      jsonResponse({ ok: true, deduplicated: true }, { status: 409 }),
    )
    const client = new WebsiteApiClient(
      "https://x.test",
      "d",
      "t",
      fetchMock as unknown as typeof fetch,
    )
    const res = await client.pushHostPing({
      kind: "host",
      ping_id: "11111111-1111-1111-1111-111111111111",
      agent_id: "d",
      recorded_at: "2026-05-18T00:00:00.000Z",
      key: "k",
      latency_ms: 5,
      error: null,
    })
    expect(res).toEqual({ ok: true, deduplicated: true })
  })

  it("parses { ok: true, deduplicated: false } on 200", async () => {
    const fetchMock = mock(async () =>
      jsonResponse({ ok: true, deduplicated: false }),
    )
    const client = new WebsiteApiClient(
      "https://x.test",
      "d",
      "t",
      fetchMock as unknown as typeof fetch,
    )
    const res = await client.pushHostPing({
      kind: "host",
      ping_id: "22222222-2222-2222-2222-222222222222",
      agent_id: "d",
      recorded_at: "2026-05-18T00:00:00.000Z",
      key: "k",
      latency_ms: 5,
      error: null,
    })
    expect(res.deduplicated).toBe(false)
  })

  it("throws UnauthorizedError on 401", async () => {
    const fetchMock = mock(async () => new Response("", { status: 401 }))
    const client = new WebsiteApiClient(
      "https://x.test",
      "d",
      "t",
      fetchMock as unknown as typeof fetch,
    )
    await expect(
      client.pushHostPing({
        kind: "host",
        ping_id: "33333333-3333-3333-3333-333333333333",
        agent_id: "d",
        recorded_at: "2026-05-18T00:00:00.000Z",
        key: "k",
        latency_ms: 5,
        error: null,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedError)
  })

  it("throws UnreachableError on network failure", async () => {
    const fetchMock = mock(async () => {
      throw new Error("ECONNRESET")
    })
    const client = new WebsiteApiClient(
      "https://x.test",
      "d",
      "t",
      fetchMock as unknown as typeof fetch,
    )
    await expect(
      client.pushHostPing({
        kind: "host",
        ping_id: "44444444-4444-4444-4444-444444444444",
        agent_id: "d",
        recorded_at: "2026-05-18T00:00:00.000Z",
        key: "k",
        latency_ms: null,
        error: "timeout",
      }),
    ).rejects.toBeInstanceOf(UnreachableError)
  })

  it("passes an AbortSignal and throws UnreachableError on timeout", async () => {
    const fetchMock = mock(async (_url: string, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      return jsonResponse({ ok: true, deduplicated: false })
    })
    const okClient = new WebsiteApiClient(
      "https://x.test",
      "d",
      "t",
      fetchMock as unknown as typeof fetch,
    )
    await okClient.pushHostPing({
      kind: "host",
      ping_id: "55555555-5555-5555-5555-555555555555",
      agent_id: "d",
      recorded_at: "2026-05-18T00:00:00.000Z",
      key: "k",
      latency_ms: 5,
      error: null,
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const server = Bun.serve({
      port: 0,
      fetch() {
        return new Promise(() => {})
      },
    })
    try {
      const slowClient = new WebsiteApiClient(
        server.url.origin,
        "d",
        "t",
        globalThis.fetch,
        50,
      )
      await expect(
        slowClient.pushHostPing({
          kind: "host",
          ping_id: "66666666-6666-6666-6666-666666666666",
          agent_id: "d",
          recorded_at: "2026-05-18T00:00:00.000Z",
          key: "k",
          latency_ms: 5,
          error: null,
        }),
      ).rejects.toBeInstanceOf(UnreachableError)
    } finally {
      server.stop(true)
    }
  })
})

describe("parseJobs", () => {
  it("skips job kinds this agent does not know", () => {
    const jobs = parseJobs({
      tiles: [
        { kind: "host", id: "h", cron: "0 * * * * *", address: "1.1.1.1" },
        { kind: "from-the-future", id: "x", cron: "0 * * * * *" },
        { kind: "website", id: "w", cron: "0 * * * * *" }, // missing url
      ],
    })
    expect(jobs.tiles.map((t) => t.id)).toEqual(["h"])
  })

  it("logs safe metadata without leaking github_token when skipping malformed tiles", () => {
    const sentinel = "ghp_super_secret_sentinel_987654321"
    const warnings: unknown[][] = []
    const origWarn = console.warn
    console.warn = ((...args: unknown[]) => {
      warnings.push(args)
    }) as typeof console.warn
    try {
      const jobs = parseJobs({
        tiles: [
          {
            kind: "github",
            id: "broken-gh-tile",
            cron: "0 * * * * *",
            // missing required `repo`
            github_token: sentinel,
          },
          {
            kind: "future-github",
            id: "unknown-gh-tile",
            github_token: sentinel,
          },
          null,
        ],
      })
      expect(jobs.tiles).toEqual([])
    } finally {
      console.warn = origWarn
    }

    expect(warnings).toHaveLength(3)
    const serialized = JSON.stringify(warnings)
    expect(serialized).not.toContain(sentinel)
    expect(serialized).not.toContain("github_token")
    expect(warnings[0]![1]).toMatchObject({
      kind: "github",
      id: "broken-gh-tile",
    })
    expect(warnings[1]![1]).toMatchObject({
      kind: "future-github",
      id: "unknown-gh-tile",
    })
  })

  it("reads interval_seconds, which older websites don't send", () => {
    const jobs = parseJobs({
      tiles: [
        {
          kind: "host",
          id: "new",
          cron: "*/30 * * * * *",
          interval_seconds: 30,
          address: "1.1.1.1",
        },
        { kind: "host", id: "old", cron: "*/6 * * * * *", address: "1.1.1.1" },
      ],
    })
    expect(jobs.tiles.map((t) => [t.id, t.interval_seconds])).toEqual([
      ["new", 30],
      ["old", undefined],
    ])
  })

  it("rejects a response without a tiles array", () => {
    expect(() => parseJobs({})).toThrow()
    expect(() => parseJobs(null)).toThrow()
  })
})
