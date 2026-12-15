/**
 * Rule tests for Step 8c-1: Grid arrangement in the pure frame layout engine
 * (docs/agent-canvas-slice-8-plan.md, rules G1 to G9, leaning on M1, M2, M3, M11, Y6, Y12, Y14, L1
 * and Z4). Written before the implementation.
 */
import { describe, expect, it } from 'vitest'
import {
  LAYOUT_GAP,
  LAYOUT_MIN_SLOT,
  LAYOUT_PAD,
  arrange,
  columnWidth,
  dropAt,
  reachOf,
  shownColumns,
} from './frameLayout.ts'
import type { Dragged, Fit, LayoutFrame, LayoutPiece, LayoutSettings, Placed } from './frameLayout.ts'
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
    expect('column' in a, `${context}[${i}] (${e.id}) has no column key`).toBe(false)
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

/**
 * Axis-aligned separation between two places: positive when disjoint along at least one axis,
 * negative when overlapping.
 */
function boxSeparation(a: Placed, b: Placed): number {
  const sepX = Math.max(a.left - (b.left + b.width), b.left - (a.left + a.width))
  const sepY = Math.max(a.top - (b.top + b.height), b.top - (a.top + a.height))
  return Math.max(sepX, sepY)
}

// ---- Independent grid reference (simplest direct statement of G1 to G7 and G9) --------------

interface RefCell {
  piece: LayoutPiece
  index: number
  col: number
  span: 1 | 2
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
    current.push({ piece, index: i, col, span, slotWidth, width: size.width, height: size.height })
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

// ---- G1: Columns, square cells, and ignored column memory -----------------------------------

describe('G1: columns, square cells and ignored column memory', () => {
  it('G1: worked fixture — 3 columns of pictures of mixed shapes in square cells, with no column property', () => {
    // Frame width 506 -> inside 474 -> 3 columns of 150 (gaps 12).
    // Columns at left = 20 + 16 + c * 162 -> 36, 198, 360. Row 0 top = 26, Row 1 top = 188.
    const frame: LayoutFrame = { left: 20, top: 10, width: 506, height: 400 }
    const pieces: LayoutPiece[] = [
      { id: 'sq', aspect: 1 }, // 150 x 150
      { id: 'wide', aspect: 2 }, // 150 x 75 -> top + 37.5
      { id: 'tall', aspect: 0.5 }, // 75 x 150 -> left + 37.5
      { id: 'pano', aspect: 3 }, // 150 x 50 -> top + 50
      { id: 'slim', aspect: 0.4 }, // 60 x 150 -> left + 45
      { id: 'land', aspect: 1.5 }, // 150 x 100 -> top + 25
    ]
    const placed = arrange(frame, GRID(3), pieces, makeGridFit(pieces))

    expectPlacedClose(
      placed,
      [
        { id: 'sq', left: 36, top: 26, width: 150, height: 150 },
        { id: 'wide', left: 198, top: 63.5, width: 150, height: 75 },
        { id: 'tall', left: 397.5, top: 26, width: 75, height: 150 },
        { id: 'pano', left: 36, top: 238, width: 150, height: 50 },
        { id: 'slim', left: 243, top: 188, width: 60, height: 150 },
        { id: 'land', left: 360, top: 213, width: 150, height: 100 },
      ],
      'G1 mixed 3-col',
    )
  })

  it('G1: worked fixture — a frame showing fewer columns than set uses shownColumns and columnWidth (M2)', () => {
    // Set to 3 columns, width 400 -> inside 368. 3 slots need 384, so 2 columns show of 178 each.
    // Col 0 left = 16, Col 1 left = 206; Row 0 top = 16, Row 1 top = 206.
    const frame: LayoutFrame = { left: 0, top: 0, width: 400, height: 500 }
    expect(shownColumns(400, 3)).toBe(2)
    expect(columnWidth(400, 3)).toBe(178)

    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 1 }, // 178 x 178
      { id: 'b', aspect: 2 }, // 178 x 89 -> top = 16 + 44.5 = 60.5
      { id: 'c', aspect: 0.5 }, // 89 x 178 -> left = 16 + 44.5 = 60.5, top = 206
    ]
    const placed = arrange(frame, GRID(3), pieces, makeGridFit(pieces))
    expectPlacedClose(
      placed,
      [
        { id: 'a', left: 16, top: 16, width: 178, height: 178 },
        { id: 'b', left: 206, top: 60.5, width: 178, height: 89 },
        { id: 'c', left: 60.5, top: 206, width: 89, height: 178 },
      ],
      'G1 narrowed 3->2',
    )

    // Exact boundary between 2 and 3 columns (415 -> 2 cols of 185.5; 416 -> 3 cols of 120).
    const at415 = arrange({ left: 0, top: 0, width: 415, height: 400 }, GRID(3), pieces, makeGridFit(pieces))
    expect(at415[0]!.width).toBeCloseTo(185.5, 9)
    expect(at415[2]!.top).toBeCloseTo(16 + 185.5 + 12, 9)

    const at416 = arrange({ left: 0, top: 0, width: 416, height: 400 }, GRID(3), pieces, makeGridFit(pieces))
    expect(at416[0]!.width).toBe(120)
    expect(at416[2]!.top).toBe(16) // fits in col 2 of row 0
    expect(at416[2]!.left).toBe(16 + 2 * (120 + 12) + 30) // 60 wide centred in 120
  })

  it('G1: piece.column is ignored and no Placed has a column key (M3)', () => {
    const frame: LayoutFrame = { left: 10, top: 20, width: 506, height: 400 }
    const plain: LayoutPiece[] = [
      { id: 'a', aspect: 1.5 },
      { id: 'b', aspect: 1, flows: true },
      { id: 'c', aspect: 0.6 },
      { id: 'd', aspect: 2, span: 2 },
      { id: 'e', aspect: 0.8 },
    ]
    const withRemembered: LayoutPiece[] = [
      { ...plain[0]!, column: 2 },
      { ...plain[1]!, column: 2 },
      { ...plain[2]!, column: 0 },
      { ...plain[3]!, column: 1 },
      { ...plain[4]!, column: -1 },
    ]
    const fit = makeGridFit(plain, { textHeights: { b: 200 } })

    const withoutCol = arrange(frame, GRID(3), plain, fit)
    const withCol = arrange(frame, GRID(3), withRemembered, fit)

    expectPlacedBitIdentical(withCol, withoutCol, 'G1 column ignored')
    for (const p of withCol) expect('column' in p, `${p.id} has no column key`).toBe(false)
    for (const p of withoutCol) expect('column' in p, `${p.id} has no column key`).toBe(false)
  })

  it('G1: worked fixture — frame at negative coordinates places every box in board coordinates', () => {
    // 3 columns of 150 at (-240, -150): cols at -224, -62, 100; row 0 top = -134, row 1 top = 28.
    const frame: LayoutFrame = { left: -240, top: -150, width: 506, height: 300 }
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 2 }, // 150 x 75 -> top = -134 + 37.5 = -96.5
      { id: 'b', aspect: 1, flows: true }, // height 60 -> left = -62, top = -134
      { id: 'c', aspect: 0.5 }, // 75 x 150 -> left = 100 + 37.5 = 137.5, top = -134
      { id: 'd', aspect: 1 }, // 150 x 150 -> left = -224, top = 28
    ]
    const placed = arrange(frame, GRID(3), pieces, makeGridFit(pieces, { textHeights: { b: 60 } }))
    expectPlacedClose(
      placed,
      [
        { id: 'a', left: -224, top: -96.5, width: 150, height: 75 },
        { id: 'b', left: -62, top: -134, width: 150, height: 60 },
        { id: 'c', left: 137.5, top: -134, width: 75, height: 150 },
        { id: 'd', left: -224, top: 28, width: 150, height: 150 },
      ],
      'G1 negative origin',
    )
  })

  it('G1: moving the frame moves every place by the same amount and changes no size (M1)', () => {
    const baseFrame: LayoutFrame = { left: 0, top: 0, width: 506, height: 400 }
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 1.5 },
      { id: 'note', aspect: 1, flows: true },
      { id: 'tall', aspect: 0.5 },
      { id: 'wide', aspect: 2.5, span: 2 },
      { id: 'cap', aspect: 1 },
    ]
    const fit = makeGridFit(pieces, { textHeights: { note: 230 }, captions: { cap: 26 } })
    const base = arrange(baseFrame, GRID(3), pieces, fit)

    const positions = [
      { left: 10.1, top: 512.1 },
      { left: 512.1, top: 10.1 },
      { left: 212.2, top: -0.3 },
      { left: -333.7, top: 98765.3 },
    ] as const

    for (const at of positions) {
      const movedFrame: LayoutFrame = { ...at, width: baseFrame.width, height: baseFrame.height }
      const moved = arrange(movedFrame, GRID(3), pieces, fit)
      expect(moved.length).toBe(base.length)
      for (let i = 0; i < base.length; i++) {
        const m = moved[i]!
        const b = base[i]!
        expect(m.id).toBe(b.id)
        expect(m.width, `at (${at.left}, ${at.top})[${i}].width`).toBe(b.width)
        expect(m.height, `at (${at.left}, ${at.top})[${i}].height`).toBe(b.height)
        expect(Math.abs(m.left - at.left - b.left), `at (${at.left}, ${at.top})[${i}].left`).toBeLessThanOrEqual(EPS)
        expect(Math.abs(m.top - at.top - b.top), `at (${at.left}, ${at.top})[${i}].top`).toBeLessThanOrEqual(EPS)
        expect('column' in m).toBe(false)
      }
    }
  })
})

// ---- G2: Filling order and span: 2 ----------------------------------------------------------

describe('G2: filling left to right, top to bottom, and span: 2', () => {
  const frame3: LayoutFrame = { left: 0, top: 0, width: 506, height: 600 } // 3 cols of 150, slot2 = 312

  it('G2: worked fixture — span: 2 in the first cell takes cols 0-1 (width 2 * cell + LAYOUT_GAP) and the next piece takes col 2', () => {
    const pieces: LayoutPiece[] = [
      { id: 'wideA', aspect: 3, span: 2 }, // 312 / 3 = 104 <= 150 -> 312 x 104, top = 16 + 23 = 39
      { id: 'c2', aspect: 1 }, // 150 x 150 at col 2 (left = 340, top = 16)
      { id: 'wideB', aspect: 1.5, span: 2 }, // 150 * 1.5 = 225 <= 312 -> 225 x 150, left = 16 + 43.5 = 59.5, top = 178
      { id: 'c2b', aspect: 2 }, // 150 x 75 at col 2 (left = 340, top = 178 + 37.5 = 215.5)
    ]
    const placed = arrange(frame3, GRID(3), pieces, makeGridFit(pieces))
    expectPlacedClose(
      placed,
      [
        { id: 'wideA', left: 16, top: 39, width: 312, height: 104 },
        { id: 'c2', left: 340, top: 16, width: 150, height: 150 },
        { id: 'wideB', left: 59.5, top: 178, width: 225, height: 150 },
        { id: 'c2b', left: 340, top: 215.5, width: 150, height: 75 },
      ],
      'G2 span at col 0',
    )
  })

  it('G2: worked fixture — span: 2 with one cell left leaves that cell empty, starts the next row, and a later 1-cell piece does NOT move up into the empty cell', () => {
    const pieces: LayoutPiece[] = [
      { id: 'a', aspect: 1 }, // row 0 col 0
      { id: 'b', aspect: 1 }, // row 0 col 1; col 2 stays empty!
      { id: 'wide', aspect: 2.6, span: 2 }, // row 1 cols 0-1: 312 / 2.6 = 120 -> 312 x 120, top = 178 + 15 = 193
      { id: 'd', aspect: 1 }, // row 1 col 2 (NOT row 0 col 2!): left = 340, top = 178
      { id: 'e', aspect: 1 }, // row 2 col 0: left = 16, top = 340
    ]
    const placed = arrange(frame3, GRID(3), pieces, makeGridFit(pieces))
    expectPlacedClose(
      placed,
      [
        { id: 'a', left: 16, top: 16, width: 150, height: 150 },
        { id: 'b', left: 178, top: 16, width: 150, height: 150 },
        { id: 'wide', left: 16, top: 193, width: 312, height: 120 },
        { id: 'd', left: 340, top: 178, width: 150, height: 150 },
        { id: 'e', left: 16, top: 340, width: 150, height: 150 },
      ],
      'G2 empty cell stays empty',
    )
  })

  it('G2: worked fixture — span: 2 as the last piece, both fitting in the current row and wrapping to a new row', () => {
    // Fits in cols 1-2 of row 0.
    const fitsRow: LayoutPiece[] = [
      { id: 'a', aspect: 1 },
      { id: 'last', aspect: 2.6, span: 2 }, // left = 178, top = 16 + 15 = 31, width = 312, height = 120
    ]
    expectPlacedClose(
      arrange(frame3, GRID(3), fitsRow, makeGridFit(fitsRow)),
      [
        { id: 'a', left: 16, top: 16, width: 150, height: 150 },
        { id: 'last', left: 178, top: 31, width: 312, height: 120 },
      ],
      'G2 last piece fits',
    )

    // Wraps to row 1 cols 0-1 leaving row 0 col 2 empty.
    const wrapsRow: LayoutPiece[] = [
      { id: 'a', aspect: 1 },
      { id: 'b', aspect: 1 },
      { id: 'last', aspect: 2.6, span: 2 }, // left = 16, top = 178 + 15 = 193, width = 312, height = 120
    ]
    expectPlacedClose(
      arrange(frame3, GRID(3), wrapsRow, makeGridFit(wrapsRow)),
      [
        { id: 'a', left: 16, top: 16, width: 150, height: 150 },
        { id: 'b', left: 178, top: 16, width: 150, height: 150 },
        { id: 'last', left: 16, top: 193, width: 312, height: 120 },
      ],
      'G2 last piece wraps',
    )
  })

  it('G2: worked fixture — two span: 2 pieces in a row fit together in 4 columns and wrap in 3 columns', () => {
    const pieces: LayoutPiece[] = [
      { id: 'w1', aspect: 2.6, span: 2 }, // 312 x 120
      { id: 'w2', aspect: 3, span: 2 }, // 312 x 104
      { id: 'c', aspect: 1 }, // 150 x 150
    ]

    // 4 columns of 150 (width 668): w1 takes cols 0-1, w2 takes cols 2-3, c starts row 1.
    const frame4: LayoutFrame = { left: 0, top: 0, width: 668, height: 500 }
    expectPlacedClose(
      arrange(frame4, GRID(4), pieces, makeGridFit(pieces)),
      [
        { id: 'w1', left: 16, top: 31, width: 312, height: 120 },
        { id: 'w2', left: 340, top: 39, width: 312, height: 104 },
        { id: 'c', left: 16, top: 178, width: 150, height: 150 },
      ],
      'G2 two span-2 in 4 cols',
    )

    // 3 columns of 150 (width 506): w1 takes row 0 cols 0-1 (col 2 empty), w2 takes row 1 cols 0-1, c takes row 1 col 2.
    expectPlacedClose(
      arrange(frame3, GRID(3), pieces, makeGridFit(pieces)),
      [
        { id: 'w1', left: 16, top: 31, width: 312, height: 120 },
        { id: 'w2', left: 16, top: 201, width: 312, height: 104 },
        { id: 'c', left: 340, top: 178, width: 150, height: 150 },
      ],
      'G2 two span-2 in 3 cols',
    )
  })

  it('G2: worked fixture — span: 2 in a 2-column frame takes the whole row and wraps after a 1-cell piece', () => {
    // 2 columns of 150 (width 344), slot2 = 312.
    const frame2: LayoutFrame = { left: 0, top: 0, width: 344, height: 700 }
    const pieces: LayoutPiece[] = [
      { id: 'w1', aspect: 2.6, span: 2 }, // row 0 cols 0-1: 312 x 120 -> top = 31
      { id: 'a', aspect: 1 }, // row 1 col 0: 150 x 150 -> top = 178 (col 1 left empty)
      { id: 'w2', aspect: 3, span: 2 }, // row 2 cols 0-1: 312 x 104 -> top = 340 + 23 = 363
      { id: 'b', aspect: 1 }, // row 3 col 0: 150 x 150 -> top = 502
    ]
    expectPlacedClose(
      arrange(frame2, GRID(2), pieces, makeGridFit(pieces)),
      [
        { id: 'w1', left: 16, top: 31, width: 312, height: 120 },
        { id: 'a', left: 16, top: 178, width: 150, height: 150 },
        { id: 'w2', left: 16, top: 363, width: 312, height: 104 },
        { id: 'b', left: 16, top: 502, width: 150, height: 150 },
      ],
      'G2 2-col frame',
    )
  })

  it('G2: worked fixture — span: 2 is ignored when 1 column shows (both columns: 1 and a wider setting narrowed to 1)', () => {
    // Width 232 -> inside 200 -> 1 column of 200 (both for columns: 1 and columns: 3).
    const frame1: LayoutFrame = { left: 10, top: 20, width: 232, height: 600 }
    expect(shownColumns(232, 3)).toBe(1)
    expect(columnWidth(232, 3)).toBe(200)

    const pieces: LayoutPiece[] = [
      { id: 'pic', aspect: 2, span: 2 }, // slot 200, cell 200 -> 200 x 100, top = 36 + 50 = 86
      { id: 'note', aspect: 1, span: 2, flows: true }, // slot 200, height 90 -> top = 36 + 200 + 12 = 248
      { id: 'tall', aspect: 0.5, span: 2 }, // slot 200, cell 200 -> 100 x 200, left = 26 + 50 = 76, top = 248 + 200 + 12 = 460
    ]
    const fit = makeGridFit(pieces, { textHeights: { note: 90 } })
    const expected: Placed[] = [
      { id: 'pic', left: 26, top: 86, width: 200, height: 100 },
      { id: 'note', left: 26, top: 248, width: 200, height: 90 },
      { id: 'tall', left: 76, top: 460, width: 100, height: 200 },
    ]

    expectPlacedClose(arrange(frame1, GRID(1), pieces, fit), expected, 'G2 1-col explicit')
    expectPlacedClose(arrange(frame1, GRID(3), pieces, fit), expected, 'G2 3-col narrowed to 1')
  })

  it('G2: worked fixture — a span: 2 text card takes 2 * cell + LAYOUT_GAP width, sits at row top, and stretches its row', () => {
    const pieces: LayoutPiece[] = [
      { id: 'wideNote', aspect: 1, span: 2, flows: true }, // left = 16, top = 16, width = 312, height = 220
      { id: 'pic', aspect: 1 }, // col 2: left = 340, top = 16 + (220 - 150)/2 = 51, width = 150, height = 150
      { id: 'below', aspect: 1 }, // row 1 col 0: left = 16, top = 16 + 220 + 12 = 248, width = 150, height = 150
    ]
    const fit = makeGridFit(pieces, { textHeights: { wideNote: 220 } })
    expectPlacedClose(
      arrange(frame3, GRID(3), pieces, fit),
      [
        { id: 'wideNote', left: 16, top: 16, width: 312, height: 220 },
        { id: 'pic', left: 340, top: 51, width: 150, height: 150 },
        { id: 'below', left: 16, top: 248, width: 150, height: 150 },
      ],
      'G2 span-2 text card',
    )
  })
})

// ---- G3: Fit arguments ----------------------------------------------------------------------

describe('G3: fit arguments for text cards and pictures', () => {
  it('G3: calls fit(id, slotWidth) with no height for text cards and fit(id, slotWidth, cell) for 1-cell and 2-cell pictures', () => {
    // 3 columns of 150, slot2 = 312.
    const frame: LayoutFrame = { left: 0, top: 0, width: 506, height: 500 }
    const pieces: LayoutPiece[] = [
      { id: 'note1', aspect: 1, flows: true },
      { id: 'pic1', aspect: 1.5 },
      { id: 'pic2', aspect: 2.5, span: 2 },
      { id: 'note2', aspect: 1, span: 2, flows: true },
    ]
    const recorded = makeRecordingFit(makeGridFit(pieces, { textHeights: { note1: 80, note2: 110 } }))

    arrange(frame, GRID(3), pieces, recorded.fit)

    expect(recorded.callsFor('note1').length).toBeGreaterThanOrEqual(1)
    for (const c of recorded.callsFor('note1')) {
      expect(c.width).toBe(150)
      expect(c.height).toBeUndefined()
    }

    expect(recorded.callsFor('pic1').length).toBeGreaterThanOrEqual(1)
    for (const c of recorded.callsFor('pic1')) {
      expect(c.width).toBe(150)
      expect(c.height).toBe(150)
    }

    expect(recorded.callsFor('pic2').length).toBeGreaterThanOrEqual(1)
    for (const c of recorded.callsFor('pic2')) {
      expect(c.width).toBe(312)
      expect(c.height).toBe(150)
    }

    expect(recorded.callsFor('note2').length).toBeGreaterThanOrEqual(1)
    for (const c of recorded.callsFor('note2')) {
      expect(c.width).toBe(312)
      expect(c.height).toBeUndefined()
    }
  })

  it('G3: in a row stretched by a tall text card or captioned picture, fit still passes cell (never row height) to every picture', () => {
    const frame: LayoutFrame = { left: 0, top: 0, width: 506, height: 600 } // cell = 150, slot2 = 312
    const pieces: LayoutPiece[] = [
      // Row 0: stretched to 310 by tallNote.
      { id: 'tallNote', aspect: 1, flows: true },
      { id: 'portrait', aspect: 0.5 },
      { id: 'landscape', aspect: 2 },
      // Row 1: stretched to 210 by captioned pic.
      { id: 'captioned', aspect: 1 },
      { id: 'widePic', aspect: 1.5, span: 2 },
    ]
    const recorded = makeRecordingFit(
      makeGridFit(pieces, {
        textHeights: { tallNote: 310 },
        captions: { captioned: 60 },
      }),
    )

    arrange(frame, GRID(3), pieces, recorded.fit)

    for (const c of recorded.callsFor('tallNote')) {
      expect(c.width).toBe(150)
      expect(c.height).toBeUndefined()
    }
    for (const id of ['portrait', 'landscape', 'captioned'] as const) {
      expect(recorded.callsFor(id).length).toBeGreaterThanOrEqual(1)
      for (const c of recorded.callsFor(id)) {
        expect(c.width, id).toBe(150)
        expect(c.height, `${id} keeps cell, not stretched row`).toBe(150)
      }
    }
    expect(recorded.callsFor('widePic').length).toBeGreaterThanOrEqual(1)
    for (const c of recorded.callsFor('widePic')) {
      expect(c.width).toBe(312)
      expect(c.height).toBe(150)
    }
  })

  it('G3: in a narrowed or sub-slot frame, fit receives the shown columnWidth (or LAYOUT_MIN_SLOT)', () => {
    const pieces: LayoutPiece[] = [
      { id: 'note', aspect: 1, flows: true },
      { id: 'pic', aspect: 1 },
      { id: 'wide', aspect: 2, span: 2 },
    ]

    // Width 400, 3 cols set -> 2 shown, cell = 178, slot2 = 368.
    const recNarrow = makeRecordingFit(makeGridFit(pieces, { textHeights: { note: 90 } }))
    arrange({ left: 0, top: 0, width: 400, height: 400 }, GRID(3), pieces, recNarrow.fit)
    for (const c of recNarrow.callsFor('note')) {
      expect(c.width).toBe(178)
      expect(c.height).toBeUndefined()
    }
    for (const c of recNarrow.callsFor('pic')) {
      expect(c.width).toBe(178)
      expect(c.height).toBe(178)
    }
    for (const c of recNarrow.callsFor('wide')) {
      expect(c.width).toBe(368)
      expect(c.height).toBe(178)
    }

    // Width 100 (sub-slot) -> 1 shown, cell = 120, span: 2 ignored.
    const recSub = makeRecordingFit(makeGridFit(pieces, { textHeights: { note: 90 } }))
    arrange({ left: 0, top: 0, width: 100, height: 400 }, GRID(3), pieces, recSub.fit)
    for (const c of recSub.callsFor('note')) {
      expect(c.width).toBe(LAYOUT_MIN_SLOT)
      expect(c.height).toBeUndefined()
    }
    for (const id of ['pic', 'wide'] as const) {
      for (const c of recSub.callsFor(id)) {
        expect(c.width, id).toBe(LAYOUT_MIN_SLOT)
        expect(c.height, id).toBe(LAYOUT_MIN_SLOT)
      }
    }
  })
})

// ---- G4: Text cards -------------------------------------------------------------------------

describe('G4: text cards take slot width, fit height, and sit at row top', () => {
  const frame: LayoutFrame = { left: 0, top: 0, width: 506, height: 500 } // 3 cols of 150

  it('G4: a short text card takes full slot width, sits at the row top (not centred), and does not shrink the row below cell', () => {
    const pieces: LayoutPiece[] = [
      { id: 'shortNote', aspect: 1, flows: true }, // height 48 < 150 -> sits at top 16
      { id: 'pic', aspect: 1 }, // 150 x 150
      { id: 'narrowFitNote', aspect: 1, flows: true }, // fit returns narrower width 70 -> Placed.width still 150!
      { id: 'row1', aspect: 1 }, // row 1 starts at 16 + 150 + 12 = 178
    ]
    const fit = makeGridFit(pieces, {
      textHeights: { shortNote: 48 },
      overrides: { narrowFitNote: () => ({ width: 70, height: 60 }) },
    })

    expectPlacedClose(
      arrange(frame, GRID(3), pieces, fit),
      [
        { id: 'shortNote', left: 16, top: 16, width: 150, height: 48 },
        { id: 'pic', left: 178, top: 16, width: 150, height: 150 },
        { id: 'narrowFitNote', left: 340, top: 16, width: 150, height: 60 },
        { id: 'row1', left: 16, top: 178, width: 150, height: 150 },
      ],
      'G4 short text card',
    )
  })

  it('G4: in a row stretched by a taller text card, a shorter text card still sits at the row top', () => {
    const pieces: LayoutPiece[] = [
      { id: 'shortNote', aspect: 1, flows: true }, // height 50 -> stays at top 16
      { id: 'tallNote', aspect: 1, flows: true }, // height 280 -> stretches row to 280
      { id: 'pic', aspect: 1 }, // 150 x 150 -> centred vertically: top = 16 + 65 = 81
      { id: 'below', aspect: 1 }, // row 1 top = 16 + 280 + 12 = 308
    ]
    const fit = makeGridFit(pieces, { textHeights: { shortNote: 50, tallNote: 280 } })

    expectPlacedClose(
      arrange(frame, GRID(3), pieces, fit),
      [
        { id: 'shortNote', left: 16, top: 16, width: 150, height: 50 },
        { id: 'tallNote', left: 178, top: 16, width: 150, height: 280 },
        { id: 'pic', left: 340, top: 81, width: 150, height: 150 },
        { id: 'below', left: 16, top: 308, width: 150, height: 150 },
      ],
      'G4 short note beside tall note',
    )
  })
})

// ---- G5: Pictures keep the square fit and centre in their cell ------------------------------

describe('G5: pictures keep the square fit and centre in their cell', () => {
  const frame: LayoutFrame = { left: 0, top: 0, width: 506, height: 600 } // 3 cols of 150

  it('G5: worked fixture — a row with a tall text card and pictures both wider and taller than a square keeps the square fit and centres each picture in the stretched row', () => {
    // Mirrors docs/agent-canvas-layout-grid-questions/make.cjs drawing 1.
    const pieces: LayoutPiece[] = [
      { id: 'widePic', aspect: 1.5 }, // 150 x 100 -> centred in 150 x 270: left 16, top 16 + 85 = 101
      { id: 'tallNote', aspect: 1, flows: true }, // 150 x 270 -> left 178, top 16
      { id: 'tallPic', aspect: 0.6 }, // fitted to 150 x 150 -> 90 x 150 (NOT grown to 150 x 250!); left 340 + 30 = 370, top 16 + 60 = 76
      { id: 'sameTall', aspect: 0.6 }, // row 1 (top 298): 90 x 150 -> exact same size as tallPic! left 16 + 30 = 46, top 298
    ]
    const fit = makeGridFit(pieces, { textHeights: { tallNote: 270 } })
    const placed = arrange(frame, GRID(3), pieces, fit)

    expectPlacedClose(
      placed,
      [
        { id: 'widePic', left: 16, top: 101, width: 150, height: 100 },
        { id: 'tallNote', left: 178, top: 16, width: 150, height: 270 },
        { id: 'tallPic', left: 370, top: 76, width: 90, height: 150 },
        { id: 'sameTall', left: 46, top: 298, width: 90, height: 150 },
      ],
      'G5 stretched row keeps square fit',
    )
    // Tall picture in stretched row has the exact same size as identical picture in an unstretched row.
    expect(placed[2]!.width).toBe(placed[3]!.width)
    expect(placed[2]!.height).toBe(placed[3]!.height)
  })

  it('G5: a box smaller than its cell in both dimensions is centred across and down', () => {
    const frame2: LayoutFrame = { left: 0, top: 0, width: 344, height: 500 } // 2 cols of 150
    const rowPieces: LayoutPiece[] = [
      { id: 'small', aspect: 1 }, // fit returns 80 x 60 in 150 x 150 -> left 16 + 35 = 51, top 16 + 45 = 61
      { id: 'sq', aspect: 1 }, // 150 x 150 -> row 0 height 150
      { id: 'smallInTallRow', aspect: 1 }, // row 1 stretched to 230 -> left 16 + 35 = 51, top 178 + 85 = 263
      { id: 'tallNote', aspect: 1, flows: true }, // height 230
    ]
    const fit = makeGridFit(rowPieces, {
      textHeights: { tallNote: 230 },
      overrides: {
        small: () => ({ width: 80, height: 60 }),
        smallInTallRow: () => ({ width: 80, height: 60 }),
      },
    })
    expectPlacedClose(
      arrange(frame2, GRID(2), rowPieces, fit),
      [
        { id: 'small', left: 51, top: 61, width: 80, height: 60 },
        { id: 'sq', left: 178, top: 16, width: 150, height: 150 },
        { id: 'smallInTallRow', left: 51, top: 263, width: 80, height: 60 },
        { id: 'tallNote', left: 178, top: 178, width: 150, height: 230 },
      ],
      'G5 smaller box centred both axes',
    )
  })
})

// ---- G6: A box taller than cell (captioned picture) -----------------------------------------

describe('G6: a box taller than cell stretches its row', () => {
  const frame: LayoutFrame = { left: 0, top: 0, width: 506, height: 500 } // 3 cols of 150

  it('G6: worked fixture — a captioned picture taller than cell stretches its row, and neighbours centre in the taller row', () => {
    // Mirrors docs/agent-canvas-layout-grid-questions/make.cjs drawing 2.
    const pieces: LayoutPiece[] = [
      { id: 'plain', aspect: 1 }, // 150 x 150 -> centred in 180: top = 16 + 15 = 31
      { id: 'capSq', aspect: 1 }, // 150 x 150 + 30 caption -> 150 x 180: top = 16
      { id: 'capTall', aspect: 0.6 }, // 90 x 150 + 24 caption -> 90 x 174: left = 340 + 30 = 370, top = 16 + 3 = 19
      { id: 'below', aspect: 1 }, // row 1 top = 16 + 180 + 12 = 208
    ]
    const fit = makeGridFit(pieces, { captions: { capSq: 30, capTall: 24 } })

    expectPlacedClose(
      arrange(frame, GRID(3), pieces, fit),
      [
        { id: 'plain', left: 16, top: 31, width: 150, height: 150 },
        { id: 'capSq', left: 178, top: 16, width: 150, height: 180 },
        { id: 'capTall', left: 370, top: 19, width: 90, height: 174 },
        { id: 'below', left: 16, top: 208, width: 150, height: 150 },
      ],
      'G6 captioned picture stretches row',
    )
  })

  it('G6: a captioned picture beside an even taller text card is centred vertically in the row', () => {
    const pieces: LayoutPiece[] = [
      { id: 'cap', aspect: 0.6 }, // 90 x 150 + 30 = 90 x 180 -> centred in 260: left 16 + 30 = 46, top 16 + 40 = 56
      { id: 'tallNote', aspect: 1, flows: true }, // 150 x 260 -> left 178, top 16
      { id: 'shortNote', aspect: 1, flows: true }, // 150 x 50 -> left 340, top 16
      { id: 'below', aspect: 1 }, // row 1 top = 16 + 260 + 12 = 288
    ]
    const fit = makeGridFit(pieces, {
      captions: { cap: 30 },
      textHeights: { tallNote: 260, shortNote: 50 },
    })

    expectPlacedClose(
      arrange(frame, GRID(3), pieces, fit),
      [
        { id: 'cap', left: 46, top: 56, width: 90, height: 180 },
        { id: 'tallNote', left: 178, top: 16, width: 150, height: 260 },
        { id: 'shortNote', left: 340, top: 16, width: 150, height: 50 },
        { id: 'below', left: 16, top: 288, width: 150, height: 150 },
      ],
      'G6 captioned beside taller note',
    )
  })
})

// ---- G7: Row heights, row spacing and column positions --------------------------------------

describe('G7: row heights, row spacing and column positions', () => {
  it('G7: worked multi-row fixture — rows are cell or tallest box high, first row at frame.top + LAYOUT_PAD, next rows LAYOUT_GAP apart, columns at frame.left + LAYOUT_PAD + c * (cell + LAYOUT_GAP)', () => {
    // 3 columns of 150 (slot2 = 312) at (50, 30): cols at 66, 228, 390; first row top = 46.
    const frame: LayoutFrame = { left: 50, top: 30, width: 506, height: 400 }
    const pieces: LayoutPiece[] = [
      // Row 0 (all boxes < 150 -> rowHeight = 150, top = 46):
      { id: 'r0a', aspect: 1, flows: true }, // 150 x 40
      { id: 'r0b', aspect: 2 }, // 150 x 75 -> top 46 + 37.5 = 83.5
      { id: 'r0c', aspect: 3 }, // 150 x 50 -> top 46 + 50 = 96
      // Row 1 (stretched to 230 by r1a, top = 46 + 150 + 12 = 208):
      { id: 'r1a', aspect: 1, flows: true }, // 150 x 230
      { id: 'r1b', aspect: 1 }, // 150 x 150 -> top 208 + 40 = 248
      { id: 'r1c', aspect: 0.5 }, // 75 x 150 -> left 390 + 37.5 = 427.5, top 248
      // Row 2 (stretched to 190 by r2a, top = 208 + 230 + 12 = 450):
      { id: 'r2a', aspect: 1 }, // 150 x 150 + 40 caption = 150 x 190 -> top 450
      { id: 'r2b', aspect: 2.6, span: 2 }, // 312 x 120 -> left 228, top 450 + 35 = 485
      // Row 3 (top = 450 + 190 + 12 = 652):
      { id: 'r3a', aspect: 1 }, // 150 x 150 -> left 66, top 652
    ]
    const fit = makeGridFit(pieces, {
      textHeights: { r0a: 40, r1a: 230 },
      captions: { r2a: 40 },
    })

    const expected: Placed[] = [
      { id: 'r0a', left: 66, top: 46, width: 150, height: 40 },
      { id: 'r0b', left: 228, top: 83.5, width: 150, height: 75 },
      { id: 'r0c', left: 390, top: 96, width: 150, height: 50 },
      { id: 'r1a', left: 66, top: 208, width: 150, height: 230 },
      { id: 'r1b', left: 228, top: 248, width: 150, height: 150 },
      { id: 'r1c', left: 427.5, top: 248, width: 75, height: 150 },
      { id: 'r2a', left: 66, top: 450, width: 150, height: 190 },
      { id: 'r2b', left: 228, top: 485, width: 312, height: 120 },
      { id: 'r3a', left: 66, top: 652, width: 150, height: 150 },
    ]

    const placed = arrange(frame, GRID(3), pieces, fit)
    expectPlacedClose(placed, expected, 'G7 multi-row')

    // Changing frame.height changes no place (M1 / F3).
    const shorter = arrange({ ...frame, height: 80 }, GRID(3), pieces, fit)
    const taller = arrange({ ...frame, height: 2000 }, GRID(3), pieces, fit)
    expectPlacedBitIdentical(shorter, placed, 'G7 shorter frame height')
    expectPlacedBitIdentical(taller, placed, 'G7 taller frame height')
  })
})

// ---- G8: dropAt on grid arrangements --------------------------------------------------------

describe('G8: dropAt on grid arrangements', () => {
  const frame: LayoutFrame = { left: 0, top: 0, width: 506, height: 500 } // 3 cols of 150

  it('G8: left and right halves of boxes from arrange return i and i + 1 with no column', () => {
    const pieces: LayoutPiece[] = [
      { id: 'wide', aspect: 2 },
      { id: 'tall', aspect: 0.5 },
      { id: 'note', aspect: 1, flows: true },
      { id: 'span2', aspect: 2.6, span: 2 },
      { id: 'sq', aspect: 1 },
    ]
    const settings = GRID(3)
    const placed = arrange(frame, settings, pieces, makeGridFit(pieces, { textHeights: { note: 200 } }))

    for (let i = 0; i < placed.length; i++) {
      const p = placed[i]!
      // Left half (near top and near bottom) -> i.
      const leftTop = dropAt(frame, settings, placed, { x: p.left + p.width * 0.25, y: p.top + p.height * 0.1 })
      const leftBot = dropAt(frame, settings, placed, { x: p.left + p.width * 0.25, y: p.top + p.height * 0.9 })
      expect(leftTop, `leftTop ${p.id}`).toStrictEqual({ index: i })
      expect(leftBot, `leftBot ${p.id}`).toStrictEqual({ index: i })

      // Right half (near top and near bottom) -> i + 1.
      const rightTop = dropAt(frame, settings, placed, { x: p.left + p.width * 0.75, y: p.top + p.height * 0.1 })
      const rightBot = dropAt(frame, settings, placed, { x: p.left + p.width * 0.75, y: p.top + p.height * 0.9 })
      expect(rightTop, `rightTop ${p.id}`).toStrictEqual({ index: i + 1 })
      expect(rightBot, `rightBot ${p.id}`).toStrictEqual({ index: i + 1 })

      // Exact centre -> i or i + 1, no column.
      const mid = dropAt(frame, settings, placed, centreOf(p))
      expect([i, i + 1], `centre ${p.id}`).toContain(mid.index)
      expect('column' in mid, `centre ${p.id} no column`).toBe(false)
    }
  })

  it('G8: pointer in the empty part of a cell beside or below a centred picture is judged by the nearest box, not by the cell', () => {
    // 3 cols of 150:
    // Row 0 (y: 16..166):
    //   0: A (aspect 3 -> 150 x 50, x: 16..166, y: 66..116)
    //   1: B (aspect 0.4 -> 60 x 150, x: 223..283, y: 16..166; cell x is 178..328)
    //   2: C (aspect 3 -> 150 x 50, x: 340..490, y: 66..116)
    // Row 1 (y: 178..328):
    //   3: D (aspect 1 -> 150 x 150, x: 16..166, y: 178..328)
    const pieces: LayoutPiece[] = [
      { id: 'A', aspect: 3 },
      { id: 'B', aspect: 0.4 },
      { id: 'C', aspect: 3 },
      { id: 'D', aspect: 1 },
    ]
    const settings = GRID(3)
    const placed = arrange(frame, settings, pieces, makeGridFit(pieces))

    // Empty left margin inside B's cell (x = 210, y = 91): 13px from B (left 223), 44px from A (right 166) -> B's left half -> 1.
    expect(dropAt(frame, settings, placed, { x: 210, y: 91 })).toStrictEqual({ index: 1 })
    // Empty right margin inside B's cell (x = 295, y = 91): 12px from B (right 283), 45px from C (left 340) -> B's right half -> 2.
    expect(dropAt(frame, settings, placed, { x: 295, y: 91 })).toStrictEqual({ index: 2 })

    // Empty bottom strip inside A's cell (x = 40, y = 164): still inside row 0 (<= 166),
    // 48px below A (bottom 116) but only 14px above D (top 178) -> nearest box is D (left half) -> index 3, NOT A (0)!
    expect(dropAt(frame, settings, placed, { x: 40, y: 164 })).toStrictEqual({ index: 3 })
    // Same strip near the right side of A's cell (x = 140, y = 164) -> nearest box is D (right half) -> index 4.
    expect(dropAt(frame, settings, placed, { x: 140, y: 164 })).toStrictEqual({ index: 4 })

    // Outside the frame -> nearest box and its half, no column.
    expect(dropAt(frame, settings, placed, { x: -50, y: 91 })).toStrictEqual({ index: 0 })
    expect(dropAt(frame, settings, placed, { x: 600, y: 91 })).toStrictEqual({ index: 3 })
  })

  it('G8: pointer in the empty cell left by a span: 2 piece is judged by the nearest box and its half, with no column', () => {
    // 3 cols of 150:
    // Row 0: A (col 0, x 16..166, y 16..166), B (col 1, x 178..328, y 16..166), col 2 (x 340..490, y 16..166) is EMPTY.
    // Row 1: C (span 2, x 16..328, y 178..328), D (col 2, x 340..490, y 178..328).
    const pieces: LayoutPiece[] = [
      { id: 'A', aspect: 1 },
      { id: 'B', aspect: 1 },
      { id: 'C', aspect: 2.6, span: 2 },
      { id: 'D', aspect: 1 },
    ]
    const settings = GRID(3)
    const placed = arrange(frame, settings, pieces, makeGridFit(pieces))

    // Left edge of the empty cell (x = 345, y = 91): 17px from B (right 328), 87px from D (top 178) -> B's right half -> 2.
    expect(dropAt(frame, settings, placed, { x: 345, y: 91 })).toStrictEqual({ index: 2 })
    // Bottom-left of the empty cell (x = 360, y = 160): 18px from D (top 178), 32px from B (right 328) -> D's left half -> 3.
    expect(dropAt(frame, settings, placed, { x: 360, y: 160 })).toStrictEqual({ index: 3 })
    // Bottom-right of the empty cell (x = 470, y = 160): 18px from D (top 178) -> D's right half -> 4.
    expect(dropAt(frame, settings, placed, { x: 470, y: 160 })).toStrictEqual({ index: 4 })
  })

  it('G8: L1 own-place rule — a dragged card returns to its own place inside its box, and outside its box is judged among the others', () => {
    const pieces: LayoutPiece[] = [
      { id: 'A', aspect: 1 }, // 0
      { id: 'B', aspect: 0.4 }, // 1: narrow tall box 60 x 150 at x: 223..283 inside cell 178..328
      { id: 'C', aspect: 1 }, // 2: x: 340..490
      { id: 'W', aspect: 2.6, span: 2 }, // 3: x: 16..328, y: 193..313
      { id: 'E', aspect: 1 }, // 4: x: 340..490, y: 178..328
    ]
    const settings = GRID(3)
    const placed = arrange(frame, settings, pieces, makeGridFit(pieces))

    // Single dragged card: anywhere inside its box (including its right half!) returns its own index, no column.
    for (let i = 0; i < placed.length; i++) {
      const p = placed[i]!
      const points = [
        centreOf(p),
        { x: p.left + 1, y: p.top + 1 },
        { x: p.left + p.width - 1, y: p.top + p.height - 1 },
      ]
      for (const pt of points) {
        expect(dropAt(frame, settings, placed, pt, { ids: [p.id] }), `own place ${p.id}`).toStrictEqual({ index: i })
      }
    }

    // Outside B's box, even inside B's own cell (x = 320, y = 91): B is not counted, nearest other is C (20px away, left half) -> index 1 among [A, C, W, E].
    expect(dropAt(frame, settings, placed, { x: 320, y: 91 }, { ids: ['B'] })).toStrictEqual({ index: 1 })
    // And in the right half of C -> index 2 among [A, C, W, E].
    const c = placed[2]!
    expect(dropAt(frame, settings, placed, { x: c.left + c.width * 0.8, y: c.top + 50 }, { ids: ['B'] })).toStrictEqual({ index: 2 })

    // Several cards dragged together: pointer inside each returns the count of non-dragged cards before it.
    const multi: Dragged = { ids: ['B', 'W'] }
    expect(dropAt(frame, settings, placed, centreOf(placed[1]!), multi)).toStrictEqual({ index: 1 })
    expect(dropAt(frame, settings, placed, centreOf(placed[3]!), multi)).toStrictEqual({ index: 2 })

    // A dragged span: 2 card with `span: 2` and `middle` passed still uses G8/L1 (no column, no order).
    const w = placed[3]!
    expect(
      dropAt(frame, settings, placed, centreOf(w), { ids: ['W'], span: 2, middle: frame.left + 400 }),
    ).toStrictEqual({ index: 3 })
  })

  it('G8: across 200 seeds, dropping a card back at the centre of its own place gives its own index and no column', () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const scene = generateGridScene(seed, { minPieces: 1, maxPieces: 24 })
      const placed = arrange(scene.frame, scene.settings, scene.pieces, scene.fit)
      for (let i = 0; i < placed.length; i++) {
        const p = placed[i]!
        const own = dropAt(scene.frame, scene.settings, placed, centreOf(p), { ids: [p.id] })
        expect(own, `seed ${seed} own place ${i} (${p.id})`).toStrictEqual({ index: i })

        const fresh = dropAt(scene.frame, scene.settings, placed, centreOf(p))
        expect([i, i + 1], `seed ${seed} fresh centre ${i}`).toContain(fresh.index)
        expect('column' in fresh, `seed ${seed} fresh ${i} no column`).toBe(false)
      }
    }
  })
})

// ---- G9: Idempotency, narrow frames, fallbacks and empty frame ------------------------------

describe('G9: idempotency, narrow frames, fallbacks and empty frame', () => {
  const frame: LayoutFrame = { left: 0, top: 0, width: 506, height: 400 } // 3 cols of 150, slot2 = 312

  it('G9: empty pieces gives [] and never calls fit', () => {
    for (const width of [80, 200, 506]) {
      for (const columns of [1, 3, 6]) {
        const rec = makeRecordingFit(() => {
          throw new Error('fit should not be called for empty pieces')
        })
        expect(arrange({ left: 10, top: 20, width, height: 300 }, GRID(columns), [], rec.fit)).toEqual([])
        expect(rec.calls).toEqual([])
      }
    }
  })

  it('G9: output has exactly one place per piece in input order and never mutates inputs', () => {
    const f: LayoutFrame = { left: 40, top: 60, width: 506, height: 320 }
    const settings = GRID(3)
    const pieces: LayoutPiece[] = [
      { id: 'first', aspect: 1.5 },
      { id: 'second', aspect: 0.75, span: 2 },
      { id: 'third', aspect: 1.2, flows: true },
      { id: 'fourth', aspect: 1, column: 2 },
    ]
    const fBefore = structuredClone(f)
    const sBefore = structuredClone(settings)
    const pBefore = structuredClone(pieces)

    const placed = arrange(f, settings, pieces, makeGridFit(pieces, { textHeights: { third: 190 } }))

    expect(placed.map((p) => p.id)).toEqual(['first', 'second', 'third', 'fourth'])
    expect(f).toEqual(fBefore)
    expect(settings).toEqual(sBefore)
    expect(pieces).toEqual(pBefore)
  })

  it('G9: arranging twice with the same inputs is deeply equal (and bit-identical), and a fit answering from the places just made gives the same places again (Y14)', () => {
    const f: LayoutFrame = { left: 17, top: -33, width: 476, height: 300 }
    const settings = GRID(3)
    const pieces: LayoutPiece[] = [
      { id: 'wide', aspect: 1.78 },
      { id: 'tall', aspect: 0.65 },
      { id: 'shortNote', aspect: 1, flows: true },
      { id: 'spanPic', aspect: 2.2, span: 2 },
      { id: 'tallNote', aspect: 1, flows: true },
      { id: 'capPic', aspect: 0.8 },
    ]
    const captions: Record<string, number> = { capPic: 28 }
    const baseFit = makeGridFit(pieces, { textHeights: { shortNote: 52, tallNote: 245 }, captions })

    const first = arrange(f, settings, pieces, baseFit)
    const second = arrange(f, settings, pieces, baseFit)
    expect(second).toEqual(first)
    expectPlacedBitIdentical(second, first, 'G9 repeat')

    // Re-arranging against the frame's reach is also identical.
    expectPlacedBitIdentical(arrange(reachOf(f, first), settings, pieces, baseFit), first, 'G9 reach')

    // Stateful fit answering from pass 1's places: text cards measured at their placed width,
    // pictures refitted from their placed size (with captions kept separate as the editor does).
    const stored = new Map(first.map((p) => [p.id, { width: p.width, height: p.height }]))
    const fitFromPlaces: Fit = (id, width, height) => {
      const s = stored.get(id)!
      if (height === undefined) {
        return width === s.width ? { width: s.width, height: s.height } : { width, height: (s.height * width) / s.width }
      }
      const cap = captions[id] ?? 0
      const picH = s.height - cap
      const scale = Math.min(width / s.width, height / picH)
      return { width: s.width * scale, height: picH * scale + cap }
    }
    const third = arrange(f, settings, pieces, fitFromPlaces)
    expectPlacedClose(third, first, 'G9 stateful fit from places')
  })

  it('G9: worked fixture — a frame narrower than one slot keeps one column of LAYOUT_MIN_SLOT (120), ignores span: 2, and its contents run past the right edge (M2, M11)', () => {
    // Frame width 100 -> inside 68 < 120 -> 1 column of 120; frame right edge is 120.
    const narrowFrame: LayoutFrame = { left: 20, top: 10, width: 100, height: 300 }
    const pieces: LayoutPiece[] = [
      { id: 'wide', aspect: 2 }, // 120 x 60 -> left 36, top 26 + 30 = 56
      { id: 'note', aspect: 1, span: 2, flows: true }, // span ignored -> 120 x 180 -> left 36, top 26 + 120 + 12 = 158
      { id: 'tall', aspect: 0.5 }, // 60 x 120 -> left 36 + 30 = 66, top 158 + 180 + 12 = 350
    ]
    const fit = makeGridFit(pieces, { textHeights: { note: 180 } })
    const placed = arrange(narrowFrame, GRID(3), pieces, fit)

    expectPlacedClose(
      placed,
      [
        { id: 'wide', left: 36, top: 56, width: 120, height: 60 },
        { id: 'note', left: 36, top: 158, width: 120, height: 180 },
        { id: 'tall', left: 66, top: 350, width: 60, height: 120 },
      ],
      'G9 sub-slot frame',
    )
    // Contents run past the frame's right edge (36 + 120 = 156 > 120).
    expect(placed[0]!.left + placed[0]!.width).toBeGreaterThan(narrowFrame.left + narrowFrame.width)

    // reachOf widens right and extends down to contain every place with LAYOUT_PAD (M11).
    const reach = reachOf(narrowFrame, placed)
    expect(reach).toEqual({ left: 20, top: 10, width: 152, height: 476 })

    // Extreme narrow widths (0, 32, 151) all keep slot 120; exact boundary 152 fits inside its right edge.
    for (const w of [0, 32, 151]) {
      const p = arrange({ left: 0, top: 0, width: w, height: 200 }, GRID(3), [{ id: 'a', aspect: 1 }], makeGridFit([{ id: 'a', aspect: 1 }]))
      expect(p[0], `width ${w}`).toEqual({ id: 'a', left: 16, top: 16, width: 120, height: 120 })
      expect(p[0]!.left + p[0]!.width, `width ${w} past inside right`).toBeGreaterThan(w - LAYOUT_PAD)
    }
    const exact = arrange({ left: 0, top: 0, width: 152, height: 200 }, GRID(3), [{ id: 'a', aspect: 1 }], makeGridFit([{ id: 'a', aspect: 1 }]))
    expect(exact[0]).toEqual({ id: 'a', left: 16, top: 16, width: 120, height: 120 })
    expect(exact[0]!.left + exact[0]!.width).toBe(152 - LAYOUT_PAD)
  })

  it('G9: fallback when fit returns a non-positive or non-finite height for a text card', () => {
    for (const badHeight of [0, -25, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const pieces: LayoutPiece[] = [
        { id: 't1', aspect: 2, flows: true }, // slot 150 -> fallback height 150 / 2 = 75
        { id: 't2', aspect: 2, span: 2, flows: true }, // slot 312 -> fallback height 312 / 2 = 156 (stretches row to 156)
      ]
      const fit: Fit = (_id, width) => ({ width, height: badHeight })
      const placed = arrange(frame, GRID(3), pieces, fit)
      expectPlacedClose(
        placed,
        [
          { id: 't1', left: 16, top: 16, width: 150, height: 75 },
          { id: 't2', left: 178, top: 16, width: 312, height: 156 },
        ],
        `G9 text badHeight=${String(badHeight)}`,
      )
    }
  })

  it('G9: fallback when fit returns a non-positive or non-finite height for a picture', () => {
    for (const badHeight of [0, -10, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const pieces: LayoutPiece[] = [
        { id: 'wide', aspect: 2 }, // 150 x 75 -> top 16 + 37.5 = 53.5
        { id: 'tall', aspect: 0.5 }, // 75 x 150 -> left 178 + 37.5 = 215.5, top 16
        { id: 'spanTallRatio', aspect: 1.5, span: 2 }, // row 1 cols 0-1 (312 x 150): 225 x 150 -> left 16 + 43.5 = 59.5, top 178
        { id: 'spanWideRatio', aspect: 3, span: 2 }, // row 2 cols 0-1 (312 x 150): 312 x 104 -> left 16, top 340 + 23 = 363
      ]
      const fit: Fit = (_id, width) => ({ width, height: badHeight })
      const placed = arrange(frame, GRID(3), pieces, fit)
      expectPlacedClose(
        placed,
        [
          { id: 'wide', left: 16, top: 53.5, width: 150, height: 75 },
          { id: 'tall', left: 215.5, top: 16, width: 75, height: 150 },
          { id: 'spanTallRatio', left: 59.5, top: 178, width: 225, height: 150 },
          { id: 'spanWideRatio', left: 16, top: 363, width: 312, height: 104 },
        ],
        `G9 pic badHeight=${String(badHeight)}`,
      )
    }
  })

  it('G9: fallback when fit returns a non-positive or non-finite width for a picture (including Infinity, which must fall back rather than clamp)', () => {
    for (const badWidth of [0, -15, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const pieces: LayoutPiece[] = [
        { id: 'tall', aspect: 0.5 }, // fallback inside 150 x 150 -> 75 x 150 (NOT 150 x 100!)
        { id: 'wide', aspect: 2 }, // fallback inside 150 x 150 -> 150 x 75
      ]
      // Returns a valid height (100) with an invalid width; fallback must replace the whole box from aspect.
      const fit: Fit = () => ({ width: badWidth, height: 100 })
      const placed = arrange(frame, GRID(3), pieces, fit)
      expectPlacedClose(
        placed,
        [
          { id: 'tall', left: 53.5, top: 16, width: 75, height: 150 },
          { id: 'wide', left: 178, top: 53.5, width: 150, height: 75 },
        ],
        `G9 pic badWidth=${String(badWidth)}`,
      )
    }
  })

  it('G9: a finite fit width wider than the slot is held to the slot width with height kept', () => {
    const pieces: LayoutPiece[] = [
      { id: 'p1', aspect: 1 }, // fit gives 240 x 110 -> held to 150 x 110, centred in 190: top 16 + 40 = 56
      { id: 'p2', aspect: 1, span: 2 }, // fit gives 400 x 190 -> held to 312 x 190, stretches row to 190: left 178, top 16
      { id: 'below', aspect: 1 }, // row 1 top = 16 + 190 + 12 = 218
    ]
    const fit = makeGridFit(pieces, {
      overrides: {
        p1: () => ({ width: 240, height: 110 }),
        p2: () => ({ width: 400, height: 190 }),
      },
    })
    expectPlacedClose(
      arrange(frame, GRID(3), pieces, fit),
      [
        { id: 'p1', left: 16, top: 56, width: 150, height: 110 },
        { id: 'p2', left: 178, top: 16, width: 312, height: 190 },
        { id: 'below', left: 16, top: 218, width: 150, height: 150 },
      ],
      'G9 width clamped to slot',
    )
  })

  it('G9: a non-positive or non-finite aspect counts as 1 during fallback', () => {
    for (const badAspect of [0, -2, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const pieces: LayoutPiece[] = [
        { id: 't1', aspect: badAspect, flows: true }, // slot 150 / 1 = 150 -> 150 x 150
        { id: 'p1', aspect: badAspect }, // largest 1:1 in 150 x 150 -> 150 x 150
        { id: 't2', aspect: badAspect, span: 2, flows: true }, // row 1 cols 0-1: slot 312 / 1 = 312 -> 312 x 312
        { id: 'p2', aspect: badAspect, span: 2 }, // row 2 cols 0-1: largest 1:1 in 312 x 150 -> 150 x 150, left = 16 + 81 = 97
      ]
      const brokenFit: Fit = (_id, width) => ({ width, height: 0 })
      const placed = arrange(frame, GRID(3), pieces, brokenFit)
      expectPlacedClose(
        placed,
        [
          { id: 't1', left: 16, top: 16, width: 150, height: 150 },
          { id: 'p1', left: 178, top: 16, width: 150, height: 150 },
          { id: 't2', left: 16, top: 178, width: 312, height: 312 },
          { id: 'p2', left: 97, top: 502, width: 150, height: 150 },
        ],
        `G9 badAspect=${String(badAspect)}`,
      )
    }
  })
})

// ---- Seeded sweeps (200 seeds each) ---------------------------------------------------------

describe('G1-G9: 200-seed sweeps against an independent grid reference', () => {
  it('G1-G7/G9: across 200 seeds (1 to 6 columns, wide and narrow frames, 0 to 40 mixed pieces), arrange matches the reference and satisfies every geometric invariant', () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const scene = generateGridScene(seed)
      const placed = arrange(scene.frame, scene.settings, scene.pieces, scene.fit)
      const ref = referenceGrid(scene.frame, scene.settings.columns, scene.pieces, scene.fit)
      const ctx = `grid seed ${seed} (cols=${scene.settings.columns}, w=${scene.frame.width}, n=${scene.pieces.length})`

      // Matches independent reference and reports no column key.
      expectPlacedClose(placed, ref.placed, `${ctx} vs reference`)
      expect(placed.map((p) => p.id), `${ctx} ids in order`).toEqual(scene.pieces.map((p) => p.id))

      // No two places overlap (in fact separated by at least LAYOUT_GAP).
      for (let i = 0; i < placed.length; i++) {
        const p = placed[i]!
        expect(Number.isFinite(p.left) && Number.isFinite(p.top), `${ctx}[${i}] finite pos`).toBe(true)
        expect(p.width, `${ctx}[${i}] width > 0`).toBeGreaterThan(0)
        expect(p.height, `${ctx}[${i}] height > 0`).toBeGreaterThan(0)
        for (let j = i + 1; j < placed.length; j++) {
          expect(boxSeparation(p, placed[j]!), `${ctx} pair (${i}, ${j})`).toBeGreaterThanOrEqual(LAYOUT_GAP - EPS)
        }
      }

      // Row structure, cell column bounds, row spacing, and left-to-right / top-to-bottom reading order.
      const readOrder: string[] = []
      for (let r = 0; r < ref.rows.length; r++) {
        const row = ref.rows[r]!
        if (r === 0) {
          expect(row.top, `${ctx} row 0 top`).toBeCloseTo(scene.frame.top + LAYOUT_PAD, 9)
        } else {
          const prev = ref.rows[r - 1]!
          expect(row.top, `${ctx} row ${r} gap`).toBeCloseTo(prev.top + prev.height + LAYOUT_GAP, 9)
        }
        expect(row.height, `${ctx} row ${r} >= cell`).toBeGreaterThanOrEqual(ref.cell - EPS)

        const rowPlaced: Placed[] = []
        for (const c of row.cells) {
          const p = placed[c.index]!
          const cellLeft = scene.frame.left + LAYOUT_PAD + c.col * (ref.cell + LAYOUT_GAP)
          const cellRight = cellLeft + c.slotWidth
          expect(p.left, `${ctx} ${p.id} >= cellLeft`).toBeGreaterThanOrEqual(cellLeft - EPS)
          expect(p.left + p.width, `${ctx} ${p.id} <= cellRight`).toBeLessThanOrEqual(cellRight + EPS)
          expect(p.top, `${ctx} ${p.id} >= rowTop`).toBeGreaterThanOrEqual(row.top - EPS)
          expect(p.top + p.height, `${ctx} ${p.id} <= rowBottom`).toBeLessThanOrEqual(row.top + row.height + EPS)
          rowPlaced.push(p)
        }
        rowPlaced.sort((a, b) => a.left - b.left)
        for (let k = 0; k + 1 < rowPlaced.length; k++) {
          expect(rowPlaced[k + 1]!.left, `${ctx} row ${r} horizontal gap`).toBeGreaterThanOrEqual(
            rowPlaced[k]!.left + rowPlaced[k]!.width + LAYOUT_GAP - EPS,
          )
        }
        for (const p of rowPlaced) readOrder.push(p.id)
      }
      expect(readOrder, `${ctx} left-to-right, top-to-bottom order`).toEqual(scene.pieces.map((p) => p.id))

      // Arranging twice is bit-identical (Y14 / G9), and reachOf contains every place (M11 / G9).
      const second = arrange(scene.frame, scene.settings, scene.pieces, scene.fit)
      expect(second, `${ctx} deeply equal`).toEqual(placed)
      expectPlacedBitIdentical(second, placed, `${ctx} bit-identical`)

      const reach = reachOf(scene.frame, placed)
      for (let i = 0; i < placed.length; i++) {
        const p = placed[i]!
        expect(p.left, `${ctx}[${i}] inside reach left`).toBeGreaterThanOrEqual(reach.left + LAYOUT_PAD - EPS)
        expect(p.left + p.width, `${ctx}[${i}] inside reach right`).toBeLessThanOrEqual(reach.left + reach.width - LAYOUT_PAD + EPS)
        expect(p.top, `${ctx}[${i}] inside reach top`).toBeGreaterThanOrEqual(reach.top + LAYOUT_PAD - EPS)
        expect(p.top + p.height, `${ctx}[${i}] inside reach bottom`).toBeLessThanOrEqual(reach.top + reach.height - LAYOUT_PAD + EPS)
      }
    }
  })

  it('G1/M1: across 200 seeds (wide and narrow frames), moving the frame changes no size and translates every place identically', () => {
    const rng = createRng(8801)
    for (let seed = 1; seed <= SEEDS; seed++) {
      const scene = generateGridScene(seed, { maxPieces: 24 })
      const base = arrange(scene.frame, scene.settings, scene.pieces, scene.fit)
      const dx = rng.int(-500, 500) + 0.3
      const dy = rng.int(-500, 500) - 0.7
      const movedFrame: LayoutFrame = {
        left: scene.frame.left + dx,
        top: scene.frame.top + dy,
        width: scene.frame.width,
        height: scene.frame.height,
      }
      const moved = arrange(movedFrame, scene.settings, scene.pieces, scene.fit)
      const ctx = `M1 grid seed ${seed}`
      expect(moved.length, ctx).toBe(base.length)
      for (let i = 0; i < base.length; i++) {
        const m = moved[i]!
        const b = base[i]!
        expect(m.id, `${ctx}[${i}].id`).toBe(b.id)
        expect(m.width, `${ctx}[${i}].width`).toBe(b.width)
        expect(m.height, `${ctx}[${i}].height`).toBe(b.height)
        expect(Math.abs(m.left - b.left - dx), `${ctx}[${i}].left`).toBeLessThanOrEqual(EPS)
        expect(Math.abs(m.top - b.top - dy), `${ctx}[${i}].top`).toBeLessThanOrEqual(EPS)
      }
    }
  })

  it('G1/M3: across 200 seeds, random piece.column values change nothing and no place has a column key', () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const scene = generateGridScene(seed, { maxPieces: 24, withRandomColumns: true })
      const stripped: LayoutPiece[] = scene.pieces.map((p) => {
        const copy = { ...p }
        delete copy.column
        return copy
      })
      const withCols = arrange(scene.frame, scene.settings, scene.pieces, scene.fit)
      const withoutCols = arrange(scene.frame, scene.settings, stripped, scene.fit)
      expectPlacedBitIdentical(withCols, withoutCols, `G1 random columns seed ${seed}`)
    }
  })
})
