"use client"

import { TableProperties } from "lucide-react"
import Link from "next/link"
import { useRef, useState } from "react"

import { DynamicIcon } from "@/components/dynamic-icon"
import { useIsomorphicLayoutEffect } from "@/lib/client/hooks/isomorphic-layout-effect"
import { cn } from "@/lib/utils"

type FitMode = "full" | "short" | "icon"

const LABEL_CLASS =
  "font-display text-sm font-semibold leading-tight md:text-base"
const HORIZONTAL_CHROME_PX = 56
const VERTICAL_PADDING_PX = 16
const ICON_STACK_HEIGHT_PX = 40

// Board chrome rather than a monitor: navigates to the dense /details overview
// without competing visually with status tiles.
export function DetailsTile({
  r_span,
  c_span,
  name,
  short_name,
  icon,
}: {
  r_span: number
  c_span: number
  name?: string
  short_name?: string
  icon?: string
}) {
  const label = name ?? "Details"
  const vertical = c_span === 1 && r_span > 1
  const rootRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLSpanElement>(null)
  const [fit, setFit] = useState<FitMode>("full")

  useIsomorphicLayoutEffect(() => {
    const root = rootRef.current
    const measure = measureRef.current
    if (!root || !measure) return

    const check = () => {
      const availWidth =
        root.clientWidth -
        (vertical ? VERTICAL_PADDING_PX : HORIZONTAL_CHROME_PX)
      const availHeight =
        root.clientHeight -
        (vertical ? ICON_STACK_HEIGHT_PX : VERTICAL_PADDING_PX)

      if (availWidth <= 0 || availHeight <= 0) {
        setFit("icon")
        return
      }

      const fits = (text: string) => {
        measure.dataset.text = text
        return (
          measure.offsetWidth <= availWidth &&
          measure.offsetHeight <= availHeight
        )
      }

      if (fits(label)) setFit("full")
      else if (short_name && fits(short_name)) setFit("short")
      else setFit("icon")
    }

    check()
    const observer = new ResizeObserver(check)
    observer.observe(root)
    return () => observer.disconnect()
  }, [label, short_name, vertical])

  const shownLabel =
    fit === "full" ? label : fit === "short" ? short_name : null

  return (
    <div
      ref={rootRef}
      className="relative flex h-full w-full items-center justify-center overflow-hidden"
    >
      <span
        ref={measureRef}
        aria-hidden
        className={cn(
          "pointer-events-none invisible absolute top-0 left-0 whitespace-nowrap before:content-[attr(data-text)]",
          LABEL_CLASS,
        )}
      />
      <Link
        href="/details"
        aria-label={label}
        title={fit === "icon" ? label : undefined}
        data-testid="details-tile"
        className={cn(
          "flex h-full w-full items-center justify-center gap-2 rounded-xl border border-emerald-950/15 bg-emerald-400/25 px-3 text-emerald-950 transition-colors outline-none hover:bg-emerald-300/60 focus-visible:ring-4 focus-visible:ring-sky-500 dark:border-emerald-700/30 dark:bg-emerald-900/25 dark:text-emerald-100 dark:hover:bg-emerald-900/55 dark:focus-visible:ring-sky-400",
          vertical && "flex-col gap-1.5 px-2",
        )}
      >
        {icon ? (
          <DynamicIcon
            icon={icon}
            className={cn("shrink-0", fit === "icon" ? "size-6" : "size-5")}
          />
        ) : (
          <TableProperties
            aria-hidden
            className={cn("shrink-0", fit === "icon" ? "size-6" : "size-5")}
          />
        )}
        {shownLabel ? (
          <span className={cn("truncate", LABEL_CLASS)}>{shownLabel}</span>
        ) : null}
      </Link>
    </div>
  )
}
