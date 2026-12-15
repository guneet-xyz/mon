import { describe, expect, it } from "bun:test"

import { EVALUATION_CONCURRENCY, mapWithConcurrency } from "./evaluate"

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
