# apps/website/src/components/tiles

One file per tile variant from the Zod discriminated union in `@mon/config/schema`. `index.tsx` is the `type`-dispatch entry that also owns the CSS-grid `<Container>`.

## CONVENTIONS

- **File name = tile type** (`host.tsx`, `website.tsx`, `container.tsx`, `github.tsx`, `agent.tsx`, `group.tsx`, `empty.tsx`, `hidden.tsx`, `logo.tsx`, `theme.tsx`, `details.tsx`). Underscore-prefixed `_base.tsx` is the **shared visual primitive**, not "private/draft".
- **Monitor tile contract**: every monitor tile (host/website/container/github/agent) is a `"use client"` component accepting `{ dbKey: string; r_span: number; c_span: number }`. It reads `{ data, generatedAt }` from `useMonitorTileInfo("<type>", dbKey)` (`lib/client/hooks/board-snapshot.tsx`, backed by the SSR-preloaded `["board-snapshot"]` query), falls back to `<LoadingTile>` only if missing, and renders `<MonitorDialog>` wrapping a `<BaseTile>`. Monitor tiles pass `monitorState(data, type, generatedAt)` (`lib/client/monitor-state.ts`) to `<BaseTile>` as `tone` and `bottom_text`: the problem ("Down · HTTP 503", the first warning) when there is one, otherwise the current value (`tileValue`). `tone` (`lib/tile-state.ts`: ok, warning, down, unknown) restyles the whole tile.
- **Non-monitor tiles** (empty/hidden/logo/theme/details) don't fetch and don't open dialogs. Logo, theme, and details are board chrome (no monitor tile background). Free cells get `filler` empty tiles; `trimFillers()` drops those after the last tile.
- **`group.tsx`** has two states. `<GroupTile>` (collapsed) and `<ExpandedGroupTile>` both read `useGroupTileInfo(dbKey)` from the shared board snapshot (group rollups are computed atomically in memory by `buildBoardSnapshot`). Expansion is state in `TileGrid` (`useExpandedGroups`: per-group choices in `localStorage`, restored post-hydration, falling back to each group's `initial_state`); `generateTiles()` gives an expanded group its expanded span and a `subgrid`, and `index.tsx` renders the subgrid's members with the normal `<Tile>` dispatch. Expansion is in place: while any group is expanded, `generateTiles()` anchors every tile to its cell on the collapsed board (groups grow from it, other tiles keep it unless covered). Tiles are keyed by `tileId()` and nested tiles get `data-flip-id`s that extend their parent's, so `useFlipAnimation` (`lib/client/hooks/flip.ts`) can animate every level relative to its parent; don't key tiles by index. Group rollups count the distinct monitors inside a group, nested groups included (`summarize()`/`groupTone()` in `lib/tile-state.ts`, status via `groupStatus()`), so the tile shows the worst state and its counts; group sizing, nesting and in-place subgrid layout are `layoutGroup()` in `lib/client/tile-generation.ts`.
- **`dbKey` is the tile's configured `key`.** Agents store every ping under the tile key, so the same value identifies the tile in config and its rows in the DB.
- **Snapshot monitor entries carry a `PublicTile`** (no `github_token`, `agent`, `interval_seconds`, `docker_socket`). Render only from that.
- **Adding a new monitor tile type** (see also the root `AGENTS.md` → WHERE TO LOOK):
  1. add variant in [packages/config/schema.ts](../../../../../packages/config/schema.ts) discriminated union,
  2. add the job tile and ping DTO in [packages/contracts/index.ts](../../../../../packages/contracts/index.ts), the agent job in `apps/agent/src/jobs/`, the mapping in `app/api/agent/jobs/route.ts` and an ingest route + `lib/server/ingest/<kind>.ts`,
  3. add DB table in [packages/db/schema.ts](../../../../../packages/db/schema.ts) via `createTable("…")` and commit a migration (`bunx drizzle-kit generate`),
  4. add `<NewTile>` here + register in [index.tsx](index.tsx),
  5. add branches in [lib/server/monitors/](../../lib/server/monitors) (`index.ts` `getStatus`/`getIncidents`, `history.ts`, `details.ts`).
- **Title fitting lives in `<BaseTile>`**: pass the full name as `title` and `short_name` as `short_title`. BaseTile measures the name against the tile (ResizeObserver), wraps it at spaces, scales it down to `MIN_TITLE_SCALE` if needed, and otherwise shows `short_title`, then `icon`, then the full name small and broken inside words (vertical tiles: the initial; `lib/client/tile-title.ts`). It also drops the top text when it does not fit, and secondary lines on short tiles. Don't pre-shorten titles by span in the tile components.
- **Orientation rule**: `c_span === 1 && r_span > 1` → `"vertical"` (rotates title 90°). Encoded once in each monitor tile.

## ANTI-PATTERNS

- **Do not bypass `<BaseTile>`** for monitor visuals. The emerald palette, status dot positioning, top-text, and status-line are all centralized there; reimplementing them drifts the look.
- **Do not query the DB directly.** Always read from the shared board snapshot (`useMonitorTileInfo` / `useGroupTileInfo`) or a server action under `lib/server/actions/`.
- **Do not add per-tile TanStack queries on `/`** — read from the shared `["board-snapshot"]` query instead so the wall stays a single atomic request.
- **Do not pass `tile.location` into `<BaseTile>`** — `_base` only takes `r_span`/`c_span`. The `<Container>` in `index.tsx` owns grid placement.

## NOTES

- **Throwing inside the type-dispatch** (`throw new Error("How did we get here?")`) is intentional — it preserves exhaustiveness when a new union variant is added without updating this file. Keep it.
