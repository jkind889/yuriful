/**
 * Where the movable panels around the canvas sit: the tools, the inspector, the layer list, and the
 * history and zoom controls. Kept on this device, never in a board. `default` leaves a panel where
 * the theme puts it.
 */

export type Orientation = 'horizontal' | 'vertical'

export type ToolsPlacement = { zone: 'default' | 'bottom' | 'left' | 'right' } | { zone: 'float'; x: number; y: number; orientation: Orientation }
export type PanelPlacement = { zone: 'default' | 'dock-right' | 'dock-left' | 'float-right' | 'float-left' } | { zone: 'float'; x: number; y: number }
export type CornerPlacement = { zone: 'default' | 'bottom-left' | 'bottom-right' } | { zone: 'float'; x: number; y: number }

export interface WorkspaceLayout {
  readonly tools: ToolsPlacement
  readonly inspector: PanelPlacement
  readonly layers: PanelPlacement
  readonly history: CornerPlacement
  readonly zoom: CornerPlacement
}

export type WorkspacePanelId = keyof WorkspaceLayout
export type AnyPlacement = WorkspaceLayout[WorkspacePanelId]

export const WORKSPACE_PANELS: readonly WorkspacePanelId[] = ['tools', 'inspector', 'layers', 'history', 'zoom']

export const DEFAULT_WORKSPACE_LAYOUT: WorkspaceLayout = Object.freeze({
  tools: Object.freeze({ zone: 'default' }),
  inspector: Object.freeze({ zone: 'default' }),
  layers: Object.freeze({ zone: 'default' }),
  history: Object.freeze({ zone: 'default' }),
  zoom: Object.freeze({ zone: 'default' }),
})

/** Free-floating panels keep at least this far inside the workspace. */
export const FLOAT_MARGIN = 12
/** The gap between the workspace edge and a panel the theme or a zone places. */
export const PANEL_INSET = 16
/** The docked sidebar's width (the drop preview draws it; the stylesheet should match). */
export const DOCK_COLUMN_WIDTH = 256
/** The floating stack's width and how far it stops above the bottom (clear of the zoom controls). */
export const FLOAT_STACK_WIDTH = 232
export const FLOAT_STACK_BOTTOM = 68

/** Magnetic distances from the workspace edges, in pixels. */
export const SIDE_DOCK_REACH = 48
export const SIDE_FLOAT_REACH = 136
export const TOOLS_BOTTOM_REACH = 88
export const TOOLS_SIDE_REACH = 72
export const CORNER_BOTTOM_REACH = 96

const TOOLS_ZONES = ['default', 'bottom', 'left', 'right'] as const
const PANEL_ZONES = ['default', 'dock-right', 'dock-left', 'float-right', 'float-left'] as const
const CORNER_ZONES = ['default', 'bottom-left', 'bottom-right'] as const

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const DEFAULT = Object.freeze({ zone: 'default' as const })

/** A stored float position, rounded to whole pixels; `null` if it is not a pair of finite numbers. */
function floatAt(raw: Record<string, unknown>): { x: number; y: number } | null {
  return finite(raw.x) && finite(raw.y) ? { x: Math.round(raw.x), y: Math.round(raw.y) } : null
}

function parseTools(raw: unknown): ToolsPlacement {
  if (!isRecord(raw)) return DEFAULT
  if (raw.zone === 'float') {
    const at = floatAt(raw)
    return at ? { zone: 'float', ...at, orientation: raw.orientation === 'vertical' ? 'vertical' : 'horizontal' } : DEFAULT
  }
  return TOOLS_ZONES.find((z) => z === raw.zone) ? { zone: raw.zone as (typeof TOOLS_ZONES)[number] } : DEFAULT
}

function parsePanel(raw: unknown): PanelPlacement {
  if (!isRecord(raw)) return DEFAULT
  if (raw.zone === 'float') {
    const at = floatAt(raw)
    return at ? { zone: 'float', ...at } : DEFAULT
  }
  return PANEL_ZONES.find((z) => z === raw.zone) ? { zone: raw.zone as (typeof PANEL_ZONES)[number] } : DEFAULT
}

function parseCorner(raw: unknown): CornerPlacement {
  if (!isRecord(raw)) return DEFAULT
  if (raw.zone === 'float') {
    const at = floatAt(raw)
    return at ? { zone: 'float', ...at } : DEFAULT
  }
  return CORNER_ZONES.find((z) => z === raw.zone) ? { zone: raw.zone as (typeof CORNER_ZONES)[number] } : DEFAULT
}

/** Whatever was stored, a whole layout: each panel that cannot be read goes back to its default place. */
export function parseWorkspaceLayout(raw: unknown): WorkspaceLayout {
  const r = isRecord(raw) ? raw : {}
  return {
    tools: parseTools(r.tools),
    inspector: parsePanel(r.inspector),
    layers: parsePanel(r.layers),
    history: parseCorner(r.history),
    zoom: parseCorner(r.zoom),
  }
}

/** One panel's placement, read leniently (for `setPanel` from anywhere). */
export function parsePlacement<K extends WorkspacePanelId>(panel: K, raw: unknown): WorkspaceLayout[K] {
  const parsed = parseWorkspaceLayout({ [panel]: raw })
  return parsed[panel]
}

export function samePlacement(a: AnyPlacement, b: AnyPlacement): boolean {
  if (a.zone !== b.zone) return false
  if (a.zone !== 'float' || b.zone !== 'float') return true
  const ao = 'orientation' in a ? a.orientation : undefined
  const bo = 'orientation' in b ? b.orientation : undefined
  return a.x === b.x && a.y === b.y && ao === bo
}

export function sameWorkspaceLayout(a: WorkspaceLayout, b: WorkspaceLayout): boolean {
  return WORKSPACE_PANELS.every((p) => samePlacement(a[p], b[p]))
}

export function isDefaultWorkspaceLayout(layout: WorkspaceLayout): boolean {
  return WORKSPACE_PANELS.every((p) => layout[p].zone === 'default')
}

export function isRightSidebarDocked(layout: WorkspaceLayout): boolean {
  return layout.inspector.zone === 'dock-right' || layout.layers.zone === 'dock-right'
}

/** The corner each of the bottom controls sits in when left to its default place. */
const HOME_CORNER = { history: 'bottom-left', zoom: 'bottom-right' } as const

/** The corner a bottom control occupies now, if any. */
function cornerOf(panel: 'history' | 'zoom', placement: CornerPlacement): 'bottom-left' | 'bottom-right' | null {
  if (placement.zone === 'float') return null
  return placement.zone === 'default' ? HOME_CORNER[panel] : placement.zone
}

/**
 * The layout with one panel moved. A bottom control dropped into the corner the other one holds
 * trades places with it, so the two never sit on top of each other.
 */
export function placePanel<K extends WorkspacePanelId>(layout: WorkspaceLayout, panel: K, placement: WorkspaceLayout[K]): WorkspaceLayout {
  const next: { -readonly [P in WorkspacePanelId]: WorkspaceLayout[P] } = { ...layout, [panel]: placement }
  const moved: 'history' | 'zoom' | null = panel === 'history' || panel === 'zoom' ? panel : null
  if (moved !== null) {
    const other = moved === 'history' ? 'zoom' : 'history'
    const target = cornerOf(moved, next[moved])
    if (target !== null && cornerOf(other, layout[other]) === target) {
      const vacated = cornerOf(moved, layout[moved])
      const swapTo = vacated === null || vacated === target ? (target === 'bottom-left' ? 'bottom-right' : 'bottom-left') : vacated
      next[other] = swapTo === HOME_CORNER[other] ? DEFAULT : { zone: swapTo }
    }
  }
  return next
}

/** A free-floating panel's top-left corner, kept wholly inside the workspace with a margin. */
export function clampFloatPosition(
  x: number,
  y: number,
  width: number,
  height: number,
  bounds: { width: number; height: number; topInset?: number },
): { x: number; y: number } {
  const top = (bounds.topInset ?? 0) + FLOAT_MARGIN
  const maxX = bounds.width - width - FLOAT_MARGIN
  const maxY = bounds.height - height - FLOAT_MARGIN
  // A panel larger than the room left keeps its top-left corner in view.
  const cx = Math.max(FLOAT_MARGIN, Math.min(x, maxX))
  const cy = Math.max(top, Math.min(y, maxY))
  return { x: Math.round(cx), y: Math.round(cy) }
}

export type DropHintKind =
  | 'dock-left'
  | 'dock-right'
  | 'float-left'
  | 'float-right'
  | 'bottom'
  | 'left'
  | 'right'
  | 'bottom-left'
  | 'bottom-right'
  | 'float'

/** Where the drop preview is drawn, in workspace coordinates. */
export interface DropHint {
  readonly kind: DropHintKind
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
}

type Size = { width: number; height: number }
type Point = { x: number; y: number }
type Bounds = { left: number; top: number; width: number; height: number }

export type DropResult =
  | { panel: 'tools'; placement: ToolsPlacement; hint: DropHint }
  | { panel: 'inspector' | 'layers'; placement: PanelPlacement; hint: DropHint }
  | { panel: 'history' | 'zoom'; placement: CornerPlacement; hint: DropHint }

/**
 * Where a panel being dragged would land if let go now. `pointer` is in page coordinates; `dragOffset`
 * is where in the panel it was grabbed. The edges of the workspace pull a panel into a zone; anywhere
 * else it floats where it is let go.
 */
export function resolveDropZone(
  panel: WorkspacePanelId,
  pointer: Point,
  bounds: Bounds,
  dragOffset: Point,
  panelSize: Size,
  currentOrientation?: Orientation,
): { placement: ToolsPlacement | PanelPlacement | CornerPlacement; hint: DropHint | null } {
  const r = resolveDrop(panel, pointer, bounds, dragOffset, panelSize, currentOrientation)
  return { placement: r.placement, hint: r.hint }
}

/** As `resolveDropZone`, typed by the panel it is for. */
export function resolveDrop(
  panel: WorkspacePanelId,
  pointer: Point,
  bounds: Bounds,
  dragOffset: Point,
  panelSize: Size,
  currentOrientation?: Orientation,
): DropResult {
  const { width, height } = bounds
  const px = pointer.x - bounds.left
  const py = pointer.y - bounds.top
  const fromLeft = px
  const fromRight = width - px
  const fromBottom = height - py
  const floating = (size: Size) => {
    const at = clampFloatPosition(px - dragOffset.x, py - dragOffset.y, size.width, size.height, bounds)
    return { at, hint: { kind: 'float' as const, rect: { ...at, ...size } } }
  }

  if (panel === 'inspector' || panel === 'layers') {
    const stackHeight = Math.max(0, height - PANEL_INSET - FLOAT_STACK_BOTTOM)
    if (fromRight <= SIDE_DOCK_REACH) {
      return { panel, placement: { zone: 'dock-right' }, hint: { kind: 'dock-right', rect: { x: width - DOCK_COLUMN_WIDTH, y: 0, width: DOCK_COLUMN_WIDTH, height } } }
    }
    if (fromLeft <= SIDE_DOCK_REACH) {
      return { panel, placement: { zone: 'dock-left' }, hint: { kind: 'dock-left', rect: { x: 0, y: 0, width: DOCK_COLUMN_WIDTH, height } } }
    }
    if (fromRight <= SIDE_FLOAT_REACH) {
      return {
        panel,
        placement: { zone: 'float-right' },
        hint: { kind: 'float-right', rect: { x: width - PANEL_INSET - FLOAT_STACK_WIDTH, y: PANEL_INSET, width: FLOAT_STACK_WIDTH, height: stackHeight } },
      }
    }
    if (fromLeft <= SIDE_FLOAT_REACH) {
      return {
        panel,
        placement: { zone: 'float-left' },
        hint: { kind: 'float-left', rect: { x: PANEL_INSET, y: PANEL_INSET, width: FLOAT_STACK_WIDTH, height: stackHeight } },
      }
    }
    const f = floating(panelSize)
    return { panel, placement: { zone: 'float', ...f.at }, hint: f.hint }
  }

  if (panel === 'tools') {
    const long = Math.max(panelSize.width, panelSize.height)
    const thin = Math.min(panelSize.width, panelSize.height)
    if (fromBottom <= TOOLS_BOTTOM_REACH) {
      return { panel, placement: { zone: 'bottom' }, hint: { kind: 'bottom', rect: { x: (width - long) / 2, y: height - PANEL_INSET - thin, width: long, height: thin } } }
    }
    if (fromLeft <= TOOLS_SIDE_REACH) {
      return { panel, placement: { zone: 'left' }, hint: { kind: 'left', rect: { x: PANEL_INSET, y: (height - long) / 2, width: thin, height: long } } }
    }
    if (fromRight <= TOOLS_SIDE_REACH) {
      return { panel, placement: { zone: 'right' }, hint: { kind: 'right', rect: { x: width - PANEL_INSET - thin, y: (height - long) / 2, width: thin, height: long } } }
    }
    const orientation = currentOrientation ?? 'horizontal'
    const f = floating(panelSize)
    return { panel, placement: { zone: 'float', ...f.at, orientation }, hint: f.hint }
  }

  if (fromBottom <= CORNER_BOTTOM_REACH) {
    const left = px < width / 2
    const y = height - PANEL_INSET - panelSize.height
    return left
      ? { panel, placement: { zone: 'bottom-left' }, hint: { kind: 'bottom-left', rect: { x: PANEL_INSET, y, ...panelSize } } }
      : { panel, placement: { zone: 'bottom-right' }, hint: { kind: 'bottom-right', rect: { x: width - PANEL_INSET - panelSize.width, y, ...panelSize } } }
  }
  const f = floating(panelSize)
  return { panel, placement: { zone: 'float', ...f.at }, hint: f.hint }
}
