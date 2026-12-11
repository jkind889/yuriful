/**
 * Rule tests for Step 8a: pure frame layout engine (docs/agent-canvas-slice-8-plan.md,
 * rules Y5 to Y15, with M1 to M13 winning where they differ; spec section 9 rules 56-61 and
 * section 9.1 rules F1-F14). Written before the implementation.
 */
import { describe, expect, it } from 'vitest'
import {
  LAYOUT_GAP,
  LAYOUT_MAX_COLUMNS,
  LAYOUT_MIN_SLOT,
  LAYOUT_PAD,
  arrange,
  columnWidth,
  dropAt,
  fitTilted,
  reachOf,
  shownColumns,
  spanFromWidth,
} from './frameLayout.ts'
import type { Dragged, Drop, Fit, FrameLayout, LayoutFrame, LayoutPiece, LayoutSettings, Placed } from './frameLayout.ts'
import {
  generateScene,
  makeAspectFit,
  makeTableFit,
  referenceCovered,
  referenceMasonry,
  referenceNearestPair,
  referenceRememberedMasonry,
  referenceRows,
  referenceWideDrop,
} from './frameLayout.testkit.ts'
import type { GenerateSceneOptions, SupportedLayout } from './frameLayout.testkit.ts'
import { createRng } from './opsRules.testkit.ts'

const EPS = 1e-9
const SEEDS = 200
const SUPPORTED_LAYOUTS: readonly SupportedLayout[] = ['column', 'masonry', 'rows']

/** The frame's right edge, for assertions only: the engine never works out a width from two edges (M1). */
const rightOf = (frame: LayoutFrame) => frame.left + frame.width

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
    expect(a.column, `${context}[${i}].column`).toBe(e.column)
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
    const frame: LayoutFrame = { left: 40, top: 60, width: 400, height: 320 }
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
    const frame: LayoutFrame = { left: 0, top: 0, width: 344, height: 400 }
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
    const frame: LayoutFrame = { left: -120, top: -80, width: 332, height: 380 }
    const innerLeft = frame.left + 16
    const innerTop = frame.top + 16
    const innerRight = rightOf(frame) - 16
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
    // innerW = 3 * 150 + 2 * 12 = 474 -> frame width = 474 + 32 = 506 (columns of 150: M2 needs at least 120)
    const frame: LayoutFrame = { left: -50, top: 30, width: 506, height: 370 }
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
        { id: 'a', left: -34, top: 46, width: 150, height: 150 },
        { id: 'b', left: 128, top: 46, width: 150, height: 75 },
        { id: 'c', left: 290, top: 46, width: 150, height: 150 },
        { id: 'd', left: 128, top: 46 + 75 + 12, width: 150, height: 150 },
      ],
      'Y6 masonry',
    )
    expect(placed[0]!.left).toBe(frame.left + LAYOUT_PAD)
    expect(placed[2]!.left + placed[2]!.width).toBe(rightOf(frame) - LAYOUT_PAD)
    expect(placed[1]!.left - (placed[0]!.left + placed[0]!.width)).toBe(LAYOUT_GAP)
    expect(placed[2]!.left - (placed[1]!.left + placed[1]!.width)).toBe(LAYOUT_GAP)
    expect(placed[3]!.top - (placed[1]!.top + placed[1]!.height)).toBe(LAYOUT_GAP)
  })

  it('Y6: rows places start LAYOUT_PAD inside left, top and right edges with LAYOUT_GAP within and between rows', () => {
    // innerW = 312 -> frame width = 344. At rowHeight 100: two 1.5-aspect pieces have natural width 150 + 12 + 150 = 312 (exact).
    const frame: LayoutFrame = { left: -20, top: -10, width: 344, height: 410 }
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
    expect(placed[1]!.left + placed[1]!.width).toBeCloseTo(rightOf(frame) - LAYOUT_PAD, 9)
    expect(placed[1]!.left - (placed[0]!.left + placed[0]!.width)).toBeCloseTo(LAYOUT_GAP, 9)
    expect(placed[2]!.top - (placed[0]!.top + placed[0]!.height)).toBeCloseTo(LAYOUT_GAP, 9)
  })
})

// ---- Y7: Column -----------------------------------------------------------------------------

describe('Y7: column layout', () => {
  const frame: LayoutFrame = { left: 100, top: 50, width: 332, height: 350 } // innerW = 300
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
    const q3Frame: LayoutFrame = { left: 80, top: 40, width: 192, height: setBottom - 40 }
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
    expect(placed[3]!.top + placed[3]!.height).toBeGreaterThan(q3Frame.top + q3Frame.height)
  })
})

// ---- Y8: Masonry ----------------------------------------------------------------------------

describe('Y8: masonry layout', () => {
  it('Y8: masonry returns an empty list for an empty frame', () => {
    const frame: LayoutFrame = { left: 0, top: 0, width: 400, height: 300 }
    expect(arrange(frame, { layout: 'masonry', columns: 3, rowHeight: 120 }, [], makeAspectFit([]))).toEqual([])
  })

  it('Y8: each piece goes to the shortest column, and the leftmost column on a tie', () => {
    // 3 columns of width 150: innerW = 474, frame width = 506
    const frame: LayoutFrame = { left: 20, top: 10, width: 506, height: 390 }
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 1 }, // col 0 (tie 0=0=0 -> leftmost 0), h=150 -> hs=[162, 0, 0]
      { id: 'b', aspect: 1 }, // col 1 (tie 0=0 -> leftmost 1), h=150 -> hs=[162, 162, 0]
      { id: 'c', aspect: 0.5 }, // col 2, h=300 -> hs=[162, 162, 312]
      { id: 'd', aspect: 2 }, // col 0 (tie 162=162 -> leftmost 0), h=75 -> hs=[249, 162, 312]
      { id: 'e', aspect: 1 }, // col 1 (shortest 162), h=150 -> hs=[249, 312, 312]
    ]
    const placed = arrange(frame, { layout: 'masonry', columns: 3, rowHeight: 120 }, pieces, makeAspectFit(pieces))
    const expected: Placed[] = [
      { id: 'a', left: 36, top: 26, width: 150, height: 150 },
      { id: 'b', left: 198, top: 26, width: 150, height: 150 },
      { id: 'c', left: 360, top: 26, width: 150, height: 300 },
      { id: 'd', left: 36, top: 188, width: 150, height: 75 },
      { id: 'e', left: 198, top: 188, width: 150, height: 150 },
    ]
    expectPlacedClose(placed, expected, 'Y8 shortest & leftmost tie')
    expectPlacedClose(placed, referenceMasonry(frame, 3, pieces, makeAspectFit(pieces)), 'Y8 vs oracle')
  })

  it('Y8: a piece that spans two columns goes to the pair whose taller side is lowest, leftmost pair on a tie, and both columns continue under it', () => {
    // 4 columns of width 150: innerW = 4 * 150 + 3 * 12 = 636 -> frame width = 668
    const frame: LayoutFrame = { left: 0, top: 0, width: 668, height: 600 }
    const pieces: LayoutPiece[] = [
      { id: 'c0', aspect: 1 }, // col 0, h=150 -> hs=[162, 0, 0, 0]
      { id: 'c1', aspect: 0.5 }, // col 1, h=300 -> hs=[162, 312, 0, 0]
      { id: 'c2', aspect: 2 }, // col 2, h=75 -> hs=[162, 312, 87, 0]
      { id: 'c3', aspect: 1 }, // col 3, h=150 -> hs=[162, 312, 87, 162]
      // Pairs' taller sides: (0,1)=312, (1,2)=312, (2,3)=162 -> pair (2,3) wins at y=162!
      // Width = 2*150 + 12 = 312, height = 312 / 2 = 156 -> hs=[162, 312, 330, 330]
      { id: 'wide1', aspect: 2, span: 2 },
      // Next single piece goes to col 0 (162), h=150 -> hs=[324, 312, 330, 330]
      { id: 'under0', aspect: 1 },
      // Next single piece goes to col 1 (312), h=150 -> hs=[324, 474, 330, 330]
      { id: 'under1', aspect: 1 },
      // Now col 0 is 324, col 2 and col 3 are tied at 330. Fill col 0 by 150 -> hs=[486, 474, 330, 330]
      { id: 'fill0', aspect: 1 },
      // Now both columns under wide1 (col 2 and col 3) continue under it at y=330, leftmost first:
      { id: 'underWideL', aspect: 1 },
      { id: 'underWideR', aspect: 1 },
    ]
    const fit = makeAspectFit(pieces)
    const placed = arrange(frame, { layout: 'masonry', columns: 4, rowHeight: 120 }, pieces, fit)
    const expected: Placed[] = [
      { id: 'c0', left: 16, top: 16, width: 150, height: 150 },
      { id: 'c1', left: 178, top: 16, width: 150, height: 300 },
      { id: 'c2', left: 340, top: 16, width: 150, height: 75 },
      { id: 'c3', left: 502, top: 16, width: 150, height: 150 },
      { id: 'wide1', left: 340, top: 178, width: 312, height: 156 },
      { id: 'under0', left: 16, top: 178, width: 150, height: 150 },
      { id: 'under1', left: 178, top: 328, width: 150, height: 150 },
      { id: 'fill0', left: 16, top: 340, width: 150, height: 150 },
      { id: 'underWideL', left: 340, top: 346, width: 150, height: 150 },
      { id: 'underWideR', left: 502, top: 346, width: 150, height: 150 },
    ]
    expectPlacedClose(placed, expected, 'Y8 span 2 pair & continuation')
    expectPlacedClose(placed, referenceMasonry(frame, 4, pieces, fit), 'Y8 span 2 vs oracle')

    // Tie between two pairs: hs=[162, 162, 162] -> pair (0,1) and pair (1,2) tie, leftmost pair (0,1) wins.
    const tieFrame: LayoutFrame = { left: 0, top: 0, width: 506, height: 500 } // 3 cols of 150
    const tiePieces: LayoutPiece[] = [
      { id: 't0', aspect: 1 },
      { id: 't1', aspect: 1 },
      { id: 't2', aspect: 1 },
      { id: 'twide', aspect: 2, span: 2 },
    ]
    const tiePlaced = arrange(tieFrame, { layout: 'masonry', columns: 3, rowHeight: 120 }, tiePieces, makeAspectFit(tiePieces))
    expect(tiePlaced[3]!.left).toBeCloseTo(16, 9)
    expect(tiePlaced[3]!.top).toBeCloseTo(16 + 150 + 12, 9)
    expect(tiePlaced[3]!.width).toBeCloseTo(312, 9)
  })

  it('Y8: span: 2 is ignored when the frame has one column', () => {
    const frame: LayoutFrame = { left: 10, top: 20, width: 232, height: 380 } // innerW = 200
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
    // Question 1, Option A (make.cjs scaled 2x into board units: fx 14->28, fy 20->40, PAD 8->16, gap 6->12),
    // with fw 440 rather than 400 so three columns of at least LAYOUT_MIN_SLOT (M2) show: columns of 128.
    const frame: LayoutFrame = { left: 28, top: 40, width: 440, height: 460 }
    const x0 = 28 + LAYOUT_PAD
    const y0 = 40 + LAYOUT_PAD
    const colW = (440 - 2 * LAYOUT_PAD - 2 * LAYOUT_GAP) / 3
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
    // Question 2, Option A (make.cjs scaled 2x into board units: natW 150->300, lh 7->14, PAD 8->16, gap 6->12),
    // with fw 440 rather than 400 so three columns of at least LAYOUT_MIN_SLOT (M2) show: columns of 128.
    const frame: LayoutFrame = { left: 28, top: 40, width: 440, height: 460 }
    const x0 = 28 + LAYOUT_PAD
    const y0 = 40 + LAYOUT_PAD
    const colW = (440 - 2 * LAYOUT_PAD - 2 * LAYOUT_GAP) / 3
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
    // Question 4, Option A rebuilt in board units: 2 columns, frame width 300 -> colW = (300 - 32 - 12) / 2 = 128
    // (columns of at least LAYOUT_MIN_SLOT, M2).
    const sleevesFrame: LayoutFrame = { left: 16, top: 40, width: 300, height: 360 }
    const innerFrame: LayoutFrame = { left: 340, top: 40, width: 300, height: 360 }
    const colW = 128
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
        { id: 'E', left: 356, top: 56, width: colW, height: hE },
        { id: 'F', left: 356 + colW + 12, top: 56, width: colW, height: hF },
        { id: 'B', left: 356, top: 56 + hE + 12, width: colW, height: hB },
        { id: 'G', left: 356 + colW + 12, top: 56 + hF + 12, width: colW, height: hG },
        { id: 'H', left: 356, top: 56 + hE + 12 + hB + 12, width: colW, height: hH },
      ],
      'Q4 Option A Inner',
    )
    expectPlacedClose(innerPlaced, referenceMasonry(innerFrame, 2, innerWithSlot, innerFit), 'Q4 Inner vs oracle')
  })

  it('Y8: fixture from make.cjs Q7 Option B — photo B spans two columns and later photos flow under both', () => {
    // Question 7, Option B (make.cjs scaled 2x into board units: fx 14->28, fy 20->40, PAD 8->16, gap 6->12),
    // with fw 440 rather than 400 so three columns of at least LAYOUT_MIN_SLOT (M2) show: columns of 128.
    const frame: LayoutFrame = { left: 28, top: 40, width: 440, height: 460 }
    const x0 = 28 + LAYOUT_PAD
    const y0 = 40 + LAYOUT_PAD
    const colW = (440 - 2 * LAYOUT_PAD - 2 * LAYOUT_GAP) / 3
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
    const frame: LayoutFrame = { left: 0, top: 0, width: 400, height: 300 }
    expect(arrange(frame, { layout: 'rows', columns: 3, rowHeight: 120 }, [], makeAspectFit([]))).toEqual([])
  })

  it('Y9: a single piece fills the entire inside width by itself', () => {
    const frame: LayoutFrame = { left: 50, top: 30, width: 432, height: 370 } // innerW = 400
    const pieces: LayoutPiece[] = [{ id: 'solo', aspect: 2 }]
    const placed = arrange(frame, { layout: 'rows', columns: 3, rowHeight: 100 }, pieces, makeAspectFit(pieces))
    expectPlacedClose(placed, [{ id: 'solo', left: 66, top: 46, width: 400, height: 200 }], 'Y9 single')
  })

  it('Y9: a row closes on the piece that brings natural width to or past inside width, and every row including the last fills the width', () => {
    // innerW = 312, rowHeight = 100, gap = 12.
    // Row 0: a (1.5 -> 150) + gap (12) + b (1.5 -> 150) = 312 === innerW -> closes right at b!
    // Row 1: c (3.5 -> 350 >= 312) -> single wide piece closes its row immediately at height 312 / 3.5!
    // Row 2: d (1.0 -> 100) + gap (12) + e (1.0 -> 100) = 212 < 312 -> leftover last row stretched to 312 (each w=150, h=150)!
    const frame: LayoutFrame = { left: 0, top: 0, width: 344, height: 600 }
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
    expect(underPlaced[2]!.left + underPlaced[2]!.width).toBeCloseTo(rightOf(frame) - LAYOUT_PAD, 9)
  })

  it('Y9: adding a piece at the end changes only the last row (and leaves all earlier rows untouched)', () => {
    const frame: LayoutFrame = { left: 32, top: 48, width: 473.6, height: 652 }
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
    expect(after[7]!.left + after[7]!.width).toBeCloseTo(rightOf(frame) - LAYOUT_PAD, 9)
  })

  it('Y9: rows sizes pieces from their aspect (spec F6) rather than wrapped-text fit heights, and ignores span: 2', () => {
    const frame: LayoutFrame = { left: 0, top: 0, width: 344, height: 400 } // innerW = 312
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
    const frame: LayoutFrame = { left: 32, top: 48, width: innerW + 2 * LAYOUT_PAD, height: 652 }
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
    const frame: LayoutFrame = { left: 32, top: 48, width: innerW + 2 * LAYOUT_PAD, height: 652 }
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
    const frame: LayoutFrame = { left: 0, top: 0, width: 400, height: 300 }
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

// ---- Y12: where a drop lands, by halves (Column, Rows, Grid, and masonry while narrow) -------

// The halves rule reads only the places; the frame matters only to masonry (M8), where this one is too
// narrow to show its three columns (inside 228 holds one slot of LAYOUT_MIN_SLOT).
const HALVES_FRAME: LayoutFrame = { left: 0, top: 0, width: 260, height: 400 }
const dropBy = (layout: FrameLayout, placed: readonly Placed[], point: { x: number; y: number }) =>
  dropAt(HALVES_FRAME, { layout, columns: 3, rowHeight: 120 }, placed, point)

describe('Y12: where a drop lands by halves (dropAt outside M8)', () => {
  it('Y12: returns index 0 and no column in an empty frame for column, rows, grid and a masonry frame too narrow for its columns', () => {
    expect(shownColumns(HALVES_FRAME.width, 3)).toBeLessThan(3)
    const layouts: readonly FrameLayout[] = ['column', 'masonry', 'rows', 'grid']
    for (const layout of layouts) {
      expect(dropBy(layout, [], { x: 100, y: 100 }), layout).toEqual({ index: 0 })
      expect(dropBy(layout, [], { x: -50, y: -50 }), layout).toEqual({ index: 0 })
    }
  })

  it('Y12: uses upper half (before) and lower half (after) in column and in masonry while too narrow, with no column', () => {
    const colPlaced: Placed[] = [
      { id: 'a', left: 16, top: 16, width: 200, height: 100 },
      { id: 'b', left: 16, top: 128, width: 200, height: 80 },
      { id: 'c', left: 16, top: 220, width: 200, height: 120 },
    ]
    for (let i = 0; i < colPlaced.length; i++) {
      const p = colPlaced[i]!
      // Upper half -> i, even on the right side horizontally
      expect(dropBy('column', colPlaced, { x: p.left + p.width * 0.9, y: p.top + p.height * 0.25 })).toEqual({ index: i })
      // Lower half -> i + 1, even on the left side horizontally
      expect(dropBy('column', colPlaced, { x: p.left + p.width * 0.1, y: p.top + p.height * 0.75 })).toEqual({ index: i + 1 })
    }

    const masPlaced: Placed[] = [
      { id: 'a', left: 16, top: 16, width: 100, height: 120 },
      { id: 'b', left: 128, top: 16, width: 100, height: 80 },
      { id: 'c', left: 128, top: 108, width: 100, height: 100 },
      { id: 'd', left: 16, top: 148, width: 100, height: 90 },
    ]
    for (let i = 0; i < masPlaced.length; i++) {
      const p = masPlaced[i]!
      expect(dropBy('masonry', masPlaced, { x: p.left + p.width * 0.8, y: p.top + p.height * 0.2 })).toEqual({ index: i })
      expect(dropBy('masonry', masPlaced, { x: p.left + p.width * 0.2, y: p.top + p.height * 0.8 })).toEqual({ index: i + 1 })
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
        expect(dropBy(layout, rowPlaced, { x: p.left + p.width * 0.25, y: p.top + p.height * 0.9 }), `${layout} left ${i}`).toEqual({ index: i })
        // Right half -> i + 1, even near the top vertically
        expect(dropBy(layout, rowPlaced, { x: p.left + p.width * 0.75, y: p.top + p.height * 0.1 }), `${layout} right ${i}`).toEqual({ index: i + 1 })
      }
    }
  })

  it('Y12: at the exact centre of place i, returns i or i + 1 (column, rows, grid, masonry while too narrow)', () => {
    const placed: Placed[] = [
      { id: 'a', left: 16, top: 16, width: 100, height: 100 },
      { id: 'b', left: 128, top: 16, width: 100, height: 100 },
    ]
    for (const layout of ['column', 'masonry', 'rows', 'grid'] as const) {
      for (let i = 0; i < placed.length; i++) {
        const p = placed[i]!
        const drop = dropBy(layout, placed, { x: p.left + p.width / 2, y: p.top + p.height / 2 })
        expect([i, i + 1], `${layout} centre ${i}`).toContain(drop.index)
        expect(drop.column, `${layout} centre ${i} column`).toBeUndefined()
      }
    }
  })

  it('Y12: when no place holds the point, uses the nearest place (by rectangle distance) and the same halves', () => {
    const colPlaced: Placed[] = [
      { id: 'a', left: 16, top: 16, width: 200, height: 100 },
      { id: 'b', left: 16, top: 128, width: 200, height: 100 },
    ]
    // Above the first place -> before 0
    expect(dropBy('column', colPlaced, { x: 100, y: 0 }).index).toBe(0)
    // Below the last place -> after 1
    expect(dropBy('column', colPlaced, { x: 100, y: 300 }).index).toBe(2)
    // In the gap between a and b -> 1
    expect(dropBy('column', colPlaced, { x: 100, y: 122 }).index).toBe(1)
    // In the left padding margin beside b's upper half -> 1; beside b's lower half -> 2
    expect(dropBy('column', colPlaced, { x: 4, y: 145 }).index).toBe(1)
    expect(dropBy('column', colPlaced, { x: 4, y: 210 }).index).toBe(2)

    const rowPlaced: Placed[] = [
      { id: 'a', left: 16, top: 16, width: 120, height: 100 },
      { id: 'b', left: 148, top: 16, width: 120, height: 100 },
    ]
    // To the left of the first place -> 0
    expect(dropBy('rows', rowPlaced, { x: 0, y: 66 }).index).toBe(0)
    // To the right of the last place -> 2
    expect(dropBy('rows', rowPlaced, { x: 300, y: 66 }).index).toBe(2)
    // In the horizontal gap between a and b -> 1
    expect(dropBy('rows', rowPlaced, { x: 142, y: 66 }).index).toBe(1)

    // Nearest rectangle vs nearest centre: a is very tall (y: 16..416), b is short beside a's bottom (y: 360..400).
    // Point (120, 380) is 4px from a's right edge and 8px from b's left edge -> nearest place is a (lower half -> 1).
    const tallAndShort: Placed[] = [
      { id: 'a', left: 16, top: 16, width: 100, height: 400 },
      { id: 'b', left: 128, top: 360, width: 100, height: 40 },
    ]
    expect(dropBy('masonry', tallAndShort, { x: 120, y: 380 })).toEqual({ index: 1 })
  })
})

// ---- Y13: reachOf (spec F3) -----------------------------------------------------------------

describe('Y13: reachOf (F3)', () => {
  it('Y13: returns frame unchanged when placed is empty or all places fit within frame with bottom padding', () => {
    const frame: LayoutFrame = { left: 40, top: 20, width: 400, height: 300 }
    expect(reachOf(frame, [])).toEqual(frame)

    // Exact fit: bottom of last place + LAYOUT_PAD === frame.bottom (304 + 16 = 320)
    const exactFit: Placed[] = [{ id: 'a', left: 56, top: 36, width: 368, height: 268 }]
    expect(reachOf(frame, exactFit)).toEqual(frame)

    // Well inside
    const inside: Placed[] = [{ id: 'a', left: 56, top: 36, width: 368, height: 100 }]
    expect(reachOf(frame, inside)).toEqual(frame)
  })

  it('Y13: extends bottom to the overflowing bottom plus LAYOUT_PAD without mutating frame (including Q3 Option B fixture)', () => {
    const frame: LayoutFrame = { left: 80, top: 40, width: 192, height: 260 }
    const snapshot = structuredClone(frame)
    const placed: Placed[] = [
      { id: 'A', left: 96, top: 56, width: 160, height: 100 },
      { id: 'B', left: 96, top: 168, width: 160, height: 120 },
      { id: 'C', left: 96, top: 300, width: 160, height: 110 },
    ]
    const reach = reachOf(frame, placed)
    expect(reach).toEqual({ left: 80, top: 40, width: 192, height: 300 + 110 + LAYOUT_PAD - 40 })
    expect(frame).toEqual(snapshot)
  })

  it('Y13: in masonry, reachOf extends to the lowest place even when an earlier column runs lower than the last piece', () => {
    // Column 0 has a very tall piece (bottom = 516); column 1 finishes with a short last piece (bottom = 128).
    // Decision 2 requires every member running past the frame bottom to stay within the reach.
    const frame: LayoutFrame = { left: 0, top: 0, width: 244, height: 300 }
    const placed: Placed[] = [
      { id: 'tall', left: 16, top: 16, width: 100, height: 500 },
      { id: 'short1', left: 128, top: 16, width: 100, height: 50 },
      { id: 'short2', left: 128, top: 78, width: 100, height: 50 },
    ]
    expect(reachOf(frame, placed)).toEqual({ left: 0, top: 0, width: 244, height: 516 + LAYOUT_PAD })
  })
})

// ---- Y14: Idempotency and determinism -------------------------------------------------------

describe('Y14: arranging twice changes nothing', () => {
  it('Y14: arranging twice with the same inputs produces bit-identical rectangles (toBe)', () => {
    const frame: LayoutFrame = { left: 17, top: -33, width: 476, height: 333 }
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

      // Re-arranging against the frame's reach is also bit-identical: its height never shifts places, and in a
      // frame at least one slot wide its width is the frame's (M11).
      const fromReach = arrange(reachOf(frame, first), settings, pieces, fit)
      expectPlacedBitIdentical(fromReach, first, `Y14 ${layout} with reach`)
    }
  })

  it('Y14: feeding placed sizes back through a stateful fit in column and masonry produces bit-identical rectangles (toBe)', () => {
    const frame: LayoutFrame = { left: 28, top: 40, width: 400, height: 260 }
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
        const innerRight = rightOf(scene.frame) - LAYOUT_PAD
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
        expect(last.left + last.width, `rows seed ${seed} row right`).toBeCloseTo(rightOf(rows.frame) - LAYOUT_PAD, 9)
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

  it('Y12: across 200 seeds per layout (masonry too narrow for its columns), dropAt at centre of place i is i or i + 1 with no column, and inserting at its index puts the piece at or beside the target', () => {
    for (const layout of SUPPORTED_LAYOUTS) {
      for (let seed = 1; seed <= SEEDS; seed++) {
        // Masonry follows the halves rule only while it shows fewer than its columns (M8): two or more, narrow.
        const scene =
          layout === 'masonry'
            ? generateScene(seed, { layout, minPieces: 1, maxPieces: 24, columns: 2 + (seed % 5), width: 'narrow' })
            : generateScene(seed, { layout, minPieces: 1, maxPieces: 24 })
        const placed = arrange(scene.frame, scene.settings, scene.pieces, scene.aspectFit)
        const rng = createRng(seed * 31 + layout.length)
        const indexAt = (point: { x: number; y: number }) => {
          const drop = dropAt(scene.frame, scene.settings, placed, point)
          expect(drop.column, `${layout} seed ${seed} no column`).toBeUndefined()
          return drop.index
        }

        // Check centre property for every place i in this scene.
        for (let i = 0; i < placed.length; i++) {
          const p = placed[i]!
          const centreIdx = indexAt({ x: p.left + p.width / 2, y: p.top + p.height / 2 })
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

        const beforeIdx = indexAt(firstHalfPoint)
        expect(beforeIdx, `${layout} seed ${seed} first half of ${i}`).toBe(i)
        const afterIdx = indexAt(secondHalfPoint)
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

// ---- Y6 and M2: a frame too narrow for its columns ------------------------------------------

describe('M2: a frame too narrow for its columns', () => {
  // Below one slot (0 to 151), exactly one slot (152), and around the widths where a second (284)
  // and third (416) column of LAYOUT_MIN_SLOT appear; 520 is comfortably wide for three.
  const WIDTHS = [0, 24, 100, 151, 152, 200, 283, 284, 300, 415, 416, 520] as const
  const WIDE = 520
  const LEFT = -37
  const TOP = 50
  const frameOf = (width: number): LayoutFrame => ({ left: LEFT, top: TOP, width, height: 300 })
  const x0 = LEFT + LAYOUT_PAD
  const y0 = TOP + LAYOUT_PAD
  /** Columns shown, worked out here from rule M2 for whole-number widths. */
  const expectedShown = (width: number, columns: number) =>
    Math.max(1, Math.min(columns, Math.floor((width - 2 * LAYOUT_PAD + LAYOUT_GAP) / (120 + LAYOUT_GAP))))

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

  it('M2: column places keep LAYOUT_PAD on the left and top, LAYOUT_GAP between them, are never narrower than LAYOUT_MIN_SLOT (120), and run past the right edge only below one slot', () => {
    expect(LAYOUT_MIN_SLOT).toBe(120)
    for (const width of WIDTHS) {
      const frame = frameOf(width)
      const ctx = `column width ${width}`
      const placed = arrange(frame, { layout: 'column', columns: 1, rowHeight: 120 }, spanPieces, fit)
      expectSound(placed, spanPieces.length, ctx)
      const slot = Math.max(120, width - 2 * LAYOUT_PAD)
      for (const p of placed) {
        expect(p.left, `${ctx} left`).toBe(x0)
        expect(p.width, `${ctx} width`).toBe(slot)
      }
      const right = placed[0]!.left + placed[0]!.width
      if (width < 2 * LAYOUT_PAD + 120) expect(right, `${ctx} runs past the right edge`).toBeGreaterThan(rightOf(frame) - LAYOUT_PAD)
      else expect(right, `${ctx} inside the right edge`).toBe(rightOf(frame) - LAYOUT_PAD)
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
      it(`M2: masonry with ${label} shows as many columns of at least LAYOUT_MIN_SLOT as fit, dealt like masonry, and runs past the right edge only below one slot`, () => {
        for (const width of WIDTHS) {
          const frame = frameOf(width)
          const ctx = `masonry ${label} width ${width}`
          const placed = arrange(frame, { layout: 'masonry', columns, rowHeight: 120 }, pieces, fit)
          expectSound(placed, pieces.length, ctx)
          const shown = expectedShown(width, columns)
          expect(shownColumns(width, columns), `${ctx} shown`).toBe(shown)
          const inside = width - 2 * LAYOUT_PAD
          const colW = inside < 120 ? 120 : (inside - LAYOUT_GAP * (shown - 1)) / shown
          expect(columnWidth(width, columns), `${ctx} columnWidth`).toBe(colW)
          expect(colW, `${ctx} column floor`).toBeGreaterThanOrEqual(120)
          for (let i = 0; i < placed.length; i++) {
            const p = placed[i]!
            const spans = shown > 1 && pieces[i]!.span === 2
            expect(p.width, `${ctx}[${i}] width`).toBeCloseTo(spans ? 2 * colW + LAYOUT_GAP : colW, 9)
            // Every place starts on a column line: x0 + c * (colW + LAYOUT_GAP) for a whole c.
            const c = (p.left - x0) / (colW + LAYOUT_GAP)
            expect(Math.abs(c - Math.round(c)), `${ctx}[${i}] on a column line`).toBeLessThan(1e-9)
            expect(Math.round(c), `${ctx}[${i}] column index`).toBeGreaterThanOrEqual(0)
            expect(Math.round(c) + (spans ? 2 : 1), `${ctx}[${i}] last column shown`).toBeLessThanOrEqual(shown)
            // A column is reported only while every column shows (M4, M5).
            expect(p.column, `${ctx}[${i}] column`).toBe(shown === columns ? Math.round(c) : undefined)
          }
          // Dealt exactly as masonry deals, among the columns that show.
          if (inside >= 120) expectPlacedClose(placed, referenceMasonry(frame, shown, pieces, fit), `${ctx} vs oracle`)
          const right = Math.max(...placed.map((p) => p.left + p.width))
          if (width < 2 * LAYOUT_PAD + 120) expect(right, `${ctx} runs past the right edge`).toBeGreaterThan(rightOf(frame) - LAYOUT_PAD)
          else expect(right, `${ctx} inside the right edge`).toBeLessThanOrEqual(rightOf(frame) - LAYOUT_PAD + EPS)
        }
        // Wide enough: the floor changes nothing.
        const wideFrame = frameOf(WIDE)
        const wide = arrange(wideFrame, { layout: 'masonry', columns, rowHeight: 120 }, pieces, fit)
        expectPlacedClose(wide, referenceMasonry(wideFrame, columns, pieces, fit), `masonry ${label} wide`)
      })
    }
  }

  for (const rowHeight of [120, 1]) {
    it(`M2: rows at row height ${rowHeight} fill the inside width, or LAYOUT_MIN_SLOT when narrower, start every row LAYOUT_PAD inside the left edge and keep LAYOUT_GAP`, () => {
      for (const width of WIDTHS) {
        const frame = frameOf(width)
        const ctx = `rows ${rowHeight} width ${width}`
        const placed = arrange(frame, { layout: 'rows', columns: 3, rowHeight }, spanPieces, fit)
        expectSound(placed, spanPieces.length, ctx)
        const inside = Math.max(120, width - 2 * LAYOUT_PAD)
        for (const row of groupIntoRows(placed)) {
          expect(row[0]!.left, `${ctx} row start`).toBe(x0)
          const last = row[row.length - 1]!
          expect(last.left + last.width - x0, `${ctx} row fills the slot`).toBeCloseTo(inside, 9)
        }
        for (const p of placed) expect(p.column, `${ctx} no column`).toBeUndefined()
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

  it('M2: shownColumns gains a column exactly at the width where one more slot of 120 and its gap fit, for 1 to 8 columns', () => {
    for (let columns = 1; columns <= 8; columns++) {
      for (let c = 1; c <= 8; c++) {
        const at = 2 * LAYOUT_PAD + c * 120 + (c - 1) * LAYOUT_GAP // 20 + 132c: 152, 284, 416, ... 1076
        expect(shownColumns(at, columns), `columns ${columns} at ${at}`).toBe(Math.min(columns, c))
        expect(shownColumns(at - 1e-9, columns), `columns ${columns} just under ${at}`).toBe(Math.max(1, Math.min(columns, c - 1)))
        expect(shownColumns(at + 131.999, columns), `columns ${columns} just under the next`).toBe(Math.min(columns, c))
      }
      expect(shownColumns(0, columns), `columns ${columns} at 0`).toBe(1)
      expect(shownColumns(-50, columns), `columns ${columns} negative`).toBe(1)
      expect(shownColumns(100000, columns), `columns ${columns} very wide`).toBe(columns)
    }
  })

  it('M2: columnWidth shares the inside among the columns shown: exactly LAYOUT_MIN_SLOT at each boundary, wider between, LAYOUT_MIN_SLOT below one slot, and a column frame\'s width with columns 1', () => {
    for (let columns = 1; columns <= 8; columns++) {
      for (let c = 1; c <= columns; c++) {
        const at = 2 * LAYOUT_PAD + c * 120 + (c - 1) * LAYOUT_GAP
        expect(columnWidth(at, columns), `columns ${columns} at ${at}`).toBe(120)
        expect(columnWidth(at - 1, columns), `columns ${columns} under ${at}`).toBe(
          c === 1 ? 120 : (at - 1 - 2 * LAYOUT_PAD - LAYOUT_GAP * (c - 2)) / (c - 1),
        )
        expect(columnWidth(at - 1, columns), `columns ${columns} under ${at} floor`).toBeGreaterThanOrEqual(120)
      }
      for (const width of [0, 24, 100, 151]) expect(columnWidth(width, columns), `columns ${columns} width ${width}`).toBe(120)
    }
    for (const width of [152, 200, 520, 1000.5]) expect(columnWidth(width, 1)).toBe(width - 2 * LAYOUT_PAD)
    // Three columns at 440: (440 - 32 - 24) / 3 = 128; set to 3, showing 2 at 400: (400 - 32 - 12) / 2 = 178.
    expect(columnWidth(440, 3)).toBe(128)
    expect(shownColumns(400, 3)).toBe(2)
    expect(columnWidth(400, 3)).toBe(178)
  })
})

// ---- M1: the frame as stored -----------------------------------------------------------------

describe('M1: every decision uses the frame width only', () => {
  const POSITIONS = [
    { left: 10.1, top: 512.1 },
    { left: 512.1, top: 10.1 },
    { left: 212.2, top: -0.3 },
    { left: -333.7, top: 98765.3 },
  ] as const

  function expectTranslated(
    moved: readonly Placed[],
    base: readonly Placed[],
    movedFrame: LayoutFrame,
    baseFrame: LayoutFrame,
    ctx: string,
  ): void {
    expect(moved.length, `${ctx}: count`).toBe(base.length)
    for (let i = 0; i < base.length; i++) {
      const m = moved[i]!
      const b = base[i]!
      expect(m.id, `${ctx}[${i}].id`).toBe(b.id)
      expect(m.width, `${ctx}[${i}].width`).toBe(b.width)
      expect(m.height, `${ctx}[${i}].height`).toBe(b.height)
      expect(m.column, `${ctx}[${i}].column`).toBe(b.column)
      expect(Math.abs(m.left - movedFrame.left - (b.left - baseFrame.left)), `${ctx}[${i}].left offset`).toBeLessThanOrEqual(1e-9)
      expect(Math.abs(m.top - movedFrame.top - (b.top - baseFrame.top)), `${ctx}[${i}].top offset`).toBeLessThanOrEqual(1e-9)
    }
    const rowsOf = (placed: readonly Placed[]) => groupIntoRows(placed).map((row) => row.map((p) => p.id))
    expect(rowsOf(moved), `${ctx}: rows`).toEqual(rowsOf(base))
  }

  it('M1: reviewer scene — a Rows frame 254 wide at row height 120 with aspects [1, 0.75, 1] keeps its first row full at the second photo wherever the frame stands', () => {
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 1 },
      { id: 'b', aspect: 0.75 },
      { id: 'c', aspect: 1 },
    ]
    const settings: LayoutSettings = { layout: 'rows', columns: 3, rowHeight: 120 }
    const baseFrame: LayoutFrame = { left: 0, top: 0, width: 254, height: 400 }
    const base = arrange(baseFrame, settings, pieces, makeAspectFit(pieces))
    // Inside 222 = 120 + 12 + 90: the first row is exactly full, so c starts the second row.
    expectPlacedBitIdentical(
      base,
      [
        { id: 'a', left: 16, top: 16, width: 120, height: 120 },
        { id: 'b', left: 148, top: 16, width: 90, height: 120 },
        { id: 'c', left: 16, top: 148, width: 222, height: 222 },
      ],
      'rows at 0',
    )
    for (const at of [{ left: 10.1, top: 0 }, ...POSITIONS]) {
      const frame: LayoutFrame = { ...at, width: 254, height: 400 }
      expectTranslated(arrange(frame, settings, pieces, makeAspectFit(pieces)), base, frame, baseFrame, `rows at ${at.left}`)
    }
  })

  it('M1: reviewer scene — a masonry frame 300 wide moved to 212.2 still sends the third photo under the first across the 0.01 tie', () => {
    // Two columns of 128. A is 128 tall, B 127.99: their columns are level within the tie, so C goes left.
    const pieces: LayoutPiece[] = [
      { id: 'A', aspect: 1 },
      { id: 'B', aspect: 128 / 127.99 },
      { id: 'C', aspect: 1 },
    ]
    const settings: LayoutSettings = { layout: 'masonry', columns: 2, rowHeight: 120 }
    const baseFrame: LayoutFrame = { left: 0, top: 0, width: 300, height: 400 }
    const base = arrange(baseFrame, settings, pieces, makeAspectFit(pieces))
    expect(base.map((p) => p.column)).toEqual([0, 1, 0])
    for (const at of POSITIONS) {
      const frame: LayoutFrame = { ...at, width: 300, height: 400 }
      const moved = arrange(frame, settings, pieces, makeAspectFit(pieces))
      expect(moved.map((p) => p.column), `masonry at ${at.left}`).toEqual([0, 1, 0])
      expectTranslated(moved, base, frame, baseFrame, `masonry at ${at.left}`)
    }
  })

  it('M1: across 200 seeds per layout (frames that fit and frames too narrow), moving the frame changes no size, row or column and moves every place by exactly the translation', () => {
    for (const layout of SUPPORTED_LAYOUTS) {
      for (const width of ['fits', 'narrow'] as const) {
        for (let seed = 1; seed <= SEEDS; seed++) {
          const columns = width === 'narrow' && layout === 'masonry' ? { columns: 2 + (seed % 5) } : {}
          const scene = generateScene(seed, { layout, width, ...columns })
          const fit = layout === 'rows' ? scene.aspectFit : seed % 2 === 0 ? scene.wrappedTextFit : scene.aspectFit
          const base = arrange(scene.frame, scene.settings, scene.pieces, fit)
          for (const at of POSITIONS) {
            const frame: LayoutFrame = { ...at, width: scene.frame.width, height: scene.frame.height }
            const moved = arrange(frame, scene.settings, scene.pieces, fit)
            expectTranslated(moved, base, frame, scene.frame, `${layout} ${width} seed ${seed} at ${at.left}`)
          }
        }
      }
    }
  })
})

// ---- M4 and M5: masonry by remembered column -------------------------------------------------

const MASONRY = (columns: number): LayoutSettings => ({ layout: 'masonry', columns, rowHeight: 120 })

// The drop questions' two scenes (docs/agent-canvas-layout-drop-questions/make.cjs, q1Scene), rebuilt in board
// units: a frame 440 wide at (28, 40) with three columns of 128 (x0 44, y0 56; columns at 44, 184, 324).
const DROP_FRAME: LayoutFrame = { left: 28, top: 40, width: 440, height: 400 }
const DX0 = 44
const DY0 = 56
const DCOL = 128
const DSTEP = DCOL + LAYOUT_GAP
const SCENE1_BEFORE: LayoutPiece[] = [
  { id: 'A', aspect: 1.2 },
  { id: 'B', aspect: 0.7 },
  { id: 'C', aspect: 2 },
  { id: 'D', aspect: 1.5, span: 2 },
  { id: 'E', aspect: 1 },
  { id: 'F', aspect: 0.8 },
]
const SCENE2_BEFORE: LayoutPiece[] = [
  { id: 'A', aspect: 0.6 },
  { id: 'B', aspect: 1.4 },
  { id: 'C', aspect: 1 },
  { id: 'D', aspect: 1.5 },
  { id: 'E', aspect: 1.2 },
  { id: 'F', aspect: 0.9 },
  { id: 'G', aspect: 1.6 },
]

/** Scene 1, option C: G (aspect 1) dropped on the upper half of the wide photo D at its left goes into column 0 above D. */
function scene1OptionC(): Placed[] {
  const hA = DCOL / 1.2
  const hB = DCOL / 0.7
  const hD = (2 * DCOL + LAYOUT_GAP) / 1.5
  return [
    { id: 'A', left: DX0, top: DY0, width: DCOL, height: hA, column: 0 },
    { id: 'B', left: DX0 + DSTEP, top: DY0, width: DCOL, height: hB, column: 1 },
    { id: 'C', left: DX0 + 2 * DSTEP, top: DY0, width: DCOL, height: 64, column: 2 },
    { id: 'G', left: DX0, top: DY0 + hA + LAYOUT_GAP, width: DCOL, height: 128, column: 0 },
    // D covers columns 0 and 1, under the taller of them: column 0, now holding A and G.
    { id: 'D', left: DX0, top: DY0 + hA + LAYOUT_GAP + 128 + LAYOUT_GAP, width: 2 * DCOL + LAYOUT_GAP, height: hD, column: 0 },
    { id: 'E', left: DX0 + 2 * DSTEP, top: DY0 + 64 + LAYOUT_GAP, width: DCOL, height: 128, column: 2 },
    { id: 'F', left: DX0 + 2 * DSTEP, top: DY0 + 64 + LAYOUT_GAP + 128 + LAYOUT_GAP, width: DCOL, height: 160, column: 2 },
  ]
}

/** Scene 2, option C: H (aspect 1) dropped on the upper half of G at the foot of column 0 takes G's place; G stays in column 0 under it. */
function scene2OptionC(): Placed[] {
  const hA = DCOL / 0.6
  const hB = DCOL / 1.4
  const hD = DCOL / 1.5
  const hE = DCOL / 1.2
  const hF = DCOL / 0.9
  return [
    { id: 'A', left: DX0, top: DY0, width: DCOL, height: hA, column: 0 },
    { id: 'B', left: DX0 + DSTEP, top: DY0, width: DCOL, height: hB, column: 1 },
    { id: 'C', left: DX0 + 2 * DSTEP, top: DY0, width: DCOL, height: 128, column: 2 },
    { id: 'D', left: DX0 + DSTEP, top: DY0 + hB + LAYOUT_GAP, width: DCOL, height: hD, column: 1 },
    { id: 'E', left: DX0 + 2 * DSTEP, top: DY0 + 128 + LAYOUT_GAP, width: DCOL, height: hE, column: 2 },
    { id: 'F', left: DX0 + DSTEP, top: DY0 + hB + LAYOUT_GAP + hD + LAYOUT_GAP, width: DCOL, height: hF, column: 1 },
    { id: 'H', left: DX0, top: DY0 + hA + LAYOUT_GAP, width: DCOL, height: 128, column: 0 },
    { id: 'G', left: DX0, top: DY0 + hA + LAYOUT_GAP + 128 + LAYOUT_GAP, width: DCOL, height: 80, column: 0 },
  ]
}

const withColumns = (pieces: readonly LayoutPiece[], columns: readonly (number | undefined)[]): LayoutPiece[] =>
  pieces.map((p, i) => (columns[i] === undefined ? p : { ...p, column: columns[i] }))

function expectColumns(placed: readonly Placed[], expected: readonly (number | undefined)[], ctx: string): void {
  expect(placed.map((p) => p.column), `${ctx}: columns`).toEqual(expected)
}

/** Gives pieces remembered columns: most in range, a few out of range or not whole, the rest none. */
function rememberSome(pieces: readonly LayoutPiece[], columns: number, seed: number): LayoutPiece[] {
  const rng = createRng(seed * 7 + 3)
  return pieces.map((p) => {
    const r = rng.next()
    if (r < 0.6) return { ...p, column: rng.int(0, columns - 1) }
    if (r < 0.66) return { ...p, column: rng.pick([columns, -1, 0.5, columns + 7]) }
    return p
  })
}

describe('M4: masonry by remembered column, when every column shows', () => {
  it('M4: fixture — drop questions scene 1 before the drop deals the six photos and reports their columns', () => {
    const placed = arrange(DROP_FRAME, MASONRY(3), SCENE1_BEFORE, makeAspectFit(SCENE1_BEFORE))
    expectColumns(placed, [0, 1, 2, 0, 2, 2], 'scene 1 before')
    expectPlacedClose(placed, referenceMasonry(DROP_FRAME, 3, SCENE1_BEFORE, makeAspectFit(SCENE1_BEFORE)), 'scene 1 before vs oracle')
    // Fed back, the remembered columns give the same places (Y14).
    const stored = withColumns(SCENE1_BEFORE, placed.map((p) => p.column))
    expectPlacedBitIdentical(arrange(DROP_FRAME, MASONRY(3), stored, makeAspectFit(SCENE1_BEFORE)), placed, 'scene 1 before fed back')
  })

  it('M4: fixture — drop questions scene 1 option C: G remembered in column 0 before D sits under A, and only column 0 and the wide D move', () => {
    const pieces = withColumns(
      [...SCENE1_BEFORE.slice(0, 3), { id: 'G', aspect: 1 }, ...SCENE1_BEFORE.slice(3)],
      [0, 1, 2, 0, 0, 2, 2],
    )
    const fit = makeAspectFit(pieces)
    const placed = arrange(DROP_FRAME, MASONRY(3), pieces, fit)
    expectPlacedClose(placed, scene1OptionC(), 'scene 1 option C')
    expectColumns(placed, [0, 1, 2, 0, 0, 2, 2], 'scene 1 option C')
    expectPlacedClose(placed, referenceRememberedMasonry(DROP_FRAME, 3, pieces, fit), 'scene 1 option C vs oracle')
  })

  it('M4: fixture — drop questions scene 2 option C: H remembered in column 0 before G takes its place and G stays in column 0 under it', () => {
    const before = arrange(DROP_FRAME, MASONRY(3), SCENE2_BEFORE, makeAspectFit(SCENE2_BEFORE))
    expectColumns(before, [0, 1, 2, 1, 2, 1, 0], 'scene 2 before')
    const pieces = withColumns(
      [...SCENE2_BEFORE.slice(0, 6), { id: 'H', aspect: 1 }, SCENE2_BEFORE[6]!],
      [0, 1, 2, 1, 2, 1, 0, 0],
    )
    const placed = arrange(DROP_FRAME, MASONRY(3), pieces, makeAspectFit(pieces))
    expectPlacedClose(placed, scene2OptionC(), 'scene 2 option C')
    expectColumns(placed, [0, 1, 2, 1, 2, 1, 0, 0], 'scene 2 option C')
  })

  // The columns questions (docs/agent-canvas-layout-columns-questions/make.cjs), rebuilt in board units:
  // a frame 572 wide at (0, 0): three columns of 172, or four of 126.
  const COLS_FRAME: LayoutFrame = { left: 0, top: 0, width: 572, height: 600 }
  const PHOTOS: LayoutPiece[] = [
    { id: 'A', aspect: 1.5, column: 0 },
    { id: 'B', aspect: 1.2, column: 0 },
    { id: 'C', aspect: 1.8, column: 0 },
    { id: 'D', aspect: 1.4, column: 1 },
    { id: 'E', aspect: 1.1, column: 1 },
    { id: 'F', aspect: 1.6, column: 2 },
    { id: 'G', aspect: 1.3, column: 2 },
    { id: 'H', aspect: 1.9, column: 2 },
  ]
  const photosFit = makeAspectFit(PHOTOS)
  /** Each photo stacked in the column it remembers, columns `colW` wide. */
  function grouped(colW: number): Placed[] {
    const y = [16, 16, 16, 16]
    return PHOTOS.map((p) => {
      const c = p.column!
      const height = colW / p.aspect
      const place = { id: p.id, left: 16 + c * (colW + LAYOUT_GAP), top: y[c]!, width: colW, height, column: c }
      y[c] = y[c]! + height + LAYOUT_GAP
      return place
    })
  }

  it('M4: fixture — columns questions "before": eight photos grouped by hand stay three, two and three in their columns', () => {
    const placed = arrange(COLS_FRAME, MASONRY(3), PHOTOS, photosFit)
    expectPlacedClose(placed, grouped(172), 'columns before')
    expectColumns(placed, [0, 0, 0, 1, 1, 2, 2, 2], 'columns before')
    // Not what dealing gives: dealt, B would go to column 1.
    expect(referenceMasonry(COLS_FRAME, 3, PHOTOS, photosFit)[1]!.left).toBe(16 + 172 + LAYOUT_GAP)
  })

  it('M4 (F13): fixture — columns questions 1 option A: raised to four columns, every photo stays in its column, narrower, and the new column is empty', () => {
    const placed = arrange(COLS_FRAME, MASONRY(4), PHOTOS, photosFit)
    expectPlacedClose(placed, grouped(126), 'columns 1A')
    expectColumns(placed, [0, 0, 0, 1, 1, 2, 2, 2], 'columns 1A')
    for (const p of placed) expect(p.left + p.width, `${p.id} left of column 3`).toBeLessThan(16 + 3 * (126 + LAYOUT_GAP))
  })

  it('M4, M5 (F14): fixture — columns questions 2 option C: lowered to two with columns forgotten, or narrowed to show two of three, everything is dealt again', () => {
    const forgotten = PHOTOS.map(({ id, aspect }) => ({ id, aspect }))
    // Lowered: the editor forgets every column (M6) and the frame deals all eight into two columns.
    const lowered = arrange(COLS_FRAME, MASONRY(2), forgotten, photosFit)
    expectPlacedClose(lowered, referenceMasonry(COLS_FRAME, 2, forgotten, photosFit), 'columns 2C lowered')
    expect(lowered.every((p) => p.column === 0 || p.column === 1)).toBe(true)
    // Narrowed to 400 wide: set to three, showing two; every photo still remembers its column but is dealt.
    const narrowFrame: LayoutFrame = { left: 0, top: 0, width: 400, height: 600 }
    const narrowed = arrange(narrowFrame, MASONRY(3), PHOTOS, photosFit)
    expectPlacedClose(narrowed, referenceMasonry(narrowFrame, 2, forgotten, photosFit), 'columns 2C narrowed')
    expectColumns(narrowed, PHOTOS.map(() => undefined), 'columns 2C narrowed')
    // At the same width, lowering and narrowing give the same places; only lowering reports columns to store.
    const loweredNarrow = arrange(narrowFrame, MASONRY(2), forgotten, photosFit)
    for (let i = 0; i < PHOTOS.length; i++) {
      expect(narrowed[i]!.left).toBe(loweredNarrow[i]!.left)
      expect(narrowed[i]!.top).toBe(loweredNarrow[i]!.top)
      expect(narrowed[i]!.width).toBe(loweredNarrow[i]!.width)
      expect(narrowed[i]!.height).toBe(loweredNarrow[i]!.height)
    }
  })

  it('M4: a span: 2 piece remembered in the last column covers it and the one to its left, and reports the left one', () => {
    const base: LayoutPiece[] = [
      { id: 'a', aspect: 1, column: 0 },
      { id: 'b', aspect: 1, column: 1 },
      { id: 'c', aspect: 1, column: 2 },
    ]
    const wide = (column: number): LayoutPiece => ({ id: 'w', aspect: 2, span: 2, column })
    const under: LayoutPiece = { id: 'u', aspect: 1, column: 1 }
    const pieces = [...base, wide(2), under]
    const fit = makeAspectFit(pieces)
    const placed = arrange(DROP_FRAME, MASONRY(3), pieces, fit)
    const wTop = DY0 + 128 + LAYOUT_GAP
    const wHeight = (2 * DCOL + LAYOUT_GAP) / 2
    expectPlacedClose(
      placed,
      [
        { id: 'a', left: DX0, top: DY0, width: DCOL, height: 128 },
        { id: 'b', left: DX0 + DSTEP, top: DY0, width: DCOL, height: 128 },
        { id: 'c', left: DX0 + 2 * DSTEP, top: DY0, width: DCOL, height: 128 },
        { id: 'w', left: DX0 + DSTEP, top: wTop, width: 2 * DCOL + LAYOUT_GAP, height: wHeight },
        // Column 1 continues under the wide piece.
        { id: 'u', left: DX0 + DSTEP, top: wTop + wHeight + LAYOUT_GAP, width: DCOL, height: 128 },
      ],
      'span in the last column',
    )
    expectColumns(placed, [0, 1, 2, 1, 1], 'span in the last column')
    // Remembered in column 1, the same piece takes the same place; in column 0 it covers columns 0 and 1.
    expectPlacedBitIdentical(arrange(DROP_FRAME, MASONRY(3), [...base, wide(1), under], fit), placed, 'span in column 1')
    const left = arrange(DROP_FRAME, MASONRY(3), [...base, wide(0)], fit)
    expect(left[3]!.left).toBe(DX0)
    expect(left[3]!.column).toBe(0)
    // One column ignores span: a remembered column 0 is a plain column.
    const one: LayoutFrame = { left: 0, top: 0, width: 300, height: 400 }
    const single = arrange(one, MASONRY(1), [{ id: 'w', aspect: 2, span: 2, column: 0 }], fit)
    expect(single[0]).toMatchObject({ left: 16, width: 268, column: 0 })
  })

  it('M4: remembered and dealt pieces mix in order: a dealt piece goes to the shortest column at its turn', () => {
    const pieces: LayoutPiece[] = [
      { id: 'p0', aspect: 1, column: 2 }, // column 2: hs [0, 0, 140]
      { id: 'p1', aspect: 1 }, // dealt, shortest column 0: hs [140, 0, 140]
      { id: 'p2', aspect: 2, column: 2 }, // column 2 under p0, 64 tall: hs [140, 0, 216]
      { id: 'p3', aspect: 0.5 }, // dealt, shortest column 1, 256 tall: hs [140, 268, 216]
      { id: 'p4', aspect: 2, span: 2 }, // dealt pair: (0,1) 268 and (1,2) 268 tie, leftmost (0,1)
      { id: 'p5', aspect: 1, column: 2 }, // column 2 under p2
    ]
    const fit = makeAspectFit(pieces)
    const placed = arrange(DROP_FRAME, MASONRY(3), pieces, fit)
    const wide = 2 * DCOL + LAYOUT_GAP
    expectPlacedClose(
      placed,
      [
        { id: 'p0', left: DX0 + 2 * DSTEP, top: DY0, width: DCOL, height: 128 },
        { id: 'p1', left: DX0, top: DY0, width: DCOL, height: 128 },
        { id: 'p2', left: DX0 + 2 * DSTEP, top: DY0 + 140, width: DCOL, height: 64 },
        { id: 'p3', left: DX0 + DSTEP, top: DY0, width: DCOL, height: 256 },
        { id: 'p4', left: DX0, top: DY0 + 268, width: wide, height: wide / 2 },
        { id: 'p5', left: DX0 + 2 * DSTEP, top: DY0 + 216, width: DCOL, height: 128 },
      ],
      'mixed',
    )
    expectColumns(placed, [2, 0, 2, 1, 0, 2], 'mixed')
    expectPlacedClose(placed, referenceRememberedMasonry(DROP_FRAME, 3, pieces, fit), 'mixed vs oracle')
  })

  it('M4: a remembered column the frame does not have (past the last, negative, not whole) is dealt like no column, and the dealt column is reported', () => {
    for (const column of [3, 4, 99, -1, 0.5, 2.0000001]) {
      const pieces: LayoutPiece[] = SCENE1_BEFORE.map((p, i) => (i % 2 === 0 ? { ...p, column } : p))
      const placed = arrange(DROP_FRAME, MASONRY(3), pieces, makeAspectFit(pieces))
      expectPlacedClose(placed, referenceMasonry(DROP_FRAME, 3, SCENE1_BEFORE, makeAspectFit(SCENE1_BEFORE)), `column ${column}`)
      expectColumns(placed, [0, 1, 2, 0, 2, 2], `column ${column}`)
    }
  })

  it('M4: column and rows report no column, whatever the pieces remember', () => {
    const pieces = withColumns(SCENE1_BEFORE, [0, 1, 2, 0, 2, 2])
    for (const layout of ['column', 'rows'] as const) {
      const placed = arrange(DROP_FRAME, { layout, columns: 3, rowHeight: 120 }, pieces, makeAspectFit(pieces))
      for (const p of placed) expect('column' in p, `${layout} ${p.id}`).toBe(false)
    }
  })

  it('M4: across 200 seeds, remembered pieces sit in their columns, dealt ones as the oracle deals them, never overlapping or closer than LAYOUT_GAP', () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const scene = generateScene(seed, { layout: 'masonry' })
      const columns = scene.settings.columns
      const pieces = rememberSome(scene.pieces, columns, seed)
      const fit = seed % 2 === 0 ? scene.wrappedTextFit : scene.aspectFit
      const placed = arrange(scene.frame, scene.settings, pieces, fit)
      const ctx = `seed ${seed}`
      expectPlacedClose(placed, referenceRememberedMasonry(scene.frame, columns, pieces, fit), `${ctx} vs oracle`)
      const colW = columnWidth(scene.frame.width, columns)
      for (let i = 0; i < placed.length; i++) {
        const p = placed[i]!
        const own = pieces[i]!.column
        const span = columns > 1 && pieces[i]!.span === 2 ? 2 : 1
        if (own !== undefined && Number.isInteger(own) && own >= 0 && own < columns) {
          const start = span === 2 && own === columns - 1 ? own - 1 : own
          expect(p.column, `${ctx}[${i}] remembered column`).toBe(start)
        }
        expect(Number.isInteger(p.column), `${ctx}[${i}] reports a column`).toBe(true)
        expect(p.left, `${ctx}[${i}] on its column line`).toBeCloseTo(scene.frame.left + LAYOUT_PAD + p.column! * (colW + LAYOUT_GAP), 9)
        for (let j = i + 1; j < placed.length; j++) {
          expect(boxSeparation(p, placed[j]!), `${ctx} pair (${i}, ${j})`).toBeGreaterThanOrEqual(LAYOUT_GAP - EPS)
        }
      }
    }
  })

  it('M4, Y14: across 200 seeds, arranging again with the reported columns stored gives bit-identical places', () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const scene = generateScene(seed, { layout: 'masonry' })
      const pieces = rememberSome(scene.pieces, scene.settings.columns, seed)
      const fit = seed % 2 === 0 ? scene.wrappedTextFit : scene.aspectFit
      const first = arrange(scene.frame, scene.settings, pieces, fit)
      const stored = withColumns(pieces, first.map((p) => p.column))
      expectPlacedBitIdentical(arrange(scene.frame, scene.settings, stored, fit), first, `seed ${seed} fed back`)
    }
  })

  it('M10: across 200 seeds with no span: 2 piece, removing a piece closes up its own column and changes no place outside it', () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const scene = generateScene(seed, { layout: 'masonry', allowSpan: false, minPieces: 1 })
      const fit = seed % 2 === 0 ? scene.wrappedTextFit : scene.aspectFit
      const first = arrange(scene.frame, scene.settings, scene.pieces, fit)
      const stored = withColumns(scene.pieces, first.map((p) => p.column))
      const k = createRng(seed * 13 + 5).int(0, stored.length - 1)
      const removed = first[k]!
      const after = arrange(scene.frame, scene.settings, [...stored.slice(0, k), ...stored.slice(k + 1)], fit)
      for (let i = 0; i < stored.length; i++) {
        if (i === k) continue
        const was = first[i]!
        const now = after[i < k ? i : i - 1]!
        const ctx = `seed ${seed} remove ${k}, piece ${i}`
        expect(now.id, ctx).toBe(was.id)
        expect(now.column, `${ctx} column`).toBe(was.column)
        if (was.column !== removed.column || i < k) {
          expectPlacedBitIdentical([now], [was], ctx)
        } else {
          // In its column and after it: moved up by the removed place and its gap.
          expect(now.left, `${ctx} left`).toBe(was.left)
          expect(now.top, `${ctx} top`).toBeCloseTo(was.top - removed.height - LAYOUT_GAP, 9)
        }
      }
    }
  })
})

describe('M5: masonry while the frame is too narrow to show all its columns', () => {
  const pieces = withColumns(SCENE1_BEFORE, [2, 2, 1, 1, 0, 0])
  const fit = makeAspectFit(pieces)

  it('M5: every piece is dealt among the columns that show, whatever it remembers, and none reports a column; widening gives back the arrangement from before', () => {
    const wide = arrange(DROP_FRAME, MASONRY(3), pieces, fit)
    expectColumns(wide, [2, 2, 1, 1, 0, 0], 'wide')
    for (const width of [415, 300, 284, 283, 200, 100]) {
      const frame: LayoutFrame = { ...DROP_FRAME, width }
      const narrow = arrange(frame, MASONRY(3), pieces, fit)
      const shown = shownColumns(width, 3)
      expect(shown, `width ${width}`).toBeLessThan(3)
      expectColumns(narrow, pieces.map(() => undefined), `width ${width}`)
      if (width - 2 * LAYOUT_PAD >= 120) {
        expectPlacedClose(narrow, referenceMasonry(frame, shown, SCENE1_BEFORE, fit), `width ${width} dealt`)
      }
      // Remembering columns changes nothing while narrow.
      expectPlacedBitIdentical(narrow, arrange(frame, MASONRY(3), SCENE1_BEFORE, fit), `width ${width} same as no columns`)
    }
    expectPlacedBitIdentical(arrange(DROP_FRAME, MASONRY(3), pieces, fit), wide, 'widened again')
  })

  it('M5: across 200 seeds of frames too narrow for their columns, every piece is dealt, none reports a column, and remembered columns change nothing', () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const scene = generateScene(seed, { layout: 'masonry', columns: 2 + (seed % 5), width: 'narrow' })
      const columns = scene.settings.columns
      const remembered = rememberSome(scene.pieces, columns, seed)
      const fit = seed % 2 === 0 ? scene.wrappedTextFit : scene.aspectFit
      const placed = arrange(scene.frame, scene.settings, remembered, fit)
      const shown = shownColumns(scene.frame.width, columns)
      expect(shown, `seed ${seed} narrow`).toBeLessThan(columns)
      for (const p of placed) expect(p.column, `seed ${seed} ${p.id}`).toBeUndefined()
      expectPlacedBitIdentical(placed, arrange(scene.frame, scene.settings, scene.pieces, fit), `seed ${seed} remembered changes nothing`)
      if (scene.frame.width - 2 * LAYOUT_PAD >= 120) {
        expectPlacedClose(placed, referenceMasonry(scene.frame, shown, scene.pieces, fit), `seed ${seed} vs oracle`)
      }
    }
  })
})

// ---- M8: where a drop lands -----------------------------------------------------------------

describe('M8: where a drop lands in masonry with every column showing', () => {
  const settings = MASONRY(3)
  const before1 = () => arrange(DROP_FRAME, settings, SCENE1_BEFORE, makeAspectFit(SCENE1_BEFORE))
  const stored1 = () => withColumns(SCENE1_BEFORE, before1().map((p) => p.column))

  it('M8: fixture — drop questions scene 1 option C: G dropped on the upper half of D at its left lands in column 0 before D, exactly where the drawing has it', () => {
    const placed = before1()
    const d = placed[3]!
    const drop = dropAt(DROP_FRAME, settings, placed, { x: d.left + 35, y: d.top + 25 })
    expect(drop).toEqual({ index: 3, column: 0 })
    const stored = stored1()
    const pieces = [...stored.slice(0, drop.index), { id: 'G', aspect: 1, column: drop.column }, ...stored.slice(drop.index)]
    expectPlacedClose(arrange(DROP_FRAME, settings, pieces, makeAspectFit(pieces)), scene1OptionC(), 'scene 1 dropped')
  })

  it('M8: fixture — drop questions scene 2 option C: H dropped on the upper half of G at the foot of column 0 lands before G, exactly where the drawing has it', () => {
    const placed = arrange(DROP_FRAME, settings, SCENE2_BEFORE, makeAspectFit(SCENE2_BEFORE))
    const g = placed[6]!
    const drop = dropAt(DROP_FRAME, settings, placed, { x: DX0 + DCOL / 2, y: g.top + 10 })
    expect(drop).toEqual({ index: 6, column: 0 })
    const stored = withColumns(SCENE2_BEFORE, placed.map((p) => p.column))
    const pieces = [...stored.slice(0, drop.index), { id: 'H', aspect: 1, column: drop.column }, ...stored.slice(drop.index)]
    expectPlacedClose(arrange(DROP_FRAME, settings, pieces, makeAspectFit(pieces)), scene2OptionC(), 'scene 2 dropped')
  })

  it('M8: fixture from make.cjs Q4 Option A — pointer over the upper half of G in Inner lands in its column, at index 2', () => {
    const innerFrame: LayoutFrame = { left: 340, top: 40, width: 300, height: 360 }
    const innerBefore: LayoutPiece[] = [
      { id: 'E', aspect: 1.1 },
      { id: 'F', aspect: 0.7 },
      { id: 'G', aspect: 1.4 },
      { id: 'H', aspect: 0.9 },
    ]
    const inner = MASONRY(2)
    const placed = arrange(innerFrame, inner, innerBefore, makeAspectFit(innerBefore))
    const overG = placed[2]!
    const pointer = { x: overG.left + overG.width * 0.45, y: overG.top + overG.height * 0.35 }
    expect(dropAt(innerFrame, inner, placed, pointer)).toEqual({ index: 2, column: 0 })
  })

  it('M8: a pointer in the gap between columns takes the nearer column; left of the frame column 0, right of it the last', () => {
    const placed = before1()
    const y = DY0 + 20
    // Column 0 ends at 172, column 1 starts at 184: the gap's middle is 178.
    expect(dropAt(DROP_FRAME, settings, placed, { x: 172.5, y }).column).toBe(0)
    expect(dropAt(DROP_FRAME, settings, placed, { x: 177.9, y }).column).toBe(0)
    expect(dropAt(DROP_FRAME, settings, placed, { x: 178.1, y }).column).toBe(1)
    expect(dropAt(DROP_FRAME, settings, placed, { x: 183.5, y }).column).toBe(1)
    expect(dropAt(DROP_FRAME, settings, placed, { x: 317.9, y }).column).toBe(1)
    expect(dropAt(DROP_FRAME, settings, placed, { x: 318.1, y }).column).toBe(2)
    expect(dropAt(DROP_FRAME, settings, placed, { x: DROP_FRAME.left - 200, y })).toEqual({ index: 0, column: 0 })
    expect(dropAt(DROP_FRAME, settings, placed, { x: rightOf(DROP_FRAME) + 200, y })).toEqual({ index: 2, column: 2 })
  })

  it('M8: above the frame a drop goes before the first piece of its column; below, after the last, a two-column piece counting for both', () => {
    const placed = before1() // columns [0, 1, 2, 0 (D over 0 and 1), 2, 2]
    const above = DROP_FRAME.top - 100
    const below = DROP_FRAME.top + 5000
    const middleOf = (c: number) => DX0 + c * DSTEP + DCOL / 2
    expect(dropAt(DROP_FRAME, settings, placed, { x: middleOf(0), y: above })).toEqual({ index: 0, column: 0 })
    expect(dropAt(DROP_FRAME, settings, placed, { x: middleOf(1), y: above })).toEqual({ index: 1, column: 1 })
    expect(dropAt(DROP_FRAME, settings, placed, { x: middleOf(2), y: above })).toEqual({ index: 2, column: 2 })
    expect(dropAt(DROP_FRAME, settings, placed, { x: middleOf(0), y: below })).toEqual({ index: 4, column: 0 })
    expect(dropAt(DROP_FRAME, settings, placed, { x: middleOf(1), y: below })).toEqual({ index: 4, column: 1 })
    expect(dropAt(DROP_FRAME, settings, placed, { x: middleOf(2), y: below })).toEqual({ index: 6, column: 2 })
  })

  it('M8: over a two-column piece, the drop lands in the column pointed at, before it on its upper half and after it on its lower half', () => {
    const placed = before1()
    const d = placed[3]!
    const upper = d.top + d.height * 0.25
    const lower = d.top + d.height * 0.75
    const x0 = d.left + DCOL / 2
    const x1 = d.left + DSTEP + DCOL / 2
    expect(dropAt(DROP_FRAME, settings, placed, { x: x0, y: upper })).toEqual({ index: 3, column: 0 })
    expect(dropAt(DROP_FRAME, settings, placed, { x: x1, y: upper })).toEqual({ index: 3, column: 1 })
    expect(dropAt(DROP_FRAME, settings, placed, { x: x0, y: lower })).toEqual({ index: 4, column: 0 })
    expect(dropAt(DROP_FRAME, settings, placed, { x: x1, y: lower })).toEqual({ index: 4, column: 1 })
    // Inserted from column 1 on the upper half, the new piece goes under B and D under both.
    const stored = stored1()
    const pieces = [...stored.slice(0, 3), { id: 'N', aspect: 1, column: 1 }, ...stored.slice(3)]
    const after = arrange(DROP_FRAME, settings, pieces, makeAspectFit(pieces))
    const b = after[1]!
    const n = after[3]!
    expect(n).toMatchObject({ left: DX0 + DSTEP, column: 1 })
    expect(n.top).toBeCloseTo(b.top + b.height + LAYOUT_GAP, 9)
    expect(after[4]!.top).toBeCloseTo(n.top + n.height + LAYOUT_GAP, 9)
  })

  it('M8: an empty column takes the drop at the end of the order; an empty frame at index 0 in the column pointed at', () => {
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 1, column: 0 },
      { id: 'b', aspect: 1, column: 1 },
      { id: 'c', aspect: 1, column: 0 },
    ]
    const placed = arrange(DROP_FRAME, settings, pieces, makeAspectFit(pieces))
    expect(dropAt(DROP_FRAME, settings, placed, { x: DX0 + 2 * DSTEP + 10, y: DY0 + 10 })).toEqual({ index: 3, column: 2 })
    for (let c = 0; c < 3; c++) {
      expect(dropAt(DROP_FRAME, settings, [], { x: DX0 + c * DSTEP + 5, y: 0 }), `empty frame column ${c}`).toEqual({ index: 0, column: c })
    }
    expect(dropAt(DROP_FRAME, MASONRY(1), [], { x: 9999, y: 0 })).toEqual({ index: 0, column: 0 })
  })

  it('M8: across 200 seeds, a piece inserted where the drop lands sits in the column returned, directly above the piece it was dropped before or last in that column', () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const scene = generateScene(seed, { layout: 'masonry', maxPieces: 24 })
      const columns = scene.settings.columns
      const first = arrange(scene.frame, scene.settings, scene.pieces, scene.aspectFit)
      const stored = withColumns(scene.pieces, first.map((p) => p.column))
      const placed = arrange(scene.frame, scene.settings, stored, scene.aspectFit)
      const reach = reachOf(scene.frame, placed)
      const rng = createRng(seed * 101 + 7)
      const point = {
        x: scene.frame.left - 40 + rng.next() * (scene.frame.width + 80),
        y: scene.frame.top - 40 + rng.next() * (reach.height + 80),
      }
      const ctx = `seed ${seed} at (${point.x.toFixed(1)}, ${point.y.toFixed(1)})`
      const drop = dropAt(scene.frame, scene.settings, placed, point)
      const c = drop.column!
      expect(Number.isInteger(c) && c >= 0 && c < columns, `${ctx} column ${c}`).toBe(true)

      // The column returned is the nearest to the pointer.
      const colW = columnWidth(scene.frame.width, columns)
      const lineOf = (k: number) => scene.frame.left + LAYOUT_PAD + k * (colW + LAYOUT_GAP)
      const distance = (k: number) => Math.max(lineOf(k) - point.x, 0, point.x - (lineOf(k) + colW))
      for (let k = 0; k < columns; k++) expect(distance(c), `${ctx} column ${c} nearer than ${k}`).toBeLessThanOrEqual(distance(k) + EPS)

      // The pieces of that column before the index have their middles at or above the pointer; the one at it, below.
      const middle = lineOf(c) + colW / 2
      const covers = (p: Placed) => p.left < middle && middle < p.left + p.width
      for (let i = 0; i < placed.length; i++) {
        const p = placed[i]!
        if (!covers(p)) continue
        if (i < drop.index) expect(p.top + p.height / 2, `${ctx} ${p.id} above`).toBeLessThanOrEqual(point.y)
        else if (i === drop.index) expect(p.top + p.height / 2, `${ctx} ${p.id} below`).toBeGreaterThan(point.y)
      }

      const dropped: LayoutPiece = { id: 'dropped', aspect: 1.2, column: c }
      const pieces = [...stored.slice(0, drop.index), dropped, ...stored.slice(drop.index)]
      const after = arrange(scene.frame, scene.settings, pieces, makeAspectFit(pieces))
      const mine = after[drop.index]!
      expect(mine.id, ctx).toBe('dropped')
      expect(mine.column, `${ctx} in its column`).toBe(c)
      expect(mine.left, `${ctx} on its column line`).toBeCloseTo(lineOf(c), 9)
      const inColumn = after.filter(covers).sort((a, b) => a.top - b.top)
      const at = inColumn.indexOf(mine)
      const next = drop.index < placed.length && covers(placed[drop.index]!) ? placed[drop.index]!.id : undefined
      if (next !== undefined) expect(inColumn[at + 1]?.id, `${ctx} directly above ${next}`).toBe(next)
      else expect(at, `${ctx} last in its column`).toBe(inColumn.length - 1)
    }
  })
})

// ---- L1, L2: where a card lands (answered by the owner on 10 December 2026) -----------------

/** The first way two arrangements differ to the last bit, or undefined when they are the same (cheaper than per-field expects in a sweep). */
function firstDifference(actual: readonly Placed[], expected: readonly Placed[]): string | undefined {
  if (actual.length !== expected.length) return `count ${actual.length} vs ${expected.length}`
  for (let i = 0; i < expected.length; i++) {
    const a = actual[i]!
    const e = expected[i]!
    for (const key of ['id', 'left', 'top', 'width', 'height', 'column'] as const) {
      if (a[key] !== e[key]) return `[${i}] ${key} ${String(a[key])} vs ${String(e[key])}`
    }
  }
  return undefined
}

const insertAt = <T,>(list: readonly T[], index: number, item: T): T[] => [...list.slice(0, index), item, ...list.slice(index)]
const centreOf = (p: Placed) => ({ x: p.left + p.width / 2, y: p.top + p.height / 2 })
const holds = (p: Placed, point: { x: number; y: number }) =>
  p.left <= point.x && point.x <= p.left + p.width && p.top <= point.y && point.y <= p.top + p.height

/** Points inside a place: its centre, just inside two corners, and one the rng picks. */
function pointsInside(p: Placed, rng: ReturnType<typeof createRng>): { x: number; y: number }[] {
  return [
    centreOf(p),
    { x: p.left + 1, y: p.top + 1 },
    { x: p.left + p.width - 1, y: p.top + p.height - 1 },
    { x: p.left + rng.next() * p.width, y: p.top + rng.next() * p.height },
  ]
}

/** The first question of the landing drawings: two columns, A tall over a short B in column 0. */
const Q1_PIECES: LayoutPiece[] = [
  { id: 'A', aspect: 0.62, column: 0 },
  { id: 'B', aspect: 1.9, column: 0 },
  { id: 'C', aspect: 1.3, column: 0 },
  { id: 'D', aspect: 1.1, column: 1 },
  { id: 'E', aspect: 1.5, column: 1 },
]
const Q1_FRAME: LayoutFrame = { left: 28, top: 40, width: 300, height: 600 }

/** Column and Rows frames with a tall (Column) or wide (Rows) A followed by a short or narrow B. */
const COLUMN_AB: LayoutPiece[] = [
  { id: 'A', aspect: 0.5 },
  { id: 'B', aspect: 3 },
  { id: 'C', aspect: 1 },
]
const ROWS_AB: LayoutPiece[] = [
  { id: 'A', aspect: 2.2 },
  { id: 'B', aspect: 0.6 },
  { id: 'C', aspect: 1 },
]
const AB_FRAME: LayoutFrame = { left: -60, top: 25, width: 420, height: 500 }

describe('L1: a drop is judged against the frame as it stood when the drag began', () => {
  const column: LayoutSettings = { layout: 'column', columns: 1, rowHeight: 120 }
  const rows: LayoutSettings = { layout: 'rows', columns: 1, rowHeight: 100 }
  const masonry = MASONRY(2)

  it('L1.1: a pointer anywhere inside the dragged card\'s own place puts it back: the non-dragged cards before it, and its column in masonry', () => {
    const rng = createRng(11)
    const cases: [string, LayoutFrame, LayoutSettings, LayoutPiece[]][] = [
      ['column', AB_FRAME, column, COLUMN_AB],
      ['rows', AB_FRAME, rows, ROWS_AB],
      ['masonry', Q1_FRAME, masonry, Q1_PIECES],
      ['masonry too narrow', HALVES_FRAME, MASONRY(3), Q1_PIECES],
    ]
    for (const [label, frame, settings, pieces] of cases) {
      const placed = arrange(frame, settings, pieces, makeAspectFit(pieces))
      for (let i = 0; i < placed.length; i++) {
        const p = placed[i]!
        for (const point of pointsInside(p, rng)) {
          const drop = dropAt(frame, settings, placed, point, { ids: [p.id] })
          const expected: Drop = p.column === undefined ? { index: i } : { index: i, column: p.column }
          expect(drop, `${label} ${p.id} at (${point.x.toFixed(1)}, ${point.y.toFixed(1)})`).toStrictEqual(expected)
        }
      }
    }
  })

  it('L1.1: several dragged together go to the place of the dragged card the pointer is in, counting only the cards not dragged', () => {
    const pieces: LayoutPiece[] = ['a', 'X', 'b', 'Y', 'c'].map((id) => ({ id, aspect: 1.4 }))
    const placed = arrange(AB_FRAME, column, pieces, makeAspectFit(pieces))
    const dragged: Dragged = { ids: ['X', 'Y'] }
    expect(dropAt(AB_FRAME, column, placed, centreOf(placed[1]!), dragged)).toStrictEqual({ index: 1 })
    expect(dropAt(AB_FRAME, column, placed, centreOf(placed[3]!), dragged)).toStrictEqual({ index: 2 })
    // In masonry the column comes from the card the pointer is in.
    const m = arrange(Q1_FRAME, masonry, Q1_PIECES, makeAspectFit(Q1_PIECES))
    expect(dropAt(Q1_FRAME, masonry, m, centreOf(m[3]!), { ids: ['B', 'D'] })).toStrictEqual({ index: 2, column: 1 })
    expect(dropAt(Q1_FRAME, masonry, m, centreOf(m[1]!), { ids: ['B', 'D'] })).toStrictEqual({ index: 1, column: 0 })
  })

  it('L1.2: outside its own place the dragged card is not the nearest place, and in masonry it does not cover its column', () => {
    // Column: the pointer is beside B, outside the frame; with B not counted, the nearest is C (closer than A).
    const pieces: LayoutPiece[] = [
      { id: 'A', aspect: 1 },
      { id: 'B', aspect: 4 },
      { id: 'C', aspect: 1 },
    ]
    const placed = arrange(AB_FRAME, column, pieces, makeAspectFit(pieces))
    const b = placed[1]!
    const beside = { x: b.left + b.width + 300, y: b.top + b.height * 0.9 }
    // Measured among A and C as they stand: C's upper half is nearest.
    expect(dropAt(AB_FRAME, column, placed, beside, { ids: ['B'] })).toStrictEqual({ index: 1 })
    // Without dragged the same point is judged by B itself (lower half): after B.
    expect(dropAt(AB_FRAME, column, placed, beside)).toStrictEqual({ index: 2 })

    // Masonry: the pointer is in column 0 in the gap beside B's lower half; B does not cover column 0, so C is first below.
    const m = arrange(Q1_FRAME, masonry, Q1_PIECES, makeAspectFit(Q1_PIECES))
    const mb = m[1]!
    const inGap = { x: mb.left + mb.width + 2, y: mb.top + mb.height * 0.8 }
    expect(holds(mb, inGap)).toBe(false)
    expect(dropAt(Q1_FRAME, masonry, m, inGap, { ids: ['B'] })).toStrictEqual({ index: 1, column: 0 })
    expect(dropAt(Q1_FRAME, masonry, m, inGap)).toStrictEqual({ index: 2, column: 0 })
  })

  it('L1.3: the index counts the cards not dragged, so the caller removes the dragged ones and inserts there', () => {
    const pieces: LayoutPiece[] = ['A', 'B', 'C', 'D'].map((id) => ({ id, aspect: 1.5 }))
    const placed = arrange(AB_FRAME, column, pieces, makeAspectFit(pieces))
    const d = placed[3]!
    expect(dropAt(AB_FRAME, column, placed, { x: d.left + 5, y: d.top + d.height * 0.9 }, { ids: ['A'] })).toStrictEqual({ index: 3 })
    expect(dropAt(AB_FRAME, column, placed, { x: d.left + 5, y: d.top + d.height * 0.9 }, { ids: ['A', 'B'] })).toStrictEqual({ index: 2 })
    expect(dropAt(AB_FRAME, column, placed, { x: d.left + 5, y: d.top + 5000 }, { ids: ['A', 'B', 'C'] })).toStrictEqual({ index: 1 })
    // Ids that are not in the frame change nothing.
    expect(dropAt(AB_FRAME, column, placed, { x: d.left + 5, y: d.top + d.height * 0.9 }, { ids: ['elsewhere'] })).toStrictEqual({ index: 4 })
  })

  describe('L1.4: a tall card picked up and let go a few units away stays first; it passes the short card under it only past that card\'s middle as it stood', () => {
    const cases: [string, LayoutFrame, LayoutSettings, LayoutPiece[], 'x' | 'y'][] = [
      ['column', AB_FRAME, column, COLUMN_AB, 'y'],
      ['masonry', Q1_FRAME, masonry, Q1_PIECES, 'y'],
      ['rows (left and right)', AB_FRAME, rows, ROWS_AB, 'x'],
    ]
    for (const [label, frame, settings, pieces, axis] of cases) {
      it(`L1.4: ${label}`, () => {
        const placed = arrange(frame, settings, pieces, makeAspectFit(pieces))
        const [a, b] = placed as [Placed, Placed]
        if (axis === 'y') {
          expect(a.height, 'A is the tall one').toBeGreaterThan(2 * b.height)
          expect(b.top, 'B is under A').toBeGreaterThan(a.top + a.height)
        } else {
          expect(a.top, 'A and B share a row').toBe(b.top)
          expect(a.width, 'A is the wide one').toBeGreaterThan(2 * b.width)
        }
        const col = (c: number | undefined) => (c === undefined ? {} : { column: c })
        const at = (p: Placed, along: number) =>
          axis === 'y' ? { x: p.left + p.width / 2, y: p.top + p.height / 2 + along } : { x: p.left + p.width / 2 + along, y: p.top + p.height / 2 }

        // A picked up by its middle and let go a few units away: back where it was.
        const nudged = { x: a.left + a.width / 2 + 5, y: a.top + a.height / 2 + 7 }
        const stays = dropAt(frame, settings, placed, nudged, { ids: ['A'] })
        expect(stays, 'A nudged').toStrictEqual({ index: 0, ...col(a.column) })
        const others = pieces.filter((p) => p.id !== 'A')
        const back = insertAt(others, stays.index, { ...pieces[0]!, ...col(stays.column) })
        expectPlacedBitIdentical(arrange(frame, settings, back, makeAspectFit(pieces)), placed, `${label} A put back`)

        // Downward: before B's middle A stays first; past it, A goes after B.
        expect(dropAt(frame, settings, placed, at(b, -1), { ids: ['A'] }), 'just before B\'s middle').toStrictEqual({ index: 0, ...col(b.column) })
        expect(dropAt(frame, settings, placed, at(b, 1), { ids: ['A'] }), 'just past B\'s middle').toStrictEqual({ index: 1, ...col(b.column) })

        // Upward: B nudged stays second; it passes A only above A's middle.
        expect(dropAt(frame, settings, placed, { x: b.left + b.width / 2 - 3, y: b.top + b.height / 2 - 4 }, { ids: ['B'] }), 'B nudged').toStrictEqual({
          index: 1,
          ...col(b.column),
        })
        expect(dropAt(frame, settings, placed, at(a, 1), { ids: ['B'] }), 'just past A\'s middle from below').toStrictEqual({ index: 1, ...col(a.column) })
        expect(dropAt(frame, settings, placed, at(a, -1), { ids: ['B'] }), 'just above A\'s middle').toStrictEqual({ index: 0, ...col(a.column) })
      })
    }
  })

  /** A frame arranged as it stands, with remembered columns stored in masonry so re-inserting reproduces it. */
  function standing(scene: ReturnType<typeof generateScene>) {
    const first = arrange(scene.frame, scene.settings, scene.pieces, scene.aspectFit)
    const stored = withColumns(scene.pieces, first.map((p) => p.column))
    const placed = arrange(scene.frame, scene.settings, stored, scene.aspectFit)
    return { stored, placed }
  }

  const SWEEP_LAYOUTS: [string, GenerateSceneOptions][] = [
    ['column', { layout: 'column' }],
    ['rows', { layout: 'rows' }],
    ['masonry', { layout: 'masonry' }],
    ['masonry too narrow', { layout: 'masonry', width: 'narrow' }],
  ]

  /**
   * A point just before (`-1`) or just after (`+1`) the middle of place `j`, along the layout's axis. In
   * masonry with every column showing it is over the middle of j's (left) column.
   */
  function middlePoint(scene: ReturnType<typeof generateScene>, j: Placed, side: -1 | 1) {
    if (scene.settings.layout === 'rows') return { x: j.left + j.width / 2 + side, y: j.top + j.height / 2 }
    if (j.column === undefined) return { x: j.left + j.width / 2, y: j.top + j.height / 2 + side }
    return { x: j.left + columnWidth(scene.frame.width, scene.settings.columns) / 2, y: j.top + j.height / 2 + side }
  }

  /**
   * What `middlePoint` gives with the dragged cards left out (`others`, where they stood): by halves, or
   * in masonry with every column showing by M8 in j's column, where the next card of that column in the
   * order is the first whose middle is below the pointer.
   */
  function expectedAtMiddle(scene: ReturnType<typeof generateScene>, others: readonly Placed[], j: Placed, side: -1 | 1): Drop {
    const at = others.indexOf(j)
    if (j.column === undefined) return { index: side < 0 ? at : at + 1 }
    if (side < 0) return { index: at, column: j.column }
    const x = middlePoint(scene, j, side).x
    const next = others.findIndex((p, i) => i > at && p.left < x && x < p.left + p.width)
    return { index: next >= 0 ? next : at + 1, column: j.column }
  }

  it('L1: across 200 seeds per layout, every card dragged on its own: inside its place it goes back to the same arrangement, and beside other cards\' middles it lands by them as they stood', () => {
    let wideChecked = 0
    for (const [label, options] of SWEEP_LAYOUTS) {
      for (let seed = 1; seed <= SEEDS; seed++) {
        const scene = generateScene(seed, { ...options, maxPieces: 14 })
        const masonryFits = scene.settings.layout === 'masonry' && options.width !== 'narrow'
        const { stored, placed } = standing(scene)
        const rng = createRng(seed * 31 + 5)
        for (let d = 0; d < placed.length; d++) {
          const mine = placed[d]!
          const wide = masonryFits && scene.settings.columns > 1 && stored[d]!.span === 2
          const dragged: Dragged = wide ? { ids: [mine.id], span: 2 } : { ids: [mine.id] }
          const others = placed.filter((p) => p.id !== mine.id)
          const othersStored = stored.filter((p) => p.id !== mine.id)
          const ctx = `${label} seed ${seed} dragging ${mine.id}`

          const home: Drop = mine.column === undefined ? { index: d } : { index: d, column: mine.column }
          for (const point of pointsInside(mine, rng)) {
            expect(dropAt(scene.frame, scene.settings, placed, point, dragged), `${ctx} inside its place`).toStrictEqual(home)
          }
          const back = insertAt(othersStored, home.index, home.column === undefined ? stored[d]! : { ...stored[d]!, column: home.column })
          expect(firstDifference(arrange(scene.frame, scene.settings, back, scene.aspectFit), placed), `${ctx} put back`).toBeUndefined()

          for (const j of others) {
            if (scene.settings.layout === 'rows' ? j.width < 4 : j.height < 4) continue
            for (const side of [-1, 1] as const) {
              const point = middlePoint(scene, j, side)
              const drop = dropAt(scene.frame, scene.settings, placed, point, dragged)
              const where = `${ctx} at ${j.id}'s middle ${side < 0 ? '-' : '+'} 1`
              if (wide) {
                const ref = referenceWideDrop(scene.frame, scene.settings.columns, others, point)
                expect(drop, where).toStrictEqual(ref.order ? { index: ref.index, column: ref.column, order: ref.order } : { index: ref.index, column: ref.column })
                wideChecked++
              } else {
                expect(drop, where).toStrictEqual(expectedAtMiddle(scene, others, j, side))
              }
            }
          }
        }
      }
    }
    expect(wideChecked, 'two-column cards dragged from inside were checked').toBeGreaterThan(100)
  })

  it('L1: across 200 seeds per layout, two or three cards dragged together: inside any of their places they go to that place, and beside other cards\' middles they land by those cards as they stood', () => {
    for (const [label, options] of SWEEP_LAYOUTS) {
      for (let seed = 1; seed <= SEEDS; seed++) {
        const scene = generateScene(seed, { ...options, minPieces: 3, maxPieces: 14 })
        const { placed } = standing(scene)
        const rng = createRng(seed * 17 + 9)
        const count = Math.min(placed.length - 1, rng.int(2, 3))
        const pool = placed.map((p) => p.id)
        const ids: string[] = []
        while (ids.length < count) {
          const id = rng.pick(pool)
          if (!ids.includes(id)) ids.push(id)
        }
        // A two-column card among them changes nothing: several land by the existing rules (L2.7).
        const dragged: Dragged = { ids }
        const moving = new Set(ids)
        const others = placed.filter((p) => !moving.has(p.id))
        const ctx = `${label} seed ${seed} dragging ${ids.join(', ')}`
        for (let d = 0; d < placed.length; d++) {
          const p = placed[d]!
          if (!moving.has(p.id)) continue
          const before = placed.slice(0, d).filter((q) => !moving.has(q.id)).length
          for (const point of pointsInside(p, rng)) {
            const drop = dropAt(scene.frame, scene.settings, placed, point, dragged)
            expect(drop, `${ctx} inside ${p.id}`).toStrictEqual(p.column === undefined ? { index: before } : { index: before, column: p.column })
          }
        }
        for (const j of others) {
          if (scene.settings.layout === 'rows' ? j.width < 4 : j.height < 4) continue
          for (const side of [-1, 1] as const) {
            const drop = dropAt(scene.frame, scene.settings, placed, middlePoint(scene, j, side), dragged)
            expect(drop, `${ctx} at ${j.id}'s middle ${side}`).toStrictEqual(expectedAtMiddle(scene, others, j, side))
          }
        }
      }
    }
  })
})

// The second question of the landing drawings: three columns; A, B, C remember column 1, D and E
// column 2, and F, dragged into the empty left column last, column 0.
const Q2_PIECES: LayoutPiece[] = [
  { id: 'A', aspect: 1.3, column: 1 },
  { id: 'B', aspect: 0.9, column: 1 },
  { id: 'C', aspect: 1.5, column: 1 },
  { id: 'D', aspect: 1.1, column: 2 },
  { id: 'E', aspect: 1.4, column: 2 },
  { id: 'F', aspect: 1.2, column: 0 },
]
const WIDE: Dragged = { ids: [], span: 2 }

/**
 * Checks one two-column drop against the reference and the properties of L2.6: `order` a permutation
 * that keeps every pair of cards sharing a column in order, the others keeping their places, and the
 * dropped card under every above card and over every below card. Reports whether an order came back
 * and whether its moved set grew through a shared column.
 */
function checkWideDrop(
  scene: ReturnType<typeof generateScene>,
  stored: readonly LayoutPiece[],
  placed: readonly Placed[],
  W: LayoutPiece,
  inside: boolean,
  point: { x: number; y: number },
  middle: number | undefined,
  ctx: string,
): { ordered: boolean; grown: boolean } {
  const columns = scene.settings.columns
  const storedById = new Map(stored.map((p) => [p.id, p]))
  const others = placed.filter((p) => p.id !== W.id)
  const othersIds = others.map((p) => p.id)
  let ordered = false
  let grown = false
  const drop = dropAt(scene.frame, scene.settings, placed, point, { ids: inside ? [W.id] : [], span: 2, ...(middle === undefined ? {} : { middle }) })
  const ref = referenceWideDrop(scene.frame, columns, others, point, middle)
  expect(drop, ctx).toStrictEqual(ref.order ? { index: ref.index, column: ref.column, order: ref.order } : { index: ref.index, column: ref.column })

  const order = drop.order ?? othersIds
  if (drop.order) {
    ordered = true
    // A permutation of the cards not dragged.
    expect([...drop.order].sort(), `${ctx} permutation`).toEqual([...othersIds].sort())
    // Any two cards sharing a column keep their order.
    const pos = new Map(drop.order.map((id, i) => [id, i]))
    for (let i = 0; i < others.length; i++) {
      for (let j = i + 1; j < others.length; j++) {
        const ci = referenceCovered(scene.frame, columns, others[i]!)
        const cj = referenceCovered(scene.frame, columns, others[j]!)
        if (ci.some((c) => cj.includes(c))) expect(pos.get(others[i]!.id)!, `${ctx} ${others[i]!.id} before ${others[j]!.id}`).toBeLessThan(pos.get(others[j]!.id)!)
      }
    }
    // The moved set grew past the below cards it started from.
    const k = othersIds.indexOf(drop.order[drop.index - 1]!)
    const startSet = othersIds.filter((id, i) => i < k && ref.below.includes(id))
    if (drop.order.length - drop.index - (othersIds.length - k - 1) > startSet.length) grown = true
  }

  // Arranged in `order` without the dropped card, every card keeps the place it has in the frame closed up
  // (from outside: exactly the place it has in `placed`).
  const closed = arrange(scene.frame, scene.settings, othersIds.map((id) => storedById.get(id)!), scene.aspectFit)
  const reordered = arrange(scene.frame, scene.settings, order.map((id) => storedById.get(id)!), scene.aspectFit)
  const closedById = new Map(closed.map((p) => [p.id, p]))
  for (const p of reordered) expect(p, `${ctx} ${p.id} keeps its place`).toStrictEqual(closedById.get(p.id))
  if (!inside) for (const p of placed) expect(closedById.get(p.id), `${ctx} ${p.id} as in placed`).toStrictEqual(p)

  // With the dropped card inserted, above cards end over it and below cards under it.
  const withW = insertAt(order.map((id) => storedById.get(id)!), drop.index, { ...W, column: drop.column })
  const after = arrange(scene.frame, scene.settings, withW, makeAspectFit([...stored, W]))
  const w = after[drop.index]!
  expect(w.id, ctx).toBe(W.id)
  expect(w.column, `${ctx} column`).toBe(drop.column)
  const at = new Map(after.map((p) => [p.id, p]))
  for (const id of ref.above) expect(at.get(id)!.top + at.get(id)!.height, `${ctx} ${id} above`).toBeLessThanOrEqual(w.top + EPS)
  for (const id of ref.below) expect(at.get(id)!.top, `${ctx} ${id} below`).toBeGreaterThanOrEqual(w.top + w.height - EPS)
  return { ordered, grown }
}

/**
 * The seeded sweep of L2.6 (and L4.6 with `randomMiddle`): a two-column card dropped from outside or
 * from inside lands as the reference says, and any order keeps every card in its place.
 */
function wideSweep(randomMiddle: boolean): void {
  let ordered = 0
  let grown = 0
  for (let seed = 1; seed <= SEEDS; seed++) {
    const columns = 2 + (seed % 5)
    const scene = generateScene(seed, { layout: 'masonry', columns, maxPieces: 18 })
    const remembered = rememberSome(scene.pieces, columns, seed)
    const first = arrange(scene.frame, scene.settings, remembered, scene.aspectFit)
    const stored = withColumns(remembered, first.map((p) => p.column))
    const placed = arrange(scene.frame, scene.settings, stored, scene.aspectFit)
    const reach = reachOf(scene.frame, placed)
    const rng = createRng(seed * 53 + 1)
    // Middles come from their own rng, so the pointers are those of L2.6 with or without them.
    const middles = createRng(seed * 71 + 13)
    const wides = stored.filter((p) => p.span === 2)

    for (let t = 0; t < 8; t++) {
      const point = {
        x: scene.frame.left - 30 + rng.next() * (scene.frame.width + 60),
        y: scene.frame.top - 30 + rng.next() * (reach.height + 60),
      }
      const middle = randomMiddle ? scene.frame.left - 40 + middles.next() * (scene.frame.width + 80) : undefined
      const inside = t % 2 === 1 && wides.length > 0 ? rng.pick(wides) : undefined
      const mine = inside ? placed.find((p) => p.id === inside.id)! : undefined
      // Over its own place the card goes back (L1), unless its middle is nearer another pair (L4).
      if (mine && holds(mine, point) && !(middle !== undefined && referenceNearestPair(scene.frame, columns, middle) !== mine.column)) continue
      const W: LayoutPiece = inside ?? { id: 'W', aspect: rng.pick([1.5, 2.2, 3, 0.9]), span: 2 }
      const ctx = `seed ${seed} pointer ${t} (${inside ? `${W.id} from inside` : 'from outside'}${middle === undefined ? '' : `, middle ${middle.toFixed(1)}`})`

      const result = checkWideDrop(scene, stored, placed, W, inside !== undefined, point, middle, ctx)
      if (result.ordered) ordered++
      if (result.grown) grown++
    }
  }
  expect(ordered, 'drops that needed a new order').toBeGreaterThan(20)
  expect(grown, 'orders whose moved set grew through a shared column').toBeGreaterThan(0)
}

describe('L2: a two-column card dropped in masonry looks at both its columns', () => {
  const settings = MASONRY(3)

  it('L2.1: the card covers the pointed column and the one to its right, or to its left from the last column, and remembers the left one', () => {
    for (let c = 0; c < 3; c++) {
      const x = DX0 + c * DSTEP + DCOL / 2
      expect(dropAt(DROP_FRAME, settings, [], { x, y: DY0 }, WIDE), `empty, column ${c}`).toStrictEqual({ index: 0, column: c === 2 ? 1 : c })
    }
    // From the last column the pair is columns 1 and 2, so a card above the pointer in column 1 counts.
    const pieces: LayoutPiece[] = [
      { id: 'p', aspect: 2, column: 1 },
      { id: 'q', aspect: 1, column: 0 },
    ]
    const placed = arrange(DROP_FRAME, settings, pieces, makeAspectFit(pieces))
    const below = { x: DX0 + 2 * DSTEP + DCOL / 2, y: placed[0]!.top + placed[0]!.height + 30 }
    expect(dropAt(DROP_FRAME, settings, placed, below, WIDE)).toStrictEqual({ index: 1, column: 1 })
    // The same point without span looks at column 2 alone, which is empty: the end.
    expect(dropAt(DROP_FRAME, settings, placed, below)).toStrictEqual({ index: 2, column: 2 })
    // Pointing past the frame's right edge also takes the last column, so the pair is columns 1 and 2.
    expect(dropAt(DROP_FRAME, settings, placed, { x: rightOf(DROP_FRAME) + 100, y: below.y }, WIDE)).toStrictEqual({ index: 1, column: 1 })
  })

  it('L2.2, L2.3: cards of either column count, a two-column card once; the index is before the first below, after the last above, or the end', () => {
    // Column 0: a (short). Columns 0 and 1: wide w. Column 1: b. Column 2: c, which never counts for the pair 0 and 1.
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 2, column: 0 },
      { id: 'c', aspect: 0.5, column: 2 },
      { id: 'w', aspect: 3, span: 2, column: 0 },
      { id: 'b', aspect: 1, column: 1 },
    ]
    const placed = arrange(DROP_FRAME, settings, pieces, makeAspectFit(pieces))
    const [a, , w, b] = placed as [Placed, Placed, Placed, Placed]
    const x = DX0 + DCOL / 2
    // Above everything: before a, the first card of the pair.
    expect(dropAt(DROP_FRAME, settings, placed, { x, y: a.top - 50 }, WIDE)).toStrictEqual({ index: 0, column: 0 })
    // Past a's middle: before w, the first below; c, in column 2, does not count for columns 0 and 1.
    expect(dropAt(DROP_FRAME, settings, placed, { x, y: a.top + a.height * 0.75 }, WIDE)).toStrictEqual({ index: 2, column: 0 })
    // Past w's middle: w is above (once, though it covers both); b is below.
    expect(dropAt(DROP_FRAME, settings, placed, { x, y: w.top + w.height * 0.75 }, WIDE)).toStrictEqual({ index: 3, column: 0 })
    // Past everything: after b, the last above.
    expect(dropAt(DROP_FRAME, settings, placed, { x, y: b.top + b.height + 100 }, WIDE)).toStrictEqual({ index: 4, column: 0 })
    // Pair 1 and 2 with only column 2's c above the pointer and nothing of column 1 below: after c.
    const onlyC: LayoutPiece[] = [{ id: 'a', aspect: 2, column: 0 }, { id: 'c', aspect: 0.5, column: 2 }, { id: 'd', aspect: 1, column: 0 }]
    const pc = arrange(DROP_FRAME, settings, onlyC, makeAspectFit(onlyC))
    expect(dropAt(DROP_FRAME, settings, pc, { x: DX0 + DSTEP + DCOL / 2, y: pc[1]!.top + pc[1]!.height + 10 }, WIDE)).toStrictEqual({ index: 2, column: 1 })
    // No card in either column: the end.
    const leftOnly: LayoutPiece[] = [{ id: 'a', aspect: 1, column: 0 }, { id: 'd', aspect: 1, column: 0 }]
    const pl = arrange(DROP_FRAME, settings, leftOnly, makeAspectFit(leftOnly))
    expect(dropAt(DROP_FRAME, settings, pl, { x: DX0 + 2 * DSTEP + 10, y: DY0 }, WIDE)).toStrictEqual({ index: 2, column: 1 })
  })

  it('L2.4, L2.5: a below card stored before an above card of the other column moves to just after the dropped card\'s place, and index counts in the new order', () => {
    // X (column 1, tall) is stored before U (column 0, short). The pointer is under U's middle and above X's.
    const pieces: LayoutPiece[] = [
      { id: 'X', aspect: 0.6, column: 1 },
      { id: 'U', aspect: 2, column: 0 },
      { id: 'V', aspect: 1, column: 2 },
    ]
    const placed = arrange(DROP_FRAME, settings, pieces, makeAspectFit(pieces))
    const u = placed[1]!
    const point = { x: DX0 + DCOL / 2, y: u.top + u.height * 0.75 }
    const drop = dropAt(DROP_FRAME, settings, placed, point, WIDE)
    expect(drop).toStrictEqual({ index: 1, column: 0, order: ['U', 'X', 'V'] })
    // Arranged: W under U, X under W, V where it was.
    const byId = new Map(pieces.map((p) => [p.id, p]))
    const W: LayoutPiece = { id: 'W', aspect: 2.2, span: 2, column: drop.column }
    const after = arrange(DROP_FRAME, settings, insertAt(drop.order!.map((id) => byId.get(id)!), drop.index, W), makeAspectFit([...pieces, W]))
    const at = new Map(after.map((p) => [p.id, p]))
    expect(at.get('W')!.top).toBeCloseTo(u.top + u.height + LAYOUT_GAP, 9)
    expect(at.get('X')!.top).toBeCloseTo(at.get('W')!.top + at.get('W')!.height + LAYOUT_GAP, 9)
    expect(at.get('V')).toEqual(placed[2])
  })

  it('L2.5: order is absent when nothing needs moving', () => {
    const pieces: LayoutPiece[] = [
      { id: 'U', aspect: 2, column: 0 },
      { id: 'X', aspect: 0.6, column: 1 },
    ]
    const placed = arrange(DROP_FRAME, settings, pieces, makeAspectFit(pieces))
    const u = placed[0]!
    const drop = dropAt(DROP_FRAME, settings, placed, { x: DX0 + DCOL / 2, y: u.top + u.height * 0.75 }, WIDE)
    expect(drop).toStrictEqual({ index: 1, column: 0 })
    expect('order' in drop).toBe(false)
  })

  it('L2.7: several cards dropped together, a two-column card in a frame too narrow for its columns, and a one-column frame land by the existing rules with no order', () => {
    const pieces: LayoutPiece[] = [
      { id: 'X', aspect: 0.6, column: 1 },
      { id: 'U', aspect: 2, column: 0 },
    ]
    const placed = arrange(DROP_FRAME, settings, pieces, makeAspectFit(pieces))
    const u = placed[1]!
    const point = { x: DX0 + DCOL / 2, y: u.top + u.height * 0.75 }
    expect(dropAt(DROP_FRAME, settings, placed, point, { ids: ['p', 'q'], span: 2 })).toStrictEqual(dropAt(DROP_FRAME, settings, placed, point))
    expect(dropAt(DROP_FRAME, settings, placed, point, { ids: ['p', 'q'], span: 2 })).toStrictEqual({ index: 2, column: 0 })
    const narrow = arrange(HALVES_FRAME, settings, pieces, makeAspectFit(pieces))
    for (const p of narrow) {
      for (const at of [{ x: p.left + 3, y: p.top + 3 }, { x: p.left + p.width - 3, y: p.top + p.height - 3 }]) {
        expect(dropAt(HALVES_FRAME, settings, narrow, at, WIDE)).toStrictEqual(dropAt(HALVES_FRAME, settings, narrow, at))
      }
    }
    const one = arrange(DROP_FRAME, MASONRY(1), pieces, makeAspectFit(pieces))
    for (const p of one) {
      const at = { x: p.left + 10, y: p.top + p.height * 0.3 }
      expect(dropAt(DROP_FRAME, MASONRY(1), one, at, WIDE)).toStrictEqual(dropAt(DROP_FRAME, MASONRY(1), one, at))
    }
  })

  it('L2.8: fixture — landing questions scene 2 option A: W let go over the upper part of F takes the top of columns 0 and 1; F, and A, B, C, go under it; D and E stay', () => {
    const placed = arrange(DROP_FRAME, settings, Q2_PIECES, makeAspectFit(Q2_PIECES))
    expect(placed.map((p) => p.column)).toEqual([1, 1, 1, 2, 2, 0])
    const f = placed[5]!
    const point = { x: f.left + f.width * 0.55, y: f.top + f.height * 0.3 }
    const drop = dropAt(DROP_FRAME, settings, placed, point, WIDE)
    expect(drop.column).toBe(0)
    const W: LayoutPiece = { id: 'W', aspect: 2.2, span: 2, column: drop.column }
    const byId = new Map(Q2_PIECES.map((p) => [p.id, p]))
    const order = drop.order ?? Q2_PIECES.map((p) => p.id)
    const after = arrange(DROP_FRAME, settings, insertAt(order.map((id) => byId.get(id)!), drop.index, W), makeAspectFit([...Q2_PIECES, W]))
    const at = new Map(after.map((p) => [p.id, p]))
    const w = at.get('W')!
    const hW = (2 * DCOL + LAYOUT_GAP) / 2.2
    expect(w).toMatchObject({ left: DX0, top: DY0, column: 0 })
    expect(w.height).toBeCloseTo(hW, 9)
    expect(at.get('F')).toMatchObject({ left: DX0, column: 0 })
    expect(at.get('F')!.top).toBeCloseTo(DY0 + hW + LAYOUT_GAP, 9)
    let y = DY0 + hW + LAYOUT_GAP
    for (const id of ['A', 'B', 'C']) {
      expect(at.get(id), id).toMatchObject({ left: DX0 + DSTEP, column: 1 })
      expect(at.get(id)!.top, `${id} under W`).toBeCloseTo(y, 9)
      y = y + at.get(id)!.height + LAYOUT_GAP
    }
    expect(at.get('D')).toEqual(placed[3])
    expect(at.get('E')).toEqual(placed[4])
  })

  it('L2.9: linked — X (columns 1 and 2) stored before Q (column 2, under X) and U (column 0): W on columns 0 and 1 under U\'s middle and over X\'s lands U, W, X, Q, and Q stays under X', () => {
    const pieces: LayoutPiece[] = [
      { id: 'X', aspect: 1, span: 2, column: 1 },
      { id: 'Q', aspect: 1.2, column: 2 },
      { id: 'U', aspect: 2, column: 0 },
    ]
    const placed = arrange(DROP_FRAME, settings, pieces, makeAspectFit(pieces))
    const [x, q, u] = placed as [Placed, Placed, Placed]
    expect(x).toMatchObject({ top: DY0, column: 1 })
    expect(q.top).toBeGreaterThan(x.top + x.height)
    expect(u).toMatchObject({ top: DY0, column: 0 })
    const point = { x: DX0 + DCOL / 2, y: (u.top + u.height / 2 + x.top + x.height / 2) / 2 }
    expect(point.y).toBeGreaterThan(u.top + u.height / 2)
    expect(point.y).toBeLessThan(x.top + x.height / 2)
    const drop = dropAt(DROP_FRAME, settings, placed, point, WIDE)
    expect(drop).toStrictEqual({ index: 1, column: 0, order: ['U', 'X', 'Q'] })
    const byId = new Map(pieces.map((p) => [p.id, p]))
    const W: LayoutPiece = { id: 'W', aspect: 2.2, span: 2, column: 0 }
    const after = arrange(DROP_FRAME, settings, insertAt(drop.order!.map((id) => byId.get(id)!), drop.index, W), makeAspectFit([...pieces, W]))
    const at = new Map(after.map((p) => [p.id, p]))
    expect(at.get('W')!.top).toBeCloseTo(u.top + u.height + LAYOUT_GAP, 9)
    expect(at.get('X')!.top).toBeGreaterThanOrEqual(at.get('W')!.top + at.get('W')!.height + LAYOUT_GAP - EPS)
    expect(at.get('Q')!.top).toBeCloseTo(at.get('X')!.top + at.get('X')!.height + LAYOUT_GAP, 9)
    expect(at.get('Q')!.column).toBe(2)
  })

  it('L1.1 before L2: a two-column card let go inside its own place goes back there with its column and no order', () => {
    const pieces: LayoutPiece[] = [
      { id: 'U', aspect: 2, column: 0 },
      { id: 'X', aspect: 0.6, column: 1 },
      { id: 'W', aspect: 2.2, span: 2, column: 0 },
    ]
    const placed = arrange(DROP_FRAME, settings, pieces, makeAspectFit(pieces))
    const w = placed[2]!
    for (const point of pointsInside(w, createRng(3))) {
      expect(dropAt(DROP_FRAME, settings, placed, point, { ids: ['W'], span: 2 })).toStrictEqual({ index: 2, column: 0 })
    }
  })

  it('L2.6: across 200 seeds of remembered-column frames, a two-column card dropped from outside or from inside lands as the rule says, and any order keeps every card in its place', () => {
    wideSweep(false)
  })
})

// The reviewer's scene for L4: three columns 200 wide; notes B, F and J have fixed heights.
const L4_FRAME: LayoutFrame = { left: 0, top: 0, width: 656, height: 1280 }
const L4_SETTINGS: LayoutSettings = { layout: 'masonry', columns: 3, rowHeight: 160 }
const L4_PIECES: LayoutPiece[] = [
  { id: 'A', aspect: 0.625, column: 0 },
  { id: 'B', aspect: 2, column: 1 },
  { id: 'C', aspect: 1.25, column: 2 },
  { id: 'D', aspect: 2, span: 2, column: 0 },
  { id: 'E', aspect: 0.8, column: 2 },
  { id: 'F', aspect: 1.2, column: 0 },
  { id: 'G', aspect: 1.5, column: 1 },
  { id: 'H', aspect: 2.575, span: 2, column: 1 },
  { id: 'I', aspect: 0.8, column: 0 },
  { id: 'J', aspect: 2, column: 2 },
  { id: 'K', aspect: 2.06, span: 2, column: 0 },
  { id: 'L', aspect: 2.5, column: 2 },
]
const L4_NOTES: Readonly<Record<string, number>> = { B: 76, F: 94, J: 72 }
const L4_FIT: Fit = (id, width) => {
  const note = L4_NOTES[id]
  if (note !== undefined) return { width, height: note }
  const piece = L4_PIECES.find((p) => p.id === id)
  if (!piece) throw new Error(`L4 fit: unknown piece id "${id}"`)
  return { width, height: width / piece.aspect }
}

/**
 * Arranges the frame after `piece` is dropped as `drop` says: the other stored pieces in `drop.order`
 * (or their stored order), `piece` inserted at `drop.index` with `drop.column`. Returns the places by id.
 */
function landed(frame: LayoutFrame, settings: LayoutSettings, stored: readonly LayoutPiece[], piece: LayoutPiece, drop: Drop, fit: Fit): Map<string, Placed> {
  const byId = new Map(stored.map((p) => [p.id, p]))
  const order = drop.order ?? stored.filter((p) => p.id !== piece.id).map((p) => p.id)
  const pieces = insertAt(order.map((id) => byId.get(id)!), drop.index, { ...piece, column: drop.column })
  return new Map(arrange(frame, settings, pieces, fit).map((p) => [p.id, p]))
}

/** The first card whose place differs to the last bit from `expected`, or undefined. */
function firstMovedCard(after: ReadonlyMap<string, Placed>, expected: readonly Placed[]): string | undefined {
  if (after.size !== expected.length) return `count ${after.size} vs ${expected.length}`
  for (const e of expected) {
    const a = after.get(e.id)
    if (!a) return `${e.id} missing`
    for (const key of ['left', 'top', 'width', 'height', 'column'] as const) {
      if (a[key] !== e[key]) return `${e.id} ${key} ${String(a[key])} vs ${String(e[key])}`
    }
  }
  return undefined
}

describe('L4: a wide photo takes the two columns nearest its own middle', () => {
  const l4Placed = () => arrange(L4_FRAME, L4_SETTINGS, L4_PIECES, L4_FIT)
  const step = 200 + LAYOUT_GAP

  it('L4.1: fixture — D grabbed at (320, 552) and let go at (320, 556), its middle at 222, keeps columns 0 and 1 and the frame is unchanged; without middle it still lands at (228, 450)', () => {
    const placed = l4Placed()
    const d = placed[3]!
    expect(d).toStrictEqual({ id: 'D', left: 16, top: 348, width: 412, height: 206, column: 0 })
    const grab = { x: 320, y: 552 }
    const release = { x: 320, y: 556 }
    expect(holds(d, grab)).toBe(true)
    expect(holds(d, release)).toBe(false)
    const middle = d.left + d.width / 2 + (release.x - grab.x)
    expect(middle).toBe(222)

    const drop = dropAt(L4_FRAME, L4_SETTINGS, placed, release, { ids: ['D'], span: 2, middle })
    expect(drop.column).toBe(0)
    expect(firstMovedCard(landed(L4_FRAME, L4_SETTINGS, L4_PIECES, L4_PIECES[3]!, drop, L4_FIT), placed)).toBeUndefined()

    // As built before L4, and still without `middle`: the column under the pointer is the left of the pair.
    const old = dropAt(L4_FRAME, L4_SETTINGS, placed, release, { ids: ['D'], span: 2 })
    expect(old.column).toBe(1)
    expect(landed(L4_FRAME, L4_SETTINGS, L4_PIECES, L4_PIECES[3]!, old, L4_FIT).get('D')).toMatchObject({ left: 228, top: 450 })
  })

  it('L4.2: across 200 seeds, every two-column card grabbed anywhere across its width and let go straight down or up, just past its edge, lands where it was', () => {
    let checked = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      const columns = 2 + (seed % 5)
      const scene = generateScene(seed, { layout: 'masonry', columns, maxPieces: 18 })
      const fit = seed % 2 === 0 ? scene.wrappedTextFit : scene.aspectFit
      const remembered = rememberSome(scene.pieces, columns, seed)
      const first = arrange(scene.frame, scene.settings, remembered, fit)
      const stored = withColumns(remembered, first.map((p) => p.column))
      const placed = arrange(scene.frame, scene.settings, stored, fit)
      if (placed.length === 0) continue
      const shortest = Math.min(...placed.map((p) => p.height))
      for (let i = 0; i < placed.length; i++) {
        if (stored[i]!.span !== 2) continue
        const p = placed[i]!
        const middle = p.left + p.width / 2
        const grabs = [p.left, p.left + p.width / 4, middle, p.left + (3 * p.width) / 4, p.left + p.width]
        const bottom = p.top + p.height
        const ys = [bottom + 0.5, bottom + 0.45 * shortest, p.top - 0.5, p.top - 0.45 * shortest]
        for (const x of grabs) {
          for (const y of ys) {
            const ctx = `seed ${seed} ${p.id} grabbed at x ${x.toFixed(1)}, let go at y ${y.toFixed(1)}`
            const drop = dropAt(scene.frame, scene.settings, placed, { x, y }, { ids: [p.id], span: 2, middle })
            expect(drop.column, `${ctx}: column`).toBe(p.column)
            expect(firstMovedCard(landed(scene.frame, scene.settings, stored, stored[i]!, drop, fit), placed), ctx).toBeUndefined()
            checked++
          }
        }
      }
    }
    expect(checked, 'grabs checked').toBeGreaterThan(1000)
  })

  it('L4.3: a middle moved sideways by more than half a column step takes the next pair, by less keeps its pair, left and right, wherever the pointer is', () => {
    // An empty four-column frame, the photo nominally on columns 1 and 2.
    const frame: LayoutFrame = { left: -37, top: 20, width: 668, height: 400 }
    const settings = MASONRY(4)
    expect(columnWidth(frame.width, 4)).toBe(150)
    const s4 = 150 + LAYOUT_GAP
    const own = frame.left + LAYOUT_PAD + 2 * s4 - LAYOUT_GAP / 2
    const pointers = [frame.left - 80, ...[0, 1, 2, 3].map((c) => frame.left + LAYOUT_PAD + c * s4 + 75), frame.left + frame.width + 80]
    const cases: [number, number][] = [
      [0, 1],
      [s4 / 2 - 1, 1],
      [s4 / 2 + 1, 2],
      [-(s4 / 2 - 1), 1],
      [-(s4 / 2 + 1), 0],
      // Exactly half way between two gaps: the leftmost pair.
      [s4 / 2, 1],
      [-(s4 / 2), 0],
    ]
    for (const [shift, column] of cases) {
      for (const x of pointers) {
        expect(dropAt(frame, settings, [], { x, y: 50 }, { ids: [], span: 2, middle: own + shift }), `shift ${shift}, pointer ${x}`).toStrictEqual({ index: 0, column })
      }
    }

    // In the reviewer's scene: D (columns 0 and 1) moved right, and H (columns 1 and 2) moved left, let go under the frame's contents.
    const placed = l4Placed()
    const d = placed[3]!
    const h = placed[7]!
    const y = Math.max(...placed.map((p) => p.top + p.height)) + 40
    for (const x of [-50, 116, 328, 540, 700]) {
      const dm = d.left + d.width / 2
      const hm = h.left + h.width / 2
      expect(dropAt(L4_FRAME, L4_SETTINGS, placed, { x, y }, { ids: ['D'], span: 2, middle: dm + step / 2 + 1 }).column, `D right, pointer ${x}`).toBe(1)
      expect(dropAt(L4_FRAME, L4_SETTINGS, placed, { x, y }, { ids: ['D'], span: 2, middle: dm + step / 2 - 1 }).column, `D a little right, pointer ${x}`).toBe(0)
      expect(dropAt(L4_FRAME, L4_SETTINGS, placed, { x, y }, { ids: ['H'], span: 2, middle: hm - step / 2 - 1 }).column, `H left, pointer ${x}`).toBe(0)
      expect(dropAt(L4_FRAME, L4_SETTINGS, placed, { x, y }, { ids: ['H'], span: 2, middle: hm - step / 2 + 1 }).column, `H a little left, pointer ${x}`).toBe(1)
    }
  })

  it('L4.4: a middle left of the frame gives the first pair and right of it the last; with two columns there is one pair; a middle that is not finite is not used', () => {
    const placed = l4Placed()
    const y = 2000
    for (const x of [-50, 116, 328, 540, 700]) {
      expect(dropAt(L4_FRAME, L4_SETTINGS, placed, { x, y }, { ids: [], span: 2, middle: -500 }).column, `left, pointer ${x}`).toBe(0)
      expect(dropAt(L4_FRAME, L4_SETTINGS, placed, { x, y }, { ids: [], span: 2, middle: 5000 }).column, `right, pointer ${x}`).toBe(1)
      expect(dropAt(L4_FRAME, L4_SETTINGS, placed, { x, y }, { ids: [], span: 2, middle: L4_FRAME.width - 1 }).column, `at the right edge, pointer ${x}`).toBe(1)
    }
    const two = MASONRY(2)
    const frame2: LayoutFrame = { left: 10, top: 10, width: 400, height: 300 }
    for (const middle of [-1e6, 0, 10, 210, 410, 1e6]) {
      for (const x of [0, 100, 300, 500]) {
        expect(dropAt(frame2, two, [], { x, y: 20 }, { ids: [], span: 2, middle }), `two columns, middle ${middle}, pointer ${x}`).toStrictEqual({ index: 0, column: 0 })
      }
    }
    // Not finite: the pointed column, as without middle.
    for (const middle of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN]) {
      for (const x of [116, 328, 540]) {
        const at = { x, y: 556 }
        expect(dropAt(L4_FRAME, L4_SETTINGS, placed, at, { ids: ['D'], span: 2, middle }), `middle ${middle}, pointer ${x}`).toStrictEqual(
          dropAt(L4_FRAME, L4_SETTINGS, placed, at, { ids: ['D'], span: 2 }),
        )
      }
    }
    expect(dropAt(L4_FRAME, L4_SETTINGS, placed, { x: 540, y: 556 }, { ids: ['D'], span: 2, middle: Number.NEGATIVE_INFINITY }).column).toBe(1)
    expect(dropAt(L4_FRAME, L4_SETTINGS, placed, { x: 116, y: 556 }, { ids: ['D'], span: 2, middle: Number.POSITIVE_INFINITY }).column).toBe(0)
  })

  it('L4.5: middle changes nothing for a one-column card, for several cards dropped together, in a frame too narrow for its columns, or in a one-column frame', () => {
    const placed = l4Placed()
    const rng = createRng(45)
    const narrow = arrange(HALVES_FRAME, MASONRY(3), L4_PIECES, L4_FIT)
    const single = arrange(L4_FRAME, MASONRY(1), L4_PIECES, L4_FIT)
    for (let t = 0; t < 60; t++) {
      const point = { x: -40 + rng.next() * 740, y: -40 + rng.next() * 1400 }
      for (const middle of [-500, 120, 222, 434, 5000]) {
        const ctx = `pointer (${point.x.toFixed(1)}, ${point.y.toFixed(1)}), middle ${middle}`
        expect(dropAt(L4_FRAME, L4_SETTINGS, placed, point, { ids: ['A'], middle }), `one-column card, ${ctx}`).toStrictEqual(
          dropAt(L4_FRAME, L4_SETTINGS, placed, point, { ids: ['A'] }),
        )
        expect(dropAt(L4_FRAME, L4_SETTINGS, placed, point, { ids: [], middle }), `from outside without span, ${ctx}`).toStrictEqual(
          dropAt(L4_FRAME, L4_SETTINGS, placed, point),
        )
        expect(dropAt(L4_FRAME, L4_SETTINGS, placed, point, { ids: ['D', 'A'], span: 2, middle }), `several, ${ctx}`).toStrictEqual(
          dropAt(L4_FRAME, L4_SETTINGS, placed, point, { ids: ['D', 'A'] }),
        )
        expect(dropAt(HALVES_FRAME, MASONRY(3), narrow, point, { ids: [], span: 2, middle }), `too narrow, ${ctx}`).toStrictEqual(
          dropAt(HALVES_FRAME, MASONRY(3), narrow, point),
        )
        expect(dropAt(L4_FRAME, MASONRY(1), single, point, { ids: [], span: 2, middle }), `one column, ${ctx}`).toStrictEqual(
          dropAt(L4_FRAME, MASONRY(1), single, point),
        )
        for (const layout of ['column', 'rows'] as const) {
          const s: LayoutSettings = { layout, columns: 3, rowHeight: 160 }
          const p = arrange(L4_FRAME, s, L4_PIECES, L4_FIT)
          expect(dropAt(L4_FRAME, s, p, point, { ids: ['D'], span: 2, middle }), `${layout}, ${ctx}`).toStrictEqual(dropAt(L4_FRAME, s, p, point, { ids: ['D'] }))
        }
      }
    }
  })

  it('L4.6: across 200 seeds of remembered-column frames, with middle given at random, a two-column card lands as the rule says and any order keeps every card in its place', () => {
    wideSweep(true)
  })

  // Board places in the reviewer's scene, worked out by hand (columns 200 wide at x 16, 228 and 440;
  // a two-column card is 412 wide). Before any drop, from the inside top (y 16):
  //   A  col 0  320 tall  y 16..336        B  col 1  76    y 16..92        C  col 2  160  y 16..176
  //   D  cols 0-1 206     y 348..554 (under A, the taller of columns 0 and 1)
  //   E  col 2  250       y 188..438       F  col 0  94    y 566..660      G  col 1  133.33 y 566..699.33
  //   H  cols 1-2 160     y 711.33..871.33 I  col 0  250   y 672..922      J  col 2  72   y 883.33..955.33
  //   K  cols 0-1 200     y 934..1134      L  col 2  80    y 967.33..1047.33
  // Middles: B 54, C 96, E 313, G 632.67, H 791.33, J 919.33, K 1034, L 1007.33 (A 176, F 613, I 797 in column 0).

  it('L4.7: fixture — D grabbed at (119, 450) and let go at (331, 450), its middle at 434, takes columns 1 and 2 though the pointer is still over its old place', () => {
    const placed = l4Placed()
    const d = placed[3]!
    const grab = { x: 119, y: 450 }
    const release = { x: 331, y: 450 }
    expect(holds(d, release), 'the pointer is still over D\'s old place').toBe(true)
    const middle = d.left + d.width / 2 + (release.x - grab.x)
    expect(middle).toBe(434)

    // Columns 1 and 2 at y 450: B (54), C (96) and E (313) are above; G, H, J, K (covering column 1) and L
    // are below. The others in stored order are A B C E F G H I J K L: the last above, E, is at 3 and the
    // first below, G, at 5, so D goes in at 5, between F and G, with no new order.
    const drop = dropAt(L4_FRAME, L4_SETTINGS, placed, release, { ids: ['D'], span: 2, middle })
    expect(drop).toStrictEqual({ index: 5, column: 1 })

    // Arranged A B C E F D G H I J K L: D goes under E (y 438 + 12 = 450) in columns 1 and 2; G, H, J, L follow
    // under it; column 0 closes up (F under A, I under F) and K goes under the taller of I and H.
    const third = 400 / 3
    const expected: Placed[] = [
      { id: 'A', left: 16, top: 16, width: 200, height: 320, column: 0 },
      { id: 'B', left: 228, top: 16, width: 200, height: 76, column: 1 },
      { id: 'C', left: 440, top: 16, width: 200, height: 160, column: 2 },
      { id: 'E', left: 440, top: 188, width: 200, height: 250, column: 2 },
      { id: 'F', left: 16, top: 348, width: 200, height: 94, column: 0 },
      { id: 'D', left: 228, top: 450, width: 412, height: 206, column: 1 },
      { id: 'G', left: 228, top: 668, width: 200, height: third, column: 1 },
      { id: 'H', left: 228, top: 680 + third, width: 412, height: 160, column: 1 },
      { id: 'I', left: 16, top: 454, width: 200, height: 250, column: 0 },
      { id: 'J', left: 440, top: 852 + third, width: 200, height: 72, column: 2 },
      { id: 'K', left: 16, top: 852 + third, width: 412, height: 200, column: 0 },
      { id: 'L', left: 440, top: 936 + third, width: 200, height: 80, column: 2 },
    ]
    const after = landed(L4_FRAME, L4_SETTINGS, L4_PIECES, L4_PIECES[3]!, drop, L4_FIT)
    expectPlacedClose(expected.map((e) => after.get(e.id)!), expected, 'D moved one column right')
    for (const e of expected) expect(after.get(e.id)!.column, `${e.id} column`).toBe(e.column)

    // The cards of column 0 keep their order with one another: A, F, I, K before and after.
    const column0 = (ids: readonly string[]) => ids.filter((id) => ['A', 'F', 'I', 'K'].includes(id))
    const afterOrder = [...after.values()].map((p) => p.id)
    expect(column0(afterOrder)).toEqual(column0(L4_PIECES.map((p) => p.id)))
    // Every above card ends over D and every below card under it.
    const dd = after.get('D')!
    for (const id of ['B', 'C', 'E']) expect(after.get(id)!.top + after.get(id)!.height, id).toBeLessThanOrEqual(dd.top)
    for (const id of ['G', 'H', 'J', 'K', 'L']) expect(after.get(id)!.top, id).toBeGreaterThanOrEqual(dd.top + dd.height)
  })

  it('L4.8: D grabbed at (119, 450) goes back while its middle is nearer its own pair (released at 220 or at the half-way 225) and moves at the first x past half way', () => {
    const placed = l4Placed()
    const d = placed[3]!
    const grab = { x: 119, y: 450 }
    const middleAt = (x: number) => d.left + d.width / 2 + (x - grab.x)
    expect(middleAt(220)).toBe(323)
    for (const x of [220, 225]) {
      const drop = dropAt(L4_FRAME, L4_SETTINGS, placed, { x, y: 450 }, { ids: ['D'], span: 2, middle: middleAt(x) })
      expect(drop, `released at ${x}`).toStrictEqual({ index: 3, column: 0 })
      expect(firstMovedCard(landed(L4_FRAME, L4_SETTINGS, L4_PIECES, L4_PIECES[3]!, drop, L4_FIT), placed), `released at ${x}`).toBeUndefined()
    }
    const past = 225.000001
    expect(middleAt(past)).toBeGreaterThan(328)
    expect(holds(d, { x: past, y: 450 })).toBe(true)
    const drop = dropAt(L4_FRAME, L4_SETTINGS, placed, { x: past, y: 450 }, { ids: ['D'], span: 2, middle: middleAt(past) })
    expect(drop).toStrictEqual({ index: 5, column: 1 })
    expect(landed(L4_FRAME, L4_SETTINGS, L4_PIECES, L4_PIECES[3]!, drop, L4_FIT).get('D')).toMatchObject({ left: 228, top: 450, column: 1 })
  })

  /** Masonry frames with remembered columns, arranged as they stand. */
  function wideScene(seed: number, columns: number) {
    const scene = generateScene(seed, { layout: 'masonry', columns, maxPieces: 18 })
    const remembered = rememberSome(scene.pieces, columns, seed)
    const first = arrange(scene.frame, scene.settings, remembered, scene.aspectFit)
    const stored = withColumns(remembered, first.map((p) => p.column))
    const placed = arrange(scene.frame, scene.settings, stored, scene.aspectFit)
    return { scene, stored, placed, step: columnWidth(scene.frame.width, columns) + LAYOUT_GAP }
  }

  it('L4.9: across 200 seeds of 3 to 6 columns, every two-column card moved sideways by one column step takes the next pair, whether or not the pointer is still over its old place, and the L2.6 properties hold', () => {
    let stillOver = 0
    let left = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      const columns = 3 + (seed % 4)
      const { scene, stored, placed, step } = wideScene(seed, columns)
      for (let i = 0; i < placed.length; i++) {
        if (stored[i]!.span !== 2) continue
        const p = placed[i]!
        const own = p.column!
        const y = p.top + p.height / 2
        for (const dir of [1, -1] as const) {
          if (own + dir < 0 || own + dir > columns - 2) continue
          for (const gx of [p.left + p.width / 4, p.left + p.width / 2, p.left + (3 * p.width) / 4]) {
            const release = { x: gx + dir * step, y }
            const middle = p.left + p.width / 2 + dir * step
            const ctx = `seed ${seed} ${p.id} grabbed at ${gx.toFixed(1)} moved ${dir > 0 ? 'right' : 'left'}`
            const drop = dropAt(scene.frame, scene.settings, placed, release, { ids: [p.id], span: 2, middle })
            expect(drop.column, `${ctx}: column`).toBe(own + dir)
            checkWideDrop(scene, stored, placed, stored[i]!, true, release, middle, ctx)
            if (holds(p, release)) stillOver++
            else left++
          }
        }
      }
    }
    expect(stillOver, 'moves with the pointer still over the old place').toBeGreaterThan(100)
    expect(left, 'moves with the pointer off the old place').toBeGreaterThan(100)
  })

  it('L4.10: across 200 seeds, a two-column card moved sideways by less than half a column step with the pointer still over its place goes back exactly', () => {
    let checked = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      const columns = 2 + (seed % 5)
      const { scene, stored, placed, step } = wideScene(seed, columns)
      for (let i = 0; i < placed.length; i++) {
        if (stored[i]!.span !== 2) continue
        const p = placed[i]!
        const home: Drop = { index: i, column: p.column! }
        for (const gx of [p.left + p.width / 4, p.left + p.width / 2, p.left + (3 * p.width) / 4]) {
          for (const shift of [step / 2 - 1, step / 4, 1, -1, -step / 4, -(step / 2 - 1)]) {
            for (const dy of [0, -3, 3]) {
              const release = { x: gx + shift, y: p.top + p.height / 2 + dy }
              if (!holds(p, release)) continue
              const middle = p.left + p.width / 2 + shift
              const ctx = `seed ${seed} ${p.id} grabbed at ${gx.toFixed(1)} moved by ${shift.toFixed(1)}`
              const drop = dropAt(scene.frame, scene.settings, placed, release, { ids: [p.id], span: 2, middle })
              expect(drop, ctx).toStrictEqual(home)
              expect(firstMovedCard(landed(scene.frame, scene.settings, stored, stored[i]!, drop, scene.aspectFit), placed), ctx).toBeUndefined()
              checked++
            }
          }
        }
      }
    }
    expect(checked, 'nudges checked').toBeGreaterThan(1000)
  })

  it('L4.11: across 200 seeds, a pointer strictly inside a two-column card\'s place with its own middle gives its own index and column whatever the other cards are; a one-column card inside its place goes back whatever middle is passed', () => {
    let wide = 0
    let narrowCards = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      const columns = 2 + (seed % 5)
      const { scene, stored, placed } = wideScene(seed, columns)
      const rng = createRng(seed * 29 + 3)
      for (let i = 0; i < placed.length; i++) {
        const p = placed[i]!
        const isWide = stored[i]!.span === 2
        for (let t = 0; t < 4; t++) {
          const point = { x: p.left + (0.02 + 0.96 * rng.next()) * p.width, y: p.top + (0.02 + 0.96 * rng.next()) * p.height }
          const middle = isWide ? p.left + p.width / 2 : scene.frame.left - 40 + rng.next() * (scene.frame.width + 80)
          const dragged: Dragged = isWide ? { ids: [p.id], span: 2, middle } : { ids: [p.id], middle }
          const ctx = `seed ${seed} ${p.id} at (${point.x.toFixed(1)}, ${point.y.toFixed(1)}), middle ${middle.toFixed(1)}`
          expect(dropAt(scene.frame, scene.settings, placed, point, dragged), ctx).toStrictEqual({ index: i, column: p.column })
          if (isWide) wide++
          else narrowCards++
        }
      }
    }
    expect(wide, 'two-column probes').toBeGreaterThan(500)
    expect(narrowCards, 'one-column probes').toBeGreaterThan(500)
  })
})

describe('Column and Rows ignore remembered columns', () => {
  it('Y7, Y9, M3: across 200 seeds, column and rows give bit-identical places whether or not the pieces carry columns', () => {
    for (const layout of ['column', 'rows'] as const) {
      for (let seed = 1; seed <= SEEDS; seed++) {
        const scene = generateScene(seed, { layout })
        const fit = seed % 2 === 0 ? scene.wrappedTextFit : scene.aspectFit
        const remembered = rememberSome(scene.pieces, 3, seed).map((p, i) => (i % 3 === 0 ? { ...p, column: i % 4 } : p))
        expect(remembered.some((p) => p.column !== undefined) || scene.pieces.length === 0).toBe(true)
        const plain = arrange(scene.frame, scene.settings, scene.pieces, fit)
        expectPlacedBitIdentical(arrange(scene.frame, scene.settings, remembered, fit), plain, `${layout} seed ${seed}`)
      }
    }
  })
})

// ---- M11: the reach goes right as well as down ----------------------------------------------

describe('M11: the reach goes right as well as down', () => {
  const narrow: LayoutFrame = { left: -37, top: 50, width: 100, height: 60 }
  const pieces: LayoutPiece[] = [
    { id: 'a', aspect: 1.5 },
    { id: 'b', aspect: 0.8, span: 2 },
    { id: 'c', aspect: 1 },
  ]

  for (const layout of SUPPORTED_LAYOUTS) {
    it(`M11: in a ${layout} frame narrower than one slot, the reach goes to the rightmost place plus LAYOUT_PAD and the lowest plus LAYOUT_PAD`, () => {
      const placed = arrange(narrow, { layout, columns: 3, rowHeight: 120 }, pieces, makeAspectFit(pieces))
      const reach = reachOf(narrow, placed)
      const right = Math.max(...placed.map((p) => p.left + p.width))
      const bottom = Math.max(...placed.map((p) => p.top + p.height))
      expect(right).toBeGreaterThan(rightOf(narrow))
      expect(reach.left).toBe(narrow.left)
      expect(reach.top).toBe(narrow.top)
      expect(reach.width).toBeCloseTo(right + LAYOUT_PAD - narrow.left, 9)
      expect(reach.width).toBeCloseTo(2 * LAYOUT_PAD + LAYOUT_MIN_SLOT, 9)
      expect(reach.height).toBeCloseTo(bottom + LAYOUT_PAD - narrow.top, 9)
      for (const p of placed) {
        const cx = p.left + p.width / 2
        const cy = p.top + p.height / 2
        const inside = cx > reach.left && cx < reach.left + reach.width && cy > reach.top && cy < reach.top + reach.height
        expect(inside, `${layout} ${p.id} centre inside the reach`).toBe(true)
      }
    })
  }

  it('M11: a frame at least one slot wide keeps its width in the reach', () => {
    for (const layout of SUPPORTED_LAYOUTS) {
      for (const width of [152, 300, 440]) {
        const frame: LayoutFrame = { left: 20, top: 30, width, height: 100 }
        const placed = arrange(frame, { layout, columns: 3, rowHeight: 120 }, pieces, makeAspectFit(pieces))
        expect(reachOf(frame, placed).width, `${layout} width ${width}`).toBe(width)
      }
    }
  })
})

// ---- Defensive inputs -----------------------------------------------------------------------

describe('Defensive inputs: columns', () => {
  it('caps columns at LAYOUT_MAX_COLUMNS (64) so a corrupt value cannot allocate without bound, and reads 0, negative or missing columns as one', () => {
    expect(LAYOUT_MAX_COLUMNS).toBe(64)
    const huge: LayoutFrame = { left: 0, top: 0, width: 100000, height: 400 }
    expect(shownColumns(huge.width, 1e9)).toBe(64)
    expect(shownColumns(huge.width, Number.MAX_SAFE_INTEGER)).toBe(64)
    expect(columnWidth(huge.width, 1e9)).toBe((100000 - 2 * LAYOUT_PAD - 63 * LAYOUT_GAP) / 64)
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 1, column: 500 },
      { id: 'b', aspect: 1, column: 63 },
      { id: 'c', aspect: 1 },
    ]
    const placed = arrange(huge, MASONRY(1e9), pieces, makeAspectFit(pieces))
    expect(placed.map((p) => p.column)).toEqual([0, 63, 1])
    expect(dropAt(huge, MASONRY(1e9), placed, { x: 1e9, y: 0 }).column).toBe(63)
    for (const columns of [0, -3, Number.NaN]) {
      expect(shownColumns(huge.width, columns), `columns ${columns}`).toBe(1)
      expect(arrange(huge, MASONRY(columns), pieces, makeAspectFit(pieces)).map((p) => p.column), `columns ${columns}`).toEqual([0, 0, 0])
    }
    expect(shownColumns(huge.width, 2.7)).toBe(2)
  })
})
