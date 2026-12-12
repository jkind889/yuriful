import type { Point, Size } from './viewport.ts'

// The arrangement of a layout frame's contents (docs/agent-canvas-slice-8-plan.md, rules Y5 to Y15,
// with M1 to M13 winning where they differ, and G1 to G9 for Grid). Pure: no editor, DOM, Fabric or
// storage. The editor supplies `fit`, which knows what a piece is. Masonry and rows follow the prototypes the owner chose
// from (docs/agent-canvas-layout-questions/make.cjs, `masonry`, `rowsGreedy`, `rowH`, `placeRows`;
// docs/agent-canvas-layout-drop-questions/make.cjs and docs/agent-canvas-layout-columns-questions/make.cjs,
// `pinned`).

export type FrameLayout = 'column' | 'grid' | 'masonry' | 'rows'

/**
 * The layouts this build keeps arranged (Steps 8b, 8c-2 and 8d, rules E1 and R1): all four. The editor
 * (`src/editor/frameArrange.ts`) and the proposals' scene ask this one question, so every rule that
 * speaks of a layout frame holds for each of them alike.
 */
export type ArrangedLayout = FrameLayout

/** The layout a frame keeps its contents in, when this build arranges it; undefined for freeform. */
export const arrangedLayout = (layout: FrameLayout | undefined): ArrangedLayout | undefined =>
  layout === 'column' || layout === 'grid' || layout === 'masonry' || layout === 'rows' ? layout : undefined

/** A Rows frame's stored row size (rules Z1, R2); absent means Medium. */
export type RowSize = 'small' | 'large'

/** The row heights of Small, Medium and Large, in board units (rule Z2): constants for the styling pass. */
export const ROW_HEIGHTS = { small: 120, medium: 180, large: 240 } as const

/** The row height of a Rows frame storing `rowSize` (absent: Medium). */
export const rowHeightOf = (rowSize: RowSize | undefined): number => ROW_HEIGHTS[rowSize ?? 'medium']

/** Inside padding from the frame's left, top and right edges (rule Y6). */
export const LAYOUT_PAD = 16

/** Gap between adjacent places along both axes (rule Y6). */
export const LAYOUT_GAP = 12

/**
 * The narrowest a slot may be (rule M2): about the width at which a note still holds a few words to
 * a line. A masonry or grid frame shows only as many of its columns as fit at this width; a frame
 * narrower than one slot keeps a slot of this width and its contents run past the right edge.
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
  /** The masonry column the item remembers (rule M3); only masonry reads it, and grid ignores it (G1). */
  column?: number
  /** A text card (rule G3): it takes its slot's width and its own height. Only grid reads it. */
  flows?: true
}

/**
 * The size of piece `id` fitted to a slot `width` wide (rule G3). Column and masonry call it with the
 * width alone and read only the height. Grid gives a text card the width alone and reads only the
 * height; it gives any other piece `height` too, the cell's side, and reads the whole box: that piece
 * fitted so that its picture is no taller than `height` (a caption may make the box taller, G6).
 */
export type Fit = (id: string, width: number, height?: number) => Size

export interface Placed {
  id: string
  left: number
  top: number
  width: number
  height: number
  /**
   * Masonry only, and only while every column shows (rules M4, M5): the column the piece took, the
   * left one of the two for a `span: 2` piece. The editor stores it on the item with the same step.
   * Absent in the other layouts, grid included (G1), and in a masonry frame too narrow to show all
   * its columns.
   */
  column?: number
}

/**
 * Where a drop lands (rules M8, L1, L2): the position among the cards not dragged, and in masonry the
 * column to remember. `order` is given only when a two-column card needs the other cards in a new
 * order (L2); `index` then counts in it.
 */
export interface Drop {
  index: number
  column?: number
  order?: string[]
}

/**
 * What is being dropped (rule L1): `ids` are the dragged cards that are in the frame's arrangement
 * (none for something arriving from outside); `span` is 2 when exactly one card is dropped and it is
 * two columns wide. `middle` is the x of the middle of that two-column card as it is shown when let
 * go, in board coordinates (rule L4).
 */
export interface Dragged {
  ids: readonly string[]
  span?: 2
  middle?: number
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
 * Arranges a layout frame's pieces in board coordinates (rules Y5, Y7, Y9, Y10, Y14, M1, M2, M4, M5,
 * and G1 to G9 for grid). One place per piece, in the pieces' order. Column, masonry and grid call
 * `fit` once per piece, in that order; rows never calls it.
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
      return arrangeGrid(frame, safeColumns(settings.columns), pieces, fit)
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
 * The box a grid piece takes in a slot `slotWidth` wide whose cell is `cell` square (rules G3 to G5,
 * G9). A text card (`flows`) is the slot's width and as tall as `fit` says from the width alone, or
 * the slot's width over its aspect when `fit` gives no usable height (`heightIn`). Any other piece is
 * the box `fit` gives for the slot's width and the cell's side, never a stretched row's height; when
 * either side of that box is zero, negative or not finite, it is the largest box of the piece's aspect
 * inside the slot's width and the cell's side; a box wider than the slot is held to the slot, its
 * height kept.
 */
function gridBox(piece: LayoutPiece, slotWidth: number, cell: number, fit: Fit): Size {
  if (piece.flows) return { width: slotWidth, height: heightIn(piece, slotWidth, fit) }
  const box = fit(piece.id, slotWidth, cell)
  if (isPositive(box.width) && isPositive(box.height)) return { width: Math.min(box.width, slotWidth), height: box.height }
  const aspect = safeAspect(piece.aspect)
  return slotWidth / aspect <= cell ? { width: slotWidth, height: slotWidth / aspect } : { width: cell * aspect, height: cell }
}

/** A grid piece's cell and box (rule G2): its first column, its slot's width and the box in that slot. */
interface GridCell {
  index: number
  column: number
  slot: number
  box: Size
}

/**
 * Rules G1, G2, G4 to G7: `shownColumns` columns of square cells as wide as `columnWidth`. Pieces take
 * cells left to right and top to bottom in order; a `span: 2` piece takes two cells side by side and,
 * with one cell left in the row, starts the next row, that cell left empty for good. One column
 * ignores span. A row is the cell's side tall, or its tallest box when that is taller. A text card
 * sits at its cell's left and its row's top; any other box is centred across its slot and down its
 * row. No place reports a column (G1).
 */
function arrangeGrid(frame: LayoutFrame, columns: number, pieces: readonly LayoutPiece[], fit: Fit): Placed[] {
  if (pieces.length === 0) return []
  const shown = shownColumns(frame.width, columns)
  const cell = columnWidth(frame.width, columns)

  // Every piece's cell and box, in order (one call of `fit` each), split into rows.
  const rows: GridCell[][] = []
  let row: GridCell[] = []
  let column = 0
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i]!
    const span = shown > 1 && piece.span === 2 ? 2 : 1
    if (column + span > shown) {
      rows.push(row)
      row = []
      column = 0
    }
    const slot = cell * span + LAYOUT_GAP * (span - 1)
    row.push({ index: i, column, slot, box: gridBox(piece, slot, cell, fit) })
    column = column + span
  }
  rows.push(row)

  const placed = Array<Placed>(pieces.length)
  let y = LAYOUT_PAD
  for (const r of rows) {
    let height = cell
    for (const c of r) if (c.box.height > height) height = c.box.height
    for (const c of r) {
      const piece = pieces[c.index]!
      const x = LAYOUT_PAD + c.column * (cell + LAYOUT_GAP)
      const left = piece.flows ? x : x + (c.slot - c.box.width) / 2
      const top = piece.flows ? y : y + (height - c.box.height) / 2
      placed[c.index] = { id: piece.id, left: frame.left + left, top: frame.top + top, width: c.box.width, height: c.box.height }
    }
    y = y + height + LAYOUT_GAP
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
 * Where something dropped at `point` goes in (rules L1, L2, M8 and Y12). `placed` is the frame as it
 * was arranged when the drag began, the dragged cards included; `dragged` names them (L1).
 *
 * While the pointer is inside a dragged card's own place, the drop goes back there: before the cards
 * not dragged that stood after it, and in masonry with every column showing, in its column. A
 * two-column card given its `middle` goes back only while the pair nearest that middle is still its
 * own; once another pair is nearer it moves there, the pointer over its old place or not (L4). Otherwise
 * the place is found among the other cards where they stand, the dragged ones not counted. In masonry
 * with every column showing: the column under the pointer (the nearest when the pointer is in a gap or
 * outside), before the first card in that column whose middle is below the pointer, a two-column card
 * counting for both its columns, or after the last; the result names the column. One two-column card
 * looks at both the columns it will cover (L2): the two nearest its own middle when `dragged.middle`
 * is given (L4), else those from the column under the pointer. Otherwise (Column, Rows, Grid, and masonry while too
 * narrow): before or after the place pointed at, or the nearest, by its upper or lower half (left or
 * right half in Rows and Grid), with no column. `index` counts the cards not dragged; `0` in an empty
 * frame.
 */
export function dropAt(
  frame: LayoutFrame,
  settings: LayoutSettings,
  placed: readonly Placed[],
  point: Point,
  dragged?: Dragged,
): Drop {
  let columns: number | undefined
  if (settings.layout === 'masonry') {
    const wanted = safeColumns(settings.columns)
    if (shownColumns(frame.width, wanted) === wanted) columns = wanted
  }
  const moving = new Set(dragged?.ids ?? [])
  const middle = dragged?.middle
  // The pair a single two-column card's middle is nearest (rule L4), or undefined when that rule does not apply.
  const pair =
    columns !== undefined && columns > 1 && dragged?.span === 2 && dragged.ids.length <= 1 && typeof middle === 'number' && Number.isFinite(middle)
      ? nearestPair(frame, columns, middle)
      : undefined

  if (moving.size > 0) {
    let before = 0
    for (const p of placed) {
      if (!moving.has(p.id)) {
        before++
        continue
      }
      if (!holds(p, point)) continue
      if (columns === undefined) return { index: before }
      // A place always reports its column here; should one not, the column its left edge is in.
      const own = p.column ?? pointedColumn(frame, columns, { x: p.left, y: point.y })
      if (pair !== undefined && pair !== own) break
      return { index: before, column: own }
    }
  }

  const others = moving.size > 0 ? placed.filter((p) => !moving.has(p.id)) : placed
  if (columns !== undefined) {
    if (dragged?.span === 2 && dragged.ids.length <= 1 && columns > 1) return dropWide(frame, columns, others, point, dragged.middle)
    return dropInColumn(frame, columns, others, point)
  }
  const vertical = settings.layout === 'column' || settings.layout === 'masonry'
  return { index: indexByHalves(others, vertical, point) }
}

/** Whether a place holds the point, its edges included (places are at least `LAYOUT_GAP` apart). */
const holds = (p: Placed, point: Point) =>
  p.left <= point.x && point.x <= p.left + p.width && p.top <= point.y && point.y <= p.top + p.height

/** The middle of column `column` of a masonry frame showing all its `columns`. */
function columnMiddle(frame: LayoutFrame, columns: number, column: number): number {
  const colW = columnWidth(frame.width, columns)
  return frame.left + LAYOUT_PAD + column * (colW + LAYOUT_GAP) + colW / 2
}

/** Rule M8: the column under the pointer, the nearest when it is in a gap (split at its middle) or outside. */
function pointedColumn(frame: LayoutFrame, columns: number, point: Point): number {
  const step = columnWidth(frame.width, columns) + LAYOUT_GAP
  const across = Math.floor((point.x - frame.left - LAYOUT_PAD + LAYOUT_GAP / 2) / step)
  return Number.isFinite(across) ? Math.min(columns - 1, Math.max(0, across)) : 0
}

/**
 * Rule L4: the left column of the pair of neighbouring columns whose shared gap is nearest `middle`,
 * the leftmost on an exact tie, held to the first and last pair. A two-column card standing in a pair
 * has its middle exactly at the centre of that pair's gap.
 */
function nearestPair(frame: LayoutFrame, columns: number, middle: number): number {
  const step = columnWidth(frame.width, columns) + LAYOUT_GAP
  // The gap between columns c and c + 1 is centred at frame.left + LAYOUT_PAD + (c + 1) * step - LAYOUT_GAP / 2.
  const across = (middle - (frame.left + LAYOUT_PAD + step - LAYOUT_GAP / 2)) / step
  return Math.min(columns - 2, Math.max(0, Math.ceil(across - 0.5)))
}

/** Whether a place covers the column whose middle is at `middle` (a two-column place covers both). */
const coversMiddle = (p: Placed, middle: number) => p.left < middle && middle < p.left + p.width

/** Rule M8 for a masonry frame showing all its `columns`. */
function dropInColumn(frame: LayoutFrame, columns: number, placed: readonly Placed[], point: Point): Drop {
  const column = pointedColumn(frame, columns, point)
  const middle = columnMiddle(frame, columns, column)
  let index = placed.length
  for (let i = 0; i < placed.length; i++) {
    const p = placed[i]!
    if (!coversMiddle(p, middle)) continue
    if (p.top + p.height / 2 > point.y) return { index: i, column }
    index = i + 1
  }
  return { index, column }
}

/**
 * Rule L2: one two-column card dropped in a masonry frame showing all its `columns` (two or more).
 * It covers the two columns whose shared gap is nearest its own `middle` when that is a finite number
 * (rule L4); otherwise the pointed column and the one to its right, or to its left from the last column. A card
 * of either column is above when its middle is at or above the pointer, below otherwise; the dropped
 * card goes under every above card and over every below card. When a below card is stored before the
 * last above card, one position cannot say that, so the other cards get a new order: the below cards
 * stored before the last above card, with every card stored after one of them, up to that card, that
 * shares a column with one, move to just after it, keeping their order. Cards that share a column
 * never change order, so the others keep their places.
 */
function dropWide(frame: LayoutFrame, columns: number, others: readonly Placed[], point: Point, middle?: number): Drop {
  let column: number
  if (typeof middle === 'number' && Number.isFinite(middle)) column = nearestPair(frame, columns, middle)
  else {
    const pointed = pointedColumn(frame, columns, point)
    column = pointed === columns - 1 ? pointed - 1 : pointed
  }
  const middles = Array.from({ length: columns }, (_, c) => columnMiddle(frame, columns, c))
  let last = -1
  let firstBelow = -1
  const below: boolean[] = []
  for (let i = 0; i < others.length; i++) {
    const p = others[i]!
    below.push(false)
    if (!coversMiddle(p, middles[column]!) && !coversMiddle(p, middles[column + 1]!)) continue
    if (p.top + p.height / 2 <= point.y) last = i
    else {
      below[i] = true
      if (firstBelow < 0) firstBelow = i
    }
  }
  if (firstBelow < 0) return { index: last >= 0 ? last + 1 : others.length, column }
  if (firstBelow > last) return { index: firstBelow, column }

  // A card joins the moved set when it is a below card before `last`, or when it shares a column with
  // a card already moved before it. Membership depends only on earlier cards, so one pass settles it.
  const taken = Array<boolean>(columns).fill(false)
  const moved: boolean[] = []
  for (let i = 0; i <= last; i++) {
    const p = others[i]!
    const covered = middles.map((m) => coversMiddle(p, m))
    const joins = below[i]! || covered.some((c, k) => c && taken[k])
    moved.push(joins)
    if (joins) covered.forEach((c, k) => c && (taken[k] = true))
  }
  const stay = others.filter((_, i) => i <= last && !moved[i]).map((p) => p.id)
  const go = others.filter((_, i) => i <= last && moved[i]).map((p) => p.id)
  const after = others.slice(last + 1).map((p) => p.id)
  return { index: stay.length, column, order: [...stay, ...go, ...after] }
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
 * reach is widened. In any other frame the rightmost place ends at the inside right edge or short of
 * it (grid holds every box to its slot, G9), and working that back from board coordinates could come
 * out a rounding error wider than the frame.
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
