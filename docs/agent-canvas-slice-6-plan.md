# Agent canvas, Slice 6: live context and pictures

**Status:** All owner decisions settled (spec rules 31–33, section 7.1 rules V1–V2 on 8 December 2026, Spike 0 findings S4–S5). **Base:** `spike/agent-canvas-0` at `6d3c9715` (same tree as `feat/agent-canvas-slices-3-4`). **Reads with:** [the specification](agent-canvas-spec.md) (sections 4.4, 7, 7.1 and 13), [the Spike 0 findings](agent-canvas-spike-0-findings.md) (S4 and S5), and [the Slice 4 plan](agent-canvas-slice-4-plan.md).

"Spec rule 31" means a rule of the specification. "V1" / "V2" mean settled rules in spec section 7.1. Plan rules below are L1 to L24.

## What changes for the person using the canvas

- **Every frame and card has a short, lasting code** (such as `K4`, `B2`) stored with the item and shown beside its anchor in the reading form. You can switch on **Show labels** in Canvas options to see those same codes on your canvas and say "move K4 beside B2" to an agent.
- **Agents can see what you are looking at.** In T3 or a terminal, an agent asks for live context and learns which board you have open, what you have selected, and what is in view. When no tab is open, it says so and never guesses.
- **Agents can see pictures of your board.** An agent asks for a picture of a frame, your selection, a set of items, or your current view — with item codes drawn on it so the agent can point at exact items. When no tab is open, a frame picture comes from the saved preview in `.yuriful/previews/` and tells the agent how old it is.
- **The header tells you when an agent is connected** ("Codex connected") and pulses briefly whenever an agent reads your selection or takes a picture.

## Settled low-priority design choices (reported to the owner at slice boundary)

1. **Label placement on canvas & pictures (spec 7.1 V2 & Spike 0 S5):** A compact, upright, dark pill (`#1d2230` background, white bold `13px` text, fixed pixel size at every zoom/width) placed at each item's top-left corner (`left`, `top` of its upright box). Proven 100% readable down to 256 px wide in Spike 0 S5 (0 errors across 308 labels). On the live canvas, drawn in a non-interactive overlay (`pointer-events: none`) synced to the viewport transform — never touching Fabric hit testing, gestures, history, or saves.
2. **"Show labels" control location:** Checkbox inside `CanvasOptionsMenu` (`CanvasPrefs.showLabels`, default `false`), keeping the header clean.
3. **Reading form code placement:** When an item has a `code` (e.g. `K4`), its anchor line is `[K4] ^<id>` (keeping `^<id>` at the end of the line so Obsidian block-ID links stay valid); `outlineOf` shows `- Sleeves [K4] (^id): …` and `find` shows `- Text in “Sleeves” [K4] (^id): …`. Items without a code yet render identically to Slice 4 (zero breaking change to pre-code boards). `partOf` / `read_item` matches by short code (case-insensitive) in addition to stored id, anchor id, or frame name.
4. **New dependency:** `ws` (MIT) + `@types/ws` (devDependency) for the local WebSocket link between open tabs, the vault server, and MCP agent processes (explicitly listed in spec section 14).

## Rules

### Short label codes (Step 6a)

- **L1. Alphabet & length (Spike 0 S5, spec rule 32):** Codes use the 25-character unambiguous alphabet `ACDEFGHJKMNPQRTUVWXY34679` (no `0/O`, `1/I/L`, `2/Z`, `5/S`, `8/B`). Two characters (625 codes) while fewer than 600 codes are in use on the board; three characters (15,625 codes) beyond that.
- **L2. Persistence & stability (V2):** Stored as optional `code?: string` on `FrameRecord`, `ImageRecord`, and `TextRecord`. Validated in `parseDoc` (must be 2–3 chars from the alphabet; invalid values dropped silently like `drawnHeight`, never refusing a board; if two records on load share a code, the first keeps it and later duplicates are dropped). Not a new format fence.
- **L3. Assignment at save time (mirrors `withSizes`):** Pure `withItemCodes(saved, next, generateCode)` in `src/model/itemCodes.ts`.
  - Opening or viewing a board without codes writes nothing (quiet saves with only viewport changes add no codes).
  - When a save carries any board change, every frame and object that lacks a code receives a fresh unique code (not colliding with any existing code on the board).
  - An item that already has a valid unique code keeps it permanently across moves, edits, renames and reloads.
  - Duplicate, Alt-drag and paste strip `code` on newly created copies so copies receive new unique codes rather than colliding.
  - Codes are preserved across undo/redo snapshots and serialized in fixed key order in `boardFile.ts` and `ops.ts`/`opsCompact.ts`.
- **L4. Reading form & lookup (spec rule 32):**
  - `boardToMarkdown`: when an item has a code `K4`, its anchor line is `[K4] ^<id>` (when absent, `^<id>`).
  - `outlineOf`: frame lines include `[K4]` before `(^<id>)` when present.
  - `find`: hit lines include `[K4]` before `(^<id>)` when present.
  - `partOf` / `read_item`: accepts a short code (exact match, case-insensitive) as well as full id, anchor id, or frame name.

### Frame pictures & `.yuriful/previews/` (Step 6b)

- **L5. Off-main-thread rendering & WebP encoding (Spike 0 S4, spec rule 33):**
  - `renderFrameBitmap.ts` supports decoding image blobs off the main thread at target picture dimensions (`createImageBitmap(blob, { resizeWidth, resizeHeight })` with safe fallback to existing `HTMLImageElement` when unavailable) and maps crops accurately to the resized source.
  - Encoding always uses `canvas.toBlob('image/webp', 0.8)` (never `toDataURL`).
  - `renderSceneRegionToCanvas` renders any target: a frame, a list of item ids, or an explicit scene `Rect` (viewport), capped to a requested width (`256..2048`, default `1024` for live reads; `0.5x` capped at `1600` px for cached frame previews).
- **L6. Label overlay on pictures (Spike 0 S5, spec rule 32):**
  - `drawItemLabels(ctx, boxes)` draws each item's `code` as a fixed-pixel-size dark pill (`13px` bold white on `#1d2230`) at its upright top-left corner, clamped inside the picture bounds so no pill clips off-edge.
- **L7. Background preview caching (spec rule 33):**
  - Stored under `.yuriful/previews/<boardId>/<frameId>.webp` with `.yuriful/previews/<boardId>/index.json` (`{ [frameId]: { updatedAt, revision } }`).
  - `PUT /api/boards/<file>/previews/<frameId>` (under rule 28 auth + `X-Yuriful-Vault` + size limit 16 MB) stores the WebP bytes and updates `index.json`. Previews for deleted frames/boards are cleaned up when frames are removed or boards deleted.
  - The browser tab schedules preview rendering *after* a save succeeds (never inside the save path, never delaying or failing a save, never touching history or save state), only for frames whose contents changed since the last cached preview (or missing a preview).

### Live tab link, UI & Agent tools (Step 6c)

- **L8. WebSocket live link (`/api/live`):**
  - Vault server upgrades `GET /api/live` using `ws`, enforcing `refusal(req, token, key)` (loopback host, origin check, cookie or bearer token) before accepting any socket.
  - **Tab clients** connect with `?role=tab&board=<file>&tabId=<id>`, send `context` updates (`boardFile`, `boardId`, `selectedIds`, `viewport`, `canvasSize`) on selection changes (immediately) and viewport changes (throttled ~150 ms), and answer server `render-request` messages with rendered WebP base64 + pixel dimensions + item code legend. Reconnects quietly with backoff without reloading the page.
  - **Agent clients** connect from `server/mcp.ts` (discovering the running vault server via `.yuriful/local/<device>/running.json` + local `token`) with `?role=agent&name=<clientName>` (taken from MCP `initialize` `clientInfo.name`, fallback `"Agent"`).
  - Server tracks active tab(s) (most recently focused/active tab wins for live queries) and active connected agents, broadcasting `{ type: 'agents', agents: [{ id, name }] }` and `{ type: 'pulse', agent, what: 'context' | 'picture', at }` to open tabs.
- **L9. Connected agents header indicator (V1):**
  - Shown in `Header.tsx` only in vault mode when at least one agent is connected: e.g. `"Codex connected"` (single agent) or `"2 agents connected"` (multiple, with `title` listing each name).
  - Pulses visibly (~1.2 s CSS animation) when an agent reads live context or takes a picture.
  - Never takes focus, never interrupts a drag or text edit, and disappears cleanly when agents disconnect.
- **L10. "Show labels" switch on canvas (V2):**
  - Checkbox in `CanvasOptionsMenu` persisted via `CanvasPrefs` (`showLabels: false` default).
  - When enabled, renders each item's `code` pill at its top-left corner in a non-interactive overlay layer (`pointer-events: none`), staying aligned during pan, zoom and drag without touching Fabric hit testing, undo, or saves.
- **L11. Agent tools & CLI (`live_context` and `read_picture`, spec rules 14, 31–34, 82):**
  - Both tools carry `readOnlyHint: true`, `openWorldHint: false`, and `CONTENT_NOTICE` / `CONTENT_IN_DESCRIPTION`.
  - **`live_context`** (CLI: `npm run --silent yuriful -- <folder> live`; MCP: `live_context`, no required args):
    - Queries the running vault server for the active tab's open board, selected items (codes, anchors, kinds, text/image summaries), and items visible in the viewport.
    - When Yuriful is not running: refuses plainly (`Yuriful is not running on <folder>. Start it to read live context.`).
    - When running with no tab open on a board: says so plainly (`No Yuriful tab is open on a board right now.`). Never guesses.
  - **`read_picture`** (CLI: `npm run --silent yuriful -- <folder> picture <target> [--board <board>] [--no-labels] [--width <n>] [--out <file>]`; MCP: `read_picture`, `{ target, board?, labels?, width? }`):
    - `target`: `"viewport"`, `"selection"`, a frame (name, id, or short code), or comma-separated item ids/codes.
    - `labels`: boolean, default `true`. `width`: integer `256..2048`, default `1024`.
    - When an open tab has the target board open: requests a live render from the tab (pulsing the header) and returns the WebP image + text summary (with item code legend and `CONTENT_NOTICE`).
    - When no tab has that board open and `target` names a frame: reads `.yuriful/previews/<boardId>/<frameId>.webp` from disk, reports the saved picture's timestamp and whether the board has changed since, and notes that saved offline previews do not have live labels drawn on them (unless cached). If no saved picture exists, refuses cleanly.
    - In MCP, returns `[ { type: 'text', text: CONTENT_NOTICE + ... }, { type: 'image', data: base64, mimeType: 'image/webp' } ]`.

## Steps (each under ~1,500 lines, independently reviewed)

| Step | Scope | Key files | Depends on |
| --- | --- | --- | --- |
| **6a** | Persistent item short codes (`code`), `withItemCodes`, boardFile/ops serialization, reading form & `partOf` code lookup + 200-seed tests | `src/model/itemCodes.ts`, `types.ts`, `doc.ts`, `boardFile.ts`, `ops.ts`, `opsCompact.ts`, `reading/*`, `src/editor/Editor.ts` | None (parallel with 5a) |
| **6b** | Off-main-thread frame/region picture rendering, label pill drawing, `.yuriful/previews/` server storage & post-save background upload | `src/editor/renderFrameBitmap.ts`, `src/editor/previewCapture.ts`, `server/previews.ts`, `server/vault.ts`, `server/handler.ts`, `src/persistence/httpBoardStore.ts` | 6a |
| **6c** | `ws` live link (`/api/live`), Header connected-agents indicator + pulse (V1), "Show labels" overlay switch (V2), MCP + CLI `live_context` & `read_picture` + Playwright e2e | `package.json`, `server/liveHub.ts`, `server/command.ts`, `server/mcp.ts`, `server/readingTools.ts`, `server/readingCommand.ts`, `src/persistence/liveClient.ts`, `src/editor/sceneLayer.ts`, `src/ui/Header.tsx`, `src/ui/CanvasOptionsMenu.tsx`, `e2e/liveContext.spec.ts` | 6b |

## Stopping rule

Each step is done when the coordinator runs the full gate (`lint`, `typecheck`, `test`, `build`, plus `test:e2e` for browser-facing steps) on the merged commit and an independent reviewer reports no finding above low priority. Remaining low-priority limits are recorded in `README.md`.
