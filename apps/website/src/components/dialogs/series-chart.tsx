"use client"

import dayjs from "dayjs"
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  XAxis,
  YAxis,
} from "recharts"

import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart"
import type { HistoryRange, SeriesPoint } from "@/lib/server/monitors/history"

export type ChartLine = {
  // Recharts data key: letters, digits and dashes only.
  key: string
  label: string
  color: string
  value: (point: SeriesPoint) => number | null
}

export type ChartReferenceLine = {
  value: number
  label: string
  color?: string
}

function toDate(value: unknown): Date | null {
  if (value instanceof Date) return value
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }
  return null
}

// Downsampled series from a monitor's history: one line (latency, CPU) or
// several (a machine's disks).
export function SeriesChart({
  points,
  lines,
  label,
  range,
  format,
  referenceLine,
  showLegend = false,
}: {
  points: SeriesPoint[]
  lines: ChartLine[]
  label: string
  range: HistoryRange
  format: (value: number) => string | null
  referenceLine?: ChartReferenceLine | null
  showLegend?: boolean
}) {
  const data = points
    .map((point) => ({
      timestamp: toDate(point.timestamp) ?? point.timestamp,
      ...Object.fromEntries(lines.map((line) => [line.key, line.value(point)])),
    }))
    .filter((row) =>
      lines.some((line) => (row as Record<string, unknown>)[line.key] !== null),
    )
  if (data.length === 0) {
    return (
      <div className="p-4 font-display text-neutral-500">
        No {label.toLowerCase()} recorded in this range.
      </div>
    )
  }

  const config: ChartConfig = Object.fromEntries(
    lines.map((line) => [line.key, { label: line.label, color: line.color }]),
  )

  const hasReferenceLine =
    referenceLine !== null &&
    referenceLine !== undefined &&
    Number.isFinite(referenceLine.value) &&
    referenceLine.value > 0

  return (
    <div className="w-full space-y-2">
      {showLegend && lines.length > 0 ? (
        <div
          data-testid="chart-legend"
          className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground"
        >
          {lines.map((line) => (
            <span key={line.key} className="inline-flex items-center gap-1.5">
              <span
                aria-hidden
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: line.color }}
              />
              <span className="font-medium text-foreground">{line.label}</span>
            </span>
          ))}
        </div>
      ) : null}

      <ChartContainer config={config} className="aspect-auto h-[200px] w-full">
        <AreaChart
          data={data}
          margin={{
            top: hasReferenceLine ? 16 : 4,
            right: 8,
            left: 0,
            bottom: 0,
          }}
        >
          <defs>
            {lines.map((line) => (
              <linearGradient
                key={line.key}
                id={`fill-${line.key}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="5%" stopColor={line.color} stopOpacity={0.5} />
                <stop offset="95%" stopColor={line.color} stopOpacity={0.05} />
              </linearGradient>
            ))}
          </defs>
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="timestamp"
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            minTickGap={32}
            tickFormatter={(value: unknown) => {
              const dt = toDate(value)
              return dt
                ? dayjs(dt).format(range === "24h" ? "HH:mm" : "MMM D")
                : ""
            }}
          />
          <YAxis
            width={64}
            tickLine={false}
            axisLine={false}
            tickFormatter={(value: number) => format(value) ?? ""}
            domain={
              hasReferenceLine
                ? [
                    0,
                    (dataMax: number) => Math.max(dataMax, referenceLine.value),
                  ]
                : [0, "auto"]
            }
          />
          <ChartTooltip
            cursor={false}
            content={
              <ChartTooltipContent
                indicator="dot"
                labelFormatter={(_, payload) => {
                  const point = payload[0]?.payload as
                    { timestamp?: unknown } | undefined
                  const dt = toDate(point?.timestamp)
                  return dt ? dayjs(dt).format("YYYY-MM-DD HH:mm") : ""
                }}
                // Called as (value, name, ...); the declared type omits name.
                formatter={(value: unknown, ...rest: unknown[]) => {
                  const formatted =
                    typeof value === "number" ? (format(value) ?? "") : "N/A"
                  const name = rest[0]
                  const lineLabel =
                    typeof name === "string" ? config[name]?.label : undefined
                  return lines.length > 1 && typeof lineLabel === "string"
                    ? `${lineLabel}: ${formatted}`
                    : formatted
                }}
              />
            }
          />
          {hasReferenceLine ? (
            <ReferenceLine
              y={referenceLine.value}
              stroke={referenceLine.color ?? "#737373"}
              strokeDasharray="4 4"
              strokeWidth={1.25}
              label={{
                value: referenceLine.label,
                position: "insideTopRight",
                fill: referenceLine.color ?? "#737373",
                fontSize: 11,
              }}
            />
          ) : null}
          {lines.map((line) => (
            <Area
              key={line.key}
              isAnimationActive={false}
              dataKey={line.key}
              name={line.key}
              type="monotone"
              fill={`url(#fill-${line.key})`}
              stroke={line.color}
              connectNulls
            />
          ))}
        </AreaChart>
      </ChartContainer>
    </div>
  )
}
