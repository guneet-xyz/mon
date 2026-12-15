import { execSync } from "child_process"
import http from "http"
import net from "net"
import path from "path"
import { fileURLToPath } from "url"
import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"

import * as schema from "@mon/db/schema"

export { fixturePath } from "./fixtures/index"

export interface TestDb {
  db: ReturnType<typeof drizzle<typeof schema>>
  url: string
  stop: () => void
}

const POSTGRES_IMAGE = "postgres:16"
const POSTGRES_DATA_DIR = "/var/lib/postgresql/data"

export function buildTestDbRunCommand(
  containerName: string,
  port: number,
): string {
  // Mount tmpfs over Postgres's declared VOLUME path so Docker never creates
  // an anonymous data volume on disk for throwaway test databases.
  return `docker run -d --rm --tmpfs ${POSTGRES_DATA_DIR} --name ${containerName} -e POSTGRES_PASSWORD=test -e POSTGRES_DB=mon_test -p ${port}:5432 ${POSTGRES_IMAGE}`
}

export function buildTestDbRemoveCommand(containerName: string): string {
  // -v also removes any anonymous volumes if the image ever declares another
  // VOLUME path (forced removal skips --rm's automatic volume cleanup).
  return `docker rm -fv ${containerName}`
}

const activeContainers = new Set<string>()
const activeServers = new Set<{ stop: () => void | Promise<void> }>()
let exitHandlersRegistered = false

function registerExitHandlers() {
  if (exitHandlersRegistered) return
  exitHandlersRegistered = true
  const cleanup = () => {
    for (const name of activeContainers) {
      try {
        execSync(buildTestDbRemoveCommand(name), { stdio: "pipe" })
      } catch {
        // best-effort
      }
    }
    activeContainers.clear()
    for (const server of activeServers) {
      try {
        void server.stop()
      } catch {
        // best-effort
      }
    }
    activeServers.clear()
  }
  process.on("exit", cleanup)
  process.on("SIGINT", () => {
    cleanup()
    process.exit(130)
  })
  process.on("SIGTERM", () => {
    cleanup()
    process.exit(143)
  })
  process.on("uncaughtException", (err) => {
    cleanup()
    throw err
  })
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on("error", reject)
    server.listen(0, () => {
      const addr = server.address()
      if (addr && typeof addr === "object") {
        const port = addr.port
        server.close(() => resolve(port))
      } else {
        server.close(() => reject(new Error("could not determine port")))
      }
    })
  })
}

async function waitForPostgres(url: string, timeoutMs: number): Promise<void> {
  const start = Date.now()
  let lastError: unknown = null
  while (Date.now() - start < timeoutMs) {
    try {
      const client = postgres(url, {
        max: 1,
        connect_timeout: 2,
        onnotice: () => {},
      })
      await client`SELECT 1`
      await client.end()
      return
    } catch (err) {
      lastError = err
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  throw new Error(
    `Postgres at ${url} not ready after ${timeoutMs}ms: ${String(lastError)}`,
  )
}

function applySchema(url: string): void {
  // drizzle-kit reads DATABASE_URL from process.env; point it at the ephemeral container.
  // with DATABASE_URL pointed at the ephemeral container.
  const here = path.dirname(fileURLToPath(import.meta.url))
  const dbPackage = path.resolve(here, "..", "db")
  execSync(`bunx drizzle-kit push --force`, {
    cwd: dbPackage,
    env: { ...process.env, DATABASE_URL: url },
    stdio: "pipe",
  })
}

export async function createTestDb(): Promise<TestDb> {
  registerExitHandlers()

  const port = await getFreePort()
  const containerName = `mon-test-${port}-${Math.random().toString(36).slice(2, 8)}`

  execSync(buildTestDbRunCommand(containerName, port), { stdio: "pipe" })
  activeContainers.add(containerName)

  const url = `postgres://postgres:test@localhost:${port}/mon_test`

  try {
    await waitForPostgres(url, 30_000)
    applySchema(url)
  } catch (err) {
    try {
      execSync(buildTestDbRemoveCommand(containerName), { stdio: "pipe" })
    } catch {
      // best-effort
    }
    activeContainers.delete(containerName)
    throw err
  }

  const client = postgres(url, { onnotice: () => {} })
  const db = drizzle(client, { schema })

  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    try {
      void client.end({ timeout: 2 })
    } catch {
      // best-effort
    }
    try {
      execSync(buildTestDbRemoveCommand(containerName), { stdio: "pipe" })
    } catch {
      // best-effort
    }
    activeContainers.delete(containerName)
  }

  return { db, url, stop }
}

export async function withTestDb<T>(
  fn: (db: TestDb["db"], url: string) => Promise<T>,
): Promise<T> {
  const testDb = await createTestDb()
  try {
    return await fn(testDb.db, testDb.url)
  } finally {
    testDb.stop()
  }
}

export type HttpScenario =
  | { kind: "ok"; status: 200; body?: string }
  | { kind: "redirect"; status: 301 | 302; location: string }
  | { kind: "server_error"; status: 500 | 502 | 503 }
  | { kind: "slow"; delayMs: number }
  | { kind: "tcp_reset" }
  | { kind: "no_response" }

export interface MockHttpHost {
  url: string
  setScenario(s: HttpScenario): void
  requests: Array<{ method: string; path: string }>
  stop: () => Promise<void>
}

export async function createMockHttpHost(opts?: {
  port?: number
}): Promise<MockHttpHost> {
  registerExitHandlers()

  const port = opts?.port ?? (await getFreePort())
  const requests: Array<{ method: string; path: string }> = []
  let scenario: HttpScenario = { kind: "ok", status: 200 }

  // Raw TCP so tcp_reset/no_response scenarios are expressible.
  const sockets = new Set<import("net").Socket>()
  const tcpServer = net.createServer((socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    socket.on("error", () => {
      sockets.delete(socket)
    })

    let buf = ""
    socket.on("data", async (chunk) => {
      buf += chunk.toString("utf8")
      const headerEnd = buf.indexOf("\r\n\r\n")
      if (headerEnd === -1) return

      const head = buf.slice(0, headerEnd)
      const requestLine = head.split("\r\n")[0] ?? ""
      const [method = "GET", rawPath = "/"] = requestLine.split(" ")
      requests.push({ method, path: rawPath })

      const current = scenario
      buf = ""

      if (current.kind === "no_response") {
        // accept but never respond
        return
      }
      if (current.kind === "tcp_reset") {
        // forcibly close with RST
        try {
          socket.resetAndDestroy()
        } catch {
          socket.destroy()
        }
        return
      }
      if (current.kind === "slow") {
        await new Promise((r) => setTimeout(r, current.delayMs))
        if (socket.destroyed) return
        writeHttpResponse(socket, 200, { "content-length": "2" }, "ok")
        return
      }
      if (current.kind === "redirect") {
        writeHttpResponse(
          socket,
          current.status,
          {
            location: current.location,
            "content-length": "0",
          },
          "",
        )
        return
      }
      if (current.kind === "server_error") {
        const body = `error ${current.status}`
        writeHttpResponse(
          socket,
          current.status,
          { "content-length": String(Buffer.byteLength(body)) },
          method === "HEAD" ? "" : body,
        )
        return
      }
      // ok
      const body = current.body ?? "ok"
      writeHttpResponse(
        socket,
        current.status,
        { "content-length": String(Buffer.byteLength(body)) },
        method === "HEAD" ? "" : body,
      )
    })
  })

  await new Promise<void>((resolve, reject) => {
    tcpServer.once("error", reject)
    tcpServer.listen(port, "127.0.0.1", () => resolve())
  })

  let stopped = false
  const handle = {
    stop: async () => {
      if (stopped) return
      stopped = true
      for (const s of sockets) {
        try {
          s.destroy()
        } catch {
          // best-effort
        }
      }
      sockets.clear()
      await new Promise<void>((resolve) => {
        tcpServer.close(() => resolve())
      })
      activeServers.delete(handle)
    },
  }
  activeServers.add(handle)

  return {
    url: `http://127.0.0.1:${port}`,
    setScenario(s: HttpScenario) {
      scenario = s
    },
    requests,
    stop: handle.stop,
  }
}

function writeHttpResponse(
  socket: import("net").Socket,
  status: number,
  headers: Record<string, string>,
  body: string,
): void {
  const statusText = HTTP_STATUS_TEXT[status] ?? "OK"
  const headerLines = Object.entries({
    connection: "close",
    ...headers,
  })
    .map(([k, v]) => `${k}: ${v}`)
    .join("\r\n")
  const payload = `HTTP/1.1 ${status} ${statusText}\r\n${headerLines}\r\n\r\n${body}`
  try {
    socket.write(payload, () => {
      socket.end()
    })
  } catch {
    // best-effort
  }
}

const HTTP_STATUS_TEXT: Record<number, string> = {
  200: "OK",
  301: "Moved Permanently",
  302: "Found",
  500: "Internal Server Error",
  502: "Bad Gateway",
  503: "Service Unavailable",
}

export interface MockCheckRun {
  id: number
  name: string
  status:
    "queued" | "in_progress" | "completed" | "waiting" | "requested" | "pending"
  conclusion:
    | "success"
    | "failure"
    | "neutral"
    | "cancelled"
    | "skipped"
    | "timed_out"
    | "action_required"
    | null
  details_url: string
  started_at: string
  completed_at: string | null
  head_sha: string
}

export type GithubScenario =
  | { kind: "success"; checkRuns: MockCheckRun[] }
  | { kind: "empty" }
  | { kind: "http_error"; status: 500 | 502 | 503 }
  | { kind: "slow"; delayMs: number }
  | { kind: "malformed" }

export interface MockServerRequest {
  method: string
  path: string
  headers: Record<string, string>
}

export interface MockServer {
  url: string
  setScenario(s: GithubScenario): void
  requests: MockServerRequest[]
  stop: () => Promise<void>
}

export async function createMockGithubServer(opts?: {
  port?: number
}): Promise<MockServer> {
  registerExitHandlers()

  const port = opts?.port ?? (await getFreePort())
  const requests: MockServerRequest[] = []
  let scenario: GithubScenario = { kind: "empty" }

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", `http://localhost:${port}`)
    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers[k] = v
      else if (Array.isArray(v)) headers[k] = v.join(",")
    }
    requests.push({
      method: req.method ?? "GET",
      path: reqUrl.pathname,
      headers,
    })

    const match = reqUrl.pathname.match(
      /^\/repos\/[^/]+\/[^/]+\/commits\/HEAD\/check-runs$/,
    )
    if (!match || req.method !== "GET") {
      res.writeHead(404, { "content-type": "text/plain" })
      res.end("Not Found")
      return
    }

    const current: GithubScenario = scenario
    switch (current.kind) {
      case "success": {
        const body = JSON.stringify({ check_runs: current.checkRuns })
        res.writeHead(200, { "content-type": "application/json" })
        res.end(body)
        return
      }
      case "empty": {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ check_runs: [] }))
        return
      }
      case "http_error": {
        res.writeHead(current.status, { "content-type": "text/plain" })
        res.end(`error ${current.status}`)
        return
      }
      case "slow": {
        setTimeout(() => {
          if (res.writableEnded) return
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ check_runs: [] }))
        }, current.delayMs)
        return
      }
      case "malformed": {
        res.writeHead(200, { "content-type": "application/json" })
        res.end("not json {{{")
        return
      }
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", () => resolve())
  })

  let stopped = false
  const entry = {
    stop: async () => {
      if (stopped) return
      stopped = true
      await new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
      activeServers.delete(entry)
    },
  }
  activeServers.add(entry)

  return {
    url: `http://localhost:${port}`,
    setScenario(s) {
      scenario = s
    },
    requests,
    stop: entry.stop,
  }
}

export type NotifyScenario =
  | { kind: "ok" }
  | { kind: "http_error"; status: number }
  // Fails `times` requests with `status`, then succeeds.
  | { kind: "flaky"; times: number; status: number }

export interface NotifyRequest {
  method: string
  path: string
  headers: Record<string, string>
  body: string
  json: unknown
}

export interface MockNotifyServer {
  url: string
  setScenario(s: NotifyScenario): void
  // Every request received, including failed ones.
  requests: NotifyRequest[]
  // Requests that were answered with a 2xx.
  delivered: NotifyRequest[]
  stop: () => Promise<void>
}

// Stands in for an ntfy server or a webhook receiver: records every request
// body and answers according to the scenario.
export async function createMockNotifyServer(opts?: {
  port?: number
}): Promise<MockNotifyServer> {
  registerExitHandlers()

  const port = opts?.port ?? (await getFreePort())
  const requests: NotifyRequest[] = []
  const delivered: NotifyRequest[] = []
  let scenario: NotifyScenario = { kind: "ok" }
  let failures = 0

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8")
      const headers: Record<string, string> = {}
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") headers[k] = v
        else if (Array.isArray(v)) headers[k] = v.join(",")
      }
      let json: unknown = null
      try {
        json = JSON.parse(body)
      } catch {
        // not JSON
      }
      const request = {
        method: req.method ?? "GET",
        path: req.url ?? "/",
        headers,
        body,
        json,
      }
      requests.push(request)

      let status = 200
      if (scenario.kind === "http_error") status = scenario.status
      if (scenario.kind === "flaky" && failures < scenario.times) {
        failures++
        status = scenario.status
      }
      if (status < 300) delivered.push(request)
      res.writeHead(status, { "content-type": "application/json" })
      res.end(status < 300 ? '{"id":"mock"}' : `{"error":${status}}`)
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", () => resolve())
  })

  let stopped = false
  const entry = {
    stop: async () => {
      if (stopped) return
      stopped = true
      await new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
      activeServers.delete(entry)
    },
  }
  activeServers.add(entry)

  return {
    url: `http://127.0.0.1:${port}`,
    setScenario(s) {
      scenario = s
      failures = 0
    },
    requests,
    delivered,
    stop: entry.stop,
  }
}
