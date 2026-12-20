import { expect, test } from "@playwright/test"
import postgres from "postgres"

import { getRuntime, writeRuntimeConfig } from "./_runtime"

const SECRET = "ghp_instant_wall_secret_token"

const CONFIG = `
[options]
hide_grouped_tiles = true

[[tiles]]
type = "logo"

[[tiles]]
type = "theme"

[[tiles]]
type = "group"
key = "grp-core"
name = "Core Stack"
initial_state = "expanded"
members = ["wall-host", "wall-site", "wall-ctr", "wall-agent", "wall-gh"]

[[tiles]]
type = "group"
key = "grp-collapsed"
name = "Summary Group"
members = ["wall-host", "wall-site"]

[[tiles]]
type = "host"
key = "wall-host"
name = "Edge Router"
address = "192.0.2.10"

[[tiles]]
type = "website"
key = "wall-site"
name = "Status Site"
url = "https://status.example.com"

[[tiles]]
type = "container"
key = "wall-ctr"
name = "API Worker"
container_name = "api-worker"

[[tiles]]
type = "agent"
key = "wall-agent"
name = "Node One"
disks = [{ path = "/", name = "/" }]

[[tiles]]
type = "github"
key = "wall-gh"
name = "Repo CI"
repo = "owner/repo"
github_token = "${SECRET}"
`

test.describe("instant wall SSR preload and atomic refresh", () => {
  test("renders populated wall from SSR with zero LoadingTile skeletons, zero initial next-action POSTs, and zero hydration errors", async ({
    browser,
  }) => {
    const runtime = getRuntime()
    const sql = postgres(runtime.databaseUrl, { onnotice: () => undefined })
    const now = new Date()
    const recent = new Date(now.getTime() - 20_000)

    try {
      await sql`delete from mon_host_ping where key = 'wall-host'`
      await sql`delete from mon_website_ping where key = 'wall-site'`
      await sql`delete from mon_container_ping where key = 'wall-ctr'`
      await sql`delete from mon_system_ping where key = 'wall-agent'`
      await sql`delete from mon_github_ping where key = 'wall-gh'`
      await sql`delete from mon_github_commit where key = 'wall-gh'`

      await sql`insert into mon_host_ping (key, agent_id, timestamp, latency, error)
        values ('wall-host', 'default', ${recent}, 4.2, null)`
      await sql`insert into mon_website_ping (key, agent_id, timestamp, latency, error, status_code, cert_expires_at)
        values ('wall-site', 'default', ${recent}, 95, null, 200, ${new Date(now.getTime() + 60 * 86_400_000)})`
      await sql`insert into mon_container_ping (key, agent_id, timestamp, error, state, health, restart_count, cpu_percent, memory_bytes, memory_limit_bytes)
        values ('wall-ctr', 'default', ${recent}, null, 'running', 'healthy', 0, 8.5, 200000000, 1000000000)`
      await sql`insert into mon_system_ping (key, agent_id, timestamp, error, cpu_percent, memory_bytes, memory_total_bytes, uptime_seconds, disks)
        values ('wall-agent', 'default', ${recent}, null, 15, 2000000000, 8000000000, 86400, ${sql.json([{ name: "/", usedBytes: 30e9, totalBytes: 100e9 }])})`
      await sql`insert into mon_github_check_run (id, name, status, conclusion, started_at, completed_at)
        values (77001, 'build', 'completed', 'success', ${recent}, ${recent})
        on conflict (id) do nothing`
      await sql`insert into mon_github_ping (key, agent_id, timestamp, commit_hash, check_run_id, error)
        values ('wall-gh', 'default', ${recent}, ${"c".repeat(40)}, 77001, null)`
      await sql`insert into mon_github_commit (key, commit_hash, latest_timestamp)
        values ('wall-gh', ${"c".repeat(40)}, ${recent})`

      await writeRuntimeConfig(runtime.configPath, CONFIG)

      // Test both desktop dark mode (with saved localStorage group state) and
      // phone light mode to catch any SSR/client hydration mismatches.
      for (const scenario of [
        {
          viewport: { width: 1440, height: 900 },
          theme: "dark" as const,
          savedGroups: { "grp-collapsed": "expanded" },
        },
        {
          viewport: { width: 390, height: 844 },
          theme: "light" as const,
          savedGroups: {},
        },
      ]) {
        const page = await browser.newPage({ viewport: scenario.viewport })
        const consoleErrors: string[] = []
        const pageErrors: string[] = []
        let initialActionPosts = 0

        page.on("console", (msg) => {
          const text = msg.text()
          if (
            msg.type() === "error" ||
            /hydrat|mismatch|did not match/i.test(text)
          ) {
            consoleErrors.push(`${msg.type()}: ${text}`)
          }
        })
        page.on("pageerror", (err) => pageErrors.push(err.message))
        page.on("request", (req) => {
          if (req.method() === "POST" && req.headers()["next-action"]) {
            initialActionPosts++
          }
        })

        await page.addInitScript(
          ([t, g]) => {
            localStorage.setItem("theme", t as string)
            localStorage.setItem("mon:group-states", JSON.stringify(g))
          },
          [scenario.theme, scenario.savedGroups],
        )

        const response = await page.goto("/", { waitUntil: "networkidle" })
        expect(response?.status()).toBe(200)

        // SSR HTML already contains the populated board and zero secrets or
        // loading skeletons.
        const html = await response!.text()
        expect(html).toContain("Edge Router")
        expect(html).toContain("Status Site")
        expect(html).toContain("API Worker")
        expect(html).toContain("Node One")
        expect(html).toContain("Repo CI")
        expect(html).toContain("Summary Group")
        expect(html).not.toContain("data-loading")
        expect(html).not.toContain(SECRET)

        // Rendered DOM has zero loading skeletons and zero client Server Action
        // POSTs on initial paint.
        await expect(page.getByText("Edge Router").first()).toBeVisible()
        await expect(page.locator("[data-loading]")).toHaveCount(0)
        expect(initialActionPosts).toBe(0)
        expect(consoleErrors).toEqual([])
        expect(pageErrors).toEqual([])

        await page.close()
      }

      // Verify single atomic refresh on visibilitychange and lazy dialog history.
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      })
      const actionPosts: string[] = []
      page.on("request", (req) => {
        if (req.method() === "POST" && req.headers()["next-action"]) {
          actionPosts.push(req.headers()["next-action"]!)
        }
      })

      await page.goto("/", { waitUntil: "networkidle" })
      expect(actionPosts).toHaveLength(0)

      // Push a failure for wall-host and trigger one visibilitychange refresh.
      await sql`insert into mon_host_ping (key, agent_id, timestamp, latency, error)
        values ('wall-host', 'default', ${new Date()}, null, 'host unreachable')`

      await page.evaluate(() =>
        window.dispatchEvent(new Event("visibilitychange")),
      )

      // Both the member tile and its collapsed group badge update atomically.
      await expect(page.getByText("Down · host unreachable")).toBeVisible({
        timeout: 15_000,
      })
      await expect(page.getByText("1 down").first()).toBeVisible({
        timeout: 15_000,
      })
      // Exactly 1 single Server Action POST refreshed the entire board!
      expect(actionPosts).toHaveLength(1)

      // Opening MonitorDialog triggers only the lazy history query (1 POST),
      // never a duplicate monitor-config fetch.
      await page.getByText("Edge Router").first().click()
      await expect(page.getByRole("dialog")).toBeVisible()
      await page.waitForLoadState("networkidle")
      expect(actionPosts).toHaveLength(2)

      await page.close()
    } finally {
      await sql.end()
    }
  })
})
