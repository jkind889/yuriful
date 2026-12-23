import { expect, it } from 'vitest'
import type { BoardState } from '../ops.ts'
import { makeCompactText as makeText, makeFrame, makeImage } from '../opsRules.testkit.ts'
import {
  acceptRows, activeOf, parseProposal, resolvePendingBatch, supersessions, withLineage,
  type Proposal, type ProposalItem, type ResolvedItem,
} from './index.ts'
import { makeIdGen, makeProposal, makeSizer } from './proposals.testkit.ts'

const CAPTURE = { 2: '2'.repeat(32), 3: '3'.repeat(32) }
const sizer = makeSizer(60)
const text = (n: number, more: object = {}) => ({ kind: 'add-text', n, words: `Words ${n}`, ...more }) as ProposalItem
const by = (id: string, at: number, items: ProposalItem[], more: Partial<Proposal> = {}) => makeProposal(items, { id, at, ...more })
const board = (layout?: 'column'): BoardState => ({
  title: '', wires: [],
  frames: [makeFrame('f', { left: 0, top: 0, width: 600, height: 600, ...(layout && { layout }) })],
  objects: [makeText('one', { frameId: 'f', left: 20, top: 20, width: 200 }), makeText('two', { frameId: 'f', left: 20, top: 200, width: 200 })],
})
type Text = Extract<ResolvedItem, { kind: 'add-text' }>
const recordOf = (batch: ReturnType<typeof resolvePendingBatch>, id: string, n = 1) => (batch.proposals.find(p => p.proposal.id === id)!.resolved.get(n) as Text).record
const boxOf = (r: Text['record']) => ({ left: r.left, top: r.top, right: r.left + r.width, bottom: r.top + 60 })
const overlap = (a: ReturnType<typeof boxOf>, b: ReturnType<typeof boxOf>) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

it.each([['anywhere', {}], ['in a frame', { place: { in: 'f' } }], ['below a card', { place: { below: 'one' } }], ['beside a card', { place: { beside: 'one' } }]])(
  'keeps what two agents add %s apart, whatever order they are listed in', (_, more) => {
    const a = by('a', 1, [text(1, more)]), b = by('b', 2, [text(1, more)])
    const both = resolvePendingBatch(board(), [b, a], sizer)
    expect(both.proposals.map(p => p.proposal.id)).toEqual(['a', 'b'])
    expect(overlap(boxOf(recordOf(both, 'a')), boxOf(recordOf(both, 'b')))).toBe(false)
    // The older one stands where it would alone.
    expect(boxOf(recordOf(both, 'a'))).toEqual(boxOf(recordOf(resolvePendingBatch(board(), [a], sizer), 'a')))
    expect(resolvePendingBatch(board(), [a, b], sizer).waiting).toEqual(both.waiting)
  })

it('gives the same moment an order by id, and keeps coordinates an agent gave', () => {
  const at = { left: 900, top: 40 }
  const batch = resolvePendingBatch(board(), [by('b', 1, [text(1, at)]), by('a', 1, [text(1, at)])], sizer)
  expect(batch.proposals.map(p => p.proposal.id)).toEqual(['a', 'b'])
  expect(boxOf(recordOf(batch, 'a'))).toEqual(boxOf(recordOf(batch, 'b')))
})

it('puts cards added after the same one in a column one after the other', () => {
  const column = board('column')
  const add = { place: { in: 'f', after: 'one' } }
  const batch = resolvePendingBatch(column, [by('a', 1, [text(1, add)]), by('b', 2, [text(1, add)])], sizer)
  expect(batch.shadow.objects.map(o => o.id)).toEqual(['one', recordOf(batch, 'a').id, recordOf(batch, 'b').id, 'two'])
  expect(batch.waiting).toEqual([])
  expect(column.objects.map(o => o.id)).toEqual(['one', 'two'])
})

it('gives a replacement the places of what it replaces, and leaves out decided rows', () => {
  const a = by('a', 1, [text(1, { place: { in: 'f' } })])
  const alone = recordOf(resolvePendingBatch(board(), [a], sizer), 'a')
  const instead = by('b', 2, [text(1, { place: { in: 'f' } })], { supersedes: ['a'] })
  expect(boxOf(recordOf(resolvePendingBatch(board(), [a, instead], sizer), 'b'))).toEqual(boxOf(alone))
  const draft = by('b', 2, [text(1, { place: { in: 'f' } })])
  expect(resolvePendingBatch(board(), [a, draft], sizer, { without: new Set(['a']) }).proposals.map(p => p.proposal.id)).toEqual(['b'])
  const rejected = by('a', 1, [text(1, { place: { in: 'f' }, outcome: { state: 'rejected', at: 1 } })])
  expect(boxOf(recordOf(resolvePendingBatch(board(), [rejected, draft], sizer), 'b'))).toEqual(boxOf(alone))
})

it('accepts one proposal without anything of the others', () => {
  const a = by('a', 1, [text(1)]), b = by('b', 2, [text(1)])
  const shown = resolvePendingBatch(board(), [a, b], sizer)
  const done = acceptRows(board(), b, [1], sizer, makeIdGen())
  expect(done.board.objects.map(o => o.id)).toEqual(['one', 'two', 'new-1'])
  expect([...shown.shadow.ids].some(id => done.board.objects.some(o => o.id === id))).toBe(false)
})

it('places each capture under its own id, its caption under an ordinary one, and none of them twice', () => {
  const picture = (n: number) => ({ kind: 'add-image', n, asset: `asset-${n}`, sourceWidth: 100, sourceHeight: 100, width: 100, caption: `Caption ${n}` }) as ProposalItem
  const p = by('a', 1, [text(1), picture(2), picture(3)], { captures: [{ n: 2, id: CAPTURE[2] }, { n: 3, id: CAPTURE[3] }] })
  const start: BoardState = { ...board(), objects: [makeImage('other')] }
  const done = acceptRows(start, p, [1, 2, 3], sizer, makeIdGen())
  expect(done.made).toEqual(expect.arrayContaining([{ n: 2, id: 'inbox-' + CAPTURE[2] }, { n: 3, id: 'inbox-' + CAPTURE[3] }]))
  expect(done.board.objects.filter(o => o.type === 'text').every(o => o.id.startsWith('new-'))).toBe(true)
  const again = acceptRows(done.board, { ...p, id: 'b' }, [1, 2, 3], sizer, makeIdGen('again'))
  expect(again.applied).toEqual([1])
})

it('works out who replaced whom from the collection alone, also once the replacement is decided', () => {
  const a = by('a', 1, [text(1)], { model: 'Opus 5' }), b = by('b', 2, [text(1)])
  const c = by('c', 3, [text(1, { outcome: { state: 'rejected', at: 4 } })], { supersedes: ['a', 'gone'] })
  expect([...supersessions([c, b, a])]).toEqual([['a', 'c'], ['gone', 'c']])
  expect(activeOf([a, b, c]).map(p => p.id)).toEqual(['b'])
  const [first, second, third] = withLineage([a, b, c])
  expect(first).toEqual({ ...a, supersededBy: 'c' })
  expect(second).toBe(b)
  expect(third!.contributors).toEqual([{ id: 'a', agent: 'Codex', model: 'Opus 5', run: 'run-1' }])
})

it('reads back every new field, and an old proposal without them unchanged', () => {
  const old = by('a', 1, [text(1)])
  expect(parseProposal(structuredClone(old))).toEqual(old)
  const full: Proposal = {
    ...old, model: 'Opus 5', checks: { state: 'passed', at: 2 }, supersedes: [CAPTURE[2], CAPTURE[3]], request: CAPTURE[2], captures: [{ n: 1, id: CAPTURE[2], literal: true }],
  }
  expect(parseProposal(structuredClone(full))).toEqual(full)
  for (const bad of [{ model: 'x'.repeat(121) }, { checks: { state: 'failed', at: 1 } }, { supersedes: [] }, { supersedes: [CAPTURE[2], CAPTURE[2]] }, { supersedes: ['../x'] }, { captures: [{ n: 9, id: CAPTURE[2] }] }, { request: 4 }])
    expect(parseProposal({ ...structuredClone(full), ...bad }), JSON.stringify(bad)).toBeNull()
})
