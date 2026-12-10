import type { Point, Rect, Size } from './viewport.ts'

// The arrangement of a layout frame's contents (docs/agent-canvas-slice-8-plan.md, rules Y5 to Y15).
// Pure: no editor, DOM, Fabric or storage. The editor supplies `fit`, which knows what a piece is.
// Masonry and rows follow the prototype the owner chose from
// (docs/agent-canvas-layout-questions/make.cjs, `masonry`, `rowsGreedy`, `rowH`, `placeRows`).

export type FrameLayout = 'column' | 'grid' | 'masonry' | 'rows'

/** Inside padding from the frame's left, top and right edges (rule Y6). */
export const LAYOUT_PAD = 16

/** Gap between adjacent places along both axes (rule Y6). */
export const LAYOUT_GAP = 12

/**
 * The narrowest a slot may be (rule Y6): a column in column and masonry, the inside width in rows.
 * In a frame too narrow for its padding and columns, places keep this width and run past the right edge.
 */
export const LAYOUT_MIN_SLOT = 24

/** Row height used when `rowHeight` is not a positive finite number. */
const FALLBACK_ROW_HEIGHT = 160

/**
 * Two column heights closer than this count as equal, so the leftmost wins (rule Y8). It is the
 * prototype's tolerance, and it keeps a sub-pixel difference from sending a piece across the frame.
 */
const MASONRY_TIE = 0.01

export interface LayoutSettings {
  layout: FrameLayout
  columns: number
  rowHeight: number
}

export interface LayoutPiece {
  id: string
  span?: 2
  aspect: number
}

export type Fit = (id: string, width: number) => Size

export interface Placed {
  id: string
  left: number
  top: number
  width: number
  height: number
}

const isPositive = (n: number) => Number.isFinite(n) && n > 0

const safeColumns = (columns: number) => (Number.isFinite(columns) ? Math.max(1, Math.floor(columns)) : 1)
const safeAspect = (aspect: number) => (isPositive(aspect) ? aspect : 1)
const safeRowHeight = (rowHeight: number) => (isPositive(rowHeight) ? rowHeight : FALLBACK_ROW_HEIGHT)

/** The frame's inside width, which may be zero or negative in a very narrow frame. */
const insideWidth = (frame: Rect) => frame.right - frame.left - 2 * LAYOUT_PAD

/**
 * The height a piece's place takes in a slot `width` wide. A height `fit` cannot give
 * (zero, negative or not a number) falls back to the piece's aspect, so no place is ever empty.
 */
function heightIn(piece: LayoutPiece, width: number, fit: Fit): number {
  const height = fit(piece.id, width).height
  return isPositive(height) ? height : width / safeAspect(piece.aspect)
}

/**
 * Arranges a layout frame's pieces in board coordinates (rules Y5, Y6, Y7, Y8, Y9, Y10, Y14).
 * Throws for `layout: 'grid'` until Step 8c (rule Y10).
 */
export function arrange(
  frame: Rect,
  settings: LayoutSettings,
  pieces: readonly LayoutPiece[],
  fit: Fit,
): Placed[] {
  switch (settings.layout) {
    case 'column':
      return arrangeColumn(frame, pieces, fit)
    case 'masonry':
      return arrangeMasonry(frame, safeColumns(settings.columns), pieces, fit)
    case 'rows':
      return arrangeRows(frame, safeRowHeight(settings.rowHeight), pieces)
    case 'grid':
      throw new Error('The grid layout is not available yet (Step 8c).')
  }
}

/** Rule Y7: every place is the inside width, stacked top to bottom in order. */
function arrangeColumn(frame: Rect, pieces: readonly LayoutPiece[], fit: Fit): Placed[] {
  const left = frame.left + LAYOUT_PAD
  const width = Math.max(LAYOUT_MIN_SLOT, insideWidth(frame))
  const placed: Placed[] = []
  let y = frame.top + LAYOUT_PAD
  for (const piece of pieces) {
    const height = heightIn(piece, width, fit)
    placed.push({ id: piece.id, left, top: y, width, height })
    y = y + height + LAYOUT_GAP
  }
  return placed
}

/**
 * Rule Y8: each piece goes to the shortest column (leftmost on a tie); a `span: 2` piece goes to
 * the neighbouring pair whose taller side is lowest (leftmost pair on a tie). One column ignores span.
 */
function arrangeMasonry(frame: Rect, columns: number, pieces: readonly LayoutPiece[], fit: Fit): Placed[] {
  const x0 = frame.left + LAYOUT_PAD
  const y0 = frame.top + LAYOUT_PAD
  const colW = Math.max(LAYOUT_MIN_SLOT, (insideWidth(frame) - LAYOUT_GAP * (columns - 1)) / columns)
  // How far down each column is filled, measured from y0, including the gap under its last place.
  const filled = Array<number>(columns).fill(0)
  const placed: Placed[] = []

  for (const piece of pieces) {
    const span = columns > 1 && piece.span === 2 ? 2 : 1
    let best = 0
    let bestY = Infinity
    for (let c = 0; c + span <= columns; c++) {
      let y = filled[c]!
      for (let k = c + 1; k < c + span; k++) y = Math.max(y, filled[k]!)
      if (y < bestY - MASONRY_TIE) {
        bestY = y
        best = c
      }
    }
    const width = colW * span + LAYOUT_GAP * (span - 1)
    const height = heightIn(piece, width, fit)
    placed.push({ id: piece.id, left: x0 + best * (colW + LAYOUT_GAP), top: y0 + bestY, width, height })
    for (let c = best; c < best + span; c++) filled[c] = bestY + height + LAYOUT_GAP
  }

  return placed
}

/**
 * Rule Y9 (F5, F6): pieces fill a row in order at `rowHeight`; the row closes with the piece that
 * brings its natural width to the inside width or past it. Every row, the last too, is then scaled
 * to fill the inside width exactly. Sizes come from `aspect` alone.
 */
function arrangeRows(frame: Rect, rowHeight: number, pieces: readonly LayoutPiece[]): Placed[] {
  if (pieces.length === 0) return []
  const x0 = frame.left + LAYOUT_PAD
  const width = Math.max(LAYOUT_MIN_SLOT, insideWidth(frame))
  const aspects = pieces.map((p) => safeAspect(p.aspect))

  const rows: number[][] = []
  let row: number[] = []
  let naturalSum = 0
  for (let i = 0; i < aspects.length; i++) {
    // A piece never joins a row whose gaps alone would then take the whole width: the row would
    // have no height left. Only reachable with very thin pieces or a tiny row height.
    if (row.length > 0 && LAYOUT_GAP * row.length >= width) {
      rows.push(row)
      row = []
      naturalSum = 0
    }
    row.push(i)
    naturalSum = naturalSum + aspects[i]! * rowHeight
    if (naturalSum + LAYOUT_GAP * (row.length - 1) >= width) {
      rows.push(row)
      row = []
      naturalSum = 0
    }
  }
  if (row.length > 0) rows.push(row)

  const placed = Array<Placed>(pieces.length)
  let y = frame.top + LAYOUT_PAD
  for (const r of rows) {
    let aspectSum = 0
    for (const k of r) aspectSum = aspectSum + aspects[k]!
    const height = (width - LAYOUT_GAP * (r.length - 1)) / aspectSum
    let x = x0
    for (const k of r) {
      const w = aspects[k]! * height
      placed[k] = { id: pieces[k]!.id, left: x, top: y, width: w, height }
      x = x + w + LAYOUT_GAP
    }
    y = y + height + LAYOUT_GAP
  }
  return placed
}

/**
 * Returns the scale at which the axis-aligned bounding box around a tilted item
 * is `slotWidth` wide, together with that box (rule Y11, spec F1). `angle` is in degrees.
 */
export function fitTilted(size: Size, angle: number, slotWidth: number): { scale: number; box: Size } {
  const rad = (angle * Math.PI) / 180
  const cos = Math.abs(Math.cos(rad))
  const sin = Math.abs(Math.sin(rad))
  const turnedWidth = size.width * cos + size.height * sin
  const turnedHeight = size.width * sin + size.height * cos
  if (!isPositive(turnedWidth)) return { scale: 1, box: { width: slotWidth, height: Math.max(0, turnedHeight) || 0 } }
  const scale = slotWidth / turnedWidth
  return { scale, box: { width: slotWidth, height: scale * turnedHeight } }
}

/**
 * Returns the insertion index in `placed` for a drop at `point` using the layout's
 * first-half / second-half rule, or `0` in an empty frame (rule Y12).
 */
export function indexAt(placed: readonly Placed[], layout: FrameLayout, point: Point): number {
  if (placed.length === 0) return 0
  // The place holding the point is at distance 0; otherwise the nearest rectangle, the first on a tie.
  let best = 0
  let bestDistance = Infinity
  for (let i = 0; i < placed.length; i++) {
    const p = placed[i]!
    const dx = Math.max(p.left - point.x, 0, point.x - (p.left + p.width))
    const dy = Math.max(p.top - point.y, 0, point.y - (p.top + p.height))
    const distance = dx * dx + dy * dy
    if (distance < bestDistance) {
      bestDistance = distance
      best = i
    }
  }
  const p = placed[best]!
  const firstHalf =
    layout === 'column' || layout === 'masonry'
      ? point.y < p.top + p.height / 2
      : point.x < p.left + p.width / 2
  return firstHalf ? best : best + 1
}

/**
 * Returns `frame` with its bottom extended to the lowest placed bottom plus `LAYOUT_PAD`
 * when contents run past the frame's bottom edge (rule Y13, spec F3).
 */
export function reachOf(frame: Rect, placed: readonly Placed[]): Rect {
  let bottom = frame.bottom
  for (const p of placed) {
    const needed = p.top + p.height + LAYOUT_PAD
    if (needed > bottom) bottom = needed
  }
  return { left: frame.left, top: frame.top, right: frame.right, bottom }
}

/**
 * Returns the column span (`1` or `2`) when dragging an item's side handle to `draggedWidth`
 * in a frame whose single column is `columnWidth` wide (rule Y15, spec F7).
 */
export function spanFromWidth(columnWidth: number, draggedWidth: number): 1 | 2 {
  return draggedWidth > columnWidth * 1.5 ? 2 : 1
}
