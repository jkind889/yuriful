/**
 * Additional engine rule tests for Step 8c-1 requested by its reviews
 * (docs/agent-canvas-slice-8-plan.md, "After the reviews of Step 8c-1"):
 * 1. Seeded grids up to 8 columns hold the same properties the existing seeded tests check up to 6.
 * 2. `fit` is called exactly once for each piece, in the pieces' order.
 * 3. Drops in the gap between two rows and below the last row give the nearest box and its half (G8).
 */
import { describe, expect, it } from 'vitest'
import {
  LAYOUT_GAP,
  LAYOUT_PAD,
  arrange,
  columnWidth,
  dropAt,
  reachOf,
  shownColumns,
} from './frameLayout.ts'
import type { Fit, LayoutFrame, LayoutPiece, LayoutSettings, Placed } from './frameLayout.ts'
import {
  GRID_REFERENCE_GAP,
  GRID_REFERENCE_PAD,
  fitInside,
  generateGridScene,
  makeGridFit,
  makeRecordingFit,
} from './frameLayoutGrid.testkit.ts'
import { createRng } from './opsRules.testkit.ts'

const EPS = 1e-9
const SEEDS = 200
const GRID = (columns: number, rowHeight = 120): LayoutSettings => ({ layout: 'grid', columns, rowHeight })
const centreOf = (p: Placed) => ({ x: p.left + p.width / 2, y: p.top + p.height / 2 })

function boxSeparation(a: Placed, b: Placed): number {
  const sepX = Math.max(a.left - (b.left + b.width), b.left - (a.left + a.width))
  const sepY = Math.max(a.top - (b.top + b.height), b.top - (a.top + a.height))
  return Math.max(sepX, sepY)
}

function expectPlacedClose(actual: readonly Placed[], expected: readonly Placed[], context: string): void {
  expect(actual.length, `${context}: count`).toBe(expected.length)
  for (let i = 0; i < expected.length; i++) {
    const a = actual[i]!
    const e = expected[i]!
    expect(a.id, `${context}[${i}].id`).toBe(e.id)
    expect(a.left, `${context}[${i}].left`).toBeCloseTo(e.left, 9)
    expect(a.top, `${context}[${i}].top`).toBeCloseTo(e.top, 9)
    expect(a.width, `${context}[${i}].width`).toBeCloseTo(e.width, 9)
    expect(a.height, `${context}[${i}].height`).toBeCloseTo(e.height, 9)
    expect('column' in a, `${context}[${i}] has no column key`).toBe(false)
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
    expect('column' in a, `${context}[${i}] has no column key`).toBe(false)
  }
}

interface RefCell {
  piece: LayoutPiece
  index: number
  col: number
  slotWidth: number
  width: number
  height: number
}

interface RefRow {
  top: number
  height: number
  cells: RefCell[]
}

function referenceGrid(
  frame: LayoutFrame,
  columns: number,
  pieces: readonly LayoutPiece[],
  fit: Fit,
): { placed: Placed[]; rows: RefRow[]; shown: number; cell: number } {
  const shown = shownColumns(frame.width, columns)
  const cell = columnWidth(frame.width, columns)
  if (pieces.length === 0) return { placed: [], rows: [], shown, cell }

  const isPos = (n: number) => Number.isFinite(n) && n > 0
  const measure = (piece: LayoutPiece, slotWidth: number): { width: number; height: number } => {
    if (piece.flows) {
      const raw = fit(piece.id, slotWidth)
      const h = isPos(raw.height) ? raw.height : slotWidth / (isPos(piece.aspect) ? piece.aspect : 1)
      return { width: slotWidth, height: h }
    }
    const raw = fit(piece.id, slotWidth, cell)
    if (!isPos(raw.width) || !isPos(raw.height)) return fitInside(piece.aspect, slotWidth, cell)
    return { width: Math.min(raw.width, slotWidth), height: raw.height }
  }

  const rawRows: RefCell[][] = []
  let current: RefCell[] = []
  let col = 0
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i]!
    const span: 1 | 2 = shown > 1 && piece.span === 2 ? 2 : 1
    if (col + span > shown) {
      rawRows.push(current)
      current = []
      col = 0
    }
    const slotWidth = span === 2 ? 2 * cell + GRID_REFERENCE_GAP : cell
    const size = measure(piece, slotWidth)
    current.push({ piece, index: i, col, slotWidth, width: size.width, height: size.height })
    col += span
    if (col >= shown) {
      rawRows.push(current)
      current = []
      col = 0
    }
  }
  if (current.length > 0) rawRows.push(current)

  const placed = Array<Placed>(pieces.length)
  const rows: RefRow[] = []
  let rowTop = frame.top + GRID_REFERENCE_PAD
  for (const cells of rawRows) {
    let rowHeight = cell
    for (const c of cells) if (c.height > rowHeight) rowHeight = c.height
    rows.push({ top: rowTop, height: rowHeight, cells })
    for (const c of cells) {
      const cellLeft = frame.left + GRID_REFERENCE_PAD + c.col * (cell + GRID_REFERENCE_GAP)
      const left = c.piece.flows ? cellLeft : cellLeft + (c.slotWidth - c.width) / 2
      const top = c.piece.flows ? rowTop : rowTop + (rowHeight - c.height) / 2
      placed[c.index] = { id: c.piece.id, left, top, width: c.width, height: c.height }
    }
    rowTop += rowHeight + GRID_REFERENCE_GAP
  }
  return { placed, rows, shown, cell }
}

describe('Step 8c-1 review follow-ups: seeded grids up to 8 columns', () => {
  it('G1-G9: across 200 seeds covering 1 to 8 columns (including 7 and 8 explicitly), arrange matches the reference and holds every invariant', () => {
    const colRng = createRng(0x8c18)
    for (let seed = 1; seed <= SEEDS; seed++) {
      // Half of the seeds explicitly test 7 and 8 columns; the rest span 1..8.
      const columns = seed <= 50 ? 7 : seed <= 100 ? 8 : colRng.int(1, 8)
      const scene = generateGridScene(seed + 1000, { columns, withRandomColumns: seed % 3 === 0 })
      const placed = arrange(scene.frame, scene.settings, scene.pieces, scene.fit)
      const ref = referenceGrid(scene.frame, scene.settings.columns, scene.pieces, scene.fit)
      const ctx = `grid8 seed ${seed} (cols=${columns}, shown=${ref.shown}, w=${scene.frame.width}, n=${scene.pieces.length})`

      expectPlacedClose(placed, ref.placed, `${ctx} vs reference`)
      expect(placed.map((p) => p.id), `${ctx} ids`).toEqual(scene.pieces.map((p) => p.id))

      for (let i = 0; i < placed.length; i++) {
        const p = placed[i]!
        expect(Number.isFinite(p.left) && Number.isFinite(p.top), `${ctx}[${i}] finite`).toBe(true)
        expect(p.width, `${ctx}[${i}] width`).toBeGreaterThan(0)
        expect(p.height, `${ctx}[${i}] height`).toBeGreaterThan(0)
        for (let j = i + 1; j < placed.length; j++) {
          expect(boxSeparation(p, placed[j]!), `${ctx} pair (${i},${j})`).toBeGreaterThanOrEqual(LAYOUT_GAP - EPS)
        }
      }

      const readOrder: string[] = []
      for (let r = 0; r < ref.rows.length; r++) {
        const row = ref.rows[r]!
        if (r === 0) expect(row.top, `${ctx} row 0`).toBeCloseTo(scene.frame.top + LAYOUT_PAD, 9)
        else expect(row.top, `${ctx} row ${r} gap`).toBeCloseTo(ref.rows[r - 1]!.top + ref.rows[r - 1]!.height + LAYOUT_GAP, 9)
        expect(row.height, `${ctx} row ${r} height >= cell`).toBeGreaterThanOrEqual(ref.cell - EPS)

        const rowPlaced: Placed[] = []
        for (const c of row.cells) {
          const p = placed[c.index]!
          const cellLeft = scene.frame.left + LAYOUT_PAD + c.col * (ref.cell + LAYOUT_GAP)
          expect(p.left, `${ctx} ${p.id} >= cellLeft`).toBeGreaterThanOrEqual(cellLeft - EPS)
          expect(p.left + p.width, `${ctx} ${p.id} <= cellRight`).toBeLessThanOrEqual(cellLeft + c.slotWidth + EPS)
          expect(p.top, `${ctx} ${p.id} >= rowTop`).toBeGreaterThanOrEqual(row.top - EPS)
          expect(p.top + p.height, `${ctx} ${p.id} <= rowBottom`).toBeLessThanOrEqual(row.top + row.height + EPS)
          rowPlaced.push(p)
        }
        rowPlaced.sort((a, b) => a.left - b.left)
        for (const p of rowPlaced) readOrder.push(p.id)
      }
      expect(readOrder, `${ctx} reading order`).toEqual(scene.pieces.map((p) => p.id))

      // Idempotent (Y14 / G9) and contained in reachOf (M11).
      expectPlacedBitIdentical(arrange(scene.frame, scene.settings, scene.pieces, scene.fit), placed, `${ctx} repeat`)
      const reach = reachOf(scene.frame, placed)
      for (const p of placed) {
        expect(p.left, `${ctx} ${p.id} reach left`).toBeGreaterThanOrEqual(reach.left + LAYOUT_PAD - EPS)
        expect(p.left + p.width, `${ctx} ${p.id} reach right`).toBeLessThanOrEqual(reach.left + reach.width - LAYOUT_PAD + EPS)
        expect(p.top, `${ctx} ${p.id} reach top`).toBeGreaterThanOrEqual(reach.top + LAYOUT_PAD - EPS)
        expect(p.top + p.height, `${ctx} ${p.id} reach bottom`).toBeLessThanOrEqual(reach.top + reach.height - LAYOUT_PAD + EPS)
      }

      // M1 translation invariance and G8 own-place drop.
      const moved = arrange(
        { left: scene.frame.left + 73.5, top: scene.frame.top - 41.25, width: scene.frame.width, height: scene.frame.height },
        scene.settings,
        scene.pieces,
        scene.fit,
      )
      for (let i = 0; i < placed.length; i++) {
        expect(moved[i]!.width, `${ctx} M1 width`).toBe(placed[i]!.width)
        expect(moved[i]!.height, `${ctx} M1 height`).toBe(placed[i]!.height)
        expect(Math.abs(moved[i]!.left - placed[i]!.left - 73.5), `${ctx} M1 left`).toBeLessThanOrEqual(EPS)
        expect(Math.abs(moved[i]!.top - placed[i]!.top + 41.25), `${ctx} M1 top`).toBeLessThanOrEqual(EPS)
        expect(dropAt(scene.frame, scene.settings, placed, centreOf(placed[i]!), { ids: [placed[i]!.id] })).toStrictEqual({ index: i })
      }
    }
  })
})

describe('Step 8c-1 review follow-ups: fit is called exactly once per piece in order', () => {
  it('G3: calls fit exactly once for each piece, in the pieces order, across worked fixtures and 200 seeded grids up to 8 columns', () => {
    // Worked fixture with text, pictures, captions, span: 2 wrapping to a new row, and remembered columns.
    const frame: LayoutFrame = { left: 0, top: 0, width: 506, height: 600 }
    const pieces: LayoutPiece[] = [
      { id: 'noteA', aspect: 1, flows: true },
      { id: 'picB', aspect: 0.5, column: 2 },
      { id: 'wideC', aspect: 2.5, span: 2 },
      { id: 'capD', aspect: 1 },
      { id: 'wideNoteE', aspect: 1, span: 2, flows: true },
      { id: 'picF', aspect: 2 },
    ]
    const recorded = makeRecordingFit(makeGridFit(pieces, { textHeights: { noteA: 240, wideNoteE: 90 }, captions: { capD: 30 } }))
    arrange(frame, GRID(3), pieces, recorded.fit)

    expect(recorded.calls.map((c) => c.id)).toEqual(pieces.map((p) => p.id))
    expect(recorded.calls.map((c) => c.height)).toEqual([undefined, 150, 150, 150, undefined, 150])

    // Across 200 seeds up to 8 columns (including empty, single, wide, narrow, sub-slot).
    for (let seed = 1; seed <= SEEDS; seed++) {
      const columns = ((seed - 1) % 8) + 1
      const scene = generateGridScene(seed + 2000, { columns, maxPieces: 30 })
      const rec = makeRecordingFit(scene.fit)
      const shown = shownColumns(scene.frame.width, columns)
      const cell = columnWidth(scene.frame.width, columns)
      arrange(scene.frame, scene.settings, scene.pieces, rec.fit)

      const ctx = `fit-once seed ${seed} (cols=${columns}, shown=${shown})`
      expect(rec.calls.map((c) => c.id), ctx).toEqual(scene.pieces.map((p) => p.id))
      for (let i = 0; i < scene.pieces.length; i++) {
        const piece = scene.pieces[i]!
        const call = rec.calls[i]!
        const expectedSpan = shown > 1 && piece.span === 2 ? 2 : 1
        const expectedSlot = expectedSpan === 2 ? 2 * cell + LAYOUT_GAP : cell
        expect(call.width, `${ctx}[${i}] width`).toBeCloseTo(expectedSlot, 9)
        if (piece.flows) expect(call.height, `${ctx}[${i}] text height undefined`).toBeUndefined()
        else expect(call.height, `${ctx}[${i}] picture height cell`).toBeCloseTo(cell, 9)
      }
    }
  })
})

describe('Step 8c-1 review follow-ups: drop in the gap between rows and below the last row (G8)', () => {
  // 3 cols of 150: col 0 x=16..166, col 1 x=178..328, col 2 x=340..490.
  const frame: LayoutFrame = { left: 0, top: 0, width: 506, height: 600 }
  const settings = GRID(3)

  it('G8: a drop in the gap between two rows picks the nearest box and its left or right half', () => {
    // Row 0 (y=16..166):
    //   0: r0c0 (square 150x150 -> x 16..166, y 16..166)
    //   1: r0c1 (wide 150x50 -> x 178..328, y 66..116)
    //   2: r0c2 (square 150x150 -> x 340..490, y 16..166)
    // Gap between rows: y = 166..178 (midpoint y = 172).
    // Row 1 (y=178..328):
    //   3: r1c0 (square 150x150 -> x 16..166, y 178..328)
    //   4: r1c1 (square 150x150 -> x 178..328, y 178..328)
    //   5: r1c2 (tall 60x150 -> x 385..445, y 178..328)
    const pieces: LayoutPiece[] = [
      { id: 'r0c0', aspect: 1 },
      { id: 'r0c1', aspect: 3 },
      { id: 'r0c2', aspect: 1 },
      { id: 'r1c0', aspect: 1 },
      { id: 'r1c1', aspect: 1 },
      { id: 'r1c2', aspect: 0.4 },
    ]
    const placed = arrange(frame, settings, pieces, makeGridFit(pieces))

    // Gap between r0c0 (bottom 166) and r1c0 (top 178):
    // y = 169 is 3px below r0c0 and 9px above r1c0 -> r0c0 (index 0 left half, 1 right half).
    expect(dropAt(frame, settings, placed, { x: 50, y: 169 })).toStrictEqual({ index: 0 })
    expect(dropAt(frame, settings, placed, { x: 130, y: 169 })).toStrictEqual({ index: 1 })
    // y = 175 is 9px below r0c0 and 3px above r1c0 -> r1c0 (index 3 left half, 4 right half).
    expect(dropAt(frame, settings, placed, { x: 50, y: 175 })).toStrictEqual({ index: 3 })
    expect(dropAt(frame, settings, placed, { x: 130, y: 175 })).toStrictEqual({ index: 4 })

    // Gap in col 1 (between wide r0c1 bottom 116 and square r1c1 top 178):
    // y = 168 is still in the row gap (166..178), 52px below r0c1 but only 10px above r1c1 -> r1c1!
    expect(dropAt(frame, settings, placed, { x: 210, y: 168 })).toStrictEqual({ index: 4 })
    expect(dropAt(frame, settings, placed, { x: 290, y: 168 })).toStrictEqual({ index: 5 })

    // Gap in col 2 near left edge (x = 350, y = 174):
    // r0c2 (x 340..490, bottom 166) is distance 8px straight up;
    // r1c2 (x 385..445, top 178) is dx=35, dy=4 (distance ~35.2px) -> nearest is r0c2 (left half -> 2)!
    expect(dropAt(frame, settings, placed, { x: 350, y: 174 })).toStrictEqual({ index: 2 })
    // Directly above r1c2's box (x = 400, y = 175): 3px above r1c2 vs 9px below r0c2 -> r1c2 (left half -> 5)!
    expect(dropAt(frame, settings, placed, { x: 400, y: 175 })).toStrictEqual({ index: 5 })
    expect(dropAt(frame, settings, placed, { x: 430, y: 175 })).toStrictEqual({ index: 6 })
  })

  it('G8: a drop below the last row picks the nearest box (including on an incomplete last row and with a dragged card excluded)', () => {
    // Row 0 (y=16..166): a (col 0, x 16..166), b (col 1, x 178..328), c (col 2, x 340..490).
    // Row 1 (y=178..328): d (col 0, x 16..166) only — cols 1 and 2 are empty.
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 1 },
      { id: 'b', aspect: 1 },
      { id: 'c', aspect: 1 },
      { id: 'd', aspect: 1 },
    ]
    const placed = arrange(frame, settings, pieces, makeGridFit(pieces))

    // Directly below d (row 1 col 0, x 16..166, bottom 328):
    expect(dropAt(frame, settings, placed, { x: 40, y: 380 })).toStrictEqual({ index: 3 })
    expect(dropAt(frame, settings, placed, { x: 140, y: 380 })).toStrictEqual({ index: 4 })

    // Below the frame under col 2:
    // At (x = 450, y = 260): distance to c (x 340..490, bottom 166) is dy=94; distance to d (right 166) is dx=284 -> nearest is c (right half -> 3).
    expect(dropAt(frame, settings, placed, { x: 450, y: 260 })).toStrictEqual({ index: 3 })
    // At (x = 360, y = 260): still nearest to c (left half of c, mid 415 -> 2).
    expect(dropAt(frame, settings, placed, { x: 360, y: 260 })).toStrictEqual({ index: 2 })
    // Below col 1 at (x = 220, y = 370): distance to d (right 166, bottom 328) is hypot(54, 42) ≈ 68.4;
    // distance to b (bottom 166) is 204 -> nearest is d (right half -> 4)!
    expect(dropAt(frame, settings, placed, { x: 220, y: 370 })).toStrictEqual({ index: 4 })

    // With d being dragged (L1: d is excluded from nearest-box search), dropping at (x = 40, y = 380)
    // is below the remaining last row [a, b, c]: nearest remaining box is a (left half -> 0).
    expect(dropAt(frame, settings, placed, { x: 40, y: 380 }, { ids: ['d'] })).toStrictEqual({ index: 0 })
    expect(dropAt(frame, settings, placed, { x: 140, y: 380 }, { ids: ['d'] })).toStrictEqual({ index: 1 })
  })
})
