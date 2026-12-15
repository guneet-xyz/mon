import { execSync } from "child_process"
import { afterAll, describe, expect, it } from "bun:test"

import { hostPings } from "@mon/db/schema"

import { createTestDb } from "../index"

describe("ephemeral Postgres harness", () => {
  let stop: (() => void) | undefined

  afterAll(() => {
    stop?.()
  })

  it("starts, migrates, accepts queries, and creates no Docker volume", async () => {
    const testDb = await createTestDb()
    stop = testDb.stop

    const rows = await testDb.db.select().from(hostPings).limit(1)
    expect(Array.isArray(rows)).toBe(true)

    const port = new URL(testDb.url).port
    const containerName = execSync(
      `docker ps --filter "name=mon-test-${port}-" --format '{{.Names}}'`,
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim()
    expect(containerName).toStartWith(`mon-test-${port}-`)

    const mounts = JSON.parse(
      execSync(`docker inspect --format '{{json .Mounts}}' ${containerName}`, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
    ) as Array<{ Type?: string }>
    expect(mounts.filter((m) => m.Type === "volume")).toHaveLength(0)

    const tmpfs = JSON.parse(
      execSync(
        `docker inspect --format '{{json .HostConfig.Tmpfs}}' ${containerName}`,
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      ),
    ) as Record<string, string> | null
    expect(tmpfs).toHaveProperty("/var/lib/postgresql/data")

    testDb.stop()
    stop = undefined

    const remaining = execSync(
      `docker ps -a --filter "name=^/${containerName}$" --format '{{.Names}}'`,
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim()
    expect(remaining).toBe("")
  }, 60_000)
})
