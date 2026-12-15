import { ZodError } from "zod"

import { ContainerPingDTOSchema, type ContainerPingDTO } from "@mon/contracts"

import { verifyBearerToken } from "@/lib/server/agent-auth"
import { isAuthorizedForTilePing } from "@/lib/server/agent-authz"
import { getCachedConfig } from "@/lib/server/config-cache"
import { insertContainerPing } from "@/lib/server/ingest/container"

export async function POST(request: Request): Promise<Response> {
  const config = await getCachedConfig()
  const auth = verifyBearerToken(request, config)
  if ("error" in auth) return new Response(null, { status: 401 })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json(
      { error: "invalid_payload", issues: ["invalid JSON"] },
      { status: 400 },
    )
  }

  let dto: ContainerPingDTO
  try {
    dto = ContainerPingDTOSchema.parse(body)
  } catch (e) {
    if (e instanceof ZodError) {
      return Response.json(
        { error: "invalid_payload", issues: e.issues },
        { status: 400 },
      )
    }
    throw e
  }

  if (!isAuthorizedForTilePing(config, auth.agentId, "container", dto)) {
    return new Response(null, { status: 403 })
  }

  const result = await insertContainerPing(dto)
  return Response.json({ ok: true, deduplicated: result.deduplicated })
}
