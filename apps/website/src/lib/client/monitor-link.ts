import type { MonitorTile, PublicMonitorTile } from "@mon/config/schema"

export type MonitorLink = { href: string; label: string }

// Validates an external URL (optionally resolving relative paths against a base
// URL) and allows only http: / https: protocols so untrusted DB values (such
// as redirect_location or GitHub details_url) can never produce javascript: or
// data: links.
export function safeHttpUrl(
  raw: string | null | undefined,
  baseUrl?: string,
): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  let url: URL
  try {
    url = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed)
  } catch {
    return null
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null
  return url.href
}

export function monitorDetailHref(
  type: MonitorTile["type"],
  key: string,
): string {
  return `/monitors/${type}/${encodeURIComponent(key)}`
}

export function githubCommitUrl(repo: string, sha: string): string {
  return `https://github.com/${repo}/commit/${encodeURIComponent(sha)}`
}

type Monitor<T extends PublicMonitorTile["type"]> = Extract<
  PublicMonitorTile,
  { type: T }
>
type LinkSource =
  | Pick<Monitor<"website">, "type" | "url">
  | Pick<Monitor<"github">, "type" | "repo">
  | { type: Exclude<PublicMonitorTile["type"], "website" | "github"> }

// Where a monitor's dialog links to: the monitored site, or the GitHub
// repository. Only http(s) URLs are linked.
export function monitorLink(
  config: LinkSource | undefined,
): MonitorLink | null {
  if (config?.type === "website") {
    const href = safeHttpUrl(config.url)
    if (!href) return null
    return {
      href,
      label: config.url.replace(/^\w+:\/\//, "").replace(/\/$/, ""),
    }
  }
  if (config?.type === "github") {
    return {
      href: `https://github.com/${config.repo}`,
      label: `github.com/${config.repo}`,
    }
  }
  return null
}
