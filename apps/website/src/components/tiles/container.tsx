"use client"

import { MonitorDialog } from "@/components/dialogs/monitor-dialog"
import { useMonitorTileInfo } from "@/lib/client/hooks/board-snapshot"
import { monitorState } from "@/lib/client/monitor-state"

import { BaseTile } from "./_base"
import { LoadingTile } from "./loading"

export function ContainerTile({
  dbKey,
  r_span,
  c_span,
}: {
  dbKey: string
  r_span: number
  c_span: number
}) {
  const { data, generatedAt } = useMonitorTileInfo("container", dbKey)
  if (!data) {
    return <LoadingTile r_span={r_span} c_span={c_span} />
  }

  const { config, status } = data
  if (!config) {
    throw new Error(
      `Container tile with key "${dbKey}" not found in configuration.`,
    )
  }
  const name = config.name ?? config.key

  let orientation: "horizontal" | "vertical" = "horizontal"

  if (c_span == 1 && r_span > 1) {
    orientation = "vertical"
  }

  const { tone, message } = monitorState(data, "container", generatedAt)

  return (
    <MonitorDialog type="container" dbKey={dbKey}>
      <BaseTile
        r_span={r_span}
        c_span={c_span}
        status={status}
        top_text={config.container_name}
        title={name}
        short_title={config.short_name}
        tone={tone}
        bottom_text={message}
        bottom_detail={data.warnings.join("\n") || undefined}
        label={message ? `${name}: ${message}` : name}
        orientation={orientation}
        icon={config.icon}
        top_right_icon="mdi:docker"
      />
    </MonitorDialog>
  )
}
