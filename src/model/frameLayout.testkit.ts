import { LAYOUT_GAP, LAYOUT_PAD } from './frameLayout.ts'
import type { Fit, FrameLayout, LayoutPiece, LayoutSettings, Placed } from './frameLayout.ts'
import { createRng } from './opsRules.testkit.ts'
import type { Rect } from './viewport.ts'

export type SupportedLayout = Exclude<FrameLayout, 'grid'>

export interface GeneratedScene {
  seed: number
  frame: Rect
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
}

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
 * mixed aspects, some `span: 2`) and both `Fit` functions.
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

  const minInnerW = columns * 56 + (columns - 1) * LAYOUT_GAP
  const innerW = minInnerW + rng.int(0, 640)
  const left = rng.int(-400, 600)
  const top = rng.int(-300, 500)
  const height = rng.int(160, 820)
  const frame: Rect = { left, top, right: left + innerW + 2 * LAYOUT_PAD, bottom: top + height }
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
// verify the arrangement rules without depending on src/model/frameLayout.ts.

/**
 * Independent masonry oracle: plain port of `masonry` from
 * `docs/agent-canvas-layout-questions/make.cjs` with `pad` and `gap` as parameters,
 * plus rule Y8's single-column span ignore (`span` clamped to 1 when `columns === 1`).
 */
export function referenceMasonry(
  frame: Rect,
  columns: number,
  pieces: readonly LayoutPiece[],
  fit: Fit,
  pad = LAYOUT_PAD,
  gap = LAYOUT_GAP,
): Placed[] {
  const x0 = frame.left + pad
  const y0 = frame.top + pad
  const innerW = frame.right - frame.left - 2 * pad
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
  frame: Rect,
  rowHeight: number,
  pieces: readonly LayoutPiece[],
  pad = LAYOUT_PAD,
  gap = LAYOUT_GAP,
): Placed[] {
  if (pieces.length === 0) return []
  const x0 = frame.left + pad
  const y0 = frame.top + pad
  const W = frame.right - frame.left - 2 * pad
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
