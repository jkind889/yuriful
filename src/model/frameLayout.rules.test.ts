/**
 * Rule tests for Step 8a: pure frame layout engine (docs/agent-canvas-slice-8-plan.md,
 * rules Y5 to Y15; spec section 9 rules 56-61 and section 9.1 rules F1-F7).
 * Written before the implementation.
 */
import { describe, expect, it } from 'vitest'
import {
  LAYOUT_GAP,
  LAYOUT_MIN_SLOT,
  LAYOUT_PAD,
  arrange,
  fitTilted,
  indexAt,
  reachOf,
  spanFromWidth,
} from './frameLayout.ts'
import type { Fit, FrameLayout, LayoutPiece, LayoutSettings, Placed } from './frameLayout.ts'
import {
  generateScene,
  makeAspectFit,
  makeTableFit,
  referenceMasonry,
  referenceRows,
} from './frameLayout.testkit.ts'
import type { SupportedLayout } from './frameLayout.testkit.ts'
import { createRng } from './opsRules.testkit.ts'
import type { Rect } from './viewport.ts'

const EPS = 1e-9
const SEEDS = 200
const SUPPORTED_LAYOUTS: readonly SupportedLayout[] = ['column', 'masonry', 'rows']

function expectPlacedClose(actual: readonly Placed[], expected: readonly Placed[], context: string): void {
  expect(actual.length, `${context}: count`).toBe(expected.length)
  for (let i = 0; i < expected.length; i++) {
    const a = actual[i]!
    const e = expected[i]!
    expect(a.id, `${context}[${i}].id`).toBe(e.id)
    expect(a.left, `${context}[${i}] (${e.id}).left`).toBeCloseTo(e.left, 9)
    expect(a.top, `${context}[${i}] (${e.id}).top`).toBeCloseTo(e.top, 9)
    expect(a.width, `${context}[${i}] (${e.id}).width`).toBeCloseTo(e.width, 9)
    expect(a.height, `${context}[${i}] (${e.id}).height`).toBeCloseTo(e.height, 9)
  }
}

function expectPlacedBitIdentical(actual: readonly Placed[], expected: readonly Placed[], context: string): void {
  expect(actual.length, `${context}: count`).toBe(expected.length)
  for (let i = 0; i < expected.length; i++) {
    const a = actual[i]!
    const e = expected[i]!
    expect(a.id, `${context}[${i}].id`).toBe(e.id)
    expect(a.left, `${context}[${i}].left`).toBe(e.left)
    expect(a.top, `${context}[${i}].top`).toBe(e.top)
    expect(a.width, `${context}[${i}].width`).toBe(e.width)
    expect(a.height, `${context}[${i}].height`).toBe(e.height)
  }
}

/**
 * Axis-aligned separation between two places: positive when disjoint along at least one axis,
 * negative when overlapping.
 */
function boxSeparation(a: Placed, b: Placed): number {
  const sepX = Math.max(a.left - (b.left + b.width), b.left - (a.left + a.width))
  const sepY = Math.max(a.top - (b.top + b.height), b.top - (a.top + a.height))
  return Math.max(sepX, sepY)
}

function groupIntoRows(placed: readonly Placed[]): Placed[][] {
  const rows: Placed[][] = []
  for (const p of placed) {
    const current = rows[rows.length - 1]
    if (!current || Math.abs(p.top - current[0]!.top) > EPS) rows.push([p])
    else current.push(p)
  }
  return rows
}

// ---- Y5: one pure function arranges a frame -------------------------------------------------

describe('Y5: one pure function arranges a frame', () => {
  it('Y5: arrange returns one placed rectangle per piece in input order and never mutates its inputs', () => {
    const frame: Rect = { left: 40, top: 60, right: 440, bottom: 380 }
    const pieces: LayoutPiece[] = [
      { id: 'first', aspect: 1.5 },
      { id: 'second', aspect: 0.75, span: 2 },
      { id: 'third', aspect: 1.2 },
      { id: 'fourth', aspect: 1.0 },
    ]
    const fit = makeAspectFit(pieces)
    for (const layout of SUPPORTED_LAYOUTS) {
      const settings: LayoutSettings = { layout, columns: 3, rowHeight: 120 }
      const frameBefore = structuredClone(frame)
      const settingsBefore = structuredClone(settings)
      const piecesBefore = structuredClone(pieces)

      const placed = arrange(frame, settings, pieces, fit)

      expect(placed.map((p) => p.id), layout).toEqual(['first', 'second', 'third', 'fourth'])
      expect(frame, `${layout}: frame`).toEqual(frameBefore)
      expect(settings, `${layout}: settings`).toEqual(settingsBefore)
      expect(pieces, `${layout}: pieces`).toEqual(piecesBefore)
    }
  })

  it('Y5: column and masonry take heights from fit even when heights do not follow aspect (wrapped text)', () => {
    const frame: Rect = { left: 0, top: 0, right: 344, bottom: 400 }
    const pieces: LayoutPiece[] = [
      { id: 'short-note', aspect: 0.5 },
      { id: 'tall-note', aspect: 4.0 },
    ]
    const fit = makeTableFit({
      'short-note': () => 42,
      'tall-note': () => 235,
    })

    const colPlaced = arrange(frame, { layout: 'column', columns: 2, rowHeight: 120 }, pieces, fit)
    expect(colPlaced.map((p) => p.height)).toEqual([42, 235])

    const masPlaced = arrange(frame, { layout: 'masonry', columns: 2, rowHeight: 120 }, pieces, fit)
    expect(masPlaced.map((p) => p.height)).toEqual([42, 235])
  })
})

// ---- Y6: inside edge and gaps ---------------------------------------------------------------

describe('Y6: inside edge and gaps', () => {
  it('Y6: column places start LAYOUT_PAD (16) inside left, top and right edges and sit LAYOUT_GAP (12) apart', () => {
    expect(LAYOUT_PAD).toBe(16)
    expect(LAYOUT_GAP).toBe(12)
    // Negative frame origin verifies board-coordinate placement, not frame-local coordinates.
    const frame: Rect = { left: -120, top: -80, right: 212, bottom: 300 }
    const innerLeft = frame.left + 16
    const innerTop = frame.top + 16
    const innerRight = frame.right - 16
    const innerW = innerRight - innerLeft // 300
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 2 },
      { id: 'b', aspect: 1.5 },
      { id: 'c', aspect: 3 },
    ]
    const placed = arrange(frame, { layout: 'column', columns: 1, rowHeight: 120 }, pieces, makeAspectFit(pieces))

    expectPlacedClose(
      placed,
      [
        { id: 'a', left: innerLeft, top: innerTop, width: innerW, height: 150 },
        { id: 'b', left: innerLeft, top: innerTop + 150 + 12, width: innerW, height: 200 },
        { id: 'c', left: innerLeft, top: innerTop + 150 + 12 + 200 + 12, width: innerW, height: 100 },
      ],
      'Y6 column',
    )
    for (const p of placed) {
      expect(p.left).toBe(innerLeft)
      expect(p.left + p.width).toBe(innerRight)
    }
  })

  it('Y6: masonry places start LAYOUT_PAD inside left, top and right edges with LAYOUT_GAP between columns and stacked items', () => {
    // innerW = 3 * 100 + 2 * 12 = 324 -> frame width = 324 + 32 = 356
    const frame: Rect = { left: -50, top: 30, right: 306, bottom: 400 }
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 1 },
      { id: 'b', aspect: 2 },
      { id: 'c', aspect: 1 },
      { id: 'd', aspect: 1 },
    ]
    const placed = arrange(frame, { layout: 'masonry', columns: 3, rowHeight: 120 }, pieces, makeAspectFit(pieces))

    expectPlacedClose(
      placed,
      [
        { id: 'a', left: -34, top: 46, width: 100, height: 100 },
        { id: 'b', left: 78, top: 46, width: 100, height: 50 },
        { id: 'c', left: 190, top: 46, width: 100, height: 100 },
        { id: 'd', left: 78, top: 46 + 50 + 12, width: 100, height: 100 },
      ],
      'Y6 masonry',
    )
    expect(placed[0]!.left).toBe(frame.left + LAYOUT_PAD)
    expect(placed[2]!.left + placed[2]!.width).toBe(frame.right - LAYOUT_PAD)
    expect(placed[1]!.left - (placed[0]!.left + placed[0]!.width)).toBe(LAYOUT_GAP)
    expect(placed[2]!.left - (placed[1]!.left + placed[1]!.width)).toBe(LAYOUT_GAP)
    expect(placed[3]!.top - (placed[1]!.top + placed[1]!.height)).toBe(LAYOUT_GAP)
  })

  it('Y6: rows places start LAYOUT_PAD inside left, top and right edges with LAYOUT_GAP within and between rows', () => {
    // innerW = 312 -> frame width = 344. At rowHeight 100: two 1.5-aspect pieces have natural width 150 + 12 + 150 = 312 (exact).
    const frame: Rect = { left: -20, top: -10, right: 324, bottom: 400 }
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 1.5 },
      { id: 'b', aspect: 1.5 },
      { id: 'c', aspect: 2 },
    ]
    const placed = arrange(frame, { layout: 'rows', columns: 3, rowHeight: 100 }, pieces, makeAspectFit(pieces))

    expectPlacedClose(
      placed,
      [
        { id: 'a', left: -4, top: 6, width: 150, height: 100 },
        { id: 'b', left: -4 + 150 + 12, top: 6, width: 150, height: 100 },
        { id: 'c', left: -4, top: 6 + 100 + 12, width: 312, height: 156 },
      ],
      'Y6 rows',
    )
    expect(placed[0]!.left).toBe(frame.left + LAYOUT_PAD)
    expect(placed[1]!.left + placed[1]!.width).toBeCloseTo(frame.right - LAYOUT_PAD, 9)
    expect(placed[1]!.left - (placed[0]!.left + placed[0]!.width)).toBeCloseTo(LAYOUT_GAP, 9)
    expect(placed[2]!.top - (placed[0]!.top + placed[0]!.height)).toBeCloseTo(LAYOUT_GAP, 9)
  })
})

// ---- Y7: Column -----------------------------------------------------------------------------

describe('Y7: column layout', () => {
  const frame: Rect = { left: 100, top: 50, right: 432, bottom: 400 } // innerW = 300
  const settings: LayoutSettings = { layout: 'column', columns: 3, rowHeight: 120 }

  it('Y7: column returns an empty list for an empty frame', () => {
    expect(arrange(frame, settings, [], makeAspectFit([]))).toEqual([])
  })

  it('Y7: column places a single piece at the full inside width and inside top-left', () => {
    const pieces: LayoutPiece[] = [{ id: 'only', aspect: 1.5 }]
    const placed = arrange(frame, settings, pieces, makeAspectFit(pieces))
    expectPlacedClose(placed, [{ id: 'only', left: 116, top: 66, width: 300, height: 200 }], 'Y7 single')
  })

  it('Y7: column stacks pieces top to bottom in order at full inside width and ignores span: 2', () => {
    const pieces: LayoutPiece[] = [
      { id: 'p1', aspect: 2, span: 2 },
      { id: 'p2', aspect: 1 },
      { id: 'p3', aspect: 3, span: 2 },
    ]
    const fit = makeTableFit({
      p1: (w) => w / 2,
      p2: () => 85, // wrapped text card height independent of aspect
      p3: (w) => w / 3,
    })
    const placed = arrange(frame, settings, pieces, fit)
    expectPlacedClose(
      placed,
      [
        { id: 'p1', left: 116, top: 66, width: 300, height: 150 },
        { id: 'p2', left: 116, top: 66 + 150 + 12, width: 300, height: 85 },
        { id: 'p3', left: 116, top: 66 + 150 + 12 + 85 + 12, width: 300, height: 100 },
      ],
      'Y7 stack',
    )
  })

  it('Y7: fixture from make.cjs Q3 Option B — column frame with mixed photos and a text card running past the bottom edge', () => {
    // Question 3, Option B (make.cjs scaled 2x into board units: PAD 8->16, gap 6->12, fw 96->192, innerW 80->160).
    const innerW = 160
    const h0 = innerW / 1.8
    const h1 = innerW / 1.3
    const h2 = 48 // 2x make.cjs's text card height of 24
    const h3 = innerW / 1.5
    const y0 = 40 + LAYOUT_PAD
    const y1 = y0 + h0 + LAYOUT_GAP
    const y2 = y1 + h1 + LAYOUT_GAP
    const y3 = y2 + h2 + LAYOUT_GAP
    const setBottom = y2 + h2 + LAYOUT_PAD
    const q3Frame: Rect = { left: 80, top: 40, right: 80 + 192, bottom: setBottom }
    const pieces: LayoutPiece[] = [
      { id: 'A', aspect: 1.8 },
      { id: 'B', aspect: 1.3 },
      { id: 'note', aspect: innerW / h2 },
      { id: 'C', aspect: 1.5 },
    ]
    const fit = makeTableFit({
      A: (w) => w / 1.8,
      B: (w) => w / 1.3,
      note: () => h2,
      C: (w) => w / 1.5,
    })

    const placed = arrange(q3Frame, { layout: 'column', columns: 1, rowHeight: 120 }, pieces, fit)
    expectPlacedClose(
      placed,
      [
        { id: 'A', left: 96, top: y0, width: innerW, height: h0 },
        { id: 'B', left: 96, top: y1, width: innerW, height: h1 },
        { id: 'note', left: 96, top: y2, width: innerW, height: h2 },
        { id: 'C', left: 96, top: y3, width: innerW, height: h3 },
      ],
      'Q3 Option B',
    )
    // The 4th item runs past the frame's bottom edge (spec F3).
    expect(placed[3]!.top + placed[3]!.height).toBeGreaterThan(q3Frame.bottom)
  })
})

// ---- Y8: Masonry ----------------------------------------------------------------------------

describe('Y8: masonry layout', () => {
  it('Y8: masonry returns an empty list for an empty frame', () => {
    const frame: Rect = { left: 0, top: 0, right: 400, bottom: 300 }
    expect(arrange(frame, { layout: 'masonry', columns: 3, rowHeight: 120 }, [], makeAspectFit([]))).toEqual([])
  })

  it('Y8: each piece goes to the shortest column, and the leftmost column on a tie', () => {
    // 3 columns of width 100: innerW = 324, frame width = 356
    const frame: Rect = { left: 20, top: 10, right: 376, bottom: 400 }
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 1 }, // col 0 (tie 0=0=0 -> leftmost 0), h=100 -> hs=[112, 0, 0]
      { id: 'b', aspect: 1 }, // col 1 (tie 0=0 -> leftmost 1), h=100 -> hs=[112, 112, 0]
      { id: 'c', aspect: 0.5 }, // col 2, h=200 -> hs=[112, 112, 212]
      { id: 'd', aspect: 2 }, // col 0 (tie 112=112 -> leftmost 0), h=50 -> hs=[174, 112, 212]
      { id: 'e', aspect: 1 }, // col 1 (shortest 112), h=100 -> hs=[174, 224, 212]
    ]
    const placed = arrange(frame, { layout: 'masonry', columns: 3, rowHeight: 120 }, pieces, makeAspectFit(pieces))
    const expected: Placed[] = [
      { id: 'a', left: 36, top: 26, width: 100, height: 100 },
      { id: 'b', left: 148, top: 26, width: 100, height: 100 },
      { id: 'c', left: 260, top: 26, width: 100, height: 200 },
      { id: 'd', left: 36, top: 138, width: 100, height: 50 },
      { id: 'e', left: 148, top: 138, width: 100, height: 100 },
    ]
    expectPlacedClose(placed, expected, 'Y8 shortest & leftmost tie')
    expectPlacedClose(placed, referenceMasonry(frame, 3, pieces, makeAspectFit(pieces)), 'Y8 vs oracle')
  })

  it('Y8: a piece that spans two columns goes to the pair whose taller side is lowest, leftmost pair on a tie, and both columns continue under it', () => {
    // 4 columns of width 100: innerW = 4 * 100 + 3 * 12 = 436 -> frame width = 468
    const frame: Rect = { left: 0, top: 0, right: 468, bottom: 600 }
    const pieces: LayoutPiece[] = [
      { id: 'c0', aspect: 1 }, // col 0, h=100 -> hs=[112, 0, 0, 0]
      { id: 'c1', aspect: 0.5 }, // col 1, h=200 -> hs=[112, 212, 0, 0]
      { id: 'c2', aspect: 2 }, // col 2, h=50 -> hs=[112, 212, 62, 0]
      { id: 'c3', aspect: 1 }, // col 3, h=100 -> hs=[112, 212, 62, 112]
      // Pairs' taller sides: (0,1)=212, (1,2)=212, (2,3)=112 -> pair (2,3) wins at y=112!
      // Width = 2*100 + 12 = 212, height = 212 / 2 = 106 -> hs=[112, 212, 230, 230]
      { id: 'wide1', aspect: 2, span: 2 },
      // Next single piece goes to col 0 (112), h=100 -> hs=[224, 212, 230, 230]
      { id: 'under0', aspect: 1 },
      // Next single piece goes to col 1 (212), h=100 -> hs=[224, 324, 230, 230]
      { id: 'under1', aspect: 1 },
      // Now col 0 is 224, col 2 and col 3 are tied at 230. Fill col 0 by 100 -> hs=[336, 324, 230, 230]
      { id: 'fill0', aspect: 1 },
      // Now both columns under wide1 (col 2 and col 3) continue under it at y=230, leftmost first:
      { id: 'underWideL', aspect: 1 },
      { id: 'underWideR', aspect: 1 },
    ]
    const fit = makeAspectFit(pieces)
    const placed = arrange(frame, { layout: 'masonry', columns: 4, rowHeight: 120 }, pieces, fit)
    const expected: Placed[] = [
      { id: 'c0', left: 16, top: 16, width: 100, height: 100 },
      { id: 'c1', left: 128, top: 16, width: 100, height: 200 },
      { id: 'c2', left: 240, top: 16, width: 100, height: 50 },
      { id: 'c3', left: 352, top: 16, width: 100, height: 100 },
      { id: 'wide1', left: 240, top: 128, width: 212, height: 106 },
      { id: 'under0', left: 16, top: 128, width: 100, height: 100 },
      { id: 'under1', left: 128, top: 228, width: 100, height: 100 },
      { id: 'fill0', left: 16, top: 240, width: 100, height: 100 },
      { id: 'underWideL', left: 240, top: 246, width: 100, height: 100 },
      { id: 'underWideR', left: 352, top: 246, width: 100, height: 100 },
    ]
    expectPlacedClose(placed, expected, 'Y8 span 2 pair & continuation')
    expectPlacedClose(placed, referenceMasonry(frame, 4, pieces, fit), 'Y8 span 2 vs oracle')

    // Tie between two pairs: hs=[100, 100, 100] -> pair (0,1) and pair (1,2) tie, leftmost pair (0,1) wins.
    const tieFrame: Rect = { left: 0, top: 0, right: 356, bottom: 500 } // 3 cols of 100
    const tiePieces: LayoutPiece[] = [
      { id: 't0', aspect: 1 },
      { id: 't1', aspect: 1 },
      { id: 't2', aspect: 1 },
      { id: 'twide', aspect: 2, span: 2 },
    ]
    const tiePlaced = arrange(tieFrame, { layout: 'masonry', columns: 3, rowHeight: 120 }, tiePieces, makeAspectFit(tiePieces))
    expect(tiePlaced[3]!.left).toBeCloseTo(16, 9)
    expect(tiePlaced[3]!.top).toBeCloseTo(16 + 100 + 12, 9)
    expect(tiePlaced[3]!.width).toBeCloseTo(212, 9)
  })

  it('Y8: span: 2 is ignored when the frame has one column', () => {
    const frame: Rect = { left: 10, top: 20, right: 242, bottom: 400 } // innerW = 200
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 2, span: 2 },
      { id: 'b', aspect: 1, span: 2 },
    ]
    const fit = makeAspectFit(pieces)
    const placed = arrange(frame, { layout: 'masonry', columns: 1, rowHeight: 120 }, pieces, fit)
    expectPlacedClose(
      placed,
      [
        { id: 'a', left: 26, top: 36, width: 200, height: 100 },
        { id: 'b', left: 26, top: 36 + 100 + 12, width: 200, height: 200 },
      ],
      'Y8 1-column ignores span',
    )
    expectPlacedClose(placed, referenceMasonry(frame, 1, pieces, fit), 'Y8 1-column vs oracle')
  })

  it('Y8: fixture from make.cjs Q1 Option A — tilted photo in a 3-column masonry frame takes its tilted bounding box', () => {
    // Question 1, Option A (make.cjs scaled 2x into board units: fx 14->28, fy 20->40, fw 200->400, PAD 8->16, gap 6->12).
    const frame: Rect = { left: 28, top: 40, right: 428, bottom: 500 }
    const x0 = 28 + LAYOUT_PAD
    const y0 = 40 + LAYOUT_PAD
    const colW = (400 - 2 * LAYOUT_PAD - 2 * LAYOUT_GAP) / 3
    const rad = (12 * Math.PI) / 180
    const tiltedW = colW / (Math.cos(rad) + Math.sin(rad) / 1.4)
    const tiltedH = tiltedW / 1.4
    const tiltedBoxH = tiltedW * Math.sin(rad) + tiltedH * Math.cos(rad)

    const pieces: LayoutPiece[] = [
      { id: 'A', aspect: 0.8 },
      { id: 'B', aspect: 1.3 },
      { id: 'C', aspect: 1.0 },
      { id: 'D', aspect: 1.4 }, // tilted -12°
      { id: 'E', aspect: 0.75 },
      { id: 'F', aspect: 1.2 },
    ]
    const fit = makeTableFit({
      A: (w) => w / 0.8,
      B: (w) => w / 1.3,
      C: (w) => w / 1.0,
      D: (w) => {
        const iw = w / (Math.cos(rad) + Math.sin(rad) / 1.4)
        return iw * Math.sin(rad) + (iw / 1.4) * Math.cos(rad)
      },
      E: (w) => w / 0.75,
      F: (w) => w / 1.2,
    })

    const hA = colW / 0.8
    const hB = colW / 1.3
    const hC = colW / 1.0
    const hE = colW / 0.75
    const hF = colW / 1.2
    const expected: Placed[] = [
      { id: 'A', left: x0, top: y0, width: colW, height: hA },
      { id: 'B', left: x0 + colW + LAYOUT_GAP, top: y0, width: colW, height: hB },
      { id: 'C', left: x0 + 2 * (colW + LAYOUT_GAP), top: y0, width: colW, height: hC },
      { id: 'D', left: x0 + colW + LAYOUT_GAP, top: y0 + hB + LAYOUT_GAP, width: colW, height: tiltedBoxH },
      { id: 'E', left: x0 + 2 * (colW + LAYOUT_GAP), top: y0 + hC + LAYOUT_GAP, width: colW, height: hE },
      { id: 'F', left: x0, top: y0 + hA + LAYOUT_GAP, width: colW, height: hF },
    ]

    const placed = arrange(frame, { layout: 'masonry', columns: 3, rowHeight: 120 }, pieces, fit)
    expectPlacedClose(placed, expected, 'Q1 Option A exact')
    expectPlacedClose(placed, referenceMasonry(frame, 3, pieces, fit), 'Q1 Option A vs oracle')
  })

  it('Y8: fixture from make.cjs Q2 Option A — text card re-wrapped to column width in a 3-column masonry frame', () => {
    // Question 2, Option A (make.cjs scaled 2x into board units: fw 200->400, natW 150->300, lh 7->14, PAD 8->16, gap 6->12).
    const frame: Rect = { left: 28, top: 40, right: 428, bottom: 500 }
    const x0 = 28 + LAYOUT_PAD
    const y0 = 40 + LAYOUT_PAD
    const colW = (400 - 2 * LAYOUT_PAD - 2 * LAYOUT_GAP) / 3
    const linesAt = (w: number) => Math.ceil(((3 - 0.4) * (300 - 24)) / (w - 24))
    const textH = linesAt(colW) * 14 + 12

    const pieces: LayoutPiece[] = [
      { id: 'A', aspect: 0.8 },
      { id: 'B', aspect: 1.3 },
      { id: 'note', aspect: 300 / (3 * 14 + 12) },
      { id: 'C', aspect: 1.0 },
      { id: 'D', aspect: 0.75 },
      { id: 'E', aspect: 1.2 },
    ]
    const fit = makeTableFit({
      A: (w) => w / 0.8,
      B: (w) => w / 1.3,
      note: (w) => linesAt(w) * 14 + 12,
      C: (w) => w / 1.0,
      D: (w) => w / 0.75,
      E: (w) => w / 1.2,
    })

    const hA = colW / 0.8
    const hB = colW / 1.3
    const hC = colW / 1.0
    const hD = colW / 0.75
    const hE = colW / 1.2
    const expected: Placed[] = [
      { id: 'A', left: x0, top: y0, width: colW, height: hA },
      { id: 'B', left: x0 + colW + LAYOUT_GAP, top: y0, width: colW, height: hB },
      { id: 'note', left: x0 + 2 * (colW + LAYOUT_GAP), top: y0, width: colW, height: textH },
      { id: 'C', left: x0 + colW + LAYOUT_GAP, top: y0 + hB + LAYOUT_GAP, width: colW, height: hC },
      { id: 'D', left: x0 + 2 * (colW + LAYOUT_GAP), top: y0 + textH + LAYOUT_GAP, width: colW, height: hD },
      { id: 'E', left: x0, top: y0 + hA + LAYOUT_GAP, width: colW, height: hE },
    ]

    const placed = arrange(frame, { layout: 'masonry', columns: 3, rowHeight: 120 }, pieces, fit)
    expectPlacedClose(placed, expected, 'Q2 Option A exact')
    expectPlacedClose(placed, referenceMasonry(frame, 3, pieces, fit), 'Q2 Option A vs oracle')
  })

  it('Y8: fixture from make.cjs Q4 Option A — Sleeves closes up and Inner opens a slot for photo B in 2-column masonry', () => {
    // Question 4, Option A rebuilt in board units: 2 columns, frame width 240 -> colW = (240 - 32 - 12) / 2 = 98.
    const sleevesFrame: Rect = { left: 16, top: 40, right: 256, bottom: 400 }
    const innerFrame: Rect = { left: 280, top: 40, right: 520, bottom: 400 }
    const colW = 98
    const settings: LayoutSettings = { layout: 'masonry', columns: 2, rowHeight: 120 }

    const sleevesAfter: LayoutPiece[] = [
      { id: 'A', aspect: 0.8 },
      { id: 'C', aspect: 1.0 },
      { id: 'D', aspect: 1.2 },
    ]
    const sleevesFit = makeAspectFit(sleevesAfter)
    const sleevesPlaced = arrange(sleevesFrame, settings, sleevesAfter, sleevesFit)
    expectPlacedClose(
      sleevesPlaced,
      [
        { id: 'A', left: 32, top: 56, width: colW, height: colW / 0.8 },
        { id: 'C', left: 32 + colW + 12, top: 56, width: colW, height: colW / 1.0 },
        { id: 'D', left: 32 + colW + 12, top: 56 + colW + 12, width: colW, height: colW / 1.2 },
      ],
      'Q4 Option A Sleeves',
    )
    expectPlacedClose(sleevesPlaced, referenceMasonry(sleevesFrame, 2, sleevesAfter, sleevesFit), 'Q4 Sleeves vs oracle')

    const innerWithSlot: LayoutPiece[] = [
      { id: 'E', aspect: 1.1 },
      { id: 'F', aspect: 0.7 },
      { id: 'B', aspect: 1.3 }, // inserted before G
      { id: 'G', aspect: 1.4 },
      { id: 'H', aspect: 0.9 },
    ]
    const innerFit = makeAspectFit(innerWithSlot)
    const innerPlaced = arrange(innerFrame, settings, innerWithSlot, innerFit)
    const hE = colW / 1.1
    const hF = colW / 0.7
    const hB = colW / 1.3
    const hG = colW / 1.4
    const hH = colW / 0.9
    expectPlacedClose(
      innerPlaced,
      [
        { id: 'E', left: 296, top: 56, width: colW, height: hE },
        { id: 'F', left: 296 + colW + 12, top: 56, width: colW, height: hF },
        { id: 'B', left: 296, top: 56 + hE + 12, width: colW, height: hB },
        { id: 'G', left: 296 + colW + 12, top: 56 + hF + 12, width: colW, height: hG },
        { id: 'H', left: 296, top: 56 + hE + 12 + hB + 12, width: colW, height: hH },
      ],
      'Q4 Option A Inner',
    )
    expectPlacedClose(innerPlaced, referenceMasonry(innerFrame, 2, innerWithSlot, innerFit), 'Q4 Inner vs oracle')
  })

  it('Y8: fixture from make.cjs Q7 Option B — photo B spans two columns and later photos flow under both', () => {
    // Question 7, Option B (make.cjs scaled 2x into board units: fx 14->28, fy 20->40, fw 200->400, PAD 8->16, gap 6->12).
    const frame: Rect = { left: 28, top: 40, right: 428, bottom: 500 }
    const x0 = 28 + LAYOUT_PAD
    const y0 = 40 + LAYOUT_PAD
    const colW = (400 - 2 * LAYOUT_PAD - 2 * LAYOUT_GAP) / 3
    const spanW = colW * 2 + LAYOUT_GAP
    const pieces: LayoutPiece[] = [
      { id: 'A', aspect: 0.8 },
      { id: 'B', aspect: 1.3, span: 2 },
      { id: 'C', aspect: 1.0 },
      { id: 'D', aspect: 1.4 },
      { id: 'E', aspect: 0.75 },
      { id: 'F', aspect: 1.2 },
    ]
    const fit = makeAspectFit(pieces)
    const hA = colW / 0.8
    const hB = spanW / 1.3
    const hC = colW / 1.0
    const hD = colW / 1.4
    const hE = colW / 0.75
    const hF = colW / 1.2

    const expected: Placed[] = [
      { id: 'A', left: x0, top: y0, width: colW, height: hA },
      { id: 'B', left: x0 + colW + LAYOUT_GAP, top: y0, width: spanW, height: hB },
      { id: 'C', left: x0, top: y0 + hA + LAYOUT_GAP, width: colW, height: hC },
      { id: 'D', left: x0 + colW + LAYOUT_GAP, top: y0 + hB + LAYOUT_GAP, width: colW, height: hD },
      { id: 'E', left: x0 + 2 * (colW + LAYOUT_GAP), top: y0 + hB + LAYOUT_GAP, width: colW, height: hE },
      { id: 'F', left: x0, top: y0 + hA + LAYOUT_GAP + hC + LAYOUT_GAP, width: colW, height: hF },
    ]

    const placed = arrange(frame, { layout: 'masonry', columns: 3, rowHeight: 120 }, pieces, fit)
    expectPlacedClose(placed, expected, 'Q7 Option B exact')
    expectPlacedClose(placed, referenceMasonry(frame, 3, pieces, fit), 'Q7 Option B vs oracle')
  })

  it('Y8: 200 seeded masonry scenes match the reference oracle for both aspect and wrapped-text fits', () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const scene = generateScene(seed, { layout: 'masonry' })
      const byAspect = arrange(scene.frame, scene.settings, scene.pieces, scene.aspectFit)
      const oracleAspect = referenceMasonry(scene.frame, scene.settings.columns, scene.pieces, scene.aspectFit)
      expectPlacedClose(byAspect, oracleAspect, `masonry seed ${seed} aspectFit`)

      const byWrapped = arrange(scene.frame, scene.settings, scene.pieces, scene.wrappedTextFit)
      const oracleWrapped = referenceMasonry(scene.frame, scene.settings.columns, scene.pieces, scene.wrappedTextFit)
      expectPlacedClose(byWrapped, oracleWrapped, `masonry seed ${seed} wrappedTextFit`)
    }
  })
})

// ---- Y9: Rows (spec F5) ---------------------------------------------------------------------

describe('Y9: justified rows layout (F5)', () => {
  it('Y9: rows returns an empty list for an empty frame', () => {
    const frame: Rect = { left: 0, top: 0, right: 400, bottom: 300 }
    expect(arrange(frame, { layout: 'rows', columns: 3, rowHeight: 120 }, [], makeAspectFit([]))).toEqual([])
  })

  it('Y9: a single piece fills the entire inside width by itself', () => {
    const frame: Rect = { left: 50, top: 30, right: 482, bottom: 400 } // innerW = 400
    const pieces: LayoutPiece[] = [{ id: 'solo', aspect: 2 }]
    const placed = arrange(frame, { layout: 'rows', columns: 3, rowHeight: 100 }, pieces, makeAspectFit(pieces))
    expectPlacedClose(placed, [{ id: 'solo', left: 66, top: 46, width: 400, height: 200 }], 'Y9 single')
  })

  it('Y9: a row closes on the piece that brings natural width to or past inside width, and every row including the last fills the width', () => {
    // innerW = 312, rowHeight = 100, gap = 12.
    // Row 0: a (1.5 -> 150) + gap (12) + b (1.5 -> 150) = 312 === innerW -> closes right at b!
    // Row 1: c (3.5 -> 350 >= 312) -> single wide piece closes its row immediately at height 312 / 3.5!
    // Row 2: d (1.0 -> 100) + gap (12) + e (1.0 -> 100) = 212 < 312 -> leftover last row stretched to 312 (each w=150, h=150)!
    const frame: Rect = { left: 0, top: 0, right: 344, bottom: 600 }
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 1.5 },
      { id: 'b', aspect: 1.5 },
      { id: 'c', aspect: 3.5 },
      { id: 'd', aspect: 1.0 },
      { id: 'e', aspect: 1.0 },
    ]
    const fit = makeAspectFit(pieces)
    const placed = arrange(frame, { layout: 'rows', columns: 3, rowHeight: 100 }, pieces, fit)
    const h1 = 312 / 3.5
    const expected: Placed[] = [
      { id: 'a', left: 16, top: 16, width: 150, height: 100 },
      { id: 'b', left: 16 + 150 + 12, top: 16, width: 150, height: 100 },
      { id: 'c', left: 16, top: 16 + 100 + 12, width: 312, height: h1 },
      { id: 'd', left: 16, top: 16 + 100 + 12 + h1 + 12, width: 150, height: 150 },
      { id: 'e', left: 16 + 150 + 12, top: 16 + 100 + 12 + h1 + 12, width: 150, height: 150 },
    ]
    expectPlacedClose(placed, expected, 'Y9 row breaks & stretched last row')
    expectPlacedClose(placed, referenceRows(frame, 100, pieces), 'Y9 vs oracle')

    // Just under W stays open: two pieces of aspect 1.49 give 149 + 12 + 149 = 310 < 312, so a third joins the same row!
    const underPieces: LayoutPiece[] = [
      { id: 'u1', aspect: 1.49 },
      { id: 'u2', aspect: 1.49 },
      { id: 'u3', aspect: 1.0 },
    ]
    const underPlaced = arrange(frame, { layout: 'rows', columns: 3, rowHeight: 100 }, underPieces, makeAspectFit(underPieces))
    expect(underPlaced[0]!.top).toBeCloseTo(underPlaced[2]!.top, 9)
    expect(underPlaced[2]!.left + underPlaced[2]!.width).toBeCloseTo(frame.right - LAYOUT_PAD, 9)
  })

  it('Y9: adding a piece at the end changes only the last row (and leaves all earlier rows untouched)', () => {
    const frame: Rect = { left: 32, top: 48, right: 32 + 473.6, bottom: 700 }
    const settings: LayoutSettings = { layout: 'rows', columns: 3, rowHeight: 120 }
    const base: LayoutPiece[] = [
      { id: 'A', aspect: 1.5 },
      { id: 'B', aspect: 0.75 },
      { id: 'C', aspect: 1.33 },
      { id: 'D', aspect: 1.0 },
      { id: 'E', aspect: 1.78 },
      { id: 'F', aspect: 0.8 },
      { id: 'G', aspect: 1.5 }, // single leftover on row 2
    ]
    const withOneMore: LayoutPiece[] = [...base, { id: 'H', aspect: 1.2 }]

    const before = arrange(frame, settings, base, makeAspectFit(base))
    const after = arrange(frame, settings, withOneMore, makeAspectFit(withOneMore))

    // Rows 0 and 1 (indices 0..5) are completely unchanged to the last bit.
    expectPlacedBitIdentical(after.slice(0, 6), before.slice(0, 6), 'Y9 earlier rows unchanged')
    // Piece G (on the last row) shrinks to share the last row with H.
    expect(after[6]!.width).toBeLessThan(before[6]!.width)
    expect(after[6]!.top).toBe(before[6]!.top)
    expect(after[7]!.top).toBe(after[6]!.top)
    expect(after[7]!.left + after[7]!.width).toBeCloseTo(frame.right - LAYOUT_PAD, 9)
  })

  it('Y9: rows sizes pieces from their aspect (spec F6) rather than wrapped-text fit heights, and ignores span: 2', () => {
    const frame: Rect = { left: 0, top: 0, right: 344, bottom: 400 } // innerW = 312
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 1.5, span: 2 },
      { id: 'b', aspect: 1.5, span: 2 },
    ]
    const divergingFit = makeTableFit({
      a: () => 999,
      b: () => 17,
    })
    const placed = arrange(frame, { layout: 'rows', columns: 2, rowHeight: 100 }, pieces, divergingFit)
    expectPlacedClose(
      placed,
      [
        { id: 'a', left: 16, top: 16, width: 150, height: 100 },
        { id: 'b', left: 16 + 150 + 12, top: 16, width: 150, height: 100 },
      ],
      'Y9 aspect driven',
    )
  })

  it('Y9: fixture from make.cjs Q5 Option B — seven photos in justified rows with the leftover last photo stretched', () => {
    // Question 5, Option B (make.cjs scaled 2.4x into board units: gap 5->12, target 50->120, W 184->441.6).
    const innerW = 441.6
    const frame: Rect = { left: 32, top: 48, right: 32 + innerW + 2 * LAYOUT_PAD, bottom: 700 }
    const x0 = 32 + LAYOUT_PAD
    const y0 = 48 + LAYOUT_PAD
    const aspects = [1.5, 0.75, 1.33, 1.0, 1.78, 0.8, 1.5]
    const pieces: LayoutPiece[] = aspects.map((aspect, i) => ({ id: String.fromCharCode(65 + i), aspect }))
    const fit = makeAspectFit(pieces)

    const h0 = (innerW - 2 * LAYOUT_GAP) / (1.5 + 0.75 + 1.33)
    const h1 = (innerW - 2 * LAYOUT_GAP) / (1.0 + 1.78 + 0.8)
    const h2 = innerW / 1.5
    const y1 = y0 + h0 + LAYOUT_GAP
    const y2 = y1 + h1 + LAYOUT_GAP

    const expected: Placed[] = [
      { id: 'A', left: x0, top: y0, width: 1.5 * h0, height: h0 },
      { id: 'B', left: x0 + 1.5 * h0 + LAYOUT_GAP, top: y0, width: 0.75 * h0, height: h0 },
      { id: 'C', left: x0 + 2.25 * h0 + 2 * LAYOUT_GAP, top: y0, width: 1.33 * h0, height: h0 },
      { id: 'D', left: x0, top: y1, width: 1.0 * h1, height: h1 },
      { id: 'E', left: x0 + 1.0 * h1 + LAYOUT_GAP, top: y1, width: 1.78 * h1, height: h1 },
      { id: 'F', left: x0 + 2.78 * h1 + 2 * LAYOUT_GAP, top: y1, width: 0.8 * h1, height: h1 },
      { id: 'G', left: x0, top: y2, width: innerW, height: h2 },
    ]

    const placed = arrange(frame, { layout: 'rows', columns: 3, rowHeight: 120 }, pieces, fit)
    expectPlacedClose(placed, expected, 'Q5 Option B exact')
    expectPlacedClose(placed, referenceRows(frame, 120, pieces), 'Q5 Option B vs oracle')
  })

  it('Y9: fixture from make.cjs Q6 Option A — text card as a tile in justified rows with stretched last row (F5 + F6)', () => {
    // Question 6, Option A (make.cjs scaled 2.4x into board units: W=441.6, target=120, gap=12),
    // combined with settled F5 (last row stretched; make.cjs Q6 was drawn before Q5 was settled).
    const innerW = 441.6
    const frame: Rect = { left: 32, top: 48, right: 32 + innerW + 2 * LAYOUT_PAD, bottom: 700 }
    const x0 = 32 + LAYOUT_PAD
    const y0 = 48 + LAYOUT_PAD
    const textAspect = 100 / (4 * 8 + 6) // 100 / 38 from make.cjs Q6
    const pieces: LayoutPiece[] = [
      { id: 'A', aspect: 1.5 },
      { id: 'B', aspect: 0.75 },
      { id: 'C', aspect: 1.33 },
      { id: 'note', aspect: textAspect },
      { id: 'D', aspect: 1.0 },
      { id: 'E', aspect: 1.78 },
      { id: 'F', aspect: 0.8 },
    ]
    const fit = makeAspectFit(pieces)

    const h0 = (innerW - 2 * LAYOUT_GAP) / (1.5 + 0.75 + 1.33)
    const h1 = (innerW - LAYOUT_GAP) / (textAspect + 1.0)
    const h2 = (innerW - LAYOUT_GAP) / (1.78 + 0.8)
    const y1 = y0 + h0 + LAYOUT_GAP
    const y2 = y1 + h1 + LAYOUT_GAP

    const expected: Placed[] = [
      { id: 'A', left: x0, top: y0, width: 1.5 * h0, height: h0 },
      { id: 'B', left: x0 + 1.5 * h0 + LAYOUT_GAP, top: y0, width: 0.75 * h0, height: h0 },
      { id: 'C', left: x0 + 2.25 * h0 + 2 * LAYOUT_GAP, top: y0, width: 1.33 * h0, height: h0 },
      { id: 'note', left: x0, top: y1, width: textAspect * h1, height: h1 },
      { id: 'D', left: x0 + textAspect * h1 + LAYOUT_GAP, top: y1, width: 1.0 * h1, height: h1 },
      { id: 'E', left: x0, top: y2, width: 1.78 * h2, height: h2 },
      { id: 'F', left: x0 + 1.78 * h2 + LAYOUT_GAP, top: y2, width: 0.8 * h2, height: h2 },
    ]

    const placed = arrange(frame, { layout: 'rows', columns: 3, rowHeight: 120 }, pieces, fit)
    expectPlacedClose(placed, expected, 'Q6 Option A exact')
    expectPlacedClose(placed, referenceRows(frame, 120, pieces), 'Q6 Option A vs oracle')
  })

  it('Y9: 200 seeded rows scenes match the reference oracle', () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const scene = generateScene(seed, { layout: 'rows' })
      const placed = arrange(scene.frame, scene.settings, scene.pieces, scene.aspectFit)
      const oracle = referenceRows(scene.frame, scene.settings.rowHeight, scene.pieces)
      expectPlacedClose(placed, oracle, `rows seed ${seed}`)
    }
  })
})

// ---- Y10: Grid throws until Step 8c ---------------------------------------------------------

describe('Y10: grid layout throws until Step 8c', () => {
  it('Y10: arrange with layout "grid" throws an Error mentioning grid (for both empty and non-empty pieces)', () => {
    const frame: Rect = { left: 0, top: 0, right: 400, bottom: 300 }
    const settings: LayoutSettings = { layout: 'grid', columns: 3, rowHeight: 160 }
    for (const pieces of [[], [{ id: 'a', aspect: 1 }]] as const) {
      let caught: unknown
      try {
        arrange(frame, settings, pieces, makeAspectFit(pieces))
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(Error)
      // Must name grid (not the skeleton's generic "not implemented") so this test fails on the skeleton.
      expect((caught as Error).message).toMatch(/grid/i)
    }
  })
})

// ---- Y11: fitTilted (spec F1) ---------------------------------------------------------------

describe('Y11: fitTilted (F1)', () => {
  it('Y11: at angle 0 the scale brings width to slotWidth and keeps aspect ratio', () => {
    const res = fitTilted({ width: 400, height: 250 }, 0, 160)
    expect(res.scale).toBeCloseTo(0.4, 12)
    expect(res.box.width).toBeCloseTo(160, 12)
    expect(res.box.height).toBeCloseTo(100, 12)
  })

  it('Y11: at 90 and -90 degrees width and height swap', () => {
    const pos = fitTilted({ width: 400, height: 200 }, 90, 120)
    expect(pos.scale).toBeCloseTo(0.6, 12)
    expect(pos.box.width).toBeCloseTo(120, 12)
    expect(pos.box.height).toBeCloseTo(240, 12)

    const neg = fitTilted({ width: 400, height: 200 }, -90, 120)
    expect(neg.scale).toBeCloseTo(0.6, 12)
    expect(neg.box.width).toBeCloseTo(120, 12)
    expect(neg.box.height).toBeCloseTo(240, 12)
  })

  it('Y11: at 180 and 360 degrees it matches angle 0, and opposite signs give the same box and scale', () => {
    const zero = fitTilted({ width: 300, height: 180 }, 0, 150)
    for (const angle of [180, -180, 360, -360]) {
      const res = fitTilted({ width: 300, height: 180 }, angle, 150)
      expect(res.scale, `angle ${angle}`).toBeCloseTo(zero.scale, 12)
      expect(res.box.width, `angle ${angle}`).toBeCloseTo(150, 12)
      expect(res.box.height, `angle ${angle}`).toBeCloseTo(zero.box.height, 12)
    }

    const plus = fitTilted({ width: 280, height: 200 }, 12, 115)
    const minus = fitTilted({ width: 280, height: 200 }, -12, 115)
    expect(minus.scale).toBeCloseTo(plus.scale, 12)
    expect(minus.box.width).toBeCloseTo(plus.box.width, 12)
    expect(minus.box.height).toBeCloseTo(plus.box.height, 12)
  })

  it('Y11: at general angles the scale and bounding box agree with plain trigonometry and box.width equals slotWidth', () => {
    const cases = [
      // Includes Q1 Option A's -12° tilted photo (aspect 1.4, colW = 344 / 3)
      { size: { width: 140, height: 100 }, angle: -12, slotWidth: 344 / 3 },
      { size: { width: 240, height: 160 }, angle: 30, slotWidth: 180 },
      { size: { width: 300, height: 120 }, angle: 45, slotWidth: 200 },
      { size: { width: 180, height: 320 }, angle: 135, slotWidth: 150 },
      { size: { width: 220, height: 190 }, angle: -215, slotWidth: 140 },
      { size: { width: 250, height: 100 }, angle: 405, slotWidth: 160 },
    ]
    for (const c of cases) {
      const res = fitTilted(c.size, c.angle, c.slotWidth)
      const rad = (c.angle * Math.PI) / 180
      const cos = Math.abs(Math.cos(rad))
      const sin = Math.abs(Math.sin(rad))
      const rotW = c.size.width * cos + c.size.height * sin
      const rotH = c.size.width * sin + c.size.height * cos
      const expectedScale = c.slotWidth / rotW
      expect(res.scale, `angle ${c.angle}`).toBeCloseTo(expectedScale, 12)
      expect(res.box.width, `angle ${c.angle}`).toBeCloseTo(c.slotWidth, 12)
      expect(res.box.height, `angle ${c.angle}`).toBeCloseTo(expectedScale * rotH, 12)
      expect(res.scale * rotW, `angle ${c.angle}: scaled rotated width`).toBeCloseTo(c.slotWidth, 12)
    }

    // 200 seeded sizes, angles and slot widths against plain trigonometry.
    const rng = createRng(1100)
    for (let seed = 1; seed <= SEEDS; seed++) {
      const size = { width: 40 + rng.next() * 600, height: 40 + rng.next() * 600 }
      const angle = -360 + rng.next() * 720
      const slotWidth = 40 + rng.next() * 400
      const res = fitTilted(size, angle, slotWidth)
      const rad = (angle * Math.PI) / 180
      const cos = Math.abs(Math.cos(rad))
      const sin = Math.abs(Math.sin(rad))
      const rotW = size.width * cos + size.height * sin
      const rotH = size.width * sin + size.height * cos
      const expectedScale = slotWidth / rotW
      expect(res.scale, `seed ${seed}`).toBeCloseTo(expectedScale, 10)
      expect(res.box.width, `seed ${seed}`).toBeCloseTo(slotWidth, 10)
      expect(res.box.height, `seed ${seed}`).toBeCloseTo(expectedScale * rotH, 10)
    }
  })
})

// ---- Y12: indexAt ---------------------------------------------------------------------------

describe('Y12: indexAt', () => {
  it('Y12: returns 0 in an empty frame for every layout', () => {
    const layouts: readonly FrameLayout[] = ['column', 'masonry', 'rows', 'grid']
    for (const layout of layouts) {
      expect(indexAt([], layout, { x: 100, y: 100 }), layout).toBe(0)
      expect(indexAt([], layout, { x: -50, y: -50 }), layout).toBe(0)
    }
  })

  it('Y12: uses upper half (before) and lower half (after) in column and masonry', () => {
    const colPlaced: Placed[] = [
      { id: 'a', left: 16, top: 16, width: 200, height: 100 },
      { id: 'b', left: 16, top: 128, width: 200, height: 80 },
      { id: 'c', left: 16, top: 220, width: 200, height: 120 },
    ]
    for (let i = 0; i < colPlaced.length; i++) {
      const p = colPlaced[i]!
      // Upper half -> i, even on the right side horizontally
      expect(indexAt(colPlaced, 'column', { x: p.left + p.width * 0.9, y: p.top + p.height * 0.25 })).toBe(i)
      // Lower half -> i + 1, even on the left side horizontally
      expect(indexAt(colPlaced, 'column', { x: p.left + p.width * 0.1, y: p.top + p.height * 0.75 })).toBe(i + 1)
    }

    const masPlaced: Placed[] = [
      { id: 'a', left: 16, top: 16, width: 100, height: 120 },
      { id: 'b', left: 128, top: 16, width: 100, height: 80 },
      { id: 'c', left: 128, top: 108, width: 100, height: 100 },
      { id: 'd', left: 16, top: 148, width: 100, height: 90 },
    ]
    for (let i = 0; i < masPlaced.length; i++) {
      const p = masPlaced[i]!
      expect(indexAt(masPlaced, 'masonry', { x: p.left + p.width * 0.8, y: p.top + p.height * 0.2 })).toBe(i)
      expect(indexAt(masPlaced, 'masonry', { x: p.left + p.width * 0.2, y: p.top + p.height * 0.8 })).toBe(i + 1)
    }
  })

  it('Y12: uses left half (before) and right half (after) in rows and grid', () => {
    const rowPlaced: Placed[] = [
      { id: 'a', left: 16, top: 16, width: 140, height: 100 },
      { id: 'b', left: 168, top: 16, width: 100, height: 100 },
      { id: 'c', left: 16, top: 128, width: 252, height: 120 },
    ]
    for (const layout of ['rows', 'grid'] as const) {
      for (let i = 0; i < rowPlaced.length; i++) {
        const p = rowPlaced[i]!
        // Left half -> i, even near the bottom vertically
        expect(indexAt(rowPlaced, layout, { x: p.left + p.width * 0.25, y: p.top + p.height * 0.9 }), `${layout} left ${i}`).toBe(i)
        // Right half -> i + 1, even near the top vertically
        expect(indexAt(rowPlaced, layout, { x: p.left + p.width * 0.75, y: p.top + p.height * 0.1 }), `${layout} right ${i}`).toBe(i + 1)
      }
    }
  })

  it('Y12: at the exact centre of place i, returns i or i + 1', () => {
    const placed: Placed[] = [
      { id: 'a', left: 16, top: 16, width: 100, height: 100 },
      { id: 'b', left: 128, top: 16, width: 100, height: 100 },
    ]
    for (const layout of ['column', 'masonry', 'rows', 'grid'] as const) {
      for (let i = 0; i < placed.length; i++) {
        const p = placed[i]!
        const idx = indexAt(placed, layout, { x: p.left + p.width / 2, y: p.top + p.height / 2 })
        expect([i, i + 1], `${layout} centre ${i}`).toContain(idx)
      }
    }
  })

  it('Y12: when no place holds the point, uses the nearest place (by rectangle distance) and the same halves', () => {
    const colPlaced: Placed[] = [
      { id: 'a', left: 16, top: 16, width: 200, height: 100 },
      { id: 'b', left: 16, top: 128, width: 200, height: 100 },
    ]
    // Above the first place -> before 0
    expect(indexAt(colPlaced, 'column', { x: 100, y: 0 })).toBe(0)
    // Below the last place -> after 1
    expect(indexAt(colPlaced, 'column', { x: 100, y: 300 })).toBe(2)
    // In the gap between a and b -> 1
    expect(indexAt(colPlaced, 'column', { x: 100, y: 122 })).toBe(1)
    // In the left padding margin beside b's upper half -> 1; beside b's lower half -> 2
    expect(indexAt(colPlaced, 'column', { x: 4, y: 145 })).toBe(1)
    expect(indexAt(colPlaced, 'column', { x: 4, y: 210 })).toBe(2)

    const rowPlaced: Placed[] = [
      { id: 'a', left: 16, top: 16, width: 120, height: 100 },
      { id: 'b', left: 148, top: 16, width: 120, height: 100 },
    ]
    // To the left of the first place -> 0
    expect(indexAt(rowPlaced, 'rows', { x: 0, y: 66 })).toBe(0)
    // To the right of the last place -> 2
    expect(indexAt(rowPlaced, 'rows', { x: 300, y: 66 })).toBe(2)
    // In the horizontal gap between a and b -> 1
    expect(indexAt(rowPlaced, 'rows', { x: 142, y: 66 })).toBe(1)

    // Nearest rectangle vs nearest centre: a is very tall (y: 16..416), b is short beside a's bottom (y: 360..400).
    // Point (120, 380) is 4px from a's right edge and 8px from b's left edge -> nearest place is a (lower half -> 1).
    const tallAndShort: Placed[] = [
      { id: 'a', left: 16, top: 16, width: 100, height: 400 },
      { id: 'b', left: 128, top: 360, width: 100, height: 40 },
    ]
    expect(indexAt(tallAndShort, 'masonry', { x: 120, y: 380 })).toBe(1)
  })

  it('Y12: fixture from make.cjs Q4 Option A — pointer over the upper half of G in Inner lands at index 2', () => {
    const innerFrame: Rect = { left: 280, top: 40, right: 520, bottom: 400 }
    const innerBefore: LayoutPiece[] = [
      { id: 'E', aspect: 1.1 },
      { id: 'F', aspect: 0.7 },
      { id: 'G', aspect: 1.4 },
      { id: 'H', aspect: 0.9 },
    ]
    const placed = arrange(innerFrame, { layout: 'masonry', columns: 2, rowHeight: 120 }, innerBefore, makeAspectFit(innerBefore))
    const overG = placed[2]!
    const pointer = { x: overG.left + overG.width * 0.45, y: overG.top + overG.height * 0.35 }
    expect(indexAt(placed, 'masonry', pointer)).toBe(2)
  })
})

// ---- Y13: reachOf (spec F3) -----------------------------------------------------------------

describe('Y13: reachOf (F3)', () => {
  it('Y13: returns frame unchanged when placed is empty or all places fit within frame with bottom padding', () => {
    const frame: Rect = { left: 40, top: 20, right: 440, bottom: 320 }
    expect(reachOf(frame, [])).toEqual(frame)

    // Exact fit: bottom of last place + LAYOUT_PAD === frame.bottom (304 + 16 = 320)
    const exactFit: Placed[] = [{ id: 'a', left: 56, top: 36, width: 368, height: 268 }]
    expect(reachOf(frame, exactFit)).toEqual(frame)

    // Well inside
    const inside: Placed[] = [{ id: 'a', left: 56, top: 36, width: 368, height: 100 }]
    expect(reachOf(frame, inside)).toEqual(frame)
  })

  it('Y13: extends bottom to the overflowing bottom plus LAYOUT_PAD without mutating frame (including Q3 Option B fixture)', () => {
    const frame: Rect = { left: 80, top: 40, right: 272, bottom: 300 }
    const snapshot = structuredClone(frame)
    const placed: Placed[] = [
      { id: 'A', left: 96, top: 56, width: 160, height: 100 },
      { id: 'B', left: 96, top: 168, width: 160, height: 120 },
      { id: 'C', left: 96, top: 300, width: 160, height: 110 },
    ]
    const reach = reachOf(frame, placed)
    expect(reach).toEqual({ left: 80, top: 40, right: 272, bottom: 300 + 110 + LAYOUT_PAD })
    expect(frame).toEqual(snapshot)
  })

  it('Y13: in masonry, reachOf extends to the lowest place even when an earlier column runs lower than the last piece', () => {
    // Column 0 has a very tall piece (bottom = 516); column 1 finishes with a short last piece (bottom = 128).
    // Decision 2 requires every member running past the frame bottom to stay within the reach.
    const frame: Rect = { left: 0, top: 0, right: 244, bottom: 300 }
    const placed: Placed[] = [
      { id: 'tall', left: 16, top: 16, width: 100, height: 500 },
      { id: 'short1', left: 128, top: 16, width: 100, height: 50 },
      { id: 'short2', left: 128, top: 78, width: 100, height: 50 },
    ]
    expect(reachOf(frame, placed)).toEqual({ left: 0, top: 0, right: 244, bottom: 516 + LAYOUT_PAD })
  })
})

// ---- Y14: Idempotency and determinism -------------------------------------------------------

describe('Y14: arranging twice changes nothing', () => {
  it('Y14: arranging twice with the same inputs produces bit-identical rectangles (toBe)', () => {
    const frame: Rect = { left: 17, top: -33, right: 493, bottom: 300 }
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 1.33 },
      { id: 'b', aspect: 0.75, span: 2 },
      { id: 'c', aspect: 1.78 },
      { id: 'd', aspect: 0.9 },
      { id: 'e', aspect: 1.5 },
    ]
    const fit = makeAspectFit(pieces)
    for (const layout of SUPPORTED_LAYOUTS) {
      const settings: LayoutSettings = { layout, columns: 3, rowHeight: 115 }
      const first = arrange(frame, settings, pieces, fit)
      const second = arrange(frame, settings, pieces, fit)
      expectPlacedBitIdentical(second, first, `Y14 ${layout} same inputs`)

      // Re-arranging against the frame's reach is also bit-identical (frame.bottom never shifts places).
      const fromReach = arrange(reachOf(frame, first), settings, pieces, fit)
      expectPlacedBitIdentical(fromReach, first, `Y14 ${layout} with reach`)
    }
  })

  it('Y14: feeding placed sizes back through a stateful fit in column and masonry produces bit-identical rectangles (toBe)', () => {
    const frame: Rect = { left: 28, top: 40, right: 428, bottom: 300 }
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 0.8 },
      { id: 'b', aspect: 1.3, span: 2 },
      { id: 'c', aspect: 1.0 },
      { id: 'd', aspect: 1.4 },
    ]
    const baseFit = makeAspectFit(pieces)
    for (const layout of ['column', 'masonry'] as const) {
      const settings: LayoutSettings = { layout, columns: 3, rowHeight: 120 }
      const first = arrange(frame, settings, pieces, baseFit)
      // Simulate the board now storing each item's placed size from pass 1.
      const stored = new Map(first.map((p) => [p.id, { width: p.width, height: p.height }]))
      const fitFromResult: Fit = (id, width) => {
        const s = stored.get(id)!
        return width === s.width ? { width: s.width, height: s.height } : { width, height: (s.height * width) / s.width }
      }
      const second = arrange(frame, settings, pieces, fitFromResult)
      expectPlacedBitIdentical(second, first, `Y14 ${layout} stateful fit`)
    }
  })
})

// ---- Y15: spanFromWidth (spec F7) -----------------------------------------------------------

describe('Y15: spanFromWidth (F7)', () => {
  it('Y15: returns 1 below and at 1.5 columns, and 2 strictly past 1.5 columns', () => {
    const colW = 120
    expect(spanFromWidth(colW, 0)).toBe(1)
    expect(spanFromWidth(colW, -20)).toBe(1)
    expect(spanFromWidth(colW, colW)).toBe(1)
    expect(spanFromWidth(colW, colW * 1.49)).toBe(1)
    // Boundary reading: "passes one and a half columns" is strictly greater than 1.5 * columnWidth.
    expect(spanFromWidth(colW, colW * 1.5)).toBe(1)
    expect(spanFromWidth(colW, colW * 1.5 + 0.01)).toBe(2)
    expect(spanFromWidth(colW, colW * 2)).toBe(2)
    expect(spanFromWidth(colW, colW * 4)).toBe(2)

    // Holds across arbitrary column widths (including non-integers like 344 / 3).
    for (const w of [50, 98, 344 / 3, 250.5]) {
      expect(spanFromWidth(w, w * 1.5), `w=${w} at 1.5x`).toBe(1)
      expect(spanFromWidth(w, w * 1.5 + 1e-4), `w=${w} past 1.5x`).toBe(2)
    }
  })
})

// ---- Seeded properties (200 seeds each, plan Step 8a) ---------------------------------------

describe('Step 8a seeded properties (200 seeds each)', () => {
  it('Y6/Y7/Y8/Y9: across 200 seeds per layout, places never overlap and are never closer than LAYOUT_GAP', () => {
    for (const layout of SUPPORTED_LAYOUTS) {
      for (let seed = 1; seed <= SEEDS; seed++) {
        const scene = generateScene(seed, { layout })
        const fit = layout === 'rows' ? scene.aspectFit : seed % 2 === 0 ? scene.wrappedTextFit : scene.aspectFit
        const placed = arrange(scene.frame, scene.settings, scene.pieces, fit)
        for (let i = 0; i < placed.length; i++) {
          for (let j = i + 1; j < placed.length; j++) {
            const sep = boxSeparation(placed[i]!, placed[j]!)
            expect(sep, `${layout} seed ${seed} pair (${i}, ${j})`).toBeGreaterThanOrEqual(LAYOUT_GAP - EPS)
          }
        }
      }
    }
  })

  it('Y6/Y7/Y8/Y9: across 200 seeds per layout, every place lies between the frame inside left and right edges', () => {
    for (const layout of SUPPORTED_LAYOUTS) {
      for (let seed = 1; seed <= SEEDS; seed++) {
        const scene = generateScene(seed, { layout })
        const fit = layout === 'rows' ? scene.aspectFit : seed % 2 === 0 ? scene.wrappedTextFit : scene.aspectFit
        const placed = arrange(scene.frame, scene.settings, scene.pieces, fit)
        const innerLeft = scene.frame.left + LAYOUT_PAD
        const innerTop = scene.frame.top + LAYOUT_PAD
        const innerRight = scene.frame.right - LAYOUT_PAD
        for (let i = 0; i < placed.length; i++) {
          const p = placed[i]!
          const ctx = `${layout} seed ${seed}[${i}]`
          expect(p.width, `${ctx} width`).toBeGreaterThan(0)
          expect(p.height, `${ctx} height`).toBeGreaterThan(0)
          expect(p.left, `${ctx} left`).toBeGreaterThanOrEqual(innerLeft - EPS)
          expect(p.left + p.width, `${ctx} right`).toBeLessThanOrEqual(innerRight + EPS)
          expect(p.top, `${ctx} top`).toBeGreaterThanOrEqual(innerTop - EPS)
        }
      }
    }
  })

  it('Y5/Y7/Y8/Y9: across 200 seeds per layout, the order of places read by each layout rule is the given order', () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      // Column: strictly increasing top.
      const col = generateScene(seed, { layout: 'column' })
      const colPlaced = arrange(col.frame, col.settings, col.pieces, col.wrappedTextFit)
      expect(colPlaced.map((p) => p.id)).toEqual(col.pieces.map((p) => p.id))
      for (let i = 0; i + 1 < colPlaced.length; i++) {
        expect(colPlaced[i + 1]!.top, `column seed ${seed}[${i}]`).toBeGreaterThanOrEqual(
          colPlaced[i]!.top + colPlaced[i]!.height + LAYOUT_GAP - EPS,
        )
      }

      // Rows: row-by-row (non-decreasing top) and left-to-right within each row.
      const rows = generateScene(seed, { layout: 'rows' })
      const rowsPlaced = arrange(rows.frame, rows.settings, rows.pieces, rows.aspectFit)
      expect(rowsPlaced.map((p) => p.id)).toEqual(rows.pieces.map((p) => p.id))
      for (let i = 0; i + 1 < rowsPlaced.length; i++) {
        const cur = rowsPlaced[i]!
        const next = rowsPlaced[i + 1]!
        const sameRow = Math.abs(next.top - cur.top) < EPS
        if (sameRow) {
          expect(next.left, `rows seed ${seed}[${i}] same row`).toBeGreaterThanOrEqual(cur.left + cur.width + LAYOUT_GAP - EPS)
        } else {
          expect(next.top, `rows seed ${seed}[${i}] next row`).toBeGreaterThanOrEqual(cur.top + cur.height + LAYOUT_GAP - EPS)
        }
      }
      // Every row fills the inside width from innerLeft to innerRight.
      for (const row of groupIntoRows(rowsPlaced)) {
        expect(row[0]!.left, `rows seed ${seed} row left`).toBeCloseTo(rows.frame.left + LAYOUT_PAD, 9)
        const last = row[row.length - 1]!
        expect(last.left + last.width, `rows seed ${seed} row right`).toBeCloseTo(rows.frame.right - LAYOUT_PAD, 9)
      }

      // Masonry (without span 2): each piece sits at least as low as the previous one (left to right on a tie).
      const masPlain = generateScene(seed, { layout: 'masonry', allowSpan: false })
      const masPlainPlaced = arrange(masPlain.frame, masPlain.settings, masPlain.pieces, masPlain.aspectFit)
      expect(masPlainPlaced.map((p) => p.id), `masonry plain seed ${seed}`).toEqual(masPlain.pieces.map((p) => p.id))
      for (let i = 0; i + 1 < masPlainPlaced.length; i++) {
        const cur = masPlainPlaced[i]!
        const next = masPlainPlaced[i + 1]!
        const ordered = next.top > cur.top + 0.01 || (Math.abs(next.top - cur.top) <= 0.01 && next.left > cur.left)
        expect(ordered, `masonry plain seed ${seed}[${i}->${i + 1}]`).toBe(true)
      }

      // Masonry (with span 2): within every overlapping horizontal band, earlier pieces sit strictly above later ones.
      const masSpan = generateScene(seed, { layout: 'masonry', allowSpan: true })
      const masSpanPlaced = arrange(masSpan.frame, masSpan.settings, masSpan.pieces, masSpan.wrappedTextFit)
      expect(masSpanPlaced.map((p) => p.id)).toEqual(masSpan.pieces.map((p) => p.id))
      for (let i = 0; i < masSpanPlaced.length; i++) {
        for (let j = i + 1; j < masSpanPlaced.length; j++) {
          const a = masSpanPlaced[i]!
          const b = masSpanPlaced[j]!
          const overlapX = a.left < b.left + b.width - EPS && b.left < a.left + a.width - EPS
          if (overlapX) {
            expect(b.top, `masonry span seed ${seed} (${i}, ${j})`).toBeGreaterThanOrEqual(a.top + a.height + LAYOUT_GAP - EPS)
          }
        }
      }
    }
  })

  it('Y14: across 200 seeds per layout, arrange is deterministic and idempotent to the last bit (toBe)', () => {
    for (const layout of SUPPORTED_LAYOUTS) {
      for (let seed = 1; seed <= SEEDS; seed++) {
        const scene = generateScene(seed, { layout })
        const fit = layout === 'rows' ? scene.aspectFit : seed % 2 === 0 ? scene.wrappedTextFit : scene.aspectFit
        const first = arrange(scene.frame, scene.settings, scene.pieces, fit)
        const second = arrange(scene.frame, scene.settings, scene.pieces, fit)
        expectPlacedBitIdentical(second, first, `Y14 ${layout} seed ${seed} repeat`)
        const third = arrange(reachOf(scene.frame, first), scene.settings, scene.pieces, fit)
        expectPlacedBitIdentical(third, first, `Y14 ${layout} seed ${seed} reach`)
      }
    }
  })

  it('Y7/Y8/Y9: across 200 seeds per layout, removing the last piece changes no other place in column and masonry, and only the last row in rows', () => {
    for (const layout of SUPPORTED_LAYOUTS) {
      for (let seed = 1; seed <= SEEDS; seed++) {
        const scene = generateScene(seed, { layout, minPieces: 1 })
        const fit = layout === 'rows' ? scene.aspectFit : seed % 2 === 0 ? scene.wrappedTextFit : scene.aspectFit
        const full = arrange(scene.frame, scene.settings, scene.pieces, fit)
        const trimmedPieces = scene.pieces.slice(0, -1)
        const trimmed = arrange(scene.frame, scene.settings, trimmedPieces, fit)

        if (layout === 'column' || layout === 'masonry') {
          expectPlacedBitIdentical(trimmed, full.slice(0, -1), `${layout} seed ${seed} drop last`)
        } else {
          const lastRowTop = full[full.length - 1]!.top
          for (let i = 0; i < trimmed.length; i++) {
            if (full[i]!.top < lastRowTop - EPS) {
              expectPlacedBitIdentical([trimmed[i]!], [full[i]!], `rows seed ${seed} earlier row item ${i}`)
            }
          }
        }
      }
    }
  })

  it('Y12: across 200 seeds per layout, indexAt at centre of place i is i or i + 1, and inserting at indexAt puts the piece at or beside the target', () => {
    for (const layout of SUPPORTED_LAYOUTS) {
      for (let seed = 1; seed <= SEEDS; seed++) {
        const scene = generateScene(seed, { layout, minPieces: 1, maxPieces: 24 })
        const placed = arrange(scene.frame, scene.settings, scene.pieces, scene.aspectFit)
        const rng = createRng(seed * 31 + layout.length)

        // Check centre property for every place i in this scene.
        for (let i = 0; i < placed.length; i++) {
          const p = placed[i]!
          const centreIdx = indexAt(placed, layout, { x: p.left + p.width / 2, y: p.top + p.height / 2 })
          expect([i, i + 1], `${layout} seed ${seed} centre ${i}`).toContain(centreIdx)
        }

        // Pick a target place i and test inserting at first half (idx = i) and second half (idx = i + 1).
        const i = rng.int(0, placed.length - 1)
        const target = placed[i]!
        const firstHalfPoint =
          layout === 'rows'
            ? { x: target.left + target.width * 0.25, y: target.top + target.height * 0.5 }
            : { x: target.left + target.width * 0.5, y: target.top + target.height * 0.25 }
        const secondHalfPoint =
          layout === 'rows'
            ? { x: target.left + target.width * 0.75, y: target.top + target.height * 0.5 }
            : { x: target.left + target.width * 0.5, y: target.top + target.height * 0.75 }

        const beforeIdx = indexAt(placed, layout, firstHalfPoint)
        expect(beforeIdx, `${layout} seed ${seed} first half of ${i}`).toBe(i)
        const afterIdx = indexAt(placed, layout, secondHalfPoint)
        expect(afterIdx, `${layout} seed ${seed} second half of ${i}`).toBe(i + 1)

        // Insert at beforeIdx (matching span in masonry so it occupies the same slot kind) and arrange again.
        const beforeExtra: LayoutPiece =
          layout === 'masonry' && scene.pieces[i]!.span === 2
            ? { id: 'inserted-before', aspect: 1.2, span: 2 }
            : { id: 'inserted-before', aspect: 1.2 }
        const beforePieces = [...scene.pieces.slice(0, beforeIdx), beforeExtra, ...scene.pieces.slice(beforeIdx)]
        const beforePlaced = arrange(scene.frame, scene.settings, beforePieces, makeAspectFit(beforePieces))
        const insBefore = beforePlaced[beforeIdx]!

        if (layout === 'column' || layout === 'masonry') {
          // Everything before beforeIdx is unchanged, so the inserted piece lands at the exact (left, top) of target.
          expect(insBefore.left, `${layout} seed ${seed} insBefore.left`).toBeCloseTo(target.left, 9)
          expect(insBefore.top, `${layout} seed ${seed} insBefore.top`).toBeCloseTo(target.top, 9)
        } else {
          // Rows: lands in the same row (same top), right after the preceding item or at the row's left edge.
          expect(insBefore.top, `rows seed ${seed} insBefore.top`).toBeCloseTo(target.top, 9)
          if (beforeIdx > 0 && Math.abs(placed[beforeIdx - 1]!.top - target.top) < EPS) {
            const prev = beforePlaced[beforeIdx - 1]!
            expect(insBefore.left, `rows seed ${seed} insBefore after prev`).toBeCloseTo(prev.left + prev.width + LAYOUT_GAP, 9)
          } else {
            expect(insBefore.left, `rows seed ${seed} insBefore row start`).toBeCloseTo(scene.frame.left + LAYOUT_PAD, 9)
          }
        }

        // Insert at afterIdx and arrange again.
        const nextSpan = layout === 'masonry' && afterIdx < scene.pieces.length ? scene.pieces[afterIdx]!.span : undefined
        const afterExtra: LayoutPiece = nextSpan === 2 ? { id: 'inserted-after', aspect: 1.2, span: 2 } : { id: 'inserted-after', aspect: 1.2 }
        const afterPieces = [...scene.pieces.slice(0, afterIdx), afterExtra, ...scene.pieces.slice(afterIdx)]
        const afterPlaced = arrange(scene.frame, scene.settings, afterPieces, makeAspectFit(afterPieces))
        const insAfter = afterPlaced[afterIdx]!

        if (layout === 'column') {
          expect(insAfter.left, `column seed ${seed} insAfter.left`).toBeCloseTo(target.left, 9)
          expect(insAfter.top, `column seed ${seed} insAfter.top`).toBeCloseTo(target.top + target.height + LAYOUT_GAP, 9)
        } else if (layout === 'rows') {
          const prev = afterPlaced[afterIdx - 1]!
          const besideInRow =
            Math.abs(insAfter.top - prev.top) < EPS &&
            Math.abs(insAfter.left - (prev.left + prev.width + LAYOUT_GAP)) < EPS
          const startsNextRow =
            Math.abs(insAfter.left - (scene.frame.left + LAYOUT_PAD)) < EPS &&
            Math.abs(insAfter.top - (prev.top + prev.height + LAYOUT_GAP)) < EPS
          expect(besideInRow || startsNextRow, `rows seed ${seed} insAfter beside or next row`).toBe(true)
        } else {
          // Masonry: takes the exact next masonry slot (where placed[i + 1] was, if one existed).
          if (afterIdx < placed.length) {
            expect(insAfter.left, `masonry seed ${seed} insAfter.left`).toBeCloseTo(placed[afterIdx]!.left, 9)
            expect(insAfter.top, `masonry seed ${seed} insAfter.top`).toBeCloseTo(placed[afterIdx]!.top, 9)
          } else {
            expect(insAfter.top, `masonry seed ${seed} insAfter at end`).toBeGreaterThanOrEqual(scene.frame.top + LAYOUT_PAD - EPS)
          }
        }
      }
    }
  })
})

// ---- Y6: a frame too narrow for its columns -------------------------------------------------

describe('Y6: a frame too narrow for its columns', () => {
  // Frame widths 0 to 40 leave no room (or less than one slot) inside the padding; 520 is comfortably wide.
  const WIDTHS = [0, 24, 31, 32, 40, 520] as const
  const WIDE = 520
  const LEFT = -37
  const TOP = 50
  const frameOf = (width: number): Rect => ({ left: LEFT, top: TOP, right: LEFT + width, bottom: TOP + 300 })
  const x0 = LEFT + LAYOUT_PAD
  const y0 = TOP + LAYOUT_PAD

  const plainPieces: LayoutPiece[] = [
    { id: 'a', aspect: 1.5 },
    { id: 'note', aspect: 1 },
    { id: 'b', aspect: 0.6 },
    { id: 'c', aspect: 2.4 },
    { id: 'd', aspect: 0.8 },
  ]
  const spanPieces: LayoutPiece[] = plainPieces.map((p) => (p.id === 'b' ? { ...p, span: 2 } : p))
  // A wrapped text card: its height steps in whole lines and grows as the slot narrows.
  const fit = makeTableFit({
    a: (w) => w / 1.5,
    note: (w) => Math.ceil(600 / Math.max(1, w - 20)) * 20 + 16,
    b: (w) => w / 0.6,
    c: (w) => w / 2.4,
    d: (w) => w / 0.8,
  })

  function expectSound(placed: readonly Placed[], count: number, context: string): void {
    expect(placed.length, `${context}: count`).toBe(count)
    for (let i = 0; i < placed.length; i++) {
      const p = placed[i]!
      for (const key of ['left', 'top', 'width', 'height'] as const) {
        expect(Number.isFinite(p[key]), `${context}[${i}].${key} finite`).toBe(true)
      }
      expect(p.width, `${context}[${i}].width`).toBeGreaterThan(0)
      expect(p.height, `${context}[${i}].height`).toBeGreaterThan(0)
      expect(p.left, `${context}[${i}].left`).toBeGreaterThanOrEqual(x0 - EPS)
      expect(p.top, `${context}[${i}].top`).toBeGreaterThanOrEqual(y0 - EPS)
      for (let j = i + 1; j < placed.length; j++) {
        expect(boxSeparation(p, placed[j]!), `${context} gap (${i}, ${j})`).toBeGreaterThanOrEqual(LAYOUT_GAP - EPS)
      }
    }
    if (placed.length > 0) {
      expect(placed[0]!.left, `${context}: first left`).toBe(x0)
      expect(placed[0]!.top, `${context}: first top`).toBe(y0)
    }
  }

  it('Y6: column places keep LAYOUT_PAD on the left and top, LAYOUT_GAP between them, and are never narrower than LAYOUT_MIN_SLOT', () => {
    expect(LAYOUT_MIN_SLOT).toBe(24)
    for (const width of WIDTHS) {
      const frame = frameOf(width)
      const ctx = `column width ${width}`
      const placed = arrange(frame, { layout: 'column', columns: 1, rowHeight: 120 }, spanPieces, fit)
      expectSound(placed, spanPieces.length, ctx)
      const slot = Math.max(LAYOUT_MIN_SLOT, width - 2 * LAYOUT_PAD)
      for (const p of placed) {
        expect(p.left, `${ctx} left`).toBe(x0)
        expect(p.width, `${ctx} width`).toBe(slot)
        expect(p.width, `${ctx} slot floor`).toBeGreaterThanOrEqual(LAYOUT_MIN_SLOT)
      }
      if (width < 2 * LAYOUT_PAD + LAYOUT_MIN_SLOT) {
        // Too narrow: the places run past the right edge instead of shrinking.
        expect(placed[0]!.left + placed[0]!.width, `${ctx} runs past the right edge`).toBeGreaterThan(frame.right - LAYOUT_PAD)
      }
    }
    // Wide enough: the floor changes nothing.
    const wide = arrange(frameOf(WIDE), { layout: 'column', columns: 1, rowHeight: 120 }, spanPieces, fit)
    let y = y0
    const expected = spanPieces.map((p) => {
      const width = WIDE - 2 * LAYOUT_PAD
      const height = fit(p.id, width).height
      const place = { id: p.id, left: x0, top: y, width, height }
      y = y + height + LAYOUT_GAP
      return place
    })
    expectPlacedBitIdentical(wide, expected, 'column wide')
  })

  for (const columns of [1, 2, 3]) {
    for (const withSpan of [false, true]) {
      const pieces = withSpan ? spanPieces : plainPieces
      const label = `${columns} column${columns > 1 ? 's' : ''}${withSpan ? ' with a span: 2 piece' : ''}`
      it(`Y6: masonry with ${label} keeps its columns at least LAYOUT_MIN_SLOT wide, LAYOUT_PAD inside the left and top, LAYOUT_GAP apart`, () => {
        for (const width of WIDTHS) {
          const frame = frameOf(width)
          const ctx = `masonry ${label} width ${width}`
          const placed = arrange(frame, { layout: 'masonry', columns, rowHeight: 120 }, pieces, fit)
          expectSound(placed, pieces.length, ctx)
          const colW = Math.max(LAYOUT_MIN_SLOT, (width - 2 * LAYOUT_PAD - LAYOUT_GAP * (columns - 1)) / columns)
          expect(colW, `${ctx} column floor`).toBeGreaterThanOrEqual(LAYOUT_MIN_SLOT)
          for (let i = 0; i < placed.length; i++) {
            const p = placed[i]!
            const spans = columns > 1 && pieces[i]!.span === 2
            expect(p.width, `${ctx}[${i}] width`).toBeCloseTo(spans ? 2 * colW + LAYOUT_GAP : colW, 9)
            // Every place starts on a column line: x0 + c * (colW + LAYOUT_GAP) for a whole c.
            const c = (p.left - x0) / (colW + LAYOUT_GAP)
            expect(Math.abs(c - Math.round(c)), `${ctx}[${i}] on a column line`).toBeLessThan(1e-9)
            expect(Math.round(c), `${ctx}[${i}] column index`).toBeGreaterThanOrEqual(0)
            expect(Math.round(c) + (spans ? 2 : 1), `${ctx}[${i}] last column`).toBeLessThanOrEqual(columns)
          }
          if (width < 2 * LAYOUT_PAD + columns * LAYOUT_MIN_SLOT + (columns - 1) * LAYOUT_GAP) {
            const right = Math.max(...placed.map((p) => p.left + p.width))
            expect(right, `${ctx} runs past the right edge`).toBeGreaterThan(frame.right - LAYOUT_PAD)
          }
        }
        // Wide enough: the floor changes nothing.
        const wideFrame = frameOf(WIDE)
        const wide = arrange(wideFrame, { layout: 'masonry', columns, rowHeight: 120 }, pieces, fit)
        expectPlacedClose(wide, referenceMasonry(wideFrame, columns, pieces, fit), `masonry ${label} wide`)
      })
    }
  }

  for (const rowHeight of [120, 1]) {
    it(`Y6: rows at row height ${rowHeight} fill at least LAYOUT_MIN_SLOT, start every row LAYOUT_PAD inside the left edge and keep LAYOUT_GAP`, () => {
      for (const width of WIDTHS) {
        const frame = frameOf(width)
        const ctx = `rows ${rowHeight} width ${width}`
        const placed = arrange(frame, { layout: 'rows', columns: 3, rowHeight }, spanPieces, fit)
        expectSound(placed, spanPieces.length, ctx)
        const inside = Math.max(LAYOUT_MIN_SLOT, width - 2 * LAYOUT_PAD)
        for (const row of groupIntoRows(placed)) {
          expect(row[0]!.left, `${ctx} row start`).toBe(x0)
          const last = row[row.length - 1]!
          expect(last.left + last.width - x0, `${ctx} row fills the slot`).toBeCloseTo(inside, 9)
          expect(last.left + last.width - x0, `${ctx} slot floor`).toBeGreaterThanOrEqual(LAYOUT_MIN_SLOT - EPS)
        }
      }
      // Wide enough: the floor changes nothing.
      const wideFrame = frameOf(WIDE)
      const wide = arrange(wideFrame, { layout: 'rows', columns: 3, rowHeight }, spanPieces, fit)
      expectPlacedClose(wide, referenceRows(wideFrame, rowHeight, spanPieces), `rows ${rowHeight} wide`)
    })
  }

  it('Y6: a piece whose fit gives no height still gets a place with a positive height (from its aspect), in column and masonry', () => {
    const pieces: LayoutPiece[] = [
      { id: 'empty', aspect: 2 },
      { id: 'broken', aspect: 0.5 },
      { id: 'photo', aspect: 1 },
    ]
    const badFit = makeTableFit({ empty: () => 0, broken: () => Number.NaN, photo: (w) => w })
    for (const width of WIDTHS) {
      for (const layout of ['column', 'masonry'] as const) {
        const placed = arrange(frameOf(width), { layout, columns: 2, rowHeight: 120 }, pieces, badFit)
        expectSound(placed, pieces.length, `${layout} bad fit width ${width}`)
        expect(placed[0]!.height).toBeCloseTo(placed[0]!.width / 2, 9)
        expect(placed[1]!.height).toBeCloseTo(placed[1]!.width / 0.5, 9)
      }
    }
  })
})
