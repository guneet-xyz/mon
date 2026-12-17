import { describe, expect, it } from "bun:test"

import {
  githubCommitUrl,
  monitorDetailHref,
  monitorLink,
  safeHttpUrl,
} from "./monitor-link"

describe("monitorLink", () => {
  it("links a website to its URL", () => {
    expect(
      monitorLink({
        type: "website",
        url: "https://example.com/",
      }),
    ).toEqual({ href: "https://example.com/", label: "example.com" })
  })

  it("keeps the path in the label", () => {
    expect(
      monitorLink({
        type: "website",
        url: "http://example.com/health",
      }),
    ).toEqual({
      href: "http://example.com/health",
      label: "example.com/health",
    })
  })

  it("does not link non-http URLs or invalid URLs", () => {
    for (const url of ["javascript:alert(1)", "ftp://example.com", "nope"]) {
      expect(monitorLink({ type: "website", url })).toBeNull()
    }
  })

  it("links a GitHub tile to its repository", () => {
    expect(monitorLink({ type: "github", repo: "guneet-xyz/mon" })).toEqual({
      href: "https://github.com/guneet-xyz/mon",
      label: "github.com/guneet-xyz/mon",
    })
  })

  it("has no link for other monitors", () => {
    expect(monitorLink({ type: "host" })).toBeNull()
    expect(monitorLink(undefined)).toBeNull()
  })
})

describe("safeHttpUrl, monitorDetailHref & githubCommitUrl", () => {
  it("accepts only http(s) URLs and resolves relative URLs against base", () => {
    expect(safeHttpUrl("https://github.com/org/repo/runs/1")).toBe(
      "https://github.com/org/repo/runs/1",
    )
    expect(safeHttpUrl("/login", "https://example.com/app")).toBe(
      "https://example.com/login",
    )
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull()
    expect(safeHttpUrl("javascript:alert(1)", "https://example.com")).toBeNull()
    expect(safeHttpUrl("data:text/html,<script>")).toBeNull()
    expect(safeHttpUrl("ftp://example.com/file")).toBeNull()
    expect(safeHttpUrl("")).toBeNull()
    expect(safeHttpUrl(null)).toBeNull()
  })

  it("builds URL-encoded monitor detail paths and GitHub commit links", () => {
    expect(monitorDetailHref("website", "my-site")).toBe(
      "/monitors/website/my-site",
    )
    expect(monitorDetailHref("container", "app/v1 prod")).toBe(
      "/monitors/container/app%2Fv1%20prod",
    )
    expect(githubCommitUrl("guneet-xyz/mon", "abcdef1234567")).toBe(
      "https://github.com/guneet-xyz/mon/commit/abcdef1234567",
    )
  })
})
