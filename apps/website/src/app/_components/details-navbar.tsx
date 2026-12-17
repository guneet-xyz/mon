"use client"

import {
  CheckCircle2,
  CircleHelp,
  CircleX,
  LayoutGrid,
  Moon,
  RefreshCw,
  Sun,
  TriangleAlert,
} from "lucide-react"
import Link from "next/link"
import { useEffect, useMemo, useState, useSyncExternalStore } from "react"

import { useTheme } from "@/lib/client"
import {
  buildDetailsRows,
  fleetHealthPill,
  formatUpdatedAge,
} from "@/lib/client/details-overview"
import { useCurrentBoardSnapshot } from "@/lib/client/hooks/board-snapshot"
import type { Tone } from "@/lib/tile-state"
import { cn } from "@/lib/utils"

const emptySubscribe = () => () => undefined

const PILL_CLASS: Record<Tone, string> = {
  ok: "border-emerald-600/25 bg-emerald-500/10 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300",
  warning:
    "border-amber-600/35 bg-amber-500/15 text-amber-900 dark:border-amber-500/35 dark:bg-amber-500/15 dark:text-amber-300",
  down: "border-rose-600/35 bg-rose-500/15 text-rose-900 dark:border-rose-500/35 dark:bg-rose-500/15 dark:text-rose-300",
  unknown:
    "border-stone-500/35 bg-stone-500/10 text-stone-700 dark:border-stone-500/35 dark:bg-stone-500/15 dark:text-stone-300",
}

const PILL_ICON: Record<Tone, typeof CheckCircle2> = {
  ok: CheckCircle2,
  warning: TriangleAlert,
  down: CircleX,
  unknown: CircleHelp,
}

export function DetailsNavbar() {
  const { snapshot, generatedAt, isFetching, refetch } =
    useCurrentBoardSnapshot()
  const { theme, setTheme } = useTheme()

  // Match SSR during initial hydration so next-themes and relative time never
  // cause hydration mismatches.
  const hydrated = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  )
  const effectiveTheme = hydrated ? theme : "light"

  const [now, setNow] = useState<Date>(() => generatedAt)
  useEffect(() => {
    setNow(new Date())
    const timer = setInterval(() => setNow(new Date()), 5_000)
    return () => clearInterval(timer)
  }, [generatedAt])

  const health = useMemo(() => {
    const { counts } = buildDetailsRows(snapshot, generatedAt)
    return fleetHealthPill(counts)
  }, [snapshot, generatedAt])

  const HealthIcon = PILL_ICON[health.tone]
  const freshnessLabel = hydrated
    ? formatUpdatedAge(generatedAt, now)
    : "Updated just now"

  return (
    <header
      data-testid="details-navbar"
      className="sticky top-0 z-30 h-12 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/85"
    >
      <div className="mx-auto flex h-full w-full max-w-7xl items-center justify-between gap-2 px-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <Link
            href="/details"
            className="shrink-0 rounded-md font-display text-lg font-bold tracking-tight text-emerald-700 transition-colors outline-none hover:text-emerald-900 focus-visible:ring-2 focus-visible:ring-ring dark:text-emerald-400 dark:hover:text-emerald-300"
          >
            mon
          </Link>
          <span
            data-testid="fleet-health-pill"
            data-tone={health.tone}
            className={cn(
              "inline-flex min-w-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium",
              PILL_CLASS[health.tone],
            )}
          >
            <HealthIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{health.label}</span>
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <Link
            href="/"
            data-testid="tiles-mode-link"
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-emerald-700/30 bg-emerald-500/15 px-2.5 text-xs font-semibold text-emerald-900 transition-colors outline-none hover:bg-emerald-500/25 focus-visible:ring-2 focus-visible:ring-ring dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-200 dark:hover:bg-emerald-500/25"
          >
            <LayoutGrid aria-hidden className="size-3.5" />
            <span>Tiles</span>
          </Link>

          <span
            data-testid="details-freshness"
            className="hidden text-xs text-muted-foreground tabular-nums sm:inline"
          >
            {freshnessLabel}
          </span>

          <button
            type="button"
            aria-label="Refresh monitors"
            title={freshnessLabel}
            onClick={() => {
              void refetch()
            }}
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-md border border-transparent text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <RefreshCw
              aria-hidden
              className={cn(
                "size-4",
                isFetching && "animate-spin motion-reduce:animate-none",
              )}
            />
          </button>

          <button
            type="button"
            aria-label={
              effectiveTheme === "dark"
                ? "Switch to light theme"
                : "Switch to dark theme"
            }
            onClick={() => {
              setTheme(effectiveTheme === "dark" ? "light" : "dark")
            }}
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-md border border-transparent text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            {effectiveTheme === "dark" ? (
              <Sun aria-hidden className="size-4" />
            ) : (
              <Moon aria-hidden className="size-4" />
            )}
          </button>
        </div>
      </div>
    </header>
  )
}
