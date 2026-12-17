import { describe, expect, it } from "bun:test"

import {
  EVALUATION_CONCURRENCY,
  mapWithConcurrency,
  monitorDeepLink,
} from "./evaluate"

describe("mapWithConcurrency", () => {
  it("runs work in parallel without exceeding the concurrency cap", async () => {
    let inFlight = 0
    let maxInFlight = 0
    const items = Array.from({ length: 12 }, (_, i) => i)

    const results = await mapWithConcurrency(items, 3, async (item) => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      // Reverse completion times to verify output order is still preserved.
      await new Promise((resolve) => setTimeout(resolve, (12 - item) * 2))
      inFlight--
      return item * 10
    })

    expect(maxInFlight).toBe(3)
    expect(results).toEqual(items.map((i) => i * 10))
  })

  it("handles empty inputs, concurrency larger than input, and floor to 1", async () => {
    expect(await mapWithConcurrency([], 4, async (x: number) => x)).toEqual([])
    expect(await mapWithConcurrency([1, 2], 10, async (x) => x + 1)).toEqual([
      2, 3,
    ])
    expect(await mapWithConcurrency([1, 2, 3], 0, async (x) => x * 2)).toEqual([
      2, 4, 6,
    ])
    expect(EVALUATION_CONCURRENCY).toBeGreaterThanOrEqual(5)
    expect(EVALUATION_CONCURRENCY).toBeLessThanOrEqual(8)
  })
})

describe("monitorDeepLink", () => {
  it("returns undefined when board_url is unset", () => {
    expect(monitorDeepLink(undefined, "host", "router")).toBeUndefined()
  })

  it("constructs deep links cleanly with or without trailing slashes", () => {
    expect(monitorDeepLink("https://mon.guneet.xyz", "website", "sigil")).toBe(
      "https://mon.guneet.xyz/monitors/website/sigil",
    )
    expect(monitorDeepLink("https://mon.guneet.xyz/", "website", "sigil")).toBe(
      "https://mon.guneet.xyz/monitors/website/sigil",
    )
    expect(
      monitorDeepLink("https://mon.guneet.xyz/status/", "container", "api-srv"),
    ).toBe("https://mon.guneet.xyz/status/monitors/container/api-srv")
    expect(
      monitorDeepLink("https://mon.guneet.xyz/status", "agent", "daedalus"),
    ).toBe("https://mon.guneet.xyz/status/monitors/agent/daedalus")
  })

  it("URL-encodes special characters in monitor keys", () => {
    expect(
      monitorDeepLink("https://mon.guneet.xyz", "github", "org/my repo"),
    ).toBe("https://mon.guneet.xyz/monitors/github/org%2Fmy%20repo")
  })
})
