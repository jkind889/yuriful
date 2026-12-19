import { expect, it } from 'vitest'
import type { TextRecord } from '../types.ts'
import { acceptRows, parseProposal, readDraft, statusOf } from './index.ts'
import { makeDraftContext, makeProposal, makeProposalBoard } from './proposals.testkit.ts'

const style = (item: string, style: unknown) => ({ kind: 'style', item, style })
const sizer = { textHeight: (rec: TextRecord) => rec.fontSize * 3 }

it('round-trips a style proposal and applies only the selected rows without replacing words or inline faces', () => {
  const { board } = makeProposalBoard()
  const rec = board.objects.find(o => o.id === 't1') as TextRecord
  rec.spans = [{ start: 0, end: 8, font: 'mono', italic: true }]
  const before = structuredClone(board)
  const draft = readDraft([
    style('GQ', { font: 'serif', fontSize: 31, color: '#123ABC', align: 'right', background: 'transparent' }),
    style('Sleeves', { fill: 'transparent' }),
    style('C7', { background: '#FFAABB', font: 'display' }),
  ], makeDraftContext(board))
  if (!draft.ok) throw Error(draft.refusals.join())
  const proposal = parseProposal(JSON.parse(JSON.stringify(makeProposal(draft.items))))!
  expect(proposal).toEqual(makeProposal(draft.items))
  const result = acceptRows(board, proposal, [1, 3], sizer, () => 'unused')
  expect(result.applied).toEqual([1, 3])
  const text = result.board.objects.find(o => o.id === rec.id)!
  expect(text).toMatchObject({ text: rec.text, font: 'serif', spans: rec.spans, fontSize: 31, drawnHeight: 93, color: '#123abc', align: 'right', frameId: 'f2' })
  expect(text).not.toHaveProperty('surface')
  expect(result.board.frames).toEqual(board.frames)
  expect(result.board.objects.find(o => o.id === 'c1')).toMatchObject({ captionOf: 'i1', captionBackground: '#ffaabb', font: 'display' })
  expect(acceptRows(board, proposal, [2], sizer, () => 'unused').board.frames[0]).toMatchObject({ fill: 'transparent' })
  expect(board).toEqual(before)
  for (const bad of [{ style: { font: 'fake' } }, { saw: {} }, { target: 'frame' }, { style: { color: 'blue' } }]) {
    expect(parseProposal(makeProposal([{ ...draft.items[0]!, ...bad } as typeof draft.items[number]]))).toBeNull()
  }
})

it('protects intervening styling and locks while allowing an unrelated word edit', () => {
  const { board } = makeProposalBoard()
  const draft = readDraft([style('GQ', { color: '#DD2233' }), style('F3', { fill: '#fedabc' })], makeDraftContext(board))
  if (!draft.ok) throw Error(draft.refusals.join())
  const p = makeProposal(draft.items)
  const state = (i: number) => statusOf(p.items[i]!, p, board, () => null).state
  const text = board.objects.find(o => o.id === 't1') as TextRecord
  text.text = 'More recent text'
  expect(state(0)).toBe('pending')
  text.color = '#d0caca'
  expect(state(0)).toBe('out-of-date')
  delete text.color
  text.locked = true
  expect(state(0)).toBe('out-of-date')
  board.frames[0]!.fill = 'transparent'
  expect(state(1)).toBe('out-of-date')
})

it('protects inline fonts in linked notes at draft time and again after a note edit', () => {
  const { board, notes } = makeProposalBoard()
  const ctx = makeDraftContext(board, notes)
  const changes = [style('N3', { font: 'serif' })]
  const read = readDraft(changes, ctx)
  if (!read.ok) throw Error(read.refusals.join())
  const p = makeProposal(read.items)
  const note = board.objects.find(o => o.id === 'tNote') as TextRecord
  const state = () => statusOf(p.items[0]!, p, board, ctx.noteWords).state
  const saved = notes.get(note.noteFile!)!
  expect(state()).toBe('pending')
  notes.set(note.noteFile!, 'A <span data-font="serif">single</span> word.')
  expect(state()).toBe('out-of-date')
  expect(readDraft(changes, ctx).ok).toBe(false)
  expect(readDraft([style('N3', { font: 'mono' })], ctx).ok).toBe(true)
  notes.set(note.noteFile!, saved)
  note.spans = [{ start: 0, end: 5, font: 'serif' }]
  expect(state()).toBe('out-of-date')
  expect(readDraft(changes, makeDraftContext(board, notes)).ok).toBe(false)
})

it('rejects unavailable fonts, locked targets, incompatible fields and duplicate changes', () => {
  const ctx = makeDraftContext(makeProposalBoard().board)
  for (const row of [
    style('GQ', {}), style('GQ', { font: 'font-' + 'a'.repeat(64) }), style('GQ', { fontSize: 401 }),
    style('GQ', { fontSize: 5 }), style('GQ', { color: '#ab44ff', words: 'lost' }),
    style('C7', { surface: 'card' }), style('GQ', { background: 'transparent', surface: 'card' }),
    style('T9', { font: 'mono' }), style('F6', { fill: 'default' }), style('K4', { font: 'sans' }),
    style('GQ', { fill: 'transparent' }), style('F3', { font: 'mono' }),
  ]) expect(readDraft([row], ctx).ok, JSON.stringify(row)).toBe(false)
  expect(readDraft([style('C7', { align: 'center' }), { kind: 'caption', image: 'K4', words: 'Other' }], ctx).ok).toBe(false)
})
