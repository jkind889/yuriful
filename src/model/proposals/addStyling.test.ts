import { expect, it } from 'vitest'
import { readBoardFile, writeBoardFile } from '../boardFile.ts'
import { LAYOUT_PAD } from '../frameLayout.ts'
import type { BoardState } from '../ops.ts'
import { DEFAULT_TEXT_COLOR } from '../richText.ts'
import { acceptRows, changeRefs, itemWords, parseProposal, readDraft, resolveItems, statusOf } from './index.ts'
import type { DraftContext, Proposal } from './index.ts'
import { makeDraftContext, makeIdGen, makeProposal, makeSizer } from './proposals.testkit.ts'

const frame = { kind: 'add-frame', name: 'spread', title: 'Day *one*' }
const text = { kind: 'add-text', words: 'One **word**' }
const point = { left: 0, top: -25 }
const font = 'font-' + 'a'.repeat(64)
const empty: BoardState = { title: 'Notes', frames: [], objects: [] }
const board: BoardState = {
  ...empty,
  frames: [{ id: 'f', name: 'Ideas', left: 100, top: 300, width: 600, height: 600 }],
  objects: [{ type: 'text', id: 't', text: 'Start', left: 120, top: 320, fontSize: 20, width: 100, angle: 0, frameId: 'f' }],
}

function proposal(rows: unknown[], ctx = makeDraftContext(empty), extra: Partial<Proposal> = {}) {
  const draft = readDraft(rows, ctx)
  if (!draft.ok) throw Error(draft.refusals.join())
  const stored = makeProposal(draft.items, extra)
  const parsed = parseProposal(JSON.parse(JSON.stringify(stored)))
  expect(parsed).toStrictEqual(stored)
  return parsed!
}

function accept(p: Proposal, source = empty, noteWords?: DraftContext['noteWords']) {
  const result = acceptRows(source, p, p.items.map(i => i.n), makeSizer(), makeIdGen(), noteWords)
  expect(result.notApplied).toEqual([])
  const file = writeBoardFile(result.board, { id: 'b', savedBy: 'desk' })
  expect(file).not.toBeNull()
  const read = readBoardFile(file!)
  expect(read.ok && read.board).toStrictEqual(result.board)
  return result.board
}

function refused(rows: unknown[], source = board) {
  expect(readDraft(rows, makeDraftContext(source)).ok).toBe(false)
  const items = rows.map((row, i) => ({ n: i + 1, ...row as object }))
  expect(parseProposal({ ...makeProposal([]), items })).toBeNull()
}

it('places loose text exactly, even over an arranged frame, and shows escaped style details', () => {
  const p = proposal([
    { ...frame, left: 0, top: -25.678, fill: '#ABCDEF', layout: 'masonry', columns: 2 },
    { ...text, ...point, font, fontSize: 32, width: 240, color: '#ABC123', align: 'center', background: '#DDEEFF', surface: 'bare' },
  ], { ...makeDraftContext(empty), fontName: id => id === font ? 'A *Face*' : null })
  expect(p.items[1]).toMatchObject({ font, fontName: 'A *Face*', color: '#abc123', background: '#ddeeff' })
  const saved = accept(p)
  expect(saved.frames[0]).toMatchObject({ left: 0, top: -25.68, fill: '#abcdef', layout: 'masonry', columns: 2 })
  expect(saved.objects[0]).toMatchObject({
    ...point, text: 'One word', font, fontSize: 32, color: '#abc123', align: 'center', width: 240, captionBackground: '#ddeeff',
  })
  for (const key of ['frameId', 'surface', 'fontName']) expect(saved.objects[0]).not.toHaveProperty(key)
  const [a, b] = p.items.map(item => itemWords(item))
  for (const value of ['Day \\*one\\*', 'masonry', '2 columns', '#abcdef', '0, -25.678']) expect(a).toContain(value)
  for (const value of ['A \\*Face\\*', '32', '#abc123', 'center', '#ddeeff', 'bare', '240', '0, -25']) expect(b).toContain(value)
  expect(b).not.toContain('wherever')
})

it('keeps explicit defaults canonical and derives wrapping widths from the actual paper and font', () => {
  const p = proposal([
    { ...text, font: 'sans', color: DEFAULT_TEXT_COLOR, align: 'left', fontSize: 6, surface: 'card' },
    { ...text, background: 'transparent', fontSize: 400, color: '#111827' },
    { ...text, fontSize: 30, width: 30, surface: 'bare' },
    { ...text, width: 72, align: 'right', background: '#eeeeee' },
    { ...text, width: 1_000_000, left: -1_000_000, top: 1_000_000 },
  ])
  const { objects } = accept(p)
  expect(objects[0]).toMatchObject({ fontSize: 6, width: 72, surface: 'card' })
  for (const key of ['font', 'color', 'align']) expect(objects[0]).not.toHaveProperty(key)
  expect(objects[1]).toMatchObject({ fontSize: 400, width: 4000, color: '#111827' })
  for (const key of ['surface', 'captionBackground']) expect(objects[1]).not.toHaveProperty(key)
  expect(objects[2]).toMatchObject({ width: 30 })
  expect(objects[3]).toMatchObject({ width: 72, align: 'right', surface: 'card', captionBackground: '#eeeeee' })
  expect(objects[4]).toMatchObject({ width: 1_000_000, left: -1_000_000, top: 1_000_000 })
})

it('uses the live freeform origin, preserves ownership outside the frame and falls back after deletion or layout changes', () => {
  const p = proposal([{ ...text, ...point, left: 800, width: 210, place: { in: 'Ideas' } }], makeDraftContext(board))
  const moved = { ...empty, frames: [{ ...board.frames[0]!, left: -400 }] }
  expect(accept(p, moved).objects[0]).toMatchObject({ left: 400, top: 275, width: 210, frameId: 'f' })
  const [gone] = resolveItems(p.items, p, empty, makeSizer(), makeIdGen())
  expect(gone).toMatchObject({ fallbackNote: expect.stringContaining('gone'), record: { left: 0, top: 0 } })
  expect(accept(p).objects[0]).not.toHaveProperty('frameId')
  const column: BoardState = { ...moved, frames: [{ ...moved.frames[0]!, layout: 'column' }] }
  expect(accept(p, column).objects[0]).toMatchObject({ frameId: 'f', left: -400 + LAYOUT_PAD, top: 300 + LAYOUT_PAD, width: 600 - 2 * LAYOUT_PAD })
})

it('places offsets in a proposed freeform frame and keeps the panel reference', () => {
  const p = proposal([
    { ...frame, left: -1_000_000, top: 1_000_000, fill: 'transparent' },
    { ...text, ...point, place: { in: '#spread' } },
  ])
  expect(accept(p).objects[0]).toMatchObject({ frameId: 'new-1', left: -1_000_000, top: 999975 })
  expect(itemWords(p.items[1]!, changeRefs(p))).toContain('in change 1')
})

it.each(['column', 'masonry', 'grid', 'rows'])('follows chains of cards in a proposed %s frame', layout => {
  const rows = [
    { ...frame, layout, ...(layout === 'masonry' && { columns: 1 }) },
    { ...text, name: 'a', place: { in: '#spread' } },
    { ...text, name: 'b', place: { below: '#a' } },
    { ...text, name: 'c', place: { beside: '#b' } },
    { ...text, place: { in: '#spread', after: '#c' } },
  ]
  const p = proposal(rows)
  const saved = accept(p)
  expect(saved.objects.map(o => o.frameId)).toEqual(Array(4).fill('new-1'))
  for (const place of [{ in: '#spread' }, { below: '#b' }, { beside: '#c' }, { in: '#spread', after: '#a' }]) {
    refused([...rows, { ...text, width: 100, place }])
  }
  refused([...rows, { ...text, ...point, place: { in: '#spread' } }])
})

it('refuses sizes and offsets controlled by an existing layout, including indirect placements', () => {
  const ctx = makeDraftContext({ ...board, frames: [{ ...board.frames[0]!, layout: 'grid' }] })
  const prior = { ...text, name: 'a', place: { below: 't' } }
  for (const place of [{ in: 'f' }, { below: 't' }, { beside: 't' }, { beside: '#a' }, { in: 'f', after: 't' }]) {
    expect(readDraft([prior, { ...text, width: 200, place }], ctx).ok).toBe(false)
    proposal([prior, { ...text, width: 200, place }], makeDraftContext(board))
  }
  expect(readDraft([{ ...text, ...point, place: { in: 'f' } }], ctx).ok).toBe(false)
  proposal([{ ...text, width: 200, place: { below: 'f' } }], ctx)
})

it('refuses invalid coordinates and incompatible places in drafts and stored proposals', () => {
  for (const row of [text, frame]) {
    for (const coords of [{ left: 0 }, { top: 0 }, { ...point, left: '0' }, { ...point, left: -1000001 }, { ...point, top: 1000001 }, { ...point, top: NaN }, { ...point, left: Infinity }]) {
      refused([{ ...row, ...coords }])
    }
    for (const place of [{ below: 't' }, { beside: 't' }, { in: 'f', after: 't' }]) refused([{ ...row, ...point, place }])
  }
  refused([{ ...frame, ...point, place: { in: 'f' } }])
})

it('refuses invalid fills, layouts and column counts on both reads', () => {
  for (const fields of [
    { fill: 'default' }, { fill: '#fff' }, { layout: 'freeform' }, { layout: null }, { columns: 1 }, { layout: 'grid', columns: 3 },
    ...[0, 9, 1.5, '3', NaN].map(columns => ({ layout: 'masonry', columns })),
  ]) refused([{ ...frame, ...fields }])
  accept(proposal([{ ...frame, layout: 'masonry', columns: 8 }]))
})

it('refuses invalid text styling and widths on both reads', () => {
  for (const fields of [
    { font: 'fake' }, { fontSize: 5 }, { fontSize: 401 }, { fontSize: NaN }, { fontSize: '20' },
    { color: 'transparent' }, { color: '#123' }, { background: 'default' }, { background: 'red' },
    { align: 'justify' }, { surface: 'paper' }, { surface: 'card', background: 'transparent' },
    { width: 0 }, { width: 1_000_001 }, { width: NaN }, { width: '100' }, { width: 71 }, { width: 89, fontSize: 30 },
    { width: 29, fontSize: 30, surface: 'bare' }, { width: 23, background: 'transparent' },
  ]) refused([{ ...text, ...fields }])
})

it('requires a verified library font name and never accepts one from a draft', () => {
  refused([{ ...text, font }])
  refused([{ ...text, fontName: 'Invented' }])
  refused([{ ...text, font: 'mono', fontName: 'Invented' }])
  for (const fontName of ['', 1, 'a'.repeat(256), 'A\nB', 'A\u200bB']) refused([{ ...text, font, fontName }])
  const ctx = { ...makeDraftContext(empty), fontName: () => 'Real' }
  expect(readDraft([{ ...text, font, fontName: 'Invented' }], ctx).ok).toBe(false)
})

it('protects inline note fonts, including changes while waiting, and keeps unrelated inline faces', () => {
  const notes = new Map([['One.md', 'A <span data-font="serif">word</span>.']])
  const ctx = makeDraftContext(empty, notes)
  const row = { kind: 'add-text', note: 'One.md', font: 'mono', fontSize: 20 }
  expect(readDraft([{ ...row, font: 'serif' }], ctx)).toMatchObject({ ok: false, refusals: [expect.stringContaining('inline formatting')] })
  const p = proposal([row], ctx)
  expect(accept(p, empty, ctx.noteWords).objects[0]).toMatchObject({
    noteFile: 'One.md', font: 'mono', width: 360, text: 'A word.', spans: [{ start: 2, end: 6, font: 'serif' }],
  })
  notes.set('One.md', '<span data-font="mono">New</span>')
  expect(statusOf(p.items[0]!, p, empty, ctx.noteWords).state).toBe('out-of-date')
})

it('keeps literal captures literal when styled', () => {
  const p = proposal([{ ...text, font: 'serif' }], { ...makeDraftContext(empty), literalCapture: true }, { literalCapture: true, inbox: 'a'.repeat(32) })
  expect(accept(p).objects[0]).toMatchObject({ font: 'serif', text: text.words })
})

it('reads inline faces relative to the proposed font, including an explicit return to sans', () => {
  const words = '<span data-font="sans">A</span> <span data-font="mono">B</span>'
  const p = proposal([{ ...text, words, font: 'mono' }])
  expect(accept(p).objects[0]).toMatchObject({ font: 'mono', text: 'A B', spans: [{ start: 0, end: 1, font: 'sans' }] })
})

it('does not dodge existing items when a frame has an explicit origin', () => {
  const p = proposal([{ ...frame, left: 100, top: 300 }], makeDraftContext(board))
  expect(accept(p, board).frames[1]).toMatchObject({ left: 100, top: 300 })
})

it('refuses width on add-text placed below a card moved into an arranged frame by an earlier row', () => {
  const looseBoard = {
    ...empty,
    objects: [{ id: 'loose-1', type: 'text' as const, text: 'Loose card', left: 20, top: 20, width: 160, fontSize: 16, angle: 0 }],
  }
  const res = readDraft([
    { kind: 'add-frame', title: 'Masonry', name: 'm', layout: 'masonry', columns: 2 },
    { kind: 'move', items: ['loose-1'], place: { in: '#m' } },
    { kind: 'add-text', words: 'Below moved', place: { below: 'loose-1' }, width: 120 },
  ], makeDraftContext(looseBoard))
  expect(res.ok).toBe(false)
  if (!res.ok) expect(res.refusals.join('\n')).toMatch(/Omit “width”/)
})

it('freezes a named card owner when added, even if its original anchor later moves in or out of a layout frame', () => {
  const arrangedBoard = {
    ...empty,
    frames: [{ id: 'f-col', name: 'Col', left: 0, top: 0, width: 320, height: 300, layout: 'column' as const }],
    objects: [
      { id: 'member-1', type: 'text' as const, text: 'Member', frameId: 'f-col', left: 20, top: 20, width: 280, fontSize: 16, angle: 0 },
      { id: 'loose-1', type: 'text' as const, text: 'Loose', left: 500, top: 20, width: 160, fontSize: 16, angle: 0 },
    ],
  }
  // Card #a is added below member-1 (entering f-col), then member-1 moves out to loose-1.
  // Adding below #a STILL enters f-col, so width must be refused!
  const stayedIn = readDraft([
    { kind: 'add-text', words: 'In col', name: 'a', place: { below: 'member-1' } },
    { kind: 'move', items: ['member-1'], place: { beside: 'loose-1' } },
    { kind: 'add-text', words: 'Also in col', place: { below: '#a' }, width: 120 },
  ], makeDraftContext(arrangedBoard))
  expect(stayedIn.ok).toBe(false)
  if (!stayedIn.ok) expect(stayedIn.refusals.join('\n')).toMatch(/Omit “width”/)

  // Reverse: #b is added below loose-1 (loose on canvas), then loose-1 moves into f-col.
  // Adding below #b is STILL loose on canvas, so width must be allowed!
  const stayedOut = readDraft([
    { kind: 'add-text', words: 'Stays loose', name: 'b', place: { below: 'loose-1' } },
    { kind: 'move', items: ['loose-1'], place: { in: 'f-col' } },
    { kind: 'add-text', words: 'Below loose b', place: { below: '#b' }, width: 220 },
  ], makeDraftContext(arrangedBoard))
  expect(stayedOut.ok).toBe(true)
})
