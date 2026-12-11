import type { Fit, LayoutFrame, LayoutPiece, LayoutSettings } from './frameLayout.ts'
import type { Size } from './viewport.ts'
import { createRng } from './opsRules.testkit.ts'

/** Layout constants restated so grid tests and their independent reference do not read engine internals. */
export const GRID_REFERENCE_PAD = 16
export const GRID_REFERENCE_GAP = 12
export const GRID_REFERENCE_MIN_SLOT = 120

const ASPECT_POOL = [0.4, 0.5, 0.6, 0.75, 0.85, 1, 1.2, 1.33, 1.5, 1.78, 2, 2.5, 3] as const

export interface FitCall {
  id: string
  width: number
  height: number | undefined
}

export interface RecordedFit {
  fit: Fit
  calls: FitCall[]
  callsFor(id: string): FitCall[]
}

export interface GenerateGridSceneOptions {
  columns?: number
  minPieces?: number
  maxPieces?: number
  allowSpan?: boolean
  /**
   * `'mixed'` (default): spans frames wide enough for all columns, frames showing fewer columns
   * than set, and frames narrower than one slot.
   */
  width?: 'mixed' | 'fits' | 'narrow' | 'subSlot'
  withRandomColumns?: boolean
}

export interface GeneratedGridScene {
  seed: number
  frame: LayoutFrame
  settings: LayoutSettings
  pieces: LayoutPiece[]
  fit: Fit
  /** Extra height added below a fitted picture for captioned pieces in this scene. */
  captionHeights: ReadonlyMap<string, number>
}

/**
 * Largest rectangle of `aspect` (width / height) that fits inside `maxWidth` by `maxHeight`.
 * Non-positive or non-finite aspect counts as 1 (rule G9).
 */
export function fitInside(aspect: number, maxWidth: number, maxHeight: number): Size {
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 1
  if (maxWidth / a <= maxHeight) return { width: maxWidth, height: maxWidth / a }
  return { width: maxHeight * a, height: maxHeight }
}

/** Wraps a `Fit` function and records every call's arguments. */
export function makeRecordingFit(inner: Fit): RecordedFit {
  const calls: FitCall[] = []
  const fit: Fit = (id, width, height) => {
    calls.push({ id, width, height })
    return inner(id, width, height)
  }
  return {
    fit,
    calls,
    callsFor: (id) => calls.filter((c) => c.id === id),
  }
}

export interface GridFitTableOptions {
  textHeights?: Readonly<Record<string, number | ((width: number) => number)>>
  captions?: Readonly<Record<string, number>>
  overrides?: Readonly<Record<string, (width: number, height?: number) => Size>>
}

/**
 * Table-driven `Fit` for worked grid fixtures.
 * - `overrides[id]` wins when present.
 * - Text cards (`flows: true`) return `{ width, height }` from `textHeights[id]` (or `width / aspect`).
 * - Pictures (`!flows`) fit their aspect inside `(width, height)` when `height` is given (adding
 *   `captions[id]` when present), or scale to `width` alone if `height` is absent.
 */
export function makeGridFit(pieces: readonly LayoutPiece[], options: GridFitTableOptions = {}): Fit {
  const byId = new Map(pieces.map((p) => [p.id, p]))
  return (id, width, height) => {
    const override = options.overrides?.[id]
    if (override) return override(width, height)
    const piece = byId.get(id)
    if (!piece) throw new Error(`gridFit: unknown piece id "${id}"`)
    if (piece.flows) {
      const entry = options.textHeights?.[id]
      const h = typeof entry === 'function' ? entry(width) : (entry ?? width / piece.aspect)
      return { width, height: h }
    }
    const base = height !== undefined ? fitInside(piece.aspect, width, height) : { width, height: width / piece.aspect }
    const caption = options.captions?.[id] ?? 0
    return { width: base.width, height: base.height + caption }
  }
}

interface TextCardSpec {
  kind: 'text'
  contentArea: number
  lineHeight: number
  padY: number
  padX: number
}

interface PictureSpec {
  kind: 'picture'
  aspect: number
  captionHeight: number
}

/**
 * Deterministic generator of grid scenes (1 to 6 columns, wide enough and too narrow frames,
 * 0 to 40 pieces mixing pictures, captioned pictures, wrapped text cards, and `span: 2`).
 */
export function generateGridScene(seed: number, options: GenerateGridSceneOptions = {}): GeneratedGridScene {
  const rng = createRng(seed ^ 0x2f6e2b)
  const columns = options.columns ?? rng.int(1, 6)
  const minPieces = options.minPieces ?? 0
  const maxPieces = options.maxPieces ?? 40

  let count: number
  if (seed === 1 && minPieces === 0) count = 0
  else if (seed === 2 && minPieces <= 1 && maxPieces >= 1) count = 1
  else if (seed === 3 && maxPieces >= 40) count = 40
  else count = rng.int(minPieces, maxPieces)

  const needed = columns * GRID_REFERENCE_MIN_SLOT + (columns - 1) * GRID_REFERENCE_GAP
  let widthMode = options.width ?? 'mixed'
  if (widthMode === 'mixed') {
    const pick = rng.next()
    if (pick < 0.15) widthMode = 'subSlot'
    else if (pick < 0.4 && columns > 1) widthMode = 'narrow'
    else widthMode = 'fits'
  }

  let frameWidth: number
  if (widthMode === 'subSlot') {
    // Narrower than one slot (inside < 120, i.e., frame width < 152): includes 0 and boundary 151.
    frameWidth = rng.chance(0.2) ? rng.pick([0, 24, 100, 151]) : rng.int(0, 2 * GRID_REFERENCE_PAD + GRID_REFERENCE_MIN_SLOT - 1)
  } else if (widthMode === 'narrow') {
    const innerMin = columns > 1 ? GRID_REFERENCE_MIN_SLOT : 0
    const innerMax = Math.max(innerMin, needed - 1)
    frameWidth = 2 * GRID_REFERENCE_PAD + rng.int(innerMin, innerMax)
  } else {
    frameWidth = 2 * GRID_REFERENCE_PAD + needed + rng.int(0, 620)
  }

  const frame: LayoutFrame = {
    left: rng.int(-400, 600),
    top: rng.int(-300, 500),
    width: frameWidth,
    height: rng.int(160, 820),
  }
  const settings: LayoutSettings = { layout: 'grid', columns, rowHeight: rng.int(80, 240) }

  const allowSpan = options.allowSpan ?? true
  const specs = new Map<string, TextCardSpec | PictureSpec>()
  const captionHeights = new Map<string, number>()

  const pieces: LayoutPiece[] = Array.from({ length: count }, (_, i) => {
    const id = `g${i}`
    const aspect = rng.chance(0.5) ? rng.pick(ASPECT_POOL) : Math.round((0.35 + rng.next() * 2.8) * 20) / 20
    const span = allowSpan && rng.chance(0.22) ? (2 as const) : undefined
    const isText = rng.chance(0.32)
    const piece: LayoutPiece = {
      id,
      aspect,
      ...(span ? { span } : {}),
      ...(isText ? { flows: true as const } : {}),
    }
    if (options.withRandomColumns && rng.chance(0.65)) {
      piece.column = rng.chance(0.8) ? rng.int(0, columns - 1) : rng.pick([-1, columns, columns + 4, 0.5])
    }

    if (isText) {
      // Mix short notes (< cell) and tall notes (> cell) whose height steps with slot width.
      const tall = rng.chance(0.55)
      specs.set(id, {
        kind: 'text',
        contentArea: tall ? rng.int(900, 3200) : rng.int(80, 420),
        lineHeight: rng.pick([18, 20, 24]),
        padY: rng.pick([12, 16, 24]),
        padX: 20,
      })
    } else {
      const captionHeight = rng.chance(0.28) ? rng.int(18, 64) : 0
      if (captionHeight > 0) captionHeights.set(id, captionHeight)
      specs.set(id, { kind: 'picture', aspect, captionHeight })
    }
    return piece
  })

  const fit: Fit = (id, width, height) => {
    const spec = specs.get(id)
    if (!spec) throw new Error(`generatedGridFit: unknown piece id "${id}"`)
    if (spec.kind === 'text') {
      const usable = Math.max(24, width - spec.padX)
      const lines = Math.max(1, Math.ceil(spec.contentArea / usable))
      return { width, height: lines * spec.lineHeight + spec.padY }
    }
    const base = height !== undefined ? fitInside(spec.aspect, width, height) : { width, height: width / spec.aspect }
    return { width: base.width, height: base.height + spec.captionHeight }
  }

  return { seed, frame, settings, pieces, fit, captionHeights }
}
