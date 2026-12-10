import type { Point, Size } from './viewport.ts'

// The arrangement of a layout frame's contents (docs/agent-canvas-slice-8-plan.md, rules Y5 to Y15,
// with M1 to M13 winning where they differ). Pure: no editor, DOM, Fabric or storage. The editor
// supplies `fit`, which knows what a piece is. Masonry and rows follow the prototypes the owner chose
// from (docs/agent-canvas-layout-questions/make.cjs, `masonry`, `rowsGreedy`, `rowH`, `placeRows`;
// docs/agent-canvas-layout-drop-questions/make.cjs and docs/agent-canvas-layout-columns-questions/make.cjs,
// `pinned`).

export type FrameLayout = 'column' | 'grid' | 'masonry' | 'rows'

/** Inside padding from the frame's left, top and right edges (rule Y6). */
export const LAYOUT_PAD = 16

/** Gap between adjacent places along both axes (rule Y6). */
export const LAYOUT_GAP = 12

/**
 * The narrowest a slot may be (rule M2): about the width at which a note still holds a few words to
 * a line. A masonry frame shows only as many of its columns as fit at this width; a frame narrower
 * than one slot keeps a slot of this width and its contents run past the right edge.
 */
export const LAYOUT_MIN_SLOT = 120

/**
 * The most columns the engine will lay out. The editor holds `columns` to 1 to 8 (Z1); this only
 * stops a corrupt value from allocating without bound.
 */
export const LAYOUT_MAX_COLUMNS = 64

/** Row height used when `rowHeight` is not a positive finite number. */
const FALLBACK_ROW_HEIGHT = 160

/**
 * Two column heights closer than this count as equal, so the leftmost wins (rules Y8, M4). It is the
 * prototype's tolerance, and it keeps a sub-pixel difference from sending a piece across the frame.
 */
const MASONRY_TIE = 0.01

/**
 * A frame as it is stored (rule M1). Every decision the arrangement makes uses `width` only, so
 * moving a frame changes no size and no choice of row or column. `height` is not used to arrange
 * (spec F3); it is the bottom of the reach (`reachOf`).
 */
export interface LayoutFrame {
  left: number
  top: number
  width: number
  height: number
}

export interface LayoutSettings {
  layout: FrameLayout
  columns: number
  rowHeight: number
}

export interface LayoutPiece {
  id: string
  span?: 2
  aspect: number
  /** The masonry column the item remembers (rule M3); only masonry reads it. */
  column?: number
}

export type Fit = (id: string, width: number) => Size

export interface Placed {
  id: string
  left: number
  top: number
  width: number
  height: number
  /**
   * Masonry only, and only while every column shows (rules M4, M5): the column the piece took, the
   * left one of the two for a `span: 2` piece. The editor stores it on the item with the same step.
   * Absent in the other layouts and in a masonry frame too narrow to show all its columns.
   */
  column?: number
}

/** Where a drop lands (rule M8): the position in the order, and in masonry the column to remember. */
export interface Drop {
  index: number
  column?: number
}

const isPositive = (n: number) => Number.isFinite(n) && n > 0

const safeColumns = (columns: number) =>
  Number.isFinite(columns) ? Math.min(LAYOUT_MAX_COLUMNS, Math.max(1, Math.floor(columns))) : 1
const safeAspect = (aspect: number) => (isPositive(aspect) ? aspect : 1)
const safeRowHeight = (rowHeight: number) => (isPositive(rowHeight) ? rowHeight : FALLBACK_ROW_HEIGHT)

/** The frame's inside width, which may be zero or negative in a very narrow frame. */
const insideOf = (frameWidth: number) => frameWidth - 2 * LAYOUT_PAD

/** Whether `n` columns of the smallest slot, with their gaps, fit in `inside`. */
const fits = (n: number, inside: number) => n * LAYOUT_MIN_SLOT + (n - 1) * LAYOUT_GAP <= inside

/**
 * How many of a masonry or grid frame's `columns` show at `frameWidth` (rule M2, spec F12):
 * as many slots of `LAYOUT_MIN_SLOT` as fit the inside with their gaps, at most `columns`, at least one.
 */
export function shownColumns(frameWidth: number, columns: number): number {
  const wanted = safeColumns(columns)
  const inside = insideOf(frameWidth)
  if (!(inside >= LAYOUT_MIN_SLOT)) return 1
  let n = Math.floor((inside + LAYOUT_GAP) / (LAYOUT_MIN_SLOT + LAYOUT_GAP))
  n = Math.min(wanted, Math.max(1, n))
  // The division can round across a boundary; settle it by the exact comparison.
  while (n > 1 && !fits(n, inside)) n--
  while (n < wanted && fits(n + 1, inside)) n++
  return n
}

/**
 * The width of one column at `frameWidth` (rule M2): the inside width shared among the columns that
 * show, never narrower than `LAYOUT_MIN_SLOT`. With `columns` 1 it is the width of a Column frame's
 * places and of a Rows frame's rows.
 */
export function columnWidth(frameWidth: number, columns: number): number {
  const inside = insideOf(frameWidth)
  if (!(inside >= LAYOUT_MIN_SLOT)) return LAYOUT_MIN_SLOT
  const shown = shownColumns(frameWidth, columns)
  return (inside - LAYOUT_GAP * (shown - 1)) / shown
}

/**
 * The height a piece's place takes in a slot `width` wide. A height `fit` cannot give
 * (zero, negative or not a number) falls back to the piece's aspect, so no place is ever empty.
 */
function heightIn(piece: LayoutPiece, width: number, fit: Fit): number {
  const height = fit(piece.id, width).height
  return isPositive(height) ? height : width / safeAspect(piece.aspect)
}

/**
 * Arranges a layout frame's pieces in board coordinates (rules Y5, Y7, Y9, Y10, Y14, M1, M2, M4, M5).
 * Throws for `layout: 'grid'` until Step 8c (rule Y10).
 */
export function arrange(
  frame: LayoutFrame,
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

/** Rule Y7: every place is the inside width (at least one slot), stacked top to bottom in order. */
function arrangeColumn(frame: LayoutFrame, pieces: readonly LayoutPiece[], fit: Fit): Placed[] {
  const left = frame.left + LAYOUT_PAD
  const width = columnWidth(frame.width, 1)
  const placed: Placed[] = []
  let y = LAYOUT_PAD
  for (const piece of pieces) {
    const height = heightIn(piece, width, fit)
    placed.push({ id: piece.id, left, top: frame.top + y, width, height })
    y = y + height + LAYOUT_GAP
  }
  return placed
}

/** The column `column` names in a frame of `columns`, or undefined when it names none (rule M4). */
function rememberedColumn(column: number | undefined, columns: number): number | undefined {
  if (column === undefined || !Number.isInteger(column) || column < 0 || column >= columns) return undefined
  return column
}

/**
 * Rules M4 and M5 (Y8 for pieces that remember no column). While every column shows, a piece that
 * remembers a column the frame has goes there, under what is there; a `span: 2` piece covers its
 * column and the one to its right, or to its left in the last column. Any other piece is dealt: the
 * shortest column, leftmost on a tie (for `span: 2`, the pair whose taller side is lowest). Each place
 * reports its column. While the frame is too narrow to show all its columns, every piece is dealt
 * among those that show and none reports a column. One column ignores span.
 */
function arrangeMasonry(frame: LayoutFrame, columns: number, pieces: readonly LayoutPiece[], fit: Fit): Placed[] {
  const shown = shownColumns(frame.width, columns)
  const colW = columnWidth(frame.width, columns)
  const remembers = shown === columns
  // How far down each column is filled, measured from the inside top, including the gap under its last place.
  const filled = Array<number>(shown).fill(0)
  const placed: Placed[] = []

  for (const piece of pieces) {
    const span = shown > 1 && piece.span === 2 ? 2 : 1
    const own = remembers ? rememberedColumn(piece.column, shown) : undefined
    let start = 0
    let top = Infinity
    if (own !== undefined) {
      start = span === 2 && own === shown - 1 ? own - 1 : own
      top = filled[start]!
      for (let k = start + 1; k < start + span; k++) top = Math.max(top, filled[k]!)
    } else {
      for (let c = 0; c + span <= shown; c++) {
        let y = filled[c]!
        for (let k = c + 1; k < c + span; k++) y = Math.max(y, filled[k]!)
        if (y < top - MASONRY_TIE) {
          top = y
          start = c
        }
      }
    }
    const width = colW * span + LAYOUT_GAP * (span - 1)
    const height = heightIn(piece, width, fit)
    const place: Placed = {
      id: piece.id,
      left: frame.left + (LAYOUT_PAD + start * (colW + LAYOUT_GAP)),
      top: frame.top + (LAYOUT_PAD + top),
      width,
      height,
    }
    if (remembers) place.column = start
    placed.push(place)
    for (let c = start; c < start + span; c++) filled[c] = top + height + LAYOUT_GAP
  }

  return placed
}

/**
 * Rule Y9 (F5, F6): pieces fill a row in order at `rowHeight`; the row closes with the piece that
 * brings its natural width to the inside width or past it. Every row, the last too, is then scaled
 * to fill the inside width exactly. Sizes come from `aspect` alone.
 */
function arrangeRows(frame: LayoutFrame, rowHeight: number, pieces: readonly LayoutPiece[]): Placed[] {
  if (pieces.length === 0) return []
  const width = columnWidth(frame.width, 1)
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
  let y = LAYOUT_PAD
  for (const r of rows) {
    let aspectSum = 0
    for (const k of r) aspectSum = aspectSum + aspects[k]!
    const height = (width - LAYOUT_GAP * (r.length - 1)) / aspectSum
    let x = LAYOUT_PAD
    for (const k of r) {
      const w = aspects[k]! * height
      placed[k] = { id: pieces[k]!.id, left: frame.left + x, top: frame.top + y, width: w, height }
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
 * Where something dropped at `point` goes in (rules M8 and Y12). `placed` is the frame arranged
 * without what is dropped. In masonry with every column showing: the column under the pointer (the
 * nearest when the pointer is in a gap or outside), before the first piece in that column whose middle
 * is below the pointer, a two-column piece counting for both its columns, or after the last; the
 * result names the column. Otherwise (Column, Rows, Grid, and masonry while too narrow): before or
 * after the place pointed at, or the nearest, by its upper or lower half (left or right half in Rows
 * and Grid), with no column. `0` in an empty frame.
 */
export function dropAt(
  frame: LayoutFrame,
  settings: LayoutSettings,
  placed: readonly Placed[],
  point: Point,
): Drop {
  if (settings.layout === 'masonry') {
    const columns = safeColumns(settings.columns)
    if (shownColumns(frame.width, columns) === columns) return dropInColumn(frame, columns, placed, point)
  }
  const vertical = settings.layout === 'column' || settings.layout === 'masonry'
  return { index: indexByHalves(placed, vertical, point) }
}

/** Rule M8 for a masonry frame showing all its `columns`. */
function dropInColumn(frame: LayoutFrame, columns: number, placed: readonly Placed[], point: Point): Drop {
  const colW = columnWidth(frame.width, columns)
  const step = colW + LAYOUT_GAP
  // The nearest column: a gap is split at its middle.
  const across = Math.floor((point.x - frame.left - LAYOUT_PAD + LAYOUT_GAP / 2) / step)
  const column = Number.isFinite(across) ? Math.min(columns - 1, Math.max(0, across)) : 0
  const middle = frame.left + LAYOUT_PAD + column * step + colW / 2
  let index = placed.length
  for (let i = 0; i < placed.length; i++) {
    const p = placed[i]!
    if (!(p.left < middle && middle < p.left + p.width)) continue
    if (p.top + p.height / 2 > point.y) return { index: i, column }
    index = i + 1
  }
  return { index, column }
}

/** Rule Y12: the halves rule, by the place holding the point or else the nearest. */
function indexByHalves(placed: readonly Placed[], vertical: boolean, point: Point): number {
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
  const firstHalf = vertical ? point.y < p.top + p.height / 2 : point.x < p.left + p.width / 2
  return firstHalf ? best : best + 1
}

/**
 * The frame's reach (rules Y13, M11, spec F3): the frame, with its height taken down to the lowest
 * place plus `LAYOUT_PAD` and its width out to the rightmost place plus `LAYOUT_PAD`, where those
 * are past the frame's bottom or right edge. Joining and leaving are judged against it.
 *
 * Only a frame narrower than one slot has contents past its right edge (M2), so only such a frame's
 * reach is widened. In any other frame the rightmost place ends at the inside right edge, and working
 * that back from board coordinates could come out a rounding error wider than the frame.
 */
export function reachOf(frame: LayoutFrame, placed: readonly Placed[]): LayoutFrame {
  const narrow = !(insideOf(frame.width) >= LAYOUT_MIN_SLOT)
  let width = frame.width
  let height = frame.height
  for (const p of placed) {
    const right = p.left - frame.left + p.width + LAYOUT_PAD
    if (narrow && right > width) width = right
    const bottom = p.top - frame.top + p.height + LAYOUT_PAD
    if (bottom > height) height = bottom
  }
  return { left: frame.left, top: frame.top, width, height }
}

/**
 * Returns the column span (`1` or `2`) when dragging an item's side handle to `draggedWidth`
 * in a frame whose single column is `columnWidth` wide (rule Y15, spec F7).
 */
export function spanFromWidth(columnWidth: number, draggedWidth: number): 1 | 2 {
  return draggedWidth > columnWidth * 1.5 ? 2 : 1
}
