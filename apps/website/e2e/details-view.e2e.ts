import { expect, test } from "@playwright/test"
import postgres from "postgres"

import { getRuntime, writeRuntimeConfig } from "./_runtime"

const SECRET = "ghp_details_view_secret_token"

const CONFIG = `
[options]
hide_grouped_tiles = true

[[tiles]]
type = "logo"

[[tiles]]
type = "details"
name = "Details"
short_name = "List"
row_start = 1
col_start = -2

[[tiles]]
type = "theme"

[[tiles]]
type = "group"
key = "det-grp-services"
name = "Services"
initial_state = "collapsed"
members = ["det-grp-app", "det-ctr-warn"]

[[tiles]]
type = "group"
key = "det-grp-app"
name = "App"
members = ["det-site-ok", "det-host-ok"]

[[tiles]]
type = "group"
key = "det-grp-web"
name = "Websites"
initial_state = "expanded"
members = ["det-site-ok", "det-site-down", "det-site-cert"]

[[tiles]]
type = "host"
key = "det-host-ok"
name = "Core Router"
address = "192.0.2.50"

[[tiles]]
type = "website"
key = "det-site-ok"
name = "Primary Site"
url = "https://primary.example.com"

[[tiles]]
type = "website"
key = "det-site-down"
name = "Outage Portal"
url = "https://outage.example.com"

[[tiles]]
type = "website"
key = "det-site-cert"
name = "Cert Expiring"
url = "https://cert.example.com"

[[tiles]]
type = "container"
key = "det-ctr-warn"
name = "Redis Cache"
container_name = "redis-cache"

[[tiles]]
type = "agent"
key = "det-agent-ok"
name = "Node Alpha"
disks = [{ path = "/", name = "/" }]

[[tiles]]
type = "github"
key = "det-gh-ok"
name = "Mon Repo"
repo = "guneet-xyz/mon"
github_token = "${SECRET}"

[[tiles]]
type = "host"
key = "det-hidden-only"
name = "Secret Alert Host"
address = "198.51.100.9"
hidden = true
`

const DAY_MS = 24 * 60 * 60 * 1000

test.describe("Details mode: details chrome tile, DetailsNavbar, and /details overview", () => {
  test("navigates cleanly between / and /details, renders SSR fleet overview, supports filters/search/refresh/dialog", async ({
    browser,
  }) => {
    const runtime = getRuntime()
    const sql = postgres(runtime.databaseUrl, { onnotice: () => undefined })
    const now = new Date()
    const recent = new Date(now.getTime() - 20_000)

    try {
      await sql`delete from mon_host_ping where key in ('det-host-ok', 'det-hidden-only')`
      await sql`delete from mon_website_ping where key in ('det-site-ok', 'det-site-down', 'det-site-cert')`
      await sql`delete from mon_container_ping where key = 'det-ctr-warn'`
      await sql`delete from mon_system_ping where key = 'det-agent-ok'`
      await sql`delete from mon_github_ping where key = 'det-gh-ok'`
      await sql`delete from mon_github_commit where key = 'det-gh-ok'`

      await sql`insert into mon_host_ping (key, agent_id, timestamp, latency, error)
        values ('det-host-ok', 'default', ${recent}, 11.6, null)`
      await sql`insert into mon_host_ping (key, agent_id, timestamp, latency, error)
        values ('det-hidden-only', 'default', ${recent}, 5.0, null)`

      await sql`insert into mon_website_ping (key, agent_id, timestamp, latency, error, status_code, cert_expires_at)
        values ('det-site-ok', 'default', ${recent}, 48, null, 200, ${new Date(now.getTime() + 62.5 * DAY_MS)})`
      await sql`insert into mon_website_ping (key, agent_id, timestamp, latency, error, status_code, cert_expires_at)
        values ('det-site-down', 'default', ${recent}, null, 'HTTP 503', 503, ${new Date(now.getTime() + 45.5 * DAY_MS)})`
      await sql`insert into mon_website_ping (key, agent_id, timestamp, latency, error, status_code, cert_expires_at)
        values ('det-site-cert', 'default', ${recent}, 85, null, 200, ${new Date(now.getTime() + 5.5 * DAY_MS)})`

      await sql`insert into mon_container_ping (key, agent_id, timestamp, error, state, health, restart_count, started_at, exit_code, oom_killed, image, image_version, cpu_percent, memory_bytes, memory_limit_bytes)
        values ('det-ctr-warn', 'default', ${new Date(now.getTime() - 2 * 3600_000)}, null, 'running', 'healthy', 1, ${new Date(now.getTime() - 2 * DAY_MS)}, 0, false, 'redis:7.4', '7.4', 2, 40000000, 1000000000)`
      await sql`insert into mon_container_ping (key, agent_id, timestamp, error, state, health, restart_count, started_at, exit_code, oom_killed, image, image_version, cpu_percent, memory_bytes, memory_limit_bytes)
        values ('det-ctr-warn', 'default', ${recent}, null, 'running', 'unhealthy', 3, ${new Date(now.getTime() - 2 * DAY_MS)}, 0, false, 'redis:7.4', '7.4', 3.5, 45000000, 1000000000)`

      await sql`insert into mon_system_ping (key, agent_id, timestamp, error, cpu_percent, memory_bytes, memory_total_bytes, uptime_seconds, disks)
        values ('det-agent-ok', 'default', ${recent}, null, 18, 3800000000, 8000000000, 432000, ${sql.json([{ name: "/", usedBytes: 71e9, totalBytes: 100e9 }])})`

      await sql`insert into mon_github_check_run (id, name, status, conclusion, started_at, completed_at)
        values (88001, 'build', 'completed', 'success', ${recent}, ${recent}),
               (88002, 'lint', 'completed', 'success', ${recent}, ${recent})
        on conflict (id) do nothing`
      await sql`insert into mon_github_ping (key, agent_id, timestamp, commit_hash, check_run_id, error)
        values ('det-gh-ok', 'default', ${recent}, ${"d".repeat(40)}, 88001, null),
               ('det-gh-ok', 'default', ${recent}, ${"d".repeat(40)}, 88002, null)`
      await sql`insert into mon_github_commit (key, commit_hash, latest_timestamp)
        values ('det-gh-ok', ${"d".repeat(40)}, ${recent})`

      await writeRuntimeConfig(runtime.configPath, CONFIG)

      // 1. Direct SSR load of /details on desktop dark and phone light:
      //    0 skeletons, 0 initial Server Action POSTs, 0 hydration errors, privacy preserved.
      for (const scenario of [
        { viewport: { width: 1440, height: 900 }, theme: "dark" as const },
        { viewport: { width: 390, height: 844 }, theme: "light" as const },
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
          (t) => localStorage.setItem("theme", t),
          scenario.theme,
        )

        const response = await page.goto("/details", {
          waitUntil: "networkidle",
        })
        expect(response?.status()).toBe(200)

        const html = await response!.text()
        expect(html).toContain("Outage Portal")
        expect(html).toContain("Core Router")
        expect(html).toContain("Redis Cache")
        expect(html).not.toContain("Secret Alert Host")
        expect(html).not.toContain(SECRET)
        expect(html).not.toContain("data-loading")

        await expect(page.getByTestId("details-navbar")).toBeVisible()
        await expect(page.getByTestId("fleet-health-pill")).toContainText(
          "1 down · 2 warnings",
        )
        await expect(page.locator("[data-loading]")).toHaveCount(0)
        expect(initialActionPosts).toBe(0)
        expect(consoleErrors).toEqual([])
        expect(pageErrors).toEqual([])

        // No horizontal overflow on desktop or 390px phone.
        const overflows = await page.evaluate(
          () =>
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth,
        )
        expect(overflows).toBe(false)

        await page.close()
      }

      // 2. Full interactive journey: / -> details tile -> /details filters/search/refresh/dialog -> Tiles -> / -> dialog bridge -> /details
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      })
      const consoleErrors: string[] = []
      const pageErrors: string[] = []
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

      // Start on / with an expanded group saved in localStorage.
      await page.addInitScript(() => {
        localStorage.setItem(
          "mon:group-states",
          JSON.stringify({ "det-grp-services": "expanded" }),
        )
      })

      await page.goto("/", { waitUntil: "networkidle" })
      // Wall mode has NO DetailsNavbar!
      await expect(page.getByTestId("details-navbar")).toHaveCount(0)
      await expect(page.getByTestId("details-tile")).toBeVisible()
      await expect(page.getByText("Redis Cache").first()).toBeVisible()

      // Click details chrome tile -> navigates to /details.
      await page.getByTestId("details-tile").click()
      await page.waitForURL("**/details")
      await expect(page.getByTestId("details-navbar")).toBeVisible()
      await expect(page.locator("[data-loading]")).toHaveCount(0)

      // Problems pinned to top: down -> warning -> ok.
      const rows = page.getByTestId("details-row")
      await expect(rows).toHaveCount(7)
      const tones = await rows.evaluateAll((els) =>
        els.map((el) => el.getAttribute("data-tone")),
      )
      expect(tones).toEqual([
        "down",
        "warning",
        "warning",
        "ok",
        "ok",
        "ok",
        "ok",
      ])
      await expect(rows.nth(0)).toContainText("Outage Portal")
      await expect(rows.nth(0)).toContainText("Down · HTTP 503")

      // Inline telemetry visible across types.
      await expect(page.getByTestId("details-table")).toContainText("12 ms")
      await expect(page.getByTestId("details-table")).toContainText("200")
      await expect(page.getByTestId("details-table")).toContainText("62 d")
      await expect(page.getByTestId("details-table")).toContainText("71%")
      await expect(page.getByTestId("details-table")).toContainText(
        "2/2 passed",
      )

      // KPI pill filtering.
      await page.getByTestId("kpi-down").click()
      await expect(rows).toHaveCount(1)
      await expect(rows.nth(0)).toContainText("Outage Portal")

      // Status filter: Problems.
      await page.getByTestId("status-filter-problems").click()
      await expect(rows).toHaveCount(3)

      // Type filter: Website within Problems.
      await page.getByTestId("details-type-filter").selectOption("website")
      await expect(rows).toHaveCount(2)

      // Group filter: Services (parent group of App + Redis Cache).
      await page.getByTestId("status-filter-all").click()
      await page.getByTestId("details-type-filter").selectOption("all")
      await page
        .getByTestId("details-group-filter")
        .selectOption("det-grp-services")
      await expect(rows).toHaveCount(3)

      // Search matches target address and triggers zero-match + clear filters.
      await page.getByTestId("details-search").fill("192.0.2.50")
      await expect(rows).toHaveCount(1)
      await expect(rows.nth(0)).toContainText("Core Router")

      await page.getByTestId("details-search").fill("does-not-exist-xyz")
      await expect(page.getByTestId("details-empty-filter")).toBeVisible()
      await page.getByTestId("clear-filters").click()
      await expect(rows).toHaveCount(7)

      // Clicking a row navigates directly to /monitors/[type]/[key].
      await rows.nth(0).click()
      await page.waitForURL("**/monitors/website/det-site-down")
      await expect(page.getByTestId("monitor-hero")).toContainText(
        "Outage Portal",
      )
      await expect(page.getByTestId("uptime-ribbon")).toBeVisible()
      await page.getByTestId("back-to-details").click()
      await page.waitForURL("**/details")
      await expect(page.getByTestId("details-table")).toBeVisible()

      // Manual refresh picks up a fresh ping atomically.
      await sql`insert into mon_host_ping (key, agent_id, timestamp, latency, error)
        values ('det-host-ok', 'default', ${new Date()}, null, 'ping timeout')`
      await page.getByRole("button", { name: "Refresh monitors" }).click()
      await expect(page.getByTestId("fleet-health-pill")).toContainText(
        "2 down · 2 warnings",
        { timeout: 15_000 },
      )

      // Click Tiles button in DetailsNavbar -> back to / with expanded group preserved and 0 skeletons!
      await page.getByTestId("tiles-mode-link").click()
      await page.waitForURL((url) => url.pathname === "/")
      await expect(page.getByTestId("details-navbar")).toHaveCount(0)
      await expect(page.locator("[data-loading]")).toHaveCount(0)
      await expect(page.getByText("Redis Cache").first()).toBeVisible()

      // Open a monitor dialog on / and use the "Full details" bridge link -> /monitors/[type]/[key].
      await page.getByText("Primary Site").first().click()
      await expect(page.getByRole("dialog")).toBeVisible()
      await expect(page.getByTestId("dialog-details-link")).toContainText(
        "Full details",
      )
      await page.getByTestId("dialog-details-link").click()
      await page.waitForURL("**/monitors/website/det-site-ok")
      await expect(page.getByTestId("details-navbar")).toBeVisible()
      await expect(page.getByTestId("monitor-hero")).toContainText(
        "Primary Site",
      )

      expect(consoleErrors).toEqual([])
      expect(pageErrors).toEqual([])
      await page.close()
    } finally {
      await sql.end()
    }
  })
})
