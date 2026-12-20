import { expect, test } from "@playwright/test"
import postgres from "postgres"

import { getRuntime, writeRuntimeConfig } from "./_runtime"

const SECRET_TOKEN = "ghp_detail_page_secret_token_999"
const INTERNAL_AGENT = "internal-homelab-agent-42"

const CONFIG = `
[options]
hide_grouped_tiles = true

[[tiles]]
type = "logo"

[[tiles]]
type = "details"
row_start = 1
col_start = -2

[[tiles]]
type = "theme"

[[tiles]]
type = "group"
key = "md-grp-services"
name = "Services"
initial_state = "expanded"
members = ["md-site-head", "md-ctr-oom", "md-host-core"]

[[tiles]]
type = "group"
key = "md-grp-machines"
name = "Machines"
initial_state = "expanded"
members = ["md-agent-box"]

[[tiles]]
type = "website"
key = "md-site-head"
name = "Sigil Studio"
url = "https://sigil.example.com"
method = "HEAD"
agent = "${INTERNAL_AGENT}"

[[tiles]]
type = "container"
key = "md-ctr-oom"
name = "Worker API"
container_name = "worker-api"
agent = "${INTERNAL_AGENT}"

[[tiles]]
type = "host"
key = "md-host-core"
name = "Core Switch"
address = "192.0.2.88"
agent = "${INTERNAL_AGENT}"

[[tiles]]
type = "agent"
key = "md-agent-box"
name = "Daedalus"
agent = "${INTERNAL_AGENT}"
disks = [{ path = "/", name = "/" }, { path = "/mnt/data", name = "/mnt/data" }]

[[tiles]]
type = "github"
key = "md-gh-mon"
name = "mon CI"
repo = "guneet-xyz/mon"
github_token = "${SECRET_TOKEN}"
agent = "${INTERNAL_AGENT}"

[[tiles]]
type = "host"
key = "md-hidden-alert"
name = "Hidden Alert Only"
address = "198.51.100.77"
hidden = true
`

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

test.describe("Full monitor detail page (/monitors/[type]/[key])", () => {
  test("renders unlocked telemetry across all 5 types, uptime ribbon, recent checks, navigation, range switching, and 404 privacy boundary", async ({
    browser,
  }) => {
    const runtime = getRuntime()
    const sql = postgres(runtime.databaseUrl, { onnotice: () => undefined })
    const now = Date.now()
    const ago = (ms: number) => new Date(now - ms)

    try {
      await sql`delete from mon_host_ping where key in ('md-host-core', 'md-hidden-alert')`
      await sql`delete from mon_website_ping where key = 'md-site-head'`
      await sql`delete from mon_container_ping where key = 'md-ctr-oom'`
      await sql`delete from mon_system_ping where key = 'md-agent-box'`
      await sql`delete from mon_github_ping where key = 'md-gh-mon'`
      await sql`delete from mon_github_commit where key = 'md-gh-mon'`
      await sql`delete from mon_github_check_run where id in (95001, 95002, 95003, 95004)`

      // Host pings: multiple latencies + 1 failure for incidents & latency stats.
      await sql`insert into mon_host_ping (key, agent_id, timestamp, latency, error) values
        ('md-host-core', ${INTERNAL_AGENT}, ${ago(3 * HOUR_MS)}, 8, null),
        ('md-host-core', ${INTERNAL_AGENT}, ${ago(2 * HOUR_MS)}, 14, null),
        ('md-host-core', ${INTERNAL_AGENT}, ${ago(HOUR_MS)}, null, 'timeout'),
        ('md-host-core', ${INTERNAL_AGENT}, ${ago(20_000)}, 22, null),
        ('md-hidden-alert', ${INTERNAL_AGENT}, ${ago(20_000)}, 4, null)`

      // Website pings: 200, 302 with redirect, 503 error -> tests status breakdown, method HEAD, redirect link, latency stats, TLS.
      await sql`insert into mon_website_ping (key, agent_id, timestamp, latency, error, status_code, redirect_location, cert_expires_at) values
        ('md-site-head', ${INTERNAL_AGENT}, ${ago(4 * HOUR_MS)}, 90, null, 200, null, ${new Date(now + 45 * DAY_MS)}),
        ('md-site-head', ${INTERNAL_AGENT}, ${ago(2 * HOUR_MS)}, null, 'HTTP 503', 503, null, ${new Date(now + 45 * DAY_MS)}),
        ('md-site-head', ${INTERNAL_AGENT}, ${ago(30 * 60_000)}, 140, null, 200, null, ${new Date(now + 45 * DAY_MS)}),
        ('md-site-head', ${INTERNAL_AGENT}, ${ago(20_000)}, 115, null, 302, 'https://sigil.example.com/studio', ${new Date(now + 45 * DAY_MS)})`

      // Container pings: RUNNING after an OOM kill (exit_code = 137, oom_killed = true) + memory limit!
      await sql`insert into mon_container_ping (key, agent_id, timestamp, error, state, health, restart_count, started_at, exit_code, oom_killed, image, image_version, cpu_percent, memory_bytes, memory_limit_bytes) values
        ('md-ctr-oom', ${INTERNAL_AGENT}, ${ago(3 * HOUR_MS)}, null, 'running', 'healthy', 1, ${ago(6 * HOUR_MS)}, 0, false, 'cr.guneet.dev/worker:2.1.0', '2.1.0', 15, 450000000, 2000000000),
        ('md-ctr-oom', ${INTERNAL_AGENT}, ${ago(20_000)}, null, 'running', 'healthy', 2, ${ago(25 * 60_000)}, 137, true, 'cr.guneet.dev/worker:2.1.0', '2.1.0', 28, 1200000000, 2000000000)`

      // Agent pings: 2 disks + a reboot (uptime drops from 500000s -> 180s).
      await sql`insert into mon_system_ping (key, agent_id, timestamp, error, cpu_percent, memory_bytes, memory_total_bytes, uptime_seconds, disks) values
        ('md-agent-box', ${INTERNAL_AGENT}, ${ago(20 * 60_000)}, null, 14, 3200000000, 8000000000, 500000, ${sql.json(
          [
            { name: "/", usedBytes: 62e9, totalBytes: 100e9 },
            { name: "/mnt/data", usedBytes: 300e9, totalBytes: 1000e9 },
          ],
        )}),
        ('md-agent-box', ${INTERNAL_AGENT}, ${ago(10 * 60_000)}, null, 20, 3600000000, 8000000000, 180, ${sql.json(
          [
            { name: "/", usedBytes: 62e9, totalBytes: 100e9 },
            { name: "/mnt/data", usedBytes: 300e9, totalBytes: 1000e9 },
          ],
        )}),
        ('md-agent-box', ${INTERNAL_AGENT}, ${ago(20_000)}, null, 22, 4000000000, 8000000000, 780, ${sql.json(
          [
            { name: "/", usedBytes: 62e9, totalBytes: 100e9 },
            { name: "/mnt/data", usedBytes: 300e9, totalBytes: 1000e9 },
          ],
        )})`

      // GitHub check runs & pings: 2 commits, valid https details_url, unsafe javascript: details_url, granular status & duration.
      const commitOld = "1111111111111111111111111111111111111111"
      const commitNew = "abcdef1234567890abcdef1234567890abcdef12"
      await sql`insert into mon_github_check_run (id, name, status, conclusion, details_url, started_at, completed_at) values
        (95001, 'build', 'completed', 'success', 'https://github.com/guneet-xyz/mon/actions/runs/95001', ${ago(5 * 60_000)}, ${ago(3 * 60_000)}),
        (95002, 'e2e', 'completed', 'timed_out', 'https://github.com/guneet-xyz/mon/actions/runs/95002', ${ago(8 * 60_000)}, ${ago(2 * 60_000)}),
        (95003, 'deploy', 'queued', null, 'javascript:alert(1)', ${ago(60_000)}, null),
        (95004, 'build', 'completed', 'success', 'https://github.com/guneet-xyz/mon/actions/runs/95004', ${ago(3 * HOUR_MS)}, ${ago(3 * HOUR_MS - 90_000)})`

      await sql`insert into mon_github_ping (key, agent_id, timestamp, commit_hash, check_run_id, error) values
        ('md-gh-mon', ${INTERNAL_AGENT}, ${ago(2 * HOUR_MS)}, ${commitOld}, 95004, null),
        ('md-gh-mon', ${INTERNAL_AGENT}, ${ago(20_000)}, ${commitNew}, 95001, null),
        ('md-gh-mon', ${INTERNAL_AGENT}, ${ago(20_000)}, ${commitNew}, 95002, null),
        ('md-gh-mon', ${INTERNAL_AGENT}, ${ago(20_000)}, ${commitNew}, 95003, null)`

      await sql`insert into mon_github_commit (key, commit_hash, latest_timestamp) values
        ('md-gh-mon', ${commitOld}, ${ago(2 * HOUR_MS)}),
        ('md-gh-mon', ${commitNew}, ${ago(20_000)})`

      await writeRuntimeConfig(runtime.configPath, CONFIG)

      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      })
      const consoleErrors: string[] = []
      const pageErrors: string[] = []
      const actionPosts: string[] = []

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
          actionPosts.push(req.url())
        }
      })

      // 1. Privacy boundary: unknown type, unknown key, and ungrouped hidden=true monitor all return 404.
      for (const badPath of [
        "/monitors/invalid-type/md-host-core",
        "/monitors/host/does-not-exist",
        "/monitors/host/md-hidden-alert",
      ]) {
        const res = await page.goto(badPath, { waitUntil: "networkidle" })
        expect(res?.status()).toBe(404)
        const body = await res!.text()
        expect(body).not.toContain("Hidden Alert Only")
        expect(body).not.toContain(INTERNAL_AGENT)
        expect(body).not.toContain(SECRET_TOKEN)
      }

      // Clear expected browser 404 resource logs from the negative boundary checks above.
      consoleErrors.length = 0
      pageErrors.length = 0

      // 2. Direct SSR load of Website monitor: 0 skeletons, 0 initial Server Action POSTs, no privacy leaks.
      actionPosts.length = 0
      const websiteRes = await page.goto("/monitors/website/md-site-head", {
        waitUntil: "networkidle",
      })
      expect(websiteRes?.status()).toBe(200)
      const websiteHtml = await websiteRes!.text()
      expect(websiteHtml).toContain("Sigil Studio")
      expect(websiteHtml).not.toContain(INTERNAL_AGENT)
      expect(websiteHtml).not.toContain(SECRET_TOKEN)
      expect(websiteHtml).not.toContain("Hidden Alert Only")
      expect(websiteHtml).not.toContain("data-loading")

      expect(actionPosts).toHaveLength(0)
      await expect(page.locator("[data-loading]")).toHaveCount(0)
      await expect(page.getByTestId("details-navbar")).toBeVisible()
      await expect(page.getByTestId("monitor-hero")).toContainText("HEAD")
      await expect(page.getByTestId("website-redirect")).toContainText(
        "https://sigil.example.com/studio",
      )
      await expect(page.getByTestId("latency-stats")).toContainText("Min")
      await expect(page.getByTestId("latency-stats")).toContainText("p95")
      await expect(page.getByTestId("status-breakdown")).toContainText("200 OK")
      await expect(page.getByTestId("status-breakdown")).toContainText("3xx")
      await expect(page.getByTestId("status-breakdown")).toContainText("5xx")
      await expect(page.getByTestId("uptime-ribbon-bucket")).toHaveCount(48)
      await expect(page.getByTestId("incidents-section")).toContainText(
        "HTTP 503",
      )
      await expect(page.getByTestId("recent-check-row")).toHaveCount(4)

      // Hovering a ribbon bucket displays tooltip readout.
      await page.getByTestId("uptime-ribbon-bucket").last().hover()
      await expect(page.getByTestId("uptime-ribbon-tooltip")).toBeVisible()

      // Switching range fires ONLY 1 Server Action POST (range-isolated!) and updates bucket count.
      actionPosts.length = 0
      await page.getByTestId("range-7d").click()
      await expect(page.getByTestId("uptime-ribbon-bucket")).toHaveCount(56)
      expect(actionPosts).toHaveLength(1)

      await page.getByTestId("range-30d").click()
      await expect(page.getByTestId("uptime-ribbon-bucket")).toHaveCount(60)
      expect(actionPosts).toHaveLength(2)

      // 3. Sibling switcher: hop from Website -> Container (running + OOM killed!) in 1 click
      //    without triggering redundant mount refetches.
      actionPosts.length = 0
      await expect(page.getByTestId("sibling-switcher")).toBeVisible()
      await page
        .getByTestId("sibling-switcher")
        .getByRole("link", { name: "Worker API" })
        .click()
      await page.waitForURL("**/monitors/container/md-ctr-oom")
      await page.waitForLoadState("networkidle")
      expect(actionPosts).toHaveLength(0)
      await expect(page.getByTestId("monitor-warnings")).toContainText(
        "Killed: out of memory",
      )
      await expect(page.getByTestId("container-exit-telemetry")).toContainText(
        "code 137 · OOM killed",
      )
      await expect(page.getByTestId("container-memory-bar")).toContainText(
        "60%",
      )
      await expect(page.getByTestId("container-image")).toContainText(
        "cr.guneet.dev/worker:2.1.0",
      )

      // Hop via sibling switcher -> Host (latency stats pills).
      await page
        .getByTestId("sibling-switcher")
        .getByRole("link", { name: "Core Switch" })
        .click()
      await page.waitForURL("**/monitors/host/md-host-core")
      await expect(page.getByTestId("latency-stats")).toContainText("8 ms")
      await expect(page.getByTestId("latency-stats")).toContainText("22 ms")

      // 4. Escape shortcut returns cleanly to /details.
      await page.keyboard.press("Escape")
      await page.waitForURL("**/details")
      await expect(page.getByTestId("details-table")).toBeVisible()

      // 5. Navigate from /details row -> Agent (disk free space, Disks legend, reboot detection).
      await page
        .getByTestId("details-table")
        .getByRole("link", { name: "Daedalus" })
        .click()
      await page.waitForURL("**/monitors/agent/md-agent-box")
      await expect(page.getByTestId("agent-disks-capacity")).toContainText(
        "38 GB free",
      )
      await expect(page.getByTestId("agent-disks-capacity")).toContainText(
        "700 GB free",
      )
      await expect(page.getByTestId("agent-reboots")).toContainText(
        "1 reboot detected",
      )
      await expect(page.getByTestId("chart-legend")).toContainText("/mnt/data")

      // 6. Navigate via Tiles -> Wall -> MonitorDialog -> "Full details ->" -> GitHub!
      await page.getByTestId("tiles-mode-link").click()
      await page.waitForURL((url) => url.pathname === "/")
      await page.getByText("mon CI").first().click()
      await expect(page.getByRole("dialog")).toBeVisible()
      await page.getByTestId("dialog-details-link").click()
      await page.waitForURL("**/monitors/github/md-gh-mon")

      await expect(page.getByTestId("github-commit-link")).toContainText(
        "abcdef1",
      )
      await expect(page.getByTestId("github-commit-link")).toHaveAttribute(
        "href",
        `https://github.com/guneet-xyz/mon/commit/${commitNew}`,
      )
      await expect(page.getByTestId("github-check-runs")).toContainText(
        "Timed out",
      )
      await expect(page.getByTestId("github-check-runs")).toContainText(
        "Queued",
      )
      await expect(page.getByTestId("github-check-runs")).toContainText("2 min")
      // Only the 2 valid https details_url links should be rendered; javascript: is sanitized out.
      await expect(page.getByTestId("github-check-details-link")).toHaveCount(2)
      await expect(page.getByTestId("github-commit-row")).toHaveCount(2)
      await expect(page.getByTestId("github-commit-history")).toContainText(
        "1111111",
      )

      // 7. Phone viewport check (390px) -> zero horizontal overflow, zero hydration errors.
      const phone = await browser.newPage({
        viewport: { width: 390, height: 844 },
      })
      const phoneErrors: string[] = []
      phone.on("console", (msg) => {
        if (
          msg.type() === "error" ||
          /hydrat|mismatch|did not match/i.test(msg.text())
        ) {
          phoneErrors.push(`${msg.type()}: ${msg.text()}`)
        }
      })
      phone.on("pageerror", (err) => phoneErrors.push(err.message))

      for (const path of [
        "/monitors/website/md-site-head",
        "/monitors/container/md-ctr-oom",
        "/monitors/agent/md-agent-box",
        "/monitors/github/md-gh-mon",
      ]) {
        const res = await phone.goto(path, { waitUntil: "networkidle" })
        expect(res?.status()).toBe(200)
        const overflows = await phone.evaluate(
          () =>
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth,
        )
        expect(overflows).toBe(false)
      }

      expect(phoneErrors).toEqual([])
      expect(consoleErrors).toEqual([])
      expect(pageErrors).toEqual([])
      await phone.close()
      await page.close()
    } finally {
      await sql.end()
    }
  })

  test("coordinates periodic 60s, visibilitychange, and manual refreshes through BoardSnapshot without duplicate Server Action POSTs", async ({
    browser,
  }) => {
    const runtime = getRuntime()
    const sql = postgres(runtime.databaseUrl, { onnotice: () => undefined })
    const now = Date.now()
    const ago = (ms: number) => new Date(now - ms)

    try {
      await sql`delete from mon_website_ping where key = 'md-site-head'`
      await sql`insert into mon_website_ping (key, agent_id, timestamp, latency, error, status_code, redirect_location, cert_expires_at) values
        ('md-site-head', ${INTERNAL_AGENT}, ${ago(4 * HOUR_MS)}, 90, null, 200, null, ${new Date(now + 45 * DAY_MS)}),
        ('md-site-head', ${INTERNAL_AGENT}, ${ago(2 * HOUR_MS)}, null, 'HTTP 503', 503, null, ${new Date(now + 45 * DAY_MS)}),
        ('md-site-head', ${INTERNAL_AGENT}, ${ago(30 * 60_000)}, 140, null, 200, null, ${new Date(now + 45 * DAY_MS)}),
        ('md-site-head', ${INTERNAL_AGENT}, ${ago(20_000)}, 115, null, 200, null, ${new Date(now + 45 * DAY_MS)})`

      await writeRuntimeConfig(runtime.configPath, CONFIG)

      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      })
      const consoleErrors: string[] = []
      const pageErrors: string[] = []
      const actionPosts: string[] = []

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
          actionPosts.push(req.headers()["next-action"]!)
        }
      })

      await page.clock.install()

      // 1. SSR load fires 0 client-side Server Action POSTs.
      const res = await page.goto("/monitors/website/md-site-head", {
        waitUntil: "networkidle",
      })
      expect(res?.status()).toBe(200)
      expect(actionPosts).toHaveLength(0)
      await expect(page.getByTestId("recent-check-row")).toHaveCount(4)

      // 2. Switch range at t = 15s -> fires ONLY 1 POST (range-isolated) and
      //    must NOT arm an out-of-phase 60s timer at t = 75s.
      await page.clock.fastForward(15_000)
      await page.getByTestId("range-7d").click()
      await expect(page.getByTestId("uptime-ribbon-bucket")).toHaveCount(56)
      await page.waitForLoadState("networkidle")
      expect(actionPosts).toHaveLength(1)

      // 3. Periodic 60s tick (t = 61s): fires exactly 3 distinct Server Actions
      //    (getBoardSnapshot + getMonitorDetailMeta + getMonitorDetailRange),
      //    never 5 duplicate POSTs.
      actionPosts.length = 0
      await sql`insert into mon_website_ping (key, agent_id, timestamp, latency, error, status_code, redirect_location, cert_expires_at)
        values ('md-site-head', ${INTERNAL_AGENT}, ${new Date()}, 88, null, 200, null, ${new Date(now + 45 * DAY_MS)})`

      await page.clock.fastForward(46_000)
      await expect(page.getByTestId("recent-check-row")).toHaveCount(5, {
        timeout: 15_000,
      })
      await page.waitForLoadState("networkidle")
      expect(actionPosts).toHaveLength(3)
      expect(new Set(actionPosts).size).toBe(3)

      // 4. Advance past t = 75s (to t = 81s): zero out-of-phase periodic
      //    refetches fire from the switched 7d range query or meta query.
      await page.clock.fastForward(20_000)
      await new Promise((resolve) => setTimeout(resolve, 300))
      await page.waitForLoadState("networkidle")
      expect(actionPosts).toHaveLength(3)

      // 5. Tab focus (visibilitychange) refreshes once through BoardSnapshot
      //    with zero duplicate Server Action POSTs.
      actionPosts.length = 0
      await sql`insert into mon_website_ping (key, agent_id, timestamp, latency, error, status_code, redirect_location, cert_expires_at)
        values ('md-site-head', ${INTERNAL_AGENT}, ${new Date()}, 92, null, 200, null, ${new Date(now + 45 * DAY_MS)})`

      await page.evaluate(() =>
        window.dispatchEvent(new Event("visibilitychange")),
      )
      await expect(page.getByTestId("recent-check-row")).toHaveCount(6, {
        timeout: 15_000,
      })
      await page.waitForLoadState("networkidle")
      expect(actionPosts).toHaveLength(3)
      expect(new Set(actionPosts).size).toBe(3)

      // 6. Manual Refresh button in DetailsNavbar refreshes cleanly once
      //    through BoardSnapshot with zero duplicate Server Action POSTs.
      actionPosts.length = 0
      await sql`insert into mon_website_ping (key, agent_id, timestamp, latency, error, status_code, redirect_location, cert_expires_at)
        values ('md-site-head', ${INTERNAL_AGENT}, ${new Date()}, 96, null, 200, null, ${new Date(now + 45 * DAY_MS)})`

      await page.getByRole("button", { name: "Refresh monitors" }).click()
      await expect(page.getByTestId("recent-check-row")).toHaveCount(7, {
        timeout: 15_000,
      })
      await page.waitForLoadState("networkidle")
      expect(actionPosts).toHaveLength(3)
      expect(new Set(actionPosts).size).toBe(3)

      expect(consoleErrors).toEqual([])
      expect(pageErrors).toEqual([])
      await page.close()
    } finally {
      await sql.end()
    }
  })
})
