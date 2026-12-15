import { describe, expect, it } from "bun:test"

import { buildTestDbRemoveCommand, buildTestDbRunCommand } from "../index"

describe("test DB Docker commands", () => {
  it("mounts tmpfs over the Postgres data directory to avoid anonymous volumes", () => {
    const cmd = buildTestDbRunCommand("mon-test-54321-abc123", 54321)
    expect(cmd).toContain("docker run -d --rm")
    expect(cmd).toContain("--tmpfs /var/lib/postgresql/data")
    expect(cmd).toContain("--name mon-test-54321-abc123")
    expect(cmd).toContain("-p 54321:5432")
    expect(cmd).toEndWith("postgres:16")
  })

  it("removes containers with -fv so anonymous volumes are never left behind", () => {
    expect(buildTestDbRemoveCommand("mon-test-54321-abc123")).toBe(
      "docker rm -fv mon-test-54321-abc123",
    )
  })
})
