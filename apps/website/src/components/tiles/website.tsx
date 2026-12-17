"use client"

import { MonitorDialog } from "@/components/dialogs/monitor-dialog"
import { useMonitorTileInfo } from "@/lib/client/hooks/board-snapshot"
import { monitorState } from "@/lib/client/monitor-state"

import { BaseTile } from "./_base"
import { LoadingTile } from "./loading"

export function WebsiteTile({
  dbKey,
  r_span,
  c_span,
}: {
  dbKey: string
  r_span: number
  c_span: number
}) {
  const { data, generatedAt } = useMonitorTileInfo("website", dbKey)
  if (!data) {
    return <LoadingTile r_span={r_span} c_span={c_span} />
  }

  const { config, status } = data

  if (!config) {
    throw new Error(
      `Website tile with key "${dbKey}" not found in configuration.`,
    )
  }
  const name = config.name ?? config.key

  let orientation: "horizontal" | "vertical" = "horizontal"

  if (c_span == 1 && r_span > 1) {
    orientation = "vertical"
  }

  const urlWithoutProtocol = config.url.replace(/(^\w+:|^)\/\//, "")

  const { tone, message } = monitorState(data, "website", generatedAt)

  return (
    <MonitorDialog dbKey={dbKey} type="website">
      <BaseTile
        r_span={r_span}
        c_span={c_span}
        title={name}
        short_title={config.short_name}
        tone={tone}
        bottom_text={message}
        bottom_detail={data.warnings.join("\n") || undefined}
        label={message ? `${name}: ${message}` : name}
        top_text={urlWithoutProtocol}
        status={status}
        orientation={orientation}
        icon={config.icon}
        top_right_icon="streamline-ultimate:coding-apps-website-network-globe-bold"
      />
    </MonitorDialog>
  )
}
