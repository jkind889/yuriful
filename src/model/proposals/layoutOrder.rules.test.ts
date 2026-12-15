/**
 * Rule tests for Step 7e beyond the prewritten ones (docs/agent-canvas-slice-7-plan.md A19, T5, T12, T18;
 * docs/agent-canvas-slice-8-plan.md Y3, Y43, Y44, M3, M4, M9, M10): an agent's card in masonry is dealt at its
 * turn even when anchored, so it can take another column than its anchor; a caption as the anchor stands for
 * its picture; a reorder within a frame keeps the column a card remembers and a transfer forgets it; the cards
 * displaced by an insertion close up or make room, and a frame nothing changed is left alone.
 */
import { describe, expect, it } from 'vitest'
import { captionGap } from '../captions.ts'
import { LAYOUT_GAP, LAYOUT_PAD, columnWidth } from '../frameLayout.ts'
import type { BoardState } from '../ops.ts'
import { assertValidBoard, boardStateEqual, clone, makeBoard, makeCaption, makeCompactText, makeFrame, makeImage, toBoardDoc } from '../opsRules.testkit.ts'
import { boxOf } from '../sizes.ts'
import type { ImageRecord, ObjectRecord, TextRecord } from '../types.ts'
import type { Rect } from '../viewport.ts'
import { acceptRows, readDraft, resolveItems } from './index.ts'
import type { DraftChange } from './index.ts'
import { resolveRows } from './resolve.ts'
import { makeDraftContext, makeIdGen, makeProposal, makeSizer } from './proposals.testkit.ts'

const sizer = makeSizer()

const members = (board: BoardState, frameId: string): string[] =>
  board.objects.filter((o) => o.frameId === frameId && !(o.type === 'text' && o.captionOf !== undefined)).map((o) => o.id)

const boxOn = (board: BoardState, id: string): Rect => {
  const rec = board.objects.find((o) => o.id === id)
  if (!rec) throw new Error(`no ${id}`)
  return boxOf(rec, toBoardDoc(board))
}

const find = <T extends ObjectRecord>(board: BoardState, id: string): T => board.objects.find((o) => o.id === id) as T

function proposalOf(board: BoardState, changes: DraftChange[]) {
  const read = readDraft(changes, makeDraftContext(board))
  if (!read.ok) throw new Error(read.refusals.join('; '))
  return makeProposal(read.items)
}

/** Accepts every row, checks the board is storable and that the layer's boxes match the board's (T18). */
function acceptAll(board: BoardState, changes: DraftChange[]) {
  const proposal = proposalOf(board, changes)
  const before = clone(board)
  const resolution = resolveRows(proposal.items, proposal, board, sizer, makeIdGen('n'))
  const accepted = acceptRows(board, proposal, proposal.items.map((i) => i.n), sizer, makeIdGen('n'))
  expect(boardStateEqual(board, before), 'input unchanged').toBe(true)
  assertValidBoard(accepted.board, 'accepted')
  for (const r of resolution.resolved) {
    if (r.kind === 'add-text' || r.kind === 'add-image') expect(r.box).toEqual(boxOn(accepted.board, r.record.id))
    if (r.kind === 'move') for (const m of r.moves) expect(m.box).toEqual(boxOn(accepted.board, m.id))
  }
  return { proposal, resolution, accepted }
}

/** A 3-column masonry frame, every column showing (colW 150): a tall picture in col 0, a note in col 1, a picture in col 2. */
function masonry(): BoardState {
  const f = makeFrame('fm', { left: 0, top: 0, width: 506, height: 400, layout: 'masonry', columns: 3 })
  const w = columnWidth(506, 3)
  const x = (c: number) => LAYOUT_PAD + c * (w + LAYOUT_GAP)
  const tall = makeImage('tall', { frameId: 'fm', column: 0, left: x(0), top: LAYOUT_PAD, scaleX: 0.5, scaleY: 0.5, sourceWidth: 300, sourceHeight: 600 })
  const noteDraft = makeCompactText('note', { frameId: 'fm', column: 1, left: x(1), top: LAYOUT_PAD, width: w, fontSize: 18, surface: 'card', text: 'Short' })
  const note = { ...noteDraft, drawnHeight: sizer.textHeight(noteDraft) }
  const pic = makeImage('pic', { frameId: 'fm', column: 2, left: x(2), top: LAYOUT_PAD, scaleX: 0.5, scaleY: 0.5, sourceWidth: 300, sourceHeight: 300 })
  return makeBoard({ frames: [f], objects: [tall, note, pic] })
}

describe('A19 with M4/M9/Y43: an anchored card in masonry is dealt at its turn', () => {
  it('below the tall picture in col 0, the new card comes next in the order but takes col 1, the first empty column at its turn', () => {
    const { accepted, resolution } = acceptAll(masonry(), [{ kind: 'add-text', words: 'Under the tall one', place: { below: 'tall' } }])
    const id = accepted.made[0]!.id
    expect(members(accepted.board, 'fm')).toEqual(['tall', id, 'note', 'pic'])
    const added = find<TextRecord>(accepted.board, id)
    expect(added.column).toBe(1)
    expect(find(accepted.board, 'tall').column).toBe(0)
    expect(added.left).toBe(LAYOUT_PAD + columnWidth(506, 3) + LAYOUT_GAP)
    expect(added.top).toBe(LAYOUT_PAD)
    // The note remembers col 1 and goes under the new card.
    const note = find<TextRecord>(accepted.board, 'note')
    expect(note.column).toBe(1)
    expect(note.top).toBeCloseTo(LAYOUT_PAD + sizer.textHeight(added) + LAYOUT_GAP, 2)
    expect(boxOn(resolution.board, 'note')).toEqual(boxOn(accepted.board, 'note'))
  })

  it('a reorder within the frame keeps the column the card remembers; a move to another masonry frame forgets it and is dealt there', () => {
    const board = masonry()
    const reorder = acceptAll(board, [{ kind: 'move', items: ['pic'], place: { below: 'tall' } }])
    expect(members(reorder.accepted.board, 'fm')).toEqual(['tall', 'pic', 'note'])
    expect(find(reorder.accepted.board, 'pic').column).toBe(2)
    expect(find(reorder.accepted.board, 'pic').left).toBe(LAYOUT_PAD + 2 * (columnWidth(506, 3) + LAYOUT_GAP))

    const other = makeFrame('fo', { left: 700, top: 0, width: 506, height: 400, layout: 'masonry', columns: 3 })
    const filler = makeImage('fill', { frameId: 'fo', column: 0, left: 716, top: LAYOUT_PAD, scaleX: 0.5, scaleY: 0.5, sourceWidth: 300, sourceHeight: 300 })
    const two: BoardState = { ...board, frames: [...board.frames, other], objects: [...board.objects, filler] }
    const transfer = acceptAll(two, [{ kind: 'move', items: ['pic'], place: { in: 'fo' } }])
    expect(members(transfer.accepted.board, 'fo')).toEqual(['fill', 'pic'])
    expect(find(transfer.accepted.board, 'pic').column).toBe(1) // dealt: col 1 is the first empty one
    expect(members(transfer.accepted.board, 'fm')).toEqual(['tall', 'note'])
  })

  it('a card moved out of a frame by a row loses span and column, and the frame it left closes up (M10, Y44)', () => {
    const board = masonry()
    const loose = makeCompactText('away', { left: 900, top: 40, width: 160, text: 'Away', drawnHeight: 60 })
    const withLoose: BoardState = { ...board, objects: [...board.objects.map((o) => (o.id === 'tall' ? { ...o, span: 2 as const } : o)), loose] }
    const { accepted } = acceptAll(withLoose, [{ kind: 'move', items: ['tall'], place: { below: 'away' } }])
    const tall = find<ImageRecord>(accepted.board, 'tall')
    expect(tall.frameId).toBeUndefined()
    expect(tall.column).toBeUndefined()
    expect(tall.span).toBeUndefined()
    expect(members(accepted.board, 'fm')).toEqual(['note', 'pic'])
  })
})

describe('A19 with Y3: a caption as the place stands for its picture', () => {
  /** A column frame (slot 268): a note, a captioned picture, a note. */
  function column(): BoardState {
    const f = makeFrame('fc', { left: 0, top: 0, width: 300, height: 500, layout: 'column' })
    const firstDraft = makeCompactText('first', { frameId: 'fc', left: LAYOUT_PAD, top: LAYOUT_PAD, width: 268, fontSize: 20, surface: 'card', text: 'First' })
    const first = { ...firstDraft, drawnHeight: sizer.textHeight(firstDraft) }
    const photoTop = LAYOUT_PAD + first.drawnHeight + LAYOUT_GAP
    const photo = makeImage('photo', { frameId: 'fc', left: LAYOUT_PAD, top: photoTop, scaleX: 268 / 400, scaleY: 268 / 400, sourceWidth: 400, sourceHeight: 200 })
    const capDraft = makeCaption('cap', 'photo', { frameId: 'fc', left: LAYOUT_PAD, top: photoTop + 134 + captionGap(14), width: 268, text: 'The proof' })
    const cap = { ...capDraft, drawnHeight: sizer.textHeight(capDraft) }
    const lastDraft = makeCompactText('last', { frameId: 'fc', left: LAYOUT_PAD, top: cap.top + cap.drawnHeight + LAYOUT_GAP, width: 268, fontSize: 20, surface: 'card', text: 'Last' })
    const last = { ...lastDraft, drawnHeight: sizer.textHeight(lastDraft) }
    return makeBoard({ frames: [f], objects: [first, photo, cap, last] })
  }

  it('an explicit credit follows its named reference even after two additions shared the same anchor', () => {
    const { accepted } = acceptAll(column(), [
      { kind: 'add-text', name: 'one', words: 'Reference one', place: { below: 'first' } },
      { kind: 'add-text', words: 'Reference two', place: { below: 'first' } },
      { kind: 'add-text', words: 'Credit for one', place: { in: 'fc', after: '#one' } },
    ])
    const [one, two, credit] = accepted.made.map((m) => m.id)
    expect(members(accepted.board, 'fc')).toEqual(['first', one, credit, two, 'photo', 'last'])
  })

  it('T12: a resize cancelled by the column is reported while an independent addition still applies', () => {
    const { accepted } = acceptAll(column(), [
      { kind: 'resize', item: 'photo', times: 2 },
      { kind: 'add-text', words: 'Keep this', place: { in: 'fc' } },
    ])
    expect(accepted.applied).toEqual([2])
    expect(accepted.notApplied).toEqual([{ n: 1, why: 'The frame layout keeps this card at its current size.' }])
    expect(find(accepted.board, 'photo')).toMatchObject({ scaleX: 0.67, scaleY: 0.67 })
  })

  for (const place of [{ below: 'cap' }, { beside: 'cap' }, { in: 'fc', after: 'cap' }] as const) {
    it(`${JSON.stringify(place)} goes next after the picture, under its caption`, () => {
      const { accepted } = acceptAll(column(), [{ kind: 'add-text', words: 'After the proof', place }])
      const id = accepted.made[0]!.id
      expect(members(accepted.board, 'fc')).toEqual(['first', 'photo', id, 'last'])
      expect(boxOn(accepted.board, id).top).toBeCloseTo(boxOn(accepted.board, 'cap').bottom + LAYOUT_GAP, 2)
      expect(boxOn(accepted.board, 'last').top).toBeCloseTo(boxOn(accepted.board, id).bottom + LAYOUT_GAP, 2)
    })
  }

  it('a new caption on a picture in the frame moves the cards under it', () => {
    const board = column()
    const photo = find<ImageRecord>(board, 'photo')
    const bare: BoardState = {
      ...board,
      objects: board.objects.filter((o) => o.id !== 'cap').map((o) => (o.id === 'last' ? { ...o, top: photo.top + 134 + LAYOUT_GAP } : o)),
    }
    const { accepted, resolution } = acceptAll(bare, [{ kind: 'caption', image: 'photo', words: 'A caption that is added later' }])
    const caption = accepted.board.objects.find((o) => o.type === 'text' && o.captionOf === 'photo')!
    expect(boxOn(accepted.board, 'last').top).toBeCloseTo(boxOn(accepted.board, caption.id).bottom + LAYOUT_GAP, 2)
    expect(boxOn(resolution.board, 'last')).toEqual(boxOn(accepted.board, 'last'))
  })
})

describe('Y14: a frame arranged by an accepted row is arranged again to the same places', () => {
  for (const [layout, columns] of [['grid', 3], ['masonry', 3], ['column', undefined]] as const) {
    it(`${layout}: a picture with a caption beside it, a turned note and a cropped picture stay put when the next accepted row touches the frame`, () => {
      const f = makeFrame('fy', { left: 0, top: 0, width: 506, height: 600, layout, ...(columns !== undefined && { columns }) })
      const photo = makeImage('ph', { frameId: 'fy', left: 16, top: 16, scaleX: 0.4, scaleY: 0.4, sourceWidth: 400, sourceHeight: 600 })
      const side = makeCaption('sc', 'ph', { frameId: 'fy', captionSide: 'right', left: 200, top: 16, width: 90, text: 'Beside the photo, wrapping', drawnHeight: 60 })
      const turned = makeCompactText('tn', { frameId: 'fy', left: 300, top: 40, angle: 12, width: 140, fontSize: 18, surface: 'card', text: 'A turned note', drawnHeight: 50 })
      const cropped = makeImage('cr', { frameId: 'fy', left: 40, top: 300, scaleX: 0.5, scaleY: 0.5, sourceWidth: 500, sourceHeight: 500, crop: { x: 50, y: 0, width: 300, height: 400 } })
      const board = makeBoard({ frames: [f], objects: [photo, side, turned, cropped] })
      const first = acceptAll(board, [{ kind: 'add-text', words: 'One more', place: { in: 'fy' } }]).accepted.board
      const second = acceptAll(first, [{ kind: 'add-text', words: 'And another', place: { in: 'fy' } }]).accepted.board
      for (const id of ['ph', 'sc', 'tn', 'cr', 'n-1']) {
        const a = boxOn(first, id)
        const b = boxOn(second, id)
        for (const k of ['left', 'top', 'right', 'bottom'] as const) expect(Math.abs(a[k] - b[k]), `${layout} ${id} ${k}`).toBeLessThan(0.02)
      }
    })
  }
})

it('a resize that puts the centre inside a layout frame previews the fitted place', () => {
  const frame = makeFrame('column', { left: 90, top: 0, width: 300, height: 400, layout: 'column' })
  const photo = makeImage('photo', { left: 0, top: 0, sourceWidth: 80, sourceHeight: 80, scaleX: 1, scaleY: 1 })
  const { accepted, resolution } = acceptAll(makeBoard({ frames: [frame], objects: [photo] }), [{ kind: 'resize', item: 'photo', width: 280 }])
  expect(find(accepted.board, 'photo').frameId).toBe('column')
  const fitted = { left: 106, top: 16, right: 374, bottom: 284 }
  expect(boxOn(accepted.board, 'photo')).toEqual(fitted)
  expect(resolution.resolved[0]).toMatchObject({ kind: 'resize', box: fitted })
})

it('Rows fits a caption and its photo as one tile, then folds the caption once when the pair leaves', () => {
  const row = makeFrame('sleeves', { left: 0, top: 0, width: 392, height: 600, layout: 'rows', rowSize: 'small' })
  const photo = makeImage('photo', { left: 700, top: 30, sourceWidth: 200, sourceHeight: 100, scaleX: 1, scaleY: 1 })
  const cap = makeCaption('label', 'photo', { left: 700, top: 134, width: 200, fontSize: 16, text: 'Blue linen' })
  const aside = makeCompactText('aside', { left: 900, top: 100, width: 100, text: 'Aside' })
  const board = makeBoard({ frames: [row], objects: [photo, cap, aside] })
  const inside = acceptAll(board, [{ kind: 'move', items: ['photo'], place: { in: 'sleeves' } }]).accepted.board
  expect(find(inside, 'photo')).toMatchObject({ scaleX: 1.8, scaleY: 1.8 })
  expect(find(inside, 'label')).toMatchObject({ frameId: 'sleeves', width: 240, scale: 1.5, fontSize: 16 })
  const outside = acceptAll(inside, [{ kind: 'move', items: ['photo'], place: { beside: 'aside' } }]).accepted.board
  const label = find<TextRecord>(outside, 'label')
  expect(label).toMatchObject({ captionOf: 'photo', width: 360, fontSize: 24 })
  expect(label.scale).toBeUndefined()
  expect(label.frameId).toBeUndefined()
})

describe('Guards: what a row does not change is left alone', () => {
  it('a layout frame no row touches is not arranged again, even when its cards stand off their places', () => {
    const board = masonry()
    const off = makeFrame('off', { left: 800, top: 0, width: 300, height: 300, layout: 'column' })
    const stray = makeCompactText('stray', { frameId: 'off', left: 850, top: 90, width: 100, text: 'Not where Column would put it', drawnHeight: 40 })
    const two: BoardState = { ...board, frames: [...board.frames, off], objects: [...board.objects, stray] }
    const { accepted } = acceptAll(two, [{ kind: 'add-text', words: 'Into masonry', place: { in: 'fm' } }])
    expect(find(accepted.board, 'stray')).toEqual(stray)
  })

  it('accepting the second of two rows placed after one card puts it straight after that card (T12)', () => {
    const board = masonry()
    const proposal = proposalOf(board, [
      { kind: 'add-text', words: 'One', place: { below: 'note' } },
      { kind: 'add-text', words: 'Two', place: { below: 'note' } },
    ])
    const both = acceptRows(board, proposal, [1, 2], sizer, makeIdGen('b'))
    expect(members(both.board, 'fm')).toEqual(['tall', 'note', 'b-1', 'b-2', 'pic'])
    const second = acceptRows(board, proposal, [2], sizer, makeIdGen('s'))
    expect(members(second.board, 'fm')).toEqual(['tall', 'note', 's-1', 'pic'])
    expect(resolveItems(proposal.items, proposal, board, sizer, makeIdGen('b'))).toEqual(resolveItems(proposal.items, proposal, board, sizer, makeIdGen('b')))
  })
})
