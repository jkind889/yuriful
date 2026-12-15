import { LAYOUT_GAP, LAYOUT_PAD } from './frameLayout.ts'
import type { Fit, FrameLayout, LayoutFrame, LayoutPiece, LayoutSettings, Placed } from './frameLayout.ts'
import { createRng } from './opsRules.testkit.ts'

export type SupportedLayout = Exclude<FrameLayout, 'grid'>

export interface GeneratedScene {
  seed: number
  frame: LayoutFrame
  settings: LayoutSettings
  pieces: LayoutPiece[]
  aspectFit: Fit
  wrappedTextFit: Fit
}

export interface GenerateSceneOptions {
  layout?: SupportedLayout
  columns?: number
  minPieces?: number
  maxPieces?: number
  allowSpan?: boolean
  /**
   * `'fits'` (the default): every column shows at `REFERENCE_MIN_SLOT` (rule M2), and a Column or
   * Rows frame is at least one slot wide. `'narrow'`: the inside is narrower than `columns` slots and
   * their gaps, so a masonry frame shows fewer columns, and a one-column frame is narrower than a slot.
   */
  width?: 'fits' | 'narrow'
}

/** The smallest slot, restated so the generator and oracles do not read it from the engine (rule M2). */
export const REFERENCE_MIN_SLOT = 120

const ASPECT_POOL = [0.45, 0.6, 0.75, 0.8, 0.9, 1, 1.15, 1.25, 1.33, 1.5, 1.78, 2, 2.4, 2.8] as const

/**
 * Builds a table-driven `Fit` where every piece's height is `width / aspect`.
 * Throws if asked for an id that is not in the table.
 */
export function makeAspectFit(pieces: readonly LayoutPiece[]): Fit {
  const aspects = new Map(pieces.map((p) => [p.id, p.aspect]))
  return (id, width) => {
    const aspect = aspects.get(id)
    if (aspect === undefined) throw new Error(`aspectFit: unknown piece id "${id}"`)
    return { width, height: width / aspect }
  }
}

/**
 * Builds a table-driven `Fit` from per-id height functions, for fixtures mixing photos,
 * tilted items, and wrapped text cards.
 */
export function makeTableFit(heights: Readonly<Record<string, (width: number) => number>>): Fit {
  return (id, width) => {
    const fn = heights[id]
    if (!fn) throw new Error(`tableFit: unknown piece id "${id}"`)
    return { width, height: fn(width) }
  }
}

interface TextSpec {
  kind: 'text'
  contentArea: number
  lineHeight: number
  padY: number
  padX: number
}

interface AspectSpec {
  kind: 'aspect'
  aspect: number
}

/**
 * Builds a deterministic `Fit` mixing photo-like aspect pieces with wrapped-text pieces
 * whose heights step in whole lines and do not follow `width / aspect`.
 */
export function makeWrappedTextFit(pieces: readonly LayoutPiece[], seed: number): Fit {
  const rng = createRng(seed ^ 0x51f2a9)
  const specs = new Map<string, TextSpec | AspectSpec>()
  for (const p of pieces) {
    if (rng.chance(0.55)) {
      specs.set(p.id, {
        kind: 'text',
        contentArea: rng.int(180, 1400),
        lineHeight: rng.pick([16, 20, 24, 28]),
        padY: rng.pick([12, 16, 24]),
        padX: 20,
      })
    } else {
      specs.set(p.id, { kind: 'aspect', aspect: p.aspect })
    }
  }
  return (id, width) => {
    const spec = specs.get(id)
    if (!spec) throw new Error(`wrappedTextFit: unknown piece id "${id}"`)
    if (spec.kind === 'aspect') return { width, height: width / spec.aspect }
    const usable = Math.max(24, width - spec.padX)
    const lines = Math.max(1, Math.ceil(spec.contentArea / usable))
    return { width, height: lines * spec.lineHeight + spec.padY }
  }
}

/**
 * Deterministic generator of frames, layout settings, pieces (0 to 40 pieces, 1 to 6 columns,
 * mixed aspects, some `span: 2`, no remembered column) and both `Fit` functions.
 */
export function generateScene(seed: number, options: GenerateSceneOptions = {}): GeneratedScene {
  const rng = createRng(seed)
  const layout: SupportedLayout = options.layout ?? rng.pick(['column', 'masonry', 'rows'] as const)
  const columns = options.columns ?? rng.int(1, 6)
  const minPieces = options.minPieces ?? 0
  const maxPieces = options.maxPieces ?? 40

  // Guarantee boundary counts (0, 1, maxPieces) appear early in any 200-seed sweep.
  let count: number
  if (seed === 1 && minPieces === 0) count = 0
  else if (seed === 2 && minPieces <= 1 && maxPieces >= 1) count = 1
  else if (seed === 3 && maxPieces >= 40) count = 40
  else count = rng.int(minPieces, maxPieces)

  const needed = columns * REFERENCE_MIN_SLOT + (columns - 1) * LAYOUT_GAP
  const innerW = options.width === 'narrow' ? rng.int(0, needed - 1) : needed + rng.int(0, 640)
  const left = rng.int(-400, 600)
  const top = rng.int(-300, 500)
  const height = rng.int(160, 820)
  const frame: LayoutFrame = { left, top, width: innerW + 2 * LAYOUT_PAD, height }
  const settings: LayoutSettings = { layout, columns, rowHeight: rng.int(80, 240) }

  const allowSpan = options.allowSpan ?? true
  const pieces: LayoutPiece[] = Array.from({ length: count }, (_, i) => {
    const aspect = rng.chance(0.5)
      ? rng.pick(ASPECT_POOL)
      : Math.round((0.4 + rng.next() * 2.6) * 20) / 20
    const span = allowSpan && rng.chance(0.22) ? 2 : undefined
    return span ? { id: `p${i}`, aspect, span } : { id: `p${i}`, aspect }
  })

  return {
    seed,
    frame,
    settings,
    pieces,
    aspectFit: makeAspectFit(pieces),
    wrappedTextFit: makeWrappedTextFit(pieces, seed),
  }
}

// ---- Independent reference oracles ----------------------------------------------------------
// Plain ports of `masonry` and `rowsGreedy`/`rowH`/`placeRows` from
// docs/agent-canvas-layout-questions/make.cjs, parameterised by `pad` and `gap` so the tests
// verify the arrangement rules without depending on src/model/frameLayout.ts. They take every
// column as showing: give them frames wide enough (generateScene's default width).

/**
 * Independent masonry oracle: plain port of `masonry` from
 * `docs/agent-canvas-layout-questions/make.cjs` with `pad` and `gap` as parameters,
 * plus rule Y8's single-column span ignore (`span` clamped to 1 when `columns === 1`).
 */
export function referenceMasonry(
  frame: LayoutFrame,
  columns: number,
  pieces: readonly LayoutPiece[],
  fit: Fit,
  pad = LAYOUT_PAD,
  gap = LAYOUT_GAP,
): Placed[] {
  const x0 = frame.left + pad
  const y0 = frame.top + pad
  const innerW = frame.width - 2 * pad
  const colW = (innerW - gap * (columns - 1)) / columns
  const hs = Array<number>(columns).fill(0)
  const pos: Placed[] = []

  for (const piece of pieces) {
    const span = columns === 1 ? 1 : (piece.span ?? 1)
    let best = 0
    let bestY = Infinity
    for (let c = 0; c + span <= columns; c++) {
      const yy = Math.max(...hs.slice(c, c + span))
      if (yy < bestY - 0.01) {
        bestY = yy
        best = c
      }
    }
    const w = colW * span + gap * (span - 1)
    const h = fit(piece.id, w).height
    pos.push({ id: piece.id, left: x0 + best * (colW + gap), top: y0 + bestY, width: w, height: h })
    for (let c = best; c < best + span; c++) hs[c] = bestY + h + gap
  }

  return pos
}

/**
 * Independent justified-rows oracle: plain port of `rowsGreedy`, `rowH` and `placeRows`
 * from `docs/agent-canvas-layout-questions/make.cjs` with `pad` and `gap` as parameters,
 * using the owner's chosen Option B from question 5 (spec F5: last row stretched to fill width).
 */
export function referenceRows(
  frame: LayoutFrame,
  rowHeight: number,
  pieces: readonly LayoutPiece[],
  pad = LAYOUT_PAD,
  gap = LAYOUT_GAP,
): Placed[] {
  if (pieces.length === 0) return []
  const x0 = frame.left + pad
  const y0 = frame.top + pad
  const W = frame.width - 2 * pad
  const aspects = pieces.map((p) => p.aspect)

  const rows: number[][] = []
  let row: number[] = []
  for (let i = 0; i < aspects.length; i++) {
    row.push(i)
    const natural = row.reduce((s, k) => s + aspects[k]! * rowHeight, 0) + gap * (row.length - 1)
    if (natural >= W) {
      rows.push(row)
      row = []
    }
  }
  if (row.length > 0) rows.push(row)

  const pos: Placed[] = Array<Placed>(pieces.length)
  let y = y0
  for (const r of rows) {
    const h = (W - gap * (r.length - 1)) / r.reduce((s, k) => s + aspects[k]!, 0)
    let x = x0
    for (const k of r) {
      const w = aspects[k]! * h
      pos[k] = { id: pieces[k]!.id, left: x, top: y, width: w, height: h }
      x += w + gap
    }
    y += h + gap
  }

  return pos
}

/**
 * Independent remembered-column masonry oracle (rule M4): the drawings' `pinned`
 * (docs/agent-canvas-layout-drop-questions/make.cjs for `span: 2`,
 * docs/agent-canvas-layout-columns-questions/make.cjs for dealing a piece with no column), with the
 * last-column rule for `span: 2` and the column each place took (the left one of a pair).
 * Every column must show.
 */
export function referenceRememberedMasonry(
  frame: LayoutFrame,
  columns: number,
  pieces: readonly LayoutPiece[],
  fit: Fit,
  pad = LAYOUT_PAD,
  gap = LAYOUT_GAP,
): Placed[] {
  const x0 = frame.left + pad
  const y0 = frame.top + pad
  const colW = (frame.width - 2 * pad - gap * (columns - 1)) / columns
  const hs = Array<number>(columns).fill(0)
  const pos: Placed[] = []

  for (const piece of pieces) {
    const span = columns === 1 ? 1 : (piece.span ?? 1)
    const col = piece.column
    let c = 0
    let yy = Infinity
    if (col !== undefined && Number.isInteger(col) && col >= 0 && col < columns) {
      c = span === 2 && col === columns - 1 ? col - 1 : col
      yy = Math.max(...hs.slice(c, c + span))
    } else {
      for (let k = 0; k + span <= columns; k++) {
        const y = Math.max(...hs.slice(k, k + span))
        if (y < yy - 0.01) {
          yy = y
          c = k
        }
      }
    }
    const w = colW * span + gap * (span - 1)
    const h = fit(piece.id, w).height
    pos.push({ id: piece.id, left: x0 + c * (colW + gap), top: y0 + yy, width: w, height: h, column: c })
    for (let k = c; k < c + span; k++) hs[k] = yy + h + gap
  }

  return pos
}

// ---- Where a card lands (L1, L2) -------------------------------------------------------------

/**
 * The columns of a masonry frame showing all its `columns`, restated for the oracles below:
 * each column's left line and middle, from `LAYOUT_PAD` and `LAYOUT_GAP` alone.
 */
export function referenceColumnLines(frame: LayoutFrame, columns: number) {
  const colW = (frame.width - 2 * LAYOUT_PAD - LAYOUT_GAP * (columns - 1)) / columns
  const lineOf = (k: number) => frame.left + LAYOUT_PAD + k * (colW + LAYOUT_GAP)
  return { colW, lineOf, middleOf: (k: number) => lineOf(k) + colW / 2 }
}

/** The columns whose middle lies strictly inside a place's horizontal extent. */
export function referenceCovered(frame: LayoutFrame, columns: number, p: Placed): number[] {
  const { middleOf } = referenceColumnLines(frame, columns)
  const out: number[] = []
  for (let k = 0; k < columns; k++) if (p.left < middleOf(k) && middleOf(k) < p.left + p.width) out.push(k)
  return out
}

/**
 * Rule L4, restated: the left column of the pair of neighbouring columns whose shared gap's centre is
 * nearest `middle`, the first on a tie. Every column must show, and there must be at least two.
 */
export function referenceNearestPair(frame: LayoutFrame, columns: number, middle: number): number {
  const { colW, lineOf } = referenceColumnLines(frame, columns)
  let column = 0
  let nearest = Infinity
  for (let c = 0; c + 1 < columns; c++) {
    const d = Math.abs(lineOf(c) + colW + LAYOUT_GAP / 2 - middle)
    if (d < nearest) {
      nearest = d
      column = c
    }
  }
  return column
}

export interface ReferenceWideDrop {
  index: number
  column: number
  order?: string[]
  /** Ids of the cards counted above and below the dropped card (rule L2.2). */
  above: string[]
  below: string[]
}

/**
 * Independent oracle of rule L2 (docs/agent-canvas-slice-8-plan.md, "Where a card lands"), written
 * from the rule's words: one two-column card dropped at `point` in a masonry frame showing all its
 * `columns` (at least two). `others` are the non-dragged places, in stored order, where they stood.
 * The pointed column is the nearest (the first on a tie), and the moved set of L2.4 is grown by
 * repeating until nothing is added. With a finite `middle` (rule L4) the pair is instead the one whose
 * shared gap's centre is nearest `middle`, the first on a tie.
 */
export function referenceWideDrop(
  frame: LayoutFrame,
  columns: number,
  others: readonly Placed[],
  point: { x: number; y: number },
  middle?: number,
): ReferenceWideDrop {
  const { colW, lineOf } = referenceColumnLines(frame, columns)
  let pointed = 0
  let best = Infinity
  for (let k = 0; k < columns; k++) {
    const d = Math.max(lineOf(k) - point.x, 0, point.x - (lineOf(k) + colW))
    if (d < best) {
      best = d
      pointed = k
    }
  }
  let column = pointed === columns - 1 ? pointed - 1 : pointed
  if (typeof middle === 'number' && Number.isFinite(middle)) column = referenceNearestPair(frame, columns, middle)
  const covered = others.map((p) => referenceCovered(frame, columns, p))
  const inPair = covered.map((cs) => cs.includes(column) || cs.includes(column + 1))
  const isAbove = others.map((p, i) => inPair[i]! && p.top + p.height / 2 <= point.y)
  const isBelow = inPair.map((pair, i) => pair && !isAbove[i])
  const above = others.filter((_, i) => isAbove[i]).map((p) => p.id)
  const below = others.filter((_, i) => isBelow[i]).map((p) => p.id)
  const k = isAbove.lastIndexOf(true)
  const firstBelow = isBelow.indexOf(true)

  if (!(k >= 0 && firstBelow >= 0 && firstBelow < k)) {
    const index = firstBelow >= 0 ? firstBelow : k >= 0 ? k + 1 : others.length
    return { index, column, above, below }
  }

  const moved = new Set<number>()
  for (let i = 0; i < k; i++) if (isBelow[i]) moved.add(i)
  const shares = (a: number, b: number) => covered[a]!.some((c) => covered[b]!.includes(c))
  let grew = true
  while (grew) {
    grew = false
    for (let i = 0; i <= k; i++) {
      if (moved.has(i)) continue
      for (const m of moved) {
        if (m < i && shares(m, i)) {
          moved.add(i)
          grew = true
          break
        }
      }
    }
  }
  const stay = others.filter((_, i) => i <= k && !moved.has(i)).map((p) => p.id)
  const go = others.filter((_, i) => moved.has(i)).map((p) => p.id)
  const after = others.slice(k + 1).map((p) => p.id)
  return { index: stay.length, column, order: [...stay, ...go, ...after], above, below }
}
