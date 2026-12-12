/**
 * Engine-level rule tests supporting Step 8c-3: side handles and two-column cards
 * (docs/agent-canvas-slice-8-plan.md, rules H2, H4, H5, Y15, M4, M5, G1, G2, and the
 * owner-agreed drawings in docs/agent-canvas-layout-span-questions/make.cjs).
 *
 * Uses only the existing exported engine API (`arrange`, `columnWidth`, `shownColumns`,
 * `spanFromWidth`). Expected to pass on today's engine, pinning the exact two-column
 * placements and remembered-column reporting that H4, H5 and G2 depend on.
 */
import { describe, expect, it } from 'vitest'
import {
  LAYOUT_GAP,
  LAYOUT_PAD,
  arrange,
  columnWidth,
  shownColumns,
  spanFromWidth,
} from './frameLayout.ts'
import type { Fit, LayoutFrame, LayoutPiece, LayoutSettings } from './frameLayout.ts'
import { makeAspectFit } from './frameLayout.testkit.ts'

const MASONRY = (columns: number): LayoutSettings => ({ layout: 'masonry', columns, rowHeight: 180 })
const GRID = (columns: number): LayoutSettings => ({ layout: 'grid', columns, rowHeight: 180 })

/**
 * The seven-photo masonry scene agreed by the owner in docs/agent-canvas-layout-span-questions/make.cjs
 * (A..G with D at index 3, the card whose side handle is pulled), scaled to a 3-column frame
 * whose columns are 150 wide (width 506).
 */
const SPAN_FRAME: LayoutFrame = { left: 100, top: 60, width: 506, height: 600 }
const COL_W = columnWidth(SPAN_FRAME.width, 3) // 150
const STEP = COL_W + LAYOUT_GAP // 162
const TWO_W = 2 * COL_W + LAYOUT_GAP // 312
const X0 = SPAN_FRAME.left + LAYOUT_PAD // 116
const Y0 = SPAN_FRAME.top + LAYOUT_PAD // 76

function spanQuestionPieces(d: { column: number; span?: 2 }): LayoutPiece[] {
  return [
    { id: 'A', aspect: 1.3, column: 0 },
    { id: 'B', aspect: 1.5, column: 1 },
    { id: 'C', aspect: 1.2, column: 2 },
    { id: 'D', aspect: 1.6, ...d },
    { id: 'E', aspect: 1.1, column: 0 },
    { id: 'F', aspect: 1.4, column: 2 },
    { id: 'G', aspect: 1.25, column: 1 },
  ]
}

const byId = <T extends { id: string }>(list: readonly T[], id: string): T => {
  const found = list.find((item) => item.id === id)
  if (!found) throw new Error(`missing placed item ${id}`)
  return found
}

describe('H4, M4: owner-approved masonry two-column placements and remembered left column', () => {
  it('H4, M4 (make.cjs Q1): D pulled left from column 1 covers columns 0 and 1, reports column 0, and flows E and G under D while F stays in column 2', () => {
    const pieces = spanQuestionPieces({ column: 0, span: 2 })
    const placed = arrange(SPAN_FRAME, MASONRY(3), pieces, makeAspectFit(pieces))

    const pA = byId(placed, 'A')
    const pB = byId(placed, 'B')
    const pC = byId(placed, 'C')
    const pD = byId(placed, 'D')
    const pE = byId(placed, 'E')
    const pF = byId(placed, 'F')
    const pG = byId(placed, 'G')

    const dTop = Math.max(pA.top + pA.height, pB.top + pB.height) + LAYOUT_GAP
    expect(pD.left).toBeCloseTo(X0, 9)
    expect(pD.width).toBeCloseTo(TWO_W, 9)
    expect(pD.top).toBeCloseTo(dTop, 9)
    expect(pD.column).toBe(0)

    // E (col 0) and G (col 1) both sit under D; F (col 2) stays directly under C.
    expect(pE.left).toBeCloseTo(X0, 9)
    expect(pE.top).toBeCloseTo(dTop + pD.height + LAYOUT_GAP, 9)
    expect(pG.left).toBeCloseTo(X0 + STEP, 9)
    expect(pG.top).toBeCloseTo(dTop + pD.height + LAYOUT_GAP, 9)
    expect(pF.left).toBeCloseTo(X0 + 2 * STEP, 9)
    expect(pF.top).toBeCloseTo(pC.top + pC.height + LAYOUT_GAP, 9)
    expect(placed.map((p) => p.column)).toEqual([0, 1, 2, 0, 0, 2, 1])
  })

  it('H4, M4 (make.cjs Q2 & Q3): D spanning columns 1 and 2 — whether remembered as column 1 or column 2 — takes columns 1 and 2, reports column 1, and leaves column 0 untouched', () => {
    const fromCol1 = spanQuestionPieces({ column: 1, span: 2 })
    const fromCol2 = spanQuestionPieces({ column: 2, span: 2 })
    const placed1 = arrange(SPAN_FRAME, MASONRY(3), fromCol1, makeAspectFit(fromCol1))
    const placed2 = arrange(SPAN_FRAME, MASONRY(3), fromCol2, makeAspectFit(fromCol2))

    // Both remembered values produce the exact same arrangement and report the left column (1).
    expect(placed2).toEqual(placed1)

    const pA = byId(placed1, 'A')
    const pB = byId(placed1, 'B')
    const pC = byId(placed1, 'C')
    const pD = byId(placed1, 'D')
    const pE = byId(placed1, 'E')
    const pF = byId(placed1, 'F')
    const pG = byId(placed1, 'G')

    const dTop = Math.max(pB.top + pB.height, pC.top + pC.height) + LAYOUT_GAP
    expect(pD.left).toBeCloseTo(X0 + STEP, 9)
    expect(pD.width).toBeCloseTo(TWO_W, 9)
    expect(pD.top).toBeCloseTo(dTop, 9)
    expect(pD.column).toBe(1)

    // E (col 0) stays directly under A; F (col 2) and G (col 1) both sit under D.
    expect(pE.top).toBeCloseTo(pA.top + pA.height + LAYOUT_GAP, 9)
    expect(pF.top).toBeCloseTo(dTop + pD.height + LAYOUT_GAP, 9)
    expect(pG.top).toBeCloseTo(dTop + pD.height + LAYOUT_GAP, 9)
    expect(placed1.map((p) => p.column)).toEqual([0, 1, 2, 1, 0, 2, 1])
  })

  it('H4, M4: in a 2-column masonry frame, a span: 2 card remembered in either column 0 or column 1 covers both columns and reports column 0', () => {
    const frame: LayoutFrame = { left: 20, top: 40, width: 364, height: 500 } // 2 cols of 160
    const colW = columnWidth(frame.width, 2)
    const twoW = 2 * colW + LAYOUT_GAP
    const base: LayoutPiece[] = [
      { id: 'a', aspect: 1, column: 0 },
      { id: 'b', aspect: 1.5, column: 1 },
    ]
    const p0: LayoutPiece[] = [...base, { id: 'w', aspect: 2, span: 2, column: 0 }]
    const p1: LayoutPiece[] = [...base, { id: 'w', aspect: 2, span: 2, column: 1 }]
    const r0 = arrange(frame, MASONRY(2), p0, makeAspectFit(p0))
    const r1 = arrange(frame, MASONRY(2), p1, makeAspectFit(p1))

    expect(r1).toEqual(r0)
    expect(byId(r0, 'w')).toMatchObject({
      left: frame.left + LAYOUT_PAD,
      width: twoW,
      column: 0,
    })
  })
})

describe('H5, M5, G1, G2: narrow masonry reports no column; grid wraps a 3rd-cell span: 2 to the next row and reports no column', () => {
  it('H5, M5: in a 3-column masonry frame narrowed so 2 columns show, a span: 2 card spans both shown columns and no place reports a column', () => {
    const narrow: LayoutFrame = { left: 40, top: 40, width: 364, height: 500 } // shows 2 of 3 columns (160 each)
    expect(shownColumns(narrow.width, 3)).toBe(2)
    const colW = columnWidth(narrow.width, 3)
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 1, column: 0 },
      { id: 'b', aspect: 2, span: 2, column: 2 },
      { id: 'c', aspect: 1, column: 1 },
    ]
    const placed = arrange(narrow, MASONRY(3), pieces, makeAspectFit(pieces))

    expect(byId(placed, 'b').width).toBeCloseTo(2 * colW + LAYOUT_GAP, 9)
    expect(byId(placed, 'b').left).toBeCloseTo(narrow.left + LAYOUT_PAD, 9)
    for (const p of placed) expect(p.column).toBeUndefined()
  })

  it('H5, G1, G2: making the 3rd piece of a 3-column grid span: 2 starts row 1 leaving row 0 col 2 empty, never reports column, and span: 1 brings it back', () => {
    const gridFit: Fit = (_id, width, height) => {
      const h = width / 2
      if (height !== undefined && h > height) return { width: height * 2, height }
      return { width, height: h }
    }
    const base: LayoutPiece[] = [
      { id: 'c0', aspect: 1, column: 0 },
      { id: 'c1', aspect: 1, column: 1 },
      { id: 'c2', aspect: 2, column: 2 },
      { id: 'c3', aspect: 1, column: 0 },
    ]
    const oneCol = arrange(SPAN_FRAME, GRID(3), base, gridFit)
    const wide = arrange(
      SPAN_FRAME,
      GRID(3),
      base.map((p) => (p.id === 'c2' ? { ...p, span: 2 as const } : p)),
      gridFit,
    )

    // With span: 2, c2 moves to row 1 col 0; row 0 has only c0 and c1 (col 2 stays empty); c3 takes row 1 col 2.
    const row1Top = Y0 + COL_W + LAYOUT_GAP
    expect(byId(wide, 'c0').left).toBeCloseTo(X0, 9)
    expect(byId(wide, 'c1').left).toBeCloseTo(X0 + STEP, 9)
    expect(byId(wide, 'c2').left).toBeCloseTo(X0 + (TWO_W - 300) / 2, 9) // 2:1 capped at cell 150 -> 300x150 centred in 312
    expect(byId(wide, 'c2').top).toBeCloseTo(row1Top, 9)
    expect(byId(wide, 'c3').left).toBeCloseTo(X0 + 2 * STEP, 9)
    expect(byId(wide, 'c3').top).toBeGreaterThanOrEqual(row1Top)
    for (const p of wide) expect(p.column).toBeUndefined()

    // Back to span: 1 brings c2 straight back to row 0 col 2 and c3 to row 1 col 0.
    const back = arrange(SPAN_FRAME, GRID(3), base, gridFit)
    expect(back).toEqual(oneCol)
    expect(byId(back, 'c2').left).toBeCloseTo(X0 + 2 * STEP, 9)
    expect(byId(back, 'c2').top).toBeLessThan(row1Top)
  })
})

describe('H2, Y15: spanFromWidth threshold at 1.5 * columnWidth across frame widths', () => {
  it('H2, Y15: returns 1 at or below 1.5 * columnWidth and 2 strictly above it', () => {
    for (const [frameW, cols] of [
      [364, 2],
      [506, 3],
      [668, 4],
      [364, 3], // narrow masonry showing 2 columns
    ] as const) {
      const colW = columnWidth(frameW, cols)
      expect(spanFromWidth(colW, colW * 1.5)).toBe(1)
      expect(spanFromWidth(colW, colW * 1.5 - 0.5)).toBe(1)
      expect(spanFromWidth(colW, colW * 1.5 + 0.5)).toBe(2)
      expect(spanFromWidth(colW, 2 * colW + LAYOUT_GAP)).toBe(2)
    }
  })
})
