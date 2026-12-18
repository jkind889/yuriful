/**
 * Rule tests for Step 7e: placing proposed additions and moves into layout frames
 * (docs/agent-canvas-slice-7-plan.md rules A11–A19, A26, T3, T5, T12, T18;
 * docs/agent-canvas-slice-8-plan.md rules M3–M5, M9, M10, Y21, Y25, Y27, Y28, Y44, Y46, Y49,
 * G1–G7, E3, E4, E6).
 *
 * Covers the existing arranged layouts only: Column, Masonry and Grid (no dependency on Rows
 * or drag preview). Exercises only existing public APIs (`readDraft`, `resolveItems`, `acceptRows`,
 * `withDependencies`, `arrange`, `columnWidth`, `shownColumns`, `boxOf`, `captionGap`).
 */
import { describe, expect, it } from 'vitest'
import { captionGap } from '../captions.ts'
import { round } from '../doc.ts'
import { LAYOUT_GAP, LAYOUT_PAD, arrange, columnWidth, shownColumns } from '../frameLayout.ts'
import type { LayoutPiece } from '../frameLayout.ts'
import type { BoardState } from '../ops.ts'
import {
  assertValidBoard,
  boardStateEqual,
  clone,
  createRng,
  makeBoard,
  makeCaption,
  makeCompactText,
  makeFrame,
  makeImage,
  toBoardDoc,
} from '../opsRules.testkit.ts'
import { boxOf } from '../sizes.ts'
import type { FrameRecord, ImageRecord, ObjectRecord, TextRecord } from '../types.ts'
import type { Rect } from '../viewport.ts'
import {
  PLACE_GAP,
  acceptRows,
  readDraft,
  resolveItems,
  withDependencies,
} from './index.ts'
import type {
  DraftChange,
  Proposal,
  ResolvedAddImage,
  ResolvedAddText,
  ResolvedItem,
  ResolvedMove,
  Sizer,
} from './index.ts'
import {
  makeDraftContext,
  makeIdGen,
  makeProposal,
  makeSizer,
} from './proposals.testkit.ts'

// ---- Helpers (existing public APIs only) --------------------------------------------------------

/** Non-caption members owned by `frameId` in stored stacking order (Slice 8 rule Y3). */
function layoutMembers(board: BoardState, frameId: string): ObjectRecord[] {
  return board.objects.filter(
    (o) => o.frameId === frameId && !(o.type === 'text' && o.captionOf !== undefined),
  )
}

function memberIds(board: BoardState, frameId: string): string[] {
  return layoutMembers(board, frameId).map((o) => o.id)
}

function boxOn(board: BoardState, id: string): Rect {
  const doc = toBoardDoc(board)
  const rec = board.frames.find((f) => f.id === id) ?? board.objects.find((o) => o.id === id)
  if (!rec) throw new Error(`Record ${id} not found`)
  return boxOf(rec, doc)
}

function unionRect(a: Rect, b: Rect): Rect {
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  }
}

/** Place footprint of a layout member: its own box, unioned with its attached caption if any (Y21). */
function placeFootprint(board: BoardState, rec: ObjectRecord): Rect {
  const own = boxOn(board, rec.id)
  if (rec.type !== 'image') return own
  const cap = board.objects.find((o) => o.type === 'text' && o.captionOf === rec.id)
  return cap ? unionRect(own, boxOn(board, cap.id)) : own
}

function rectsOverlap(a: Rect, b: Rect, tol = 0.05): boolean {
  return a.left < b.right - tol && b.left < a.right - tol && a.top < b.bottom - tol && b.top < a.bottom - tol
}

function expectRectClose(actual: Rect, expected: Rect, tol = 0.1, label = ''): void {
  const prefix = label ? `${label}: ` : ''
  expect(Math.abs(actual.left - expected.left), `${prefix}left (${actual.left} vs ${expected.left})`).toBeLessThanOrEqual(tol)
  expect(Math.abs(actual.top - expected.top), `${prefix}top (${actual.top} vs ${expected.top})`).toBeLessThanOrEqual(tol)
  expect(Math.abs(actual.right - expected.right), `${prefix}right (${actual.right} vs ${expected.right})`).toBeLessThanOrEqual(tol)
  expect(Math.abs(actual.bottom - expected.bottom), `${prefix}bottom (${actual.bottom} vs ${expected.bottom})`).toBeLessThanOrEqual(tol)
}

/** Builds a draft -> proposal -> resolves all pending rows AND accepts all rows, checking T18 parity. */
function draftResolveAndAccept(
  board: BoardState,
  draft: DraftChange[],
  opts: {
    images?: ReadonlyMap<string, { asset: string; width: number; height: number }>
    notes?: ReadonlyMap<string, string>
    sizer?: Sizer
  } = {},
) {
  const sizer = opts.sizer ?? makeSizer()
  const read = readDraft(draft, makeDraftContext(board, opts.notes ?? new Map(), opts.images ?? new Map()))
  expect(read.ok, read.ok ? '' : read.refusals.join('; ')).toBe(true)
  if (!read.ok) throw new Error(read.refusals.join('; '))
  const proposal = makeProposal(read.items)
  const resolved = resolveItems(proposal.items, proposal, board, sizer, makeIdGen('p'), (f) => opts.notes?.get(f) ?? null)
  const accepted = acceptRows(
    board,
    proposal,
    proposal.items.map((i) => i.n),
    sizer,
    makeIdGen('p'),
    (f) => opts.notes?.get(f) ?? null,
  )
  assertValidBoard(accepted.board, 'acceptRows layout board')
  return { proposal, resolved, accepted, sizer }
}

/** Asserts T18: every pending addition/move box in `resolved` matches the accepted board's record box. */
function expectResolvedMatchesAccepted(resolved: readonly ResolvedItem[], acceptedBoard: BoardState, label = ''): void {
  for (const r of resolved) {
    if (r.kind === 'add-text') {
      expectRectClose(r.box, boxOn(acceptedBoard, r.record.id), 0.1, `${label} row ${r.n} add-text`)
    } else if (r.kind === 'add-image') {
      expectRectClose(r.box, boxOn(acceptedBoard, r.record.id), 0.1, `${label} row ${r.n} add-image`)
      if (r.caption) {
        expectRectClose(
          {
            left: r.caption.left,
            top: r.caption.top,
            right: r.caption.left + r.caption.width,
            bottom: r.caption.top + (r.caption.drawnHeight ?? r.caption.height ?? 0),
          },
          boxOn(acceptedBoard, r.caption.id),
          0.1,
          `${label} row ${r.n} add-image caption`,
        )
      }
    } else if (r.kind === 'move') {
      for (const m of r.moves) {
        expectRectClose(m.box, boxOn(acceptedBoard, m.id), 0.1, `${label} row ${r.n} move ${m.id}`)
      }
    }
  }
}

/**
 * Seeds a Column frame at (0, 0) width 300 (colW = 268) already arranged with three cards `a`, `b`, `c`.
 */
function makeColumnBoard(sizer = makeSizer()): { board: BoardState; colW: number; hA: number; hB: number; hC: number } {
  const f = makeFrame('f-col', { name: 'Column', code: 'F3', left: 0, top: 0, width: 300, height: 500, layout: 'column' })
  const colW = columnWidth(f.width, 1) // 268
  const mk = (id: string, text: string, top: number) => {
    const draft = makeCompactText(id, { frameId: f.id, left: LAYOUT_PAD, top, width: colW, fontSize: 20, surface: 'card', text })
    return { ...draft, drawnHeight: sizer.textHeight(draft) }
  }
  const a0 = mk('a', 'Alpha card', LAYOUT_PAD)
  const hA = a0.drawnHeight!
  const b0 = mk('b', 'Beta card', LAYOUT_PAD + hA + LAYOUT_GAP)
  const hB = b0.drawnHeight!
  const c0 = mk('c', 'Gamma card', LAYOUT_PAD + hA + LAYOUT_GAP + hB + LAYOUT_GAP)
  const hC = c0.drawnHeight!
  const loose = makeCompactText('loose', {
    left: 600,
    top: 40,
    width: 200,
    fontSize: 20,
    surface: 'card',
    text: 'Loose card outside',
    drawnHeight: 60,
  })
  return { board: makeBoard({ frames: [f], objects: [a0, b0, c0, loose] }), colW, hA, hB, hC }
}

/**
 * Seeds a 3-column Grid frame at (0, 0) width 506 (cell = 150) already arranged with cards `g1`, `g2`, `g3`, `g4`.
 */
function makeGridBoard(sizer = makeSizer()): { board: BoardState; cell: number } {
  const f = makeFrame('f-grid', {
    name: 'Grid',
    code: 'F4',
    left: 0,
    top: 0,
    width: 506,
    height: 400,
    layout: 'grid',
    columns: 3,
  })
  const cell = columnWidth(f.width, 3) // 150
  const mk = (id: string, text: string, col: number, row: number) => {
    const left = LAYOUT_PAD + col * (cell + LAYOUT_GAP)
    const top = LAYOUT_PAD + row * (cell + LAYOUT_GAP)
    const draft = makeCompactText(id, { frameId: f.id, left, top, width: cell, fontSize: 18, surface: 'card', text })
    return { ...draft, drawnHeight: sizer.textHeight(draft) }
  }
  const g1 = mk('g1', 'One', 0, 0)
  const g2 = mk('g2', 'Two', 1, 0)
  const g3 = mk('g3', 'Three', 2, 0)
  const g4 = mk('g4', 'Four', 0, 1)
  return { board: makeBoard({ frames: [f], objects: [g1, g2, g3, g4] }), cell }
}

/**
 * Seeds a 3-column Masonry frame at (0, 0) width 506 (colW = 150, all 3 columns show) with unequal column heights:
 * - col 0: `m0` (tall image 150x220)
 * - col 1: `m1` (short text ~60)  <-- shortest column!
 * - col 2: `m2` (tall image 150x200)
 */
function makeMasonryBoard(sizer = makeSizer()): { board: BoardState; colW: number; hM1: number } {
  const f = makeFrame('f-mas', {
    name: 'Masonry',
    code: 'F6', // '5' is not in the code alphabet (L1), so 'F5' would not survive a load
    left: 0,
    top: 0,
    width: 506,
    height: 400,
    layout: 'masonry',
    columns: 3,
  })
  const colW = columnWidth(f.width, 3) // 150
  const colX = (c: number) => LAYOUT_PAD + c * (colW + LAYOUT_GAP)
  const m0 = makeImage('m0', {
    frameId: f.id,
    column: 0,
    left: colX(0),
    top: LAYOUT_PAD,
    scaleX: colW / 300,
    scaleY: colW / 300,
    sourceWidth: 300,
    sourceHeight: 440, // 150x220
  })
  const m1Draft = makeCompactText('m1', {
    frameId: f.id,
    column: 1,
    left: colX(1),
    top: LAYOUT_PAD,
    width: colW,
    fontSize: 18,
    surface: 'card',
    text: 'Short',
  })
  const m1 = { ...m1Draft, drawnHeight: sizer.textHeight(m1Draft) }
  const m2 = makeImage('m2', {
    frameId: f.id,
    column: 2,
    left: colX(2),
    top: LAYOUT_PAD,
    scaleX: colW / 300,
    scaleY: colW / 300,
    sourceWidth: 300,
    sourceHeight: 400, // 150x200
  })
  return { board: makeBoard({ frames: [f], objects: [m0, m1, m2] }), colW, hM1: m1.drawnHeight! }
}

const TEST_IMAGES = new Map<string, { asset: string; width: number; height: number }>([
  ['/tmp/wide.png', { asset: 'wide.png', width: 600, height: 300 }],
  ['/tmp/portrait.png', { asset: 'portrait.png', width: 200, height: 400 }],
  ['/tmp/square.png', { asset: 'square.png', width: 320, height: 320 }],
])

// =================================================================================================
// 1. A19: below B / beside B / plain in / explicit after in Column, Grid, Masonry
// =================================================================================================

describe('A19/T5/T18: placing additions into Column, Grid and Masonry frames', () => {
  it('Column: below B and beside B both join immediately after B at column width, shifting C down, and pending matches accepted', () => {
    const sizer = makeSizer()
    for (const place of [{ below: 'b' }, { beside: 'b' }] as const) {
      const { board, colW, hA, hB, hC } = makeColumnBoard(sizer)
      const { resolved, accepted } = draftResolveAndAccept(
        board,
        [{ kind: 'add-text', words: 'Longer wrapped note inside the column frame so it wraps to multiple lines', place }],
        { sizer },
      )
      const added = resolved[0] as ResolvedAddText
      const ids = memberIds(accepted.board, 'f-col')
      expect(ids).toEqual(['a', 'b', added.record.id, 'c'])

      const rec = accepted.board.objects.find((o) => o.id === added.record.id) as TextRecord
      expect(rec.frameId).toBe('f-col')
      expect(rec.width).toBe(colW)
      expect(rec.left).toBe(LAYOUT_PAD)
      const expectedTop = round(LAYOUT_PAD + hA + LAYOUT_GAP + hB + LAYOUT_GAP)
      expect(rec.top).toBeCloseTo(expectedTop, 1)

      const hNew = sizer.textHeight(rec)
      const cAfter = accepted.board.objects.find((o) => o.id === 'c') as TextRecord
      expect(cAfter.top).toBeCloseTo(expectedTop + hNew + LAYOUT_GAP, 1)
      expect(cAfter.drawnHeight).toBeCloseTo(hC, 1)

      // T18: pending resolved box matches the final accepted record box on all four edges.
      expectResolvedMatchesAccepted(resolved, accepted.board, JSON.stringify(place))
    }
  })

  it('Column: plain { in: F } appends at the end (even overflowing frame height) and scales images to column width', () => {
    const sizer = makeSizer()
    const { board, colW, hA, hB, hC } = makeColumnBoard(sizer)
    const { resolved, accepted } = draftResolveAndAccept(
      board,
      [{ kind: 'add-image', file: '/tmp/wide.png', place: { in: 'f-col' } }],
      { images: TEST_IMAGES, sizer },
    )
    const added = resolved[0] as ResolvedAddImage
    expect(memberIds(accepted.board, 'f-col')).toEqual(['a', 'b', 'c', added.record.id])

    const img = accepted.board.objects.find((o) => o.id === added.record.id) as ImageRecord
    expect(img.frameId).toBe('f-col')
    expect(img.left).toBe(LAYOUT_PAD)
    expect(img.top).toBeCloseTo(LAYOUT_PAD + hA + LAYOUT_GAP + hB + LAYOUT_GAP + hC + LAYOUT_GAP, 1)
    expect(img.sourceWidth! * img.scaleX).toBeCloseTo(colW, 1)
    expect(img.sourceHeight! * img.scaleY).toBeCloseTo(colW / 2, 1)
    expectResolvedMatchesAccepted(resolved, accepted.board, 'column plain in image')
  })

  it('Empty Column, Grid and Masonry frames place their first card at (frame.left + LAYOUT_PAD, frame.top + LAYOUT_PAD) at column width', () => {
    const sizer = makeSizer()
    for (const [layout, width, columns] of [
      ['column', 320, undefined],
      ['grid', 506, 3],
      ['masonry', 506, 3],
    ] as const) {
      const f = makeFrame('f', {
        left: 100,
        top: 80,
        width,
        height: 400,
        layout,
        ...(columns !== undefined && { columns }),
      })
      const board = makeBoard({ frames: [f] })
      const { resolved, accepted } = draftResolveAndAccept(
        board,
        [{ kind: 'add-text', words: 'First card in empty frame', place: { in: 'f' } }],
        { sizer },
      )
      const added = resolved[0] as ResolvedAddText
      const rec = accepted.board.objects.find((o) => o.id === added.record.id) as TextRecord
      const expectedW = layout === 'column' ? columnWidth(width, 1) : columnWidth(width, columns!)
      expect(rec.frameId).toBe('f')
      expect(rec.width).toBe(expectedW)
      expect(rec.left).toBe(100 + LAYOUT_PAD)
      expect(rec.top).toBe(80 + LAYOUT_PAD)
      if (layout === 'masonry') expect(rec.column).toBe(0)
      else expect(rec.column).toBeUndefined()
      expectResolvedMatchesAccepted(resolved, accepted.board, `empty ${layout}`)
    }
  })

  it('Grid: below B / beside B inserts next in order, fits portrait photo inside square cell (G5/E3), and stretches row for tall wrapped text (G4/G7)', () => {
    const sizer = makeSizer()
    const { board, cell } = makeGridBoard(sizer)
    const longWords =
      'A tall paragraph that wraps across many lines inside a 150-unit grid cell so that it stretches its whole row taller than a 150 square.'
    const { resolved, accepted } = draftResolveAndAccept(
      board,
      [
        { kind: 'add-text', words: longWords, place: { beside: 'g1' } },
        { kind: 'add-image', file: '/tmp/portrait.png', place: { in: 'f-grid', after: 'g2' } },
      ],
      { images: TEST_IMAGES, sizer },
    )
    const addedText = resolved[0] as ResolvedAddText
    const addedImg = resolved[1] as ResolvedAddImage
    // Stored order: g1 (col 0 row 0), addedText (col 1 row 0), g2 (col 2 row 0), addedImg (col 0 row 1), g3 (col 1 row 1), g4 (col 2 row 1)
    expect(memberIds(accepted.board, 'f-grid')).toEqual([
      'g1',
      addedText.record.id,
      'g2',
      addedImg.record.id,
      'g3',
      'g4',
    ])

    const textRec = accepted.board.objects.find((o) => o.id === addedText.record.id) as TextRecord
    const textH = sizer.textHeight(textRec)
    expect(textH).toBeGreaterThan(cell) // ensures row 0 actually stretched (G7)
    expect(textRec.width).toBe(cell)
    expect(textRec.left).toBe(LAYOUT_PAD + (cell + LAYOUT_GAP))
    expect(textRec.top).toBe(LAYOUT_PAD)
    expect(textRec.column).toBeUndefined() // G1: Grid never stores column

    // Portrait photo (200x400) fits inside 150x150 cell -> 75x150, centred across col 0 of row 1.
    const imgRec = accepted.board.objects.find((o) => o.id === addedImg.record.id) as ImageRecord
    const imgBox = boxOn(accepted.board, imgRec.id)
    expect(imgBox.right - imgBox.left).toBeCloseTo(75, 1)
    expect(imgBox.bottom - imgBox.top).toBeCloseTo(cell, 1)
    expect(imgBox.left).toBeCloseTo(LAYOUT_PAD + (cell - 75) / 2, 1)
    expect(imgBox.top).toBeCloseTo(LAYOUT_PAD + textH + LAYOUT_GAP, 1)
    expect(imgRec.column).toBeUndefined()

    expectResolvedMatchesAccepted(resolved, accepted.board, 'grid text and portrait photo')
  })

  it('Grid: plain { in: F } appends at end (E6) and respects span: 2 empty-cell wrap (G2)', () => {
    const sizer = makeSizer()
    const f = makeFrame('f-grid', { left: 0, top: 0, width: 506, height: 400, layout: 'grid', columns: 3 })
    const cell = columnWidth(f.width, 3) // 150
    const a = makeCompactText('a', { frameId: f.id, left: LAYOUT_PAD, top: LAYOUT_PAD, width: cell, text: 'A', drawnHeight: 60 })
    const wide = makeCompactText('wide', {
      frameId: f.id,
      left: LAYOUT_PAD + cell + LAYOUT_GAP,
      top: LAYOUT_PAD,
      width: cell * 2 + LAYOUT_GAP,
      span: 2,
      text: 'Span 2',
      drawnHeight: 60,
    })
    const board = makeBoard({ frames: [f], objects: [a, wide] })

    // Insert a card below `a` (before `wide`) -> row 0 now has `a` (col 0), `new` (col 1), leaving 1 cell so `wide` (span 2) moves to row 1!
    const { resolved, accepted } = draftResolveAndAccept(
      board,
      [
        { kind: 'add-text', words: 'Inserted', place: { below: 'a' } },
        { kind: 'add-text', words: 'Appended', place: { in: 'f-grid' } },
      ],
      { sizer },
    )
    const inserted = resolved[0] as ResolvedAddText
    const appended = resolved[1] as ResolvedAddText
    expect(memberIds(accepted.board, 'f-grid')).toEqual(['a', inserted.record.id, 'wide', appended.record.id])

    const wideAfter = accepted.board.objects.find((o) => o.id === 'wide') as TextRecord
    expect(wideAfter.left).toBe(LAYOUT_PAD)
    expect(wideAfter.top).toBeCloseTo(LAYOUT_PAD + cell + LAYOUT_GAP, 1)
    const appendedAfter = accepted.board.objects.find((o) => o.id === appended.record.id) as TextRecord
    expect(appendedAfter.left).toBe(LAYOUT_PAD + 2 * (cell + LAYOUT_GAP))
    expect(appendedAfter.top).toBeCloseTo(LAYOUT_PAD + cell + LAYOUT_GAP, 1)
    expectResolvedMatchesAccepted(resolved, accepted.board, 'grid span wrap + plain in')
  })

  it('Masonry (M4/M9): plain { in: F } appends and deals to the shortest column, leftmost on tie, storing column', () => {
    const sizer = makeSizer()
    const { board, colW, hM1 } = makeMasonryBoard(sizer)
    // m0 (col 0, h=220), m1 (col 1, h=hM1~60), m2 (col 2, h=200) -> shortest is col 1.
    const { resolved, accepted } = draftResolveAndAccept(
      board,
      [{ kind: 'add-text', words: 'Dealt card', place: { in: 'f-mas' } }],
      { sizer },
    )
    const added = resolved[0] as ResolvedAddText
    expect(memberIds(accepted.board, 'f-mas')).toEqual(['m0', 'm1', 'm2', added.record.id])
    const rec = accepted.board.objects.find((o) => o.id === added.record.id) as TextRecord
    expect(rec.frameId).toBe('f-mas')
    expect(rec.column).toBe(1)
    expect(rec.width).toBe(colW)
    expect(rec.left).toBe(LAYOUT_PAD + (colW + LAYOUT_GAP))
    expect(rec.top).toBeCloseTo(LAYOUT_PAD + hM1 + LAYOUT_GAP, 1)
    expectResolvedMatchesAccepted(resolved, accepted.board, 'masonry shortest col')

    // Tie-break: 3 columns all equal height (200) -> leftmost column (0) wins.
    const fTie = makeFrame('f-tie', { left: 0, top: 0, width: 506, height: 400, layout: 'masonry', columns: 3 })
    const imgCol = (id: string, col: number) =>
      makeImage(id, {
        frameId: fTie.id,
        column: col,
        left: LAYOUT_PAD + col * (colW + LAYOUT_GAP),
        top: LAYOUT_PAD,
        scaleX: colW / 300,
        scaleY: colW / 300,
        sourceWidth: 300,
        sourceHeight: 400,
      })
    const tieBoard = makeBoard({ frames: [fTie], objects: [imgCol('i0', 0), imgCol('i1', 1), imgCol('i2', 2)] })
    const tieRes = draftResolveAndAccept(
      tieBoard,
      [{ kind: 'add-text', words: 'Tie winner', place: { in: 'f-tie' } }],
      { sizer },
    )
    const tieRec = tieRes.accepted.board.objects.find((o) => o.id === (tieRes.resolved[0] as ResolvedAddText).record.id) as TextRecord
    expect(tieRec.column).toBe(0)
    expect(tieRec.left).toBe(LAYOUT_PAD)
    expect(tieRec.top).toBeCloseTo(LAYOUT_PAD + 200 + LAYOUT_GAP, 1)
    expectResolvedMatchesAccepted(tieRes.resolved, tieRes.accepted.board, 'masonry tie')
  })

  it('Masonry (A19/M4): below B / beside B / { in, after } join immediately after B in stored order with T18 parity', () => {
    const sizer = makeSizer()
    // Corrected in Step 7e: an agent's card arrives without a point, so it is dealt at its turn in the order
    // (M4, M9, Y43), even when anchored. Its turn comes after m0 (col 0) and m1 (col 1) and before m2, so col 2
    // is still empty then and takes it; m2 then goes to the column it remembers (2), under the new card. The
    // test as first written expected col 1, which is what dealing would give only if m2 were placed first.
    for (const place of [{ below: 'm1' }, { beside: 'm1' }, { in: 'f-mas', after: 'm1' }] as const) {
      const { board, colW } = makeMasonryBoard(sizer)
      const { resolved, accepted } = draftResolveAndAccept(
        board,
        [{ kind: 'add-text', words: 'After m1', place }],
        { sizer },
      )
      const added = resolved[0] as ResolvedAddText
      expect(memberIds(accepted.board, 'f-mas')).toEqual(['m0', 'm1', added.record.id, 'm2'])
      const rec = accepted.board.objects.find((o) => o.id === added.record.id) as TextRecord
      expect(rec.frameId).toBe('f-mas')
      expect(rec.width).toBe(colW)
      expect(rec.column).toBe(2)
      expect(rec.left).toBe(LAYOUT_PAD + 2 * (colW + LAYOUT_GAP))
      expect(rec.top).toBe(LAYOUT_PAD)
      // m2 keeps the column it remembers and sits under the new card (M4).
      const m2After = accepted.board.objects.find((o) => o.id === 'm2') as ImageRecord
      expect(m2After.column).toBe(2)
      expect(m2After.top).toBeCloseTo(LAYOUT_PAD + sizer.textHeight(rec) + LAYOUT_GAP, 1)
      expectResolvedMatchesAccepted(resolved, accepted.board, `masonry ${JSON.stringify(place)}`)
    }
  })

  it('Masonry narrow (M5): when too narrow to show all columns, items are dealt in order, no column is stored on new items, and existing remembered columns stay intact', () => {
    const sizer = makeSizer()
    // 3 columns requested, frame width 300 -> inside 268 -> shownColumns(300, 3) === 2 (< 3)
    expect(shownColumns(300, 3)).toBe(2)
    const f = makeFrame('f-narrow', { left: 0, top: 0, width: 300, height: 400, layout: 'masonry', columns: 3 })
    const colW = columnWidth(f.width, 3) // (268 - 12) / 2 = 128
    const a = makeImage('a', {
      frameId: f.id,
      column: 2, // remembered col 2, ignored while narrow
      left: LAYOUT_PAD,
      top: LAYOUT_PAD,
      scaleX: colW / 256,
      scaleY: colW / 256,
      sourceWidth: 256,
      sourceHeight: 256, // 128x128
    })
    const b = makeImage('b', {
      frameId: f.id,
      column: 0,
      left: LAYOUT_PAD + colW + LAYOUT_GAP,
      top: LAYOUT_PAD,
      scaleX: colW / 256,
      scaleY: colW / 256,
      sourceWidth: 256,
      sourceHeight: 512, // 128x256
    })
    const board = makeBoard({ frames: [f], objects: [a, b] })

    const { resolved, accepted } = draftResolveAndAccept(
      board,
      [{ kind: 'add-text', words: 'Narrow masonry card', place: { in: 'f-narrow', after: 'a' } }],
      { sizer },
    )
    const added = resolved[0] as ResolvedAddText
    expect(memberIds(accepted.board, 'f-narrow')).toEqual(['a', added.record.id, 'b'])
    const rec = accepted.board.objects.find((o) => o.id === added.record.id) as TextRecord
    expect(rec.column).toBeUndefined() // M5: nothing stored while narrow
    expect(rec.width).toBe(colW)
    // Dealt in order [a (128 in col 0), new (col 1, y=16), b (col 0 under a, y=16+128+12=156)]
    expect(rec.left).toBe(LAYOUT_PAD + colW + LAYOUT_GAP)
    expect(rec.top).toBe(LAYOUT_PAD)
    // Existing remembered columns preserved untouched (M5)
    expect(accepted.board.objects.find((o) => o.id === 'a')!.column).toBe(2)
    expect(accepted.board.objects.find((o) => o.id === 'b')!.column).toBe(0)
    expectResolvedMatchesAccepted(resolved, accepted.board, 'narrow masonry M5')
  })

  it('T5: explicit { in: F, after: X } follows X while X is in F, and falls back to plain { in: F } (appends) if X left F or was deleted', () => {
    const sizer = makeSizer()
    const { board } = makeColumnBoard(sizer)
    const read = readDraft(
      [{ kind: 'add-text', words: 'Follows a', place: { in: 'f-col', after: 'a' } }],
      makeDraftContext(board),
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const proposal = makeProposal(read.items)

    // 1. Live member `a` in `f-col` -> inserts immediately after `a`.
    const live = acceptRows(board, proposal, [1], sizer, makeIdGen('live'))
    expect(memberIds(live.board, 'f-col')).toEqual(['a', live.made[0]!.id, 'b', 'c'])

    // 2. `a` was moved out of `f-col` (still on board, now loose) -> falls back to plain `in`, appending at end of `f-col`.
    const movedOutBoard = clone(board)
    delete movedOutBoard.objects.find((o) => o.id === 'a')!.frameId
    const afterMovedOut = acceptRows(movedOutBoard, proposal, [1], sizer, makeIdGen('mo'))
    expect(memberIds(afterMovedOut.board, 'f-col')).toEqual(['b', 'c', afterMovedOut.made[0]!.id])
    const resolvedMovedOut = resolveItems(proposal.items, proposal, movedOutBoard, sizer, makeIdGen('mo'))
    expectResolvedMatchesAccepted(resolvedMovedOut, afterMovedOut.board, 'T5 after moved out')

    // 3. `a` was deleted from the board -> still appends at end of `f-col` (not "wherever it fits").
    const deletedBoard = { ...board, objects: board.objects.filter((o) => o.id !== 'a') }
    const afterDeleted = acceptRows(deletedBoard, proposal, [1], sizer, makeIdGen('del'))
    expect(memberIds(afterDeleted.board, 'f-col')).toEqual(['b', 'c', afterDeleted.made[0]!.id])
    expect(afterDeleted.board.objects.find((o) => o.id === afterDeleted.made[0]!.id)!.frameId).toBe('f-col')
    const resolvedDeleted = resolveItems(proposal.items, proposal, deletedBoard, sizer, makeIdGen('del'))
    expectResolvedMatchesAccepted(resolvedDeleted, afterDeleted.board, 'T5 after deleted')
  })

  it('A9: addition placed in a layout frame that was deleted falls back to wherever it fits with fallbackNote', () => {
    const sizer = makeSizer()
    const { board } = makeColumnBoard(sizer)
    const read = readDraft(
      [{ kind: 'add-text', words: 'Orphaned card', place: { in: 'f-col' } }],
      makeDraftContext(board),
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const proposal = makeProposal(read.items)
    const goneBoard: BoardState = {
      ...board,
      frames: [],
      objects: board.objects.filter((o) => o.id === 'loose'),
    }
    const resolved = resolveItems(proposal.items, proposal, goneBoard, sizer, makeIdGen('gone')) as ResolvedAddText[]
    expect(resolved).toHaveLength(1)
    expect(resolved[0]!.fallbackNote).toContain('is gone, so this goes beside everything else.')
    const accepted = acceptRows(goneBoard, proposal, [1], sizer, makeIdGen('gone'))
    const added = accepted.board.objects.find((o) => o.id === accepted.made[0]!.id) as TextRecord
    expect(added.frameId).toBeUndefined()
    expect(added.left).toBe(boxOn(goneBoard, 'loose').right + PLACE_GAP)
    expectResolvedMatchesAccepted(resolved, accepted.board, 'A9 gone layout frame')
  })
})

// =================================================================================================
// 2. Shared anchors (P8), partial acceptance (T12), and #name dependencies (A26, T3)
// =================================================================================================

describe('A13/P8, T12, A26, T3: shared anchors, partial acceptance, and #name in layout frames', () => {
  it('Shared anchor preserves proposal order across multiple additions and multi-item moves (never reversed)', () => {
    const sizer = makeSizer()
    const { board } = makeColumnBoard(sizer)
    const { resolved, accepted } = draftResolveAndAccept(
      board,
      [
        { kind: 'add-text', words: 'First below a', place: { below: 'a' } },
        { kind: 'add-text', words: 'Second below a', place: { below: 'a' } },
        { kind: 'add-image', file: '/tmp/square.png', place: { beside: 'a' } },
      ],
      { images: TEST_IMAGES, sizer },
    )
    const [r1, r2, r3] = resolved as [ResolvedAddText, ResolvedAddText, ResolvedAddImage]
    expect(memberIds(accepted.board, 'f-col')).toEqual(['a', r1.record.id, r2.record.id, r3.record.id, 'b', 'c'])
    expectResolvedMatchesAccepted(resolved, accepted.board, 'shared anchor column')

    // Same in Grid with a multi-item move sharing { in: 'f-grid', after: 'g1' }
    const grid = makeGridBoard(sizer)
    const extra1 = makeCompactText('x1', { left: 700, top: 40, width: 200, text: 'Move 1', drawnHeight: 60 })
    const extra2 = makeCompactText('x2', { left: 700, top: 140, width: 200, text: 'Move 2', drawnHeight: 60 })
    const gridWithExtras: BoardState = { ...grid.board, objects: [...grid.board.objects, extra1, extra2] }
    const moveRes = draftResolveAndAccept(
      gridWithExtras,
      [{ kind: 'move', items: ['x1', 'x2'], place: { in: 'f-grid', after: 'g1' } }],
      { sizer },
    )
    expect(memberIds(moveRes.accepted.board, 'f-grid')).toEqual(['g1', 'x1', 'x2', 'g2', 'g3', 'g4'])
    expectResolvedMatchesAccepted(moveRes.resolved, moveRes.accepted.board, 'multi-item move grid')
  })

  it('T12: accepting only row 2 of two shared-anchor rows matches a proposal holding only row 2', () => {
    const sizer = makeSizer()
    const { board } = makeColumnBoard(sizer)
    const readBoth = readDraft(
      [
        { kind: 'add-text', words: 'Row 1 card', place: { below: 'a' } },
        { kind: 'add-text', words: 'Row 2 card', place: { below: 'a' } },
      ],
      makeDraftContext(board),
    )
    expect(readBoth.ok).toBe(true)
    if (!readBoth.ok) return
    const propBoth = makeProposal(readBoth.items)

    const readSolo = readDraft(
      [{ kind: 'add-text', words: 'Row 2 card', place: { below: 'a' } }],
      makeDraftContext(board),
    )
    expect(readSolo.ok).toBe(true)
    if (!readSolo.ok) return
    const propSolo = makeProposal(readSolo.items)

    const partial = acceptRows(board, propBoth, [2], sizer, makeIdGen('same'))
    const solo = acceptRows(board, propSolo, [1], sizer, makeIdGen('same'))
    expect(boardStateEqual(partial.board, solo.board)).toBe(true)
    expect(memberIds(partial.board, 'f-col')).toEqual(['a', 'same-1', 'b', 'c'])
  })

  it('A26/T3/T5: #name dependency chains in layout frames pull in dependencies on partial accept, follow accepted made id, and fall back when rejected', () => {
    const sizer = makeSizer()
    const { board } = makeColumnBoard(sizer)
    const read = readDraft(
      [
        { kind: 'add-text', words: 'Lead card', name: 'lead', place: { below: 'a' } },
        { kind: 'add-text', words: 'Follows lead via below', place: { below: '#lead' } },
        { kind: 'add-text', words: 'Follows lead via in+after', place: { in: 'f-col', after: '#lead' } },
      ],
      makeDraftContext(board),
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return
    const proposal = makeProposal(read.items)

    // 1. Accepting row 2 alone pulls in row 1 (#lead), placing row 2 right after row 1 in f-col (A26).
    const partial = acceptRows(board, proposal, [2], sizer, makeIdGen('dep'))
    expect(partial.applied).toEqual([1, 2])
    expect(partial.made).toEqual([
      { n: 1, id: 'dep-1' },
      { n: 2, id: 'dep-2' },
    ])
    expect(memberIds(partial.board, 'f-col')).toEqual(['a', 'dep-1', 'dep-2', 'b', 'c'])

    // 2. Once row 1 is accepted with `made: 'dep-1'` (T3), accepting row 3 places row 3 right after `dep-1` in f-col.
    const afterRow1: Proposal = {
      ...proposal,
      items: proposal.items.map((item) =>
        item.n === 1 ? { ...item, outcome: { state: 'accepted' as const, at: 100, made: 'dep-1' } } : item,
      ),
    }
    const boardAfter1 = acceptRows(board, proposal, [1], sizer, makeIdGen('dep')).board
    const step3 = acceptRows(boardAfter1, afterRow1, [3], sizer, makeIdGen('step3'))
    expect(memberIds(step3.board, 'f-col')).toEqual(['a', 'dep-1', 'step3-1', 'b', 'c'])

    // 3. When row 1 (#lead) was rejected:
    //    - row 2 (`below: #lead`) falls back to wherever it fits (A9)
    //    - row 3 (`in: f-col, after: #lead`) falls back to plain `in: f-col`, appending at the end (T5)!
    const rejectedLead: Proposal = {
      ...proposal,
      items: proposal.items.map((item) =>
        item.n === 1 ? { ...item, outcome: { state: 'rejected' as const, at: 100 } } : item,
      ),
    }
    const pending23 = rejectedLead.items.filter((i) => !i.outcome)
    const resolvedRej = resolveItems(pending23, rejectedLead, board, sizer, makeIdGen('rej')) as [
      ResolvedAddText,
      ResolvedAddText,
    ]
    expect(resolvedRej[0]!.fallbackNote).toBeDefined()
    expect(resolvedRej[1]!.fallbackNote).toBeUndefined()
    const acceptedRej = acceptRows(board, rejectedLead, [2, 3], sizer, makeIdGen('rej'))
    const r2Card = acceptedRej.board.objects.find((o) => o.id === 'rej-1')!
    const r3Card = acceptedRej.board.objects.find((o) => o.id === 'rej-2')!
    expect(r2Card.frameId).toBeUndefined()
    expect(r3Card.frameId).toBe('f-col')
    expect(memberIds(acceptedRej.board, 'f-col')).toEqual(['a', 'b', 'c', 'rej-2'])
    expectResolvedMatchesAccepted(resolvedRej, acceptedRej.board, 'rejected #lead fallback')
  })
})

// =================================================================================================
// 3. Moves: into layout, out of layout (closes source), between layouts, within layout, move frame
// =================================================================================================

describe('A14/A18/A19/M3/M10/Y25/Y44: moves involving layout frames', () => {
  it('Moving a member OUT of a Column or Masonry frame closes up the source layout and clears column and span', () => {
    const sizer = makeSizer()
    // Column: move `a` beside `loose` -> `b` moves up to top of Column, `c` moves up under `b`.
    const { board, hB } = makeColumnBoard(sizer)
    const colMove = draftResolveAndAccept(
      board,
      [{ kind: 'move', items: ['a'], place: { beside: 'loose' } }],
      { sizer },
    )
    expect(memberIds(colMove.accepted.board, 'f-col')).toEqual(['b', 'c'])
    const aAfter = colMove.accepted.board.objects.find((o) => o.id === 'a') as TextRecord
    const bAfter = colMove.accepted.board.objects.find((o) => o.id === 'b') as TextRecord
    const cAfter = colMove.accepted.board.objects.find((o) => o.id === 'c') as TextRecord
    expect(aAfter.frameId).toBeUndefined()
    expect(bAfter.top).toBe(LAYOUT_PAD)
    expect(cAfter.top).toBeCloseTo(LAYOUT_PAD + hB + LAYOUT_GAP, 1)
    expectResolvedMatchesAccepted(colMove.resolved, colMove.accepted.board, 'move out of column')

    // Masonry: move `m0` (which has column: 0, span: 2) out -> source closes up and `m0` loses both `column` and `span`.
    const mas = makeMasonryBoard(sizer)
    const m0 = mas.board.objects.find((o) => o.id === 'm0') as ImageRecord
    m0.span = 2
    const belowM0 = makeCompactText('m0b', {
      frameId: 'f-mas',
      column: 0,
      left: LAYOUT_PAD,
      top: LAYOUT_PAD + 220 + LAYOUT_GAP,
      width: mas.colW,
      fontSize: 18,
      surface: 'card',
      text: 'Under m0',
      drawnHeight: 60,
    })
    const loose = makeCompactText('anchor', { left: 700, top: 40, width: 160, text: 'Anchor', drawnHeight: 60 })
    const masBoard: BoardState = { ...mas.board, objects: [...mas.board.objects, belowM0, loose] }
    const masMove = draftResolveAndAccept(
      masBoard,
      [{ kind: 'move', items: ['m0'], place: { beside: 'anchor' } }],
      { sizer },
    )
    const m0Out = masMove.accepted.board.objects.find((o) => o.id === 'm0') as ImageRecord
    expect(m0Out.frameId).toBeUndefined()
    expect(m0Out.column).toBeUndefined()
    expect(m0Out.span).toBeUndefined()
    // Source col 0 closed up: m0b sits at top of col 0.
    const m0bAfter = masMove.accepted.board.objects.find((o) => o.id === 'm0b') as TextRecord
    expect(m0bAfter.left).toBe(LAYOUT_PAD)
    expect(m0bAfter.top).toBe(LAYOUT_PAD)
    expectResolvedMatchesAccepted(masMove.resolved, masMove.accepted.board, 'move out of masonry')
  })

  it('Moving a card BETWEEN two layout frames closes the source, clears old span/column, and fits the target slot', () => {
    const sizer = makeSizer()
    const colW = columnWidth(300, 1) // 268
    const gridCell = columnWidth(506, 3) // 150
    const fCol = makeFrame('f-col', { left: 0, top: 0, width: 300, height: 400, layout: 'column' })
    const fGrid = makeFrame('f-grid', { left: 400, top: 0, width: 506, height: 400, layout: 'grid', columns: 3 })
    const c1 = makeCompactText('c1', { frameId: fCol.id, left: LAYOUT_PAD, top: LAYOUT_PAD, width: colW, fontSize: 18, surface: 'card', text: 'Leaving column', drawnHeight: 60 })
    const c2 = makeCompactText('c2', { frameId: fCol.id, left: LAYOUT_PAD, top: LAYOUT_PAD + 60 + LAYOUT_GAP, width: colW, fontSize: 18, surface: 'card', text: 'Stays in column', drawnHeight: 60 })
    const g1 = makeCompactText('g1', { frameId: fGrid.id, left: 400 + LAYOUT_PAD, top: LAYOUT_PAD, width: gridCell, fontSize: 18, surface: 'card', text: 'Grid one', drawnHeight: 60 })
    const board = makeBoard({ frames: [fCol, fGrid], objects: [c1, c2, g1] })

    const { resolved, accepted } = draftResolveAndAccept(
      board,
      [{ kind: 'move', items: ['c1'], place: { below: 'g1' } }],
      { sizer },
    )
    expect(memberIds(accepted.board, 'f-col')).toEqual(['c2'])
    expect(memberIds(accepted.board, 'f-grid')).toEqual(['g1', 'c1'])
    // Source column closed up
    expect(accepted.board.objects.find((o) => o.id === 'c2')!.top).toBe(LAYOUT_PAD)
    // Target grid arranged c1 at col 1 of row 0 with gridCell width
    const c1After = accepted.board.objects.find((o) => o.id === 'c1') as TextRecord
    expect(c1After.frameId).toBe('f-grid')
    expect(c1After.width).toBe(gridCell)
    expect(c1After.left).toBe(400 + LAYOUT_PAD + gridCell + LAYOUT_GAP)
    expect(c1After.top).toBe(LAYOUT_PAD)
    // T18: move outline matches final arranged box in target grid!
    const moveRes = resolved[0] as ResolvedMove
    expectRectClose(moveRes.moves[0]!.box, boxOn(accepted.board, 'c1'), 0.1, 'move outline matches grid box')
  })

  it('Reordering a member WITHIN the same layout frame (forward, backward, and plain in to end) produces exact order with no off-by-one', () => {
    const sizer = makeSizer()
    // Forward: [a, b, c] with move a below b -> [b, a, c]
    const col1 = makeColumnBoard(sizer)
    const fwd = draftResolveAndAccept(col1.board, [{ kind: 'move', items: ['a'], place: { below: 'b' } }], { sizer })
    expect(memberIds(fwd.accepted.board, 'f-col')).toEqual(['b', 'a', 'c'])
    expectResolvedMatchesAccepted(fwd.resolved, fwd.accepted.board, 'reorder forward')

    // Backward: [a, b, c] with move c beside a -> [a, c, b]
    const col2 = makeColumnBoard(sizer)
    const bwd = draftResolveAndAccept(col2.board, [{ kind: 'move', items: ['c'], place: { beside: 'a' } }], { sizer })
    expect(memberIds(bwd.accepted.board, 'f-col')).toEqual(['a', 'c', 'b'])
    expectResolvedMatchesAccepted(bwd.resolved, bwd.accepted.board, 'reorder backward')

    // Plain in: [a, b, c] with move a in f-col -> [b, c, a]
    const col3 = makeColumnBoard(sizer)
    const end = draftResolveAndAccept(col3.board, [{ kind: 'move', items: ['a'], place: { in: 'f-col' } }], { sizer })
    expect(memberIds(end.accepted.board, 'f-col')).toEqual(['b', 'c', 'a'])
    expectResolvedMatchesAccepted(end.resolved, end.accepted.board, 'reorder to end')
  })

  it('Moving a layout frame itself carries its members by the same offset without altering order or sizes (M1)', () => {
    const sizer = makeSizer()
    const { board } = makeColumnBoard(sizer)
    const fBefore = board.frames[0]!
    const aBefore = boxOn(board, 'a')
    const { resolved, accepted } = draftResolveAndAccept(
      board,
      [{ kind: 'move', items: ['f-col'], place: { beside: 'loose' } }],
      { sizer },
    )
    const fAfter = accepted.board.frames.find((f) => f.id === 'f-col')!
    const dx = fAfter.left - fBefore.left
    const dy = fAfter.top - fBefore.top
    expect(memberIds(accepted.board, 'f-col')).toEqual(['a', 'b', 'c'])
    const aAfter = boxOn(accepted.board, 'a')
    expect(aAfter.left - aBefore.left).toBeCloseTo(dx, 1)
    expect(aAfter.top - aBefore.top).toBeCloseTo(dy, 1)
    expect(aAfter.right - aAfter.left).toBeCloseTo(aBefore.right - aBefore.left, 1)
    expectResolvedMatchesAccepted(resolved, accepted.board, 'move layout frame')
  })
})

// =================================================================================================
// 4. Captions stay paired (Y21, Y46, Y49, G6, E4) and compound T18 interactions
// =================================================================================================

describe('Y21/Y46/Y49/G6/E4/T18: captions in layout frames and compound proposals', () => {
  it('Adding a captioned image into Column or Grid pairs image + square caption as one place and shifts the next card below the caption', () => {
    const sizer = makeSizer()
    const { board, colW, hA } = makeColumnBoard(sizer)
    const { resolved, accepted } = draftResolveAndAccept(
      board,
      [{ kind: 'add-image', file: '/tmp/wide.png', caption: 'Sleeve front proof', place: { below: 'a' } }],
      { images: TEST_IMAGES, sizer },
    )
    const added = resolved[0] as ResolvedAddImage
    expect(added.caption).toBeDefined()
    expect(memberIds(accepted.board, 'f-col')).toEqual(['a', added.record.id, 'b', 'c'])

    const img = accepted.board.objects.find((o) => o.id === added.record.id) as ImageRecord
    const cap = accepted.board.objects.find((o) => o.type === 'text' && o.captionOf === img.id) as TextRecord
    expect(cap).toBeDefined()
    expect(cap.frameId).toBe('f-col')
    expect(cap.left).toBeCloseTo(img.left, 1)
    expect(cap.width).toBeCloseTo(colW, 1)
    const imgBox = boxOn(accepted.board, img.id)
    const capBox = boxOn(accepted.board, cap.id)
    expect(capBox.top).toBeCloseTo(imgBox.bottom + captionGap(cap.fontSize), 1)

    // `b` starts LAYOUT_GAP below the caption's bottom (no overlap with caption!).
    const bBox = boxOn(accepted.board, 'b')
    expect(bBox.top).toBeCloseTo(capBox.bottom + LAYOUT_GAP, 1)
    expect(imgBox.top).toBeCloseTo(LAYOUT_PAD + hA + LAYOUT_GAP, 1)
    expectResolvedMatchesAccepted(resolved, accepted.board, 'captioned add-image column')

    // Grid (G6): a tall portrait image + caption stretches its row taller than `cell` so row 1 shifts down without overlap.
    const grid = makeGridBoard(sizer)
    const gridCap = draftResolveAndAccept(
      grid.board,
      [{ kind: 'add-image', file: '/tmp/portrait.png', caption: 'Portrait proof under square', place: { beside: 'g1' } }],
      { images: TEST_IMAGES, sizer },
    )
    const addedGridImg = gridCap.resolved[0] as ResolvedAddImage
    expect(addedGridImg.caption).toBeDefined()
    const gImgBox = boxOn(gridCap.accepted.board, addedGridImg.record.id)
    const gCapBox = boxOn(gridCap.accepted.board, addedGridImg.caption!.id)
    expect(gCapBox.left).toBeCloseTo(gImgBox.left, 1)
    expect(gCapBox.right - gCapBox.left).toBeCloseTo(gImgBox.right - gImgBox.left, 1)
    expect(gCapBox.top).toBeCloseTo(gImgBox.bottom + captionGap(addedGridImg.caption!.fontSize), 1)
    // Pair height exceeds cell (150), so g3 (row 1 col 0) starts LAYOUT_GAP below the caption's bottom.
    expect(gCapBox.bottom - gImgBox.top).toBeGreaterThan(grid.cell)
    expect(boxOn(gridCap.accepted.board, 'g3').top).toBeCloseTo(gCapBox.bottom + LAYOUT_GAP, 1)
    expectResolvedMatchesAccepted(gridCap.resolved, gridCap.accepted.board, 'captioned add-image grid G6')
  })

  it('Moving a captioned image with a snapped captionPosition INTO a layout frame squares the caption while keeping captionPosition, and moving it OUT restores the snapped place (Y49)', () => {
    const sizer = makeSizer()
    const { board, colW } = makeColumnBoard(sizer)
    const looseImg = makeImage('im-cap', {
      left: 600,
      top: 200,
      scaleX: 1,
      scaleY: 1,
      sourceWidth: 400,
      sourceHeight: 200,
    })
    const looseCap = makeCaption('cp-cap', 'im-cap', {
      left: 840,
      top: 406,
      width: 120,
      fontSize: 16,
      captionPosition: 0.85,
      text: 'Snapped caption',
      drawnHeight: 28,
    })
    const withLooseCap: BoardState = { ...board, objects: [...board.objects, looseImg, looseCap] }

    // Move INTO Column frame: caption squares under resized picture, keeps captionPosition = 0.85.
    const movedIn = draftResolveAndAccept(
      withLooseCap,
      [{ kind: 'move', items: ['im-cap'], place: { below: 'a' } }],
      { sizer },
    )
    expect(memberIds(movedIn.accepted.board, 'f-col')).toEqual(['a', 'im-cap', 'b', 'c'])
    const imgIn = movedIn.accepted.board.objects.find((o) => o.id === 'im-cap') as ImageRecord
    const capIn = movedIn.accepted.board.objects.find((o) => o.id === 'cp-cap') as TextRecord
    expect(imgIn.frameId).toBe('f-col')
    expect(capIn.frameId).toBe('f-col')
    expect(capIn.captionPosition).toBe(0.85)
    expect(capIn.left).toBeCloseTo(LAYOUT_PAD, 1)
    expect(capIn.width).toBeCloseTo(colW, 1)
    const capInBox = boxOn(movedIn.accepted.board, 'cp-cap')
    expect(boxOn(movedIn.accepted.board, 'b').top).toBeCloseTo(capInBox.bottom + LAYOUT_GAP, 1)
    expectResolvedMatchesAccepted(movedIn.resolved, movedIn.accepted.board, 'move captioned image in')

    // Move OUT of Column frame: source closes up and caption returns to snapped captionPosition = 0.85 (not left-aligned).
    const movedOut = draftResolveAndAccept(
      movedIn.accepted.board,
      [{ kind: 'move', items: ['im-cap'], place: { beside: 'loose' } }],
      { sizer },
    )
    expect(memberIds(movedOut.accepted.board, 'f-col')).toEqual(['a', 'b', 'c'])
    const imgOutBox = boxOn(movedOut.accepted.board, 'im-cap')
    const capOut = movedOut.accepted.board.objects.find((o) => o.id === 'cp-cap') as TextRecord
    expect(capOut.frameId).toBeUndefined()
    expect(capOut.captionPosition).toBe(0.85)
    // Snapped at 0.85 along the bottom edge: its centre is at imgOutBox.left + 0.85 * imgWidth (not left-aligned at 0.5).
    const capOutCenter = capOut.left + capOut.width / 2
    expect(capOutCenter).toBeCloseTo(imgOutBox.left + 0.85 * (imgOutBox.right - imgOutBox.left), 1)
    expectResolvedMatchesAccepted(movedOut.resolved, movedOut.accepted.board, 'move captioned image out')
  })

  it('T18 compound interactions: earlier add/move outline reflects later insert-before, delete, frame resize, and words growth in the same proposal', () => {
    const sizer = makeSizer()
    // 1. Row 1 adds at end of Column; Row 2 deletes `a` -> Row 1's resolved box reflects `a` removed (closed up).
    const c1 = makeColumnBoard(sizer)
    const delCase = draftResolveAndAccept(
      c1.board,
      [
        { kind: 'add-text', words: 'Appended card', place: { in: 'f-col' } },
        { kind: 'delete', item: 'a' },
      ],
      { sizer },
    )
    expect(memberIds(delCase.accepted.board, 'f-col')).toEqual(['b', 'c', (delCase.resolved[0] as ResolvedAddText).record.id])
    expectResolvedMatchesAccepted(delCase.resolved, delCase.accepted.board, 'T18 add + delete')

    // 2. Row 1 resizes Column frame wider (300 -> 450); Row 2 adds card -> Row 2 gets the NEW column width (418).
    const c2 = makeColumnBoard(sizer)
    const resizeCase = draftResolveAndAccept(
      c2.board,
      [
        { kind: 'resize', item: 'f-col', width: 450 },
        { kind: 'add-text', words: 'In widened column', place: { in: 'f-col' } },
      ],
      { sizer },
    )
    const addedWide = resizeCase.resolved[1] as ResolvedAddText
    expect(addedWide.record.width).toBe(columnWidth(450, 1))
    expectResolvedMatchesAccepted(resizeCase.resolved, resizeCase.accepted.board, 'T18 resize frame + add')

    // 3. Row 1 lengthens `a`'s words; Row 2 adds below `a` -> Row 2 sits below `a`'s NEW taller height.
    const c3 = makeColumnBoard(sizer)
    const wordsCase = draftResolveAndAccept(
      c3.board,
      [
        {
          kind: 'words',
          item: 'a',
          words: 'Line one\n\nLine two\n\nLine three\n\nLine four with many extra words to grow the card height',
        },
        { kind: 'add-text', words: 'Below grown a', place: { below: 'a' } },
      ],
      { sizer },
    )
    const aGrown = boxOn(wordsCase.accepted.board, 'a')
    const belowGrown = boxOn(wordsCase.accepted.board, (wordsCase.resolved[1] as ResolvedAddText).record.id)
    expect(belowGrown.top).toBeCloseTo(aGrown.bottom + LAYOUT_GAP, 1)
    expectResolvedMatchesAccepted(wordsCase.resolved, wordsCase.accepted.board, 'T18 words + below')

    // 4. Row 1 adds at end; Row 2 inserts below `a` (before Row 1) -> Row 1's outline reflects being shifted down by Row 2.
    const c4 = makeColumnBoard(sizer)
    const shiftCase = draftResolveAndAccept(
      c4.board,
      [
        { kind: 'add-text', words: 'At end first', place: { in: 'f-col' } },
        { kind: 'add-text', words: 'Inserted above it', place: { below: 'a' } },
      ],
      { sizer },
    )
    expectResolvedMatchesAccepted(shiftCase.resolved, shiftCase.accepted.board, 'T18 add-end then insert-above')
  })

  it('Guard: a freeform frame beside a layout frame keeps freeform placement (PLACE_GAP = 24, no layout rearrangement)', () => {
    const sizer = makeSizer()
    const fFree = makeFrame('f-free', { left: 0, top: 0, width: 500, height: 400 }) // no layout -> freeform
    const fCol = makeFrame('f-col', { left: 600, top: 0, width: 300, height: 400, layout: 'column' })
    const b = makeCompactText('b', { frameId: fFree.id, left: 40, top: 40, width: 180, fontSize: 20, surface: 'card', text: 'Freeform anchor', drawnHeight: 60 })
    const board = makeBoard({ frames: [fFree, fCol], objects: [b] })

    const { resolved, accepted } = draftResolveAndAccept(
      board,
      [{ kind: 'add-text', words: 'Beside freeform b', place: { beside: 'b' } }],
      { sizer },
    )
    const added = resolved[0] as ResolvedAddText
    const rec = accepted.board.objects.find((o) => o.id === added.record.id) as TextRecord
    // Freeform beside B: right of B + PLACE_GAP (24), top aligned with B (40), default new text width 288.
    expect(rec.left).toBe(40 + 180 + PLACE_GAP)
    expect(rec.top).toBe(40)
    expect(rec.width).toBe(288)
    expectResolvedMatchesAccepted(resolved, accepted.board, 'freeform guard')
  })
})

// =================================================================================================
// 5. Seeded property sweep across Column, Masonry (wide & narrow) and Grid
// =================================================================================================

describe('Seeded invariants across Column, Masonry and Grid proposals (60 seeds)', () => {
  it('valid board round-trip (A20), T18 pending/accepted box parity, no overlaps inside layouts, paired captions, clean loose fields (M3/Y44), determinism, and T12 partial acceptance', () => {
    const sizer = makeSizer()
    const layouts: Array<{ layout: FrameRecord['layout']; width: number; columns?: number }> = [
      { layout: 'column', width: 300 },
      { layout: 'grid', width: 506, columns: 3 },
      { layout: 'masonry', width: 506, columns: 3 },
      { layout: 'masonry', width: 300, columns: 3 }, // narrow masonry (M5)
    ]

    for (let seed = 1; seed <= 60; seed++) {
      const rng = createRng(seed * 97 + 13)
      const cfg1 = layouts[seed % layouts.length]!
      const cfg2 = layouts[(seed + 1) % layouts.length]!
      const f1 = makeFrame('f1', {
        name: 'One',
        left: 0,
        top: 0,
        width: cfg1.width,
        height: 420,
        layout: cfg1.layout,
        ...(cfg1.columns !== undefined && { columns: cfg1.columns }),
      })
      const f2 = makeFrame('f2', {
        name: 'Two',
        left: 700,
        top: 0,
        width: cfg2.width,
        height: 420,
        layout: cfg2.layout,
        ...(cfg2.columns !== undefined && { columns: cfg2.columns }),
      })
      const fFree = makeFrame('fFree', { name: 'Free', left: 1400, top: 0, width: 420, height: 360 })

      const objects: ObjectRecord[] = []
      const f1Members: string[] = []
      const f2Members: string[] = []

      // Seed 2–4 members in f1 and 1–3 in f2, pre-arranged cleanly via `arrange` (as on a live board, Y20/Y31).
      const seedLayoutFrame = (
        frame: FrameRecord,
        prefix: string,
        count: number,
        allowImages: boolean,
      ): string[] => {
        const ids: string[] = []
        const raw: ObjectRecord[] = []
        const captions = new Map<string, TextRecord>()
        for (let i = 0; i < count; i++) {
          const id = `${prefix}${i}`
          ids.push(id)
          const col = frame.layout === 'masonry' ? i % (frame.columns ?? 3) : undefined
          if (allowImages && rng.chance(0.4)) {
            const img = makeImage(id, {
              frameId: frame.id,
              ...(col !== undefined && { column: col }),
              left: frame.left + LAYOUT_PAD,
              top: frame.top + LAYOUT_PAD,
              scaleX: 1,
              scaleY: 1,
              sourceWidth: rng.pick([200, 300, 400]),
              sourceHeight: rng.pick([200, 300, 400]),
            })
            raw.push(img)
            if (rng.chance(0.5)) {
              captions.set(
                id,
                makeCaption(`cap-${id}`, id, {
                  frameId: frame.id,
                  text: `Cap ${i}`,
                  left: frame.left + LAYOUT_PAD,
                  top: frame.top + LAYOUT_PAD,
                  width: 120,
                  fontSize: 16,
                }),
              )
            }
          } else {
            const t = makeCompactText(id, {
              frameId: frame.id,
              ...(col !== undefined && { column: col }),
              left: frame.left + LAYOUT_PAD,
              top: frame.top + LAYOUT_PAD,
              width: 160,
              fontSize: 18,
              surface: 'card',
              text: allowImages
                ? rng.pick(['Short', 'Medium length card words', 'Longer card text that wraps across several lines in narrow columns'])
                : `Target ${i}`,
            })
            raw.push(t)
          }
        }
        const byId = new Map(raw.map((o) => [o.id, o]))
        const pieces: LayoutPiece[] = raw.map((o) => ({
          id: o.id,
          aspect: o.type === 'image' ? o.sourceWidth! / o.sourceHeight! : 1,
          ...(o.column !== undefined && { column: o.column }),
          ...(o.type === 'text' && { flows: true as const }),
        }))
        const placed = arrange(
          frame,
          { layout: frame.layout!, columns: frame.columns ?? 3, rowHeight: 180 },
          pieces,
          (id, width, cell) => {
            const o = byId.get(id)!
            if (o.type === 'text') return { width, height: sizer.textHeight({ ...o, width }) }
            let w = width
            let h = (o.sourceHeight! * w) / o.sourceWidth!
            if (cell !== undefined && h > cell) {
              h = cell
              w = (o.sourceWidth! * h) / o.sourceHeight!
            }
            const cap = captions.get(id)
            if (!cap) return { width: w, height: h }
            const capH = sizer.textHeight({ ...cap, width: w })
            return { width: w, height: h + captionGap(cap.fontSize) + capH }
          },
        )
        for (const p of placed) {
          const o = byId.get(p.id)!
          if (o.type === 'text') {
            const t: TextRecord = { ...o, left: round(p.left), top: round(p.top), width: round(p.width) }
            t.drawnHeight = sizer.textHeight(t)
            if (p.column !== undefined) t.column = p.column
            objects.push(t)
          } else {
            const cap = captions.get(o.id)
            const scale = round(p.width / o.sourceWidth!, 5)
            const imgH = o.sourceHeight! * scale
            const img: ImageRecord = { ...(o as ImageRecord), left: round(p.left), top: round(p.top), scaleX: scale, scaleY: scale }
            if (p.column !== undefined) img.column = p.column
            objects.push(img)
            if (cap) {
              const capRec: TextRecord = {
                ...cap,
                left: img.left,
                top: round(img.top + imgH + captionGap(cap.fontSize)),
                width: round(p.width),
              }
              capRec.drawnHeight = sizer.textHeight(capRec)
              objects.push(capRec)
            }
          }
        }
        return ids
      }

      f1Members.push(...seedLayoutFrame(f1, 'a', rng.int(2, 4), true))
      f2Members.push(...seedLayoutFrame(f2, 'b', rng.int(1, 3), false))

      const loose1 = makeCompactText('loose1', { left: 1450, top: 40, width: 180, fontSize: 18, surface: 'card', text: 'Loose one', drawnHeight: 60 })
      const loose2 = makeImage('loose2', { left: 1450, top: 150, scaleX: 0.5, scaleY: 0.5, sourceWidth: 400, sourceHeight: 240 })
      objects.push(loose1, loose2)

      const board = makeBoard({ frames: [f1, f2, fFree], objects })
      const beforeSnapshot = clone(board)

      // Build a T15-compliant proposal with 4–5 mixed layout changes.
      const changes: DraftChange[] = []
      const anchor1 = rng.pick(f1Members)
      const anchor2 = rng.pick(f2Members)
      const movedOut = f1Members.find((id) => id !== anchor1)

      // 1. Add text anchored in f1 (named `#lead`)
      changes.push({
        kind: 'add-text',
        name: 'lead',
        words: rng.pick(['Quick note', 'A longer wrapped note that tests column wrapping height']),
        place: rng.pick([{ below: anchor1 }, { beside: anchor1 }, { in: 'f1', after: anchor1 }, { in: 'f1' }]),
      })

      // 2. Add image (sometimes with caption) referencing `#lead` or shared anchor1
      changes.push({
        kind: 'add-image',
        file: rng.pick([...TEST_IMAGES.keys()]),
        ...(rng.chance(0.5) && { caption: `Seed ${seed} caption` }),
        place: rng.pick([{ below: '#lead' }, { below: anchor1 }, { in: 'f2' }, { in: 'f2', after: anchor2 }]),
      })

      // 3. Move loose card into f1 or f2
      changes.push({
        kind: 'move',
        items: [rng.pick(['loose1', 'loose2'])],
        place: rng.pick([{ in: 'f1' }, { below: anchor2 }, { in: 'f2', after: anchor2 }]),
      })

      // 4. Move an existing f1 member out to f2 or fFree (closes source layout f1)
      if (movedOut) {
        changes.push({
          kind: 'move',
          items: [movedOut],
          place: rng.pick([{ in: 'f2' }, { in: 'fFree' }]),
        })
      }

      const read = readDraft(changes, makeDraftContext(board, new Map(), TEST_IMAGES))
      expect(read.ok, `seed=${seed}: ${read.ok ? '' : read.refusals.join('; ')}`).toBe(true)
      if (!read.ok) continue
      const proposal = makeProposal(read.items)

      // Determinism & no input mutation (A3)
      const res1 = resolveItems(proposal.items, proposal, board, sizer, makeIdGen('s'))
      const res2 = resolveItems(proposal.items, proposal, board, sizer, makeIdGen('s'))
      expect(res1, `seed=${seed} deterministic resolve`).toEqual(res2)
      expect(boardStateEqual(board, beforeSnapshot), `seed=${seed} board unmutated`).toBe(true)

      const acc = acceptRows(board, proposal, proposal.items.map((i) => i.n), sizer, makeIdGen('s'))
      assertValidBoard(acc.board, `seed=${seed}`)

      // T18: pending boxes match accepted board boxes
      expectResolvedMatchesAccepted(res1, acc.board, `seed=${seed}`)

      // Layout frame invariants on f1 and f2:
      // - no overlapping member footprints, inside left/top padding
      // - every member matches `arrange` of the frame's stored member order (Y20/Y14)
      // - Masonry stores valid `column` when all columns show (M4) and none on newly added items when narrow (M5); Grid/Column store none
      for (const frame of [f1, f2]) {
        const members = layoutMembers(acc.board, frame.id)
        const boxes = members.map((m) => placeFootprint(acc.board, m))
        for (let i = 0; i < boxes.length; i++) {
          const b = boxes[i]!
          expect(b.left, `seed=${seed} ${frame.id} member ${members[i]!.id} left`).toBeGreaterThanOrEqual(frame.left + LAYOUT_PAD - 0.1)
          expect(b.top, `seed=${seed} ${frame.id} member ${members[i]!.id} top`).toBeGreaterThanOrEqual(frame.top + LAYOUT_PAD - 0.1)
          for (let j = i + 1; j < boxes.length; j++) {
            expect(
              rectsOverlap(b, boxes[j]!),
              `seed=${seed} ${frame.id} overlap between ${members[i]!.id} and ${members[j]!.id}`,
            ).toBe(false)
          }
        }
        const cols = frame.layout === 'column' ? 1 : (frame.columns ?? 3)
        const expectedPlaces = arrange(
          frame,
          { layout: frame.layout!, columns: cols, rowHeight: 180 },
          members.map((m) => ({
            id: m.id,
            aspect: m.type === 'image' ? m.sourceWidth! / m.sourceHeight! : 1,
            ...(m.span === 2 && { span: 2 as const }),
            ...(m.column !== undefined && { column: m.column }),
            ...(m.type === 'text' && { flows: true as const }),
          })),
          (id, width, cell) => {
            const m = members.find((x) => x.id === id)!
            if (m.type === 'text') return { width, height: sizer.textHeight({ ...m, width }) }
            let w = width
            let h = (m.sourceHeight! * w) / m.sourceWidth!
            if (cell !== undefined && h > cell) {
              h = cell
              w = (m.sourceWidth! * h) / m.sourceHeight!
            }
            const cap = acc.board.objects.find((o): o is TextRecord => o.type === 'text' && o.captionOf === m.id)
            if (!cap) return { width: w, height: h }
            const capH = sizer.textHeight({ ...cap, width: w })
            return { width: w, height: h + captionGap(cap.fontSize) + capH }
          },
        )
        for (let i = 0; i < members.length; i++) {
          const m = members[i]!
          const ep = expectedPlaces[i]!
          const fp = boxes[i]!
          expectRectClose(
            fp,
            { left: ep.left, top: ep.top, right: ep.left + ep.width, bottom: ep.top + ep.height },
            0.25,
            `seed=${seed} ${frame.id} arranged ${m.id}`,
          )
          if (frame.layout === 'masonry' && shownColumns(frame.width, cols) === cols) {
            expect(m.column, `seed=${seed} ${frame.id} ${m.id} masonry column`).toBe(ep.column)
          } else if (frame.layout !== 'masonry') {
            expect(m.column, `seed=${seed} ${frame.id} ${m.id} non-masonry column`).toBeUndefined()
          }
        }
      }

      // Order check for Row 1 (`lead`): immediately after `anchor1` when anchored to `anchor1`, else owned by `f1`.
      const leadId = acc.made.find((m) => m.n === 1)!.id
      const f1AfterIds = memberIds(acc.board, 'f1')
      expect(f1AfterIds, `seed=${seed} lead in f1`).toContain(leadId)
      const leadPlace = (changes[0] as Extract<DraftChange, { kind: 'add-text' }>).place!
      if ('below' in leadPlace || 'beside' in leadPlace || ('in' in leadPlace && leadPlace.after !== undefined)) {
        expect(f1AfterIds.indexOf(leadId), `seed=${seed} lead immediately after anchor1`).toBe(f1AfterIds.indexOf(anchor1) + 1)
      }
      if (f1.layout === 'masonry' && shownColumns(f1.width, f1.columns ?? 3) < (f1.columns ?? 3)) {
        // M5: newly added card in narrow masonry stores no remembered column.
        expect(acc.board.objects.find((o) => o.id === leadId)!.column, `seed=${seed} narrow masonry new card column`).toBeUndefined()
      }

      // Captions stay paired with their image's frameId; loose items never keep column or span (M3/Y44)
      for (const o of acc.board.objects) {
        if (o.type === 'text' && o.captionOf !== undefined) {
          const img = acc.board.objects.find((x) => x.id === o.captionOf)
          expect(img, `seed=${seed} caption ${o.id} image exists`).toBeDefined()
          expect(o.frameId, `seed=${seed} caption ${o.id} frameId`).toBe(img!.frameId)
        }
        if (o.frameId === undefined) {
          expect(o.column, `seed=${seed} loose ${o.id} column`).toBeUndefined()
          expect(o.span, `seed=${seed} loose ${o.id} span`).toBeUndefined()
        }
      }

      // T12: partial acceptance of a random non-empty subset matches accepting a proposal containing only its dependency closure
      const picked = proposal.items.filter(() => rng.chance(0.5))
      const subset = picked.length > 0 ? picked : [proposal.items[rng.int(0, proposal.items.length - 1)]!]
      const partialAcc = acceptRows(board, proposal, subset.map((i) => i.n), sizer, makeIdGen('sub'))
      const closure = withDependencies(proposal, subset).sort((a, b) => a.n - b.n)
      const soloProp: Proposal = { ...proposal, items: closure }
      const soloAcc = acceptRows(board, soloProp, closure.map((i) => i.n), sizer, makeIdGen('sub'))
      expect(boardStateEqual(partialAcc.board, soloAcc.board), `seed=${seed} T12 partial parity`).toBe(true)
    }
  })
})
