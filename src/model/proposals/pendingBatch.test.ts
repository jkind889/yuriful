import { expect, it } from 'vitest'
import { DEFAULT_VIEWPORT } from '../doc.ts'
import type { FrameLayout } from '../frameLayout.ts'
import type { BoardState } from '../ops.ts'
import { makeCompactText as makeText, makeFrame, makeImage } from '../opsRules.testkit.ts'
import { boxOf as docBoxOf } from '../sizes.ts'
import { DOC_VERSION, type BoardDoc, type ObjectRecord } from '../types.ts'
import { Scene } from './scene.ts'
import {
  acceptRows, activeOf, parseProposal, resolvePendingBatch, supersessions, withLineage,
  type Proposal, type ProposalItem, type ResolvedItem,
} from './index.ts'
import { makeIdGen, makeProposal, makeSizer } from './proposals.testkit.ts'

const CAPTURE = { 2: '2'.repeat(32), 3: '3'.repeat(32) }
const sizer = makeSizer(60)
const text = (n: number, more: object = {}) => ({ kind: 'add-text', n, words: `Words ${n}`, ...more }) as ProposalItem
const picture = (n: number, more: object = {}) => ({ kind: 'add-image', n, asset: `asset-${n}`, sourceWidth: 160, sourceHeight: 120, width: 160, ...more }) as ProposalItem
const by = (id: string, at: number, items: ProposalItem[], more: Partial<Proposal> = {}) => makeProposal(items, { id, at, ...more })
const board = (layout?: FrameLayout, extraFrame: object = {}): BoardState => ({
  title: '', wires: [],
  frames: [makeFrame('f', { left: 0, top: 0, width: 600, height: 600, ...(layout && { layout }), ...extraFrame })],
  objects: [makeText('one', { frameId: 'f', left: 20, top: 20, width: 200 }), makeText('two', { frameId: 'f', left: 20, top: 200, width: 200 })],
})
type Text = Extract<ResolvedItem, { kind: 'add-text' }>
const recordOf = (batch: ReturnType<typeof resolvePendingBatch>, id: string, n = 1) => (batch.proposals.find(p => p.proposal.id === id)!.resolved.get(n) as Text).record
const boxOf = (r: Text['record']) => ({ left: r.left, top: r.top, right: r.left + r.width, bottom: r.top + 60 })
const overlap = (a: { left: number; top: number; right: number; bottom: number }, b: { left: number; top: number; right: number; bottom: number }) =>
  a.left < b.right - 0.01 && b.left < a.right - 0.01 && a.top < b.bottom - 0.01 && b.top < a.bottom - 0.01
const asDoc = (b: BoardState): BoardDoc => ({ version: DOC_VERSION, title: b.title, frames: b.frames, objects: b.objects, viewport: { ...DEFAULT_VIEWPORT } })
const rectOfObj = (b: BoardState, o: ObjectRecord) => docBoxOf(o, asDoc(b))
function assertPairwiseDisjoint(rects: ReadonlyArray<{ left: number; top: number; right: number; bottom: number }>, label: string) {
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      expect(overlap(rects[i]!, rects[j]!), `${label}: box ${i} (${JSON.stringify(rects[i])}) overlapped box ${j} (${JSON.stringify(rects[j])})`).toBe(false)
    }
  }
}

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

it('places 3 simultaneous agents in a freeform frame without collisions, including captions and overflow', () => {
  // Small frame so the 3rd captioned image overflows cleanly below the frame bottom without colliding.
  const tight = board(undefined, { width: 260, height: 340 })
  const addIn = { place: { in: 'f' } }
  const p1 = by('p1', 10, [picture(1, { ...addIn, caption: 'First look' })])
  const p2 = by('p2', 20, [picture(1, { ...addIn, caption: 'Second look' })])
  const p3 = by('p3', 30, [picture(1, { ...addIn, caption: 'Third look' })])
  const batch = resolvePendingBatch(tight, [p3, p1, p2], sizer)
  expect(batch.proposals.map(p => p.proposal.id)).toEqual(['p1', 'p2', 'p3'])
  // Every image and every caption is tracked in waiting boxes, pairwise disjoint and clear of existing items.
  expect(batch.waiting).toHaveLength(6)
  const existing = tight.objects.map(o => rectOfObj(tight, o))
  assertPairwiseDisjoint([...existing, ...batch.waiting], 'freeform overflow with captions')
  // Third agent overflowed past the frame bottom while remaining owned by frame 'f'.
  const third = batch.proposals[2]!.resolved.get(1)!
  expect(third.kind === 'add-image' && third.record.frameId).toBe('f')
  expect(third.kind === 'add-image' && third.caption?.frameId).toBe('f')
  expect(batch.waiting.some(w => w.proposal === 'p3' && w.bottom > 340)).toBe(true)
})

it.each<FrameLayout>(['column', 'grid', 'masonry', 'rows'])(
  'orders 3 concurrent agents in a %s frame with identical after anchors and captions without overlap',
  (layout) => {
    const start = board(layout, layout === 'masonry' ? { columns: 3, width: 720 } : { width: 720 })
    const addAfter = { place: { in: 'f', after: 'one' } }
    const p1 = by('a1', 1, [picture(1, { ...addAfter, caption: 'Alpha cap' })])
    const p2 = by('a2', 2, [picture(1, { ...addAfter, caption: 'Beta cap' })])
    const p3 = by('a3', 3, [picture(1, { ...addAfter, caption: 'Gamma cap' })])
    const batch = resolvePendingBatch(start, [p3, p1, p2], sizer)
    expect(batch.proposals.map(p => p.proposal.id)).toEqual(['a1', 'a2', 'a3'])
    // All 3 tiles appear after 'one' and before 'two' in proposal order in shadow.objects.
    const tiles = batch.shadow.objects.filter(o => o.frameId === 'f' && !(o.type === 'text' && o.captionOf))
    const ids = batch.proposals.map(p => (p.resolved.get(1) as Extract<ResolvedItem, { kind: 'add-image' }>).record.id)
    expect(tiles.map(t => t.id)).toEqual(['one', ...ids, 'two'])
    // Settling the shadow board (as the next proposal's Scene does) produces a completely disjoint layout with all 5 tiles + 3 captions.
    const settledShadow = new Scene({ ...start, objects: [...batch.shadow.objects] }, sizer)
    settledShadow.settle(true)
    const settledState = settledShadow.state(start)
    assertPairwiseDisjoint(settledState.objects.map(o => rectOfObj(settledState, o)), `${layout} settled shadow objects`)
    // Per-proposal resolved boxes (images + captions) are pairwise disjoint across ALL arranged layouts, including Rows.
    const resolvedBoxes = batch.proposals.flatMap(p => {
      const r = p.resolved.get(1) as Extract<ResolvedItem, { kind: 'add-image' }>
      return [rectOfObj(start, r.record), rectOfObj(start, r.caption!)]
    })
    assertPairwiseDisjoint(resolvedBoxes, `${layout} resolved boxes`)
    // Reversed acceptance order (p3, then p2, then p1) produces a clean, collision-free board with all 5 tiles.
    let cur = start
    const gen = makeIdGen('rev')
    for (const p of [p3, p2, p1]) {
      const accepted = acceptRows(cur, p, [1], sizer, gen)
      expect(accepted.applied).toEqual([1])
      expect(accepted.notApplied).toEqual([])
      cur = accepted.board
    }
    const finalTiles = cur.objects.filter(o => o.frameId === 'f' && !(o.type === 'text' && o.captionOf))
    expect(finalTiles).toHaveLength(5)
    assertPairwiseDisjoint(cur.objects.map(o => rectOfObj(cur, o)), `${layout} reversed accept`)
  },
)

it('handles supersession chains (a -> b -> c) cleanly in lineage, activeOf and batch placement', () => {
  const a = by('a', 1, [text(1, { place: { in: 'f' } })], { model: 'Model A' })
  const b = by('b', 2, [text(1, { place: { in: 'f' } })], { supersedes: ['a'], model: 'Model B' })
  const c = by('c', 3, [text(1, { place: { in: 'f' } })], { supersedes: ['b'], model: 'Model C' })
  const alone = boxOf(recordOf(resolvePendingBatch(board(), [a], sizer), 'a'))
  expect([...supersessions([c, b, a])]).toEqual([['a', 'b'], ['b', 'c']])
  expect(activeOf([a, b, c]).map(p => p.id)).toEqual(['c'])
  const listed = withLineage([a, b, c])
  expect(listed.find(p => p.id === 'a')?.supersededBy).toBe('b')
  expect(listed.find(p => p.id === 'b')?.supersededBy).toBe('c')
  expect(listed.find(p => p.id === 'c')?.supersededBy).toBeUndefined()
  expect(listed.find(p => p.id === 'c')?.contributors).toEqual([{ id: 'b', agent: 'Codex', model: 'Model B', run: 'run-1' }])
  // Final replacement gets the freed first slot in the frame.
  const batch = resolvePendingBatch(board(), [a, b, c], sizer)
  expect(batch.proposals.map(p => p.proposal.id)).toEqual(['c'])
  expect(boxOf(recordOf(batch, 'c'))).toEqual(alone)
})

it('resolves 35 concurrent proposals across freeform and layout frames quickly with zero collisions', () => {
  const multi: BoardState = {
    title: 'Stress', wires: [],
    frames: [
      makeFrame('f-free', { left: 0, top: 0, width: 800, height: 800 }),
      makeFrame('f-col', { left: 900, top: 0, width: 320, height: 600, layout: 'column' }),
      makeFrame('f-mas', { left: 1300, top: 0, width: 640, height: 600, layout: 'masonry', columns: 3 }),
    ],
    objects: [
      makeText('seed-col', { frameId: 'f-col', left: 920, top: 20, width: 200 }),
      makeText('seed-mas', { frameId: 'f-mas', left: 1320, top: 20, width: 180 }),
    ],
  }
  const proposals: Proposal[] = Array.from({ length: 35 }, (_, i) => {
    const target = i % 3 === 0 ? { in: 'f-free' } : i % 3 === 1 ? { in: 'f-col', after: 'seed-col' } : { in: 'f-mas' }
    return by(`p-${String(i).padStart(2, '0')}`, i + 1, [text(1, { place: target })])
  })
  const startMs = performance.now()
  const batch = resolvePendingBatch(multi, proposals, sizer)
  const elapsedMs = performance.now() - startMs
  expect(batch.proposals).toHaveLength(35)
  expect(elapsedMs).toBeLessThan(1000)
  // Freeform waiting items are pairwise disjoint.
  assertPairwiseDisjoint(batch.waiting, 'stress freeform')
  // Layout frames hold every expected card without overlap when settled.
  const settled = new Scene({ ...multi, objects: [...batch.shadow.objects] }, sizer)
  settled.settle(true)
  const settledState = settled.state(multi)
  const colObjs = settledState.objects.filter(o => o.frameId === 'f-col')
  const masObjs = settledState.objects.filter(o => o.frameId === 'f-mas')
  expect(colObjs).toHaveLength(1 + 12)
  expect(masObjs).toHaveLength(1 + 11)
  assertPairwiseDisjoint(colObjs.map(o => rectOfObj(settledState, o)), 'stress column')
  assertPairwiseDisjoint(masObjs.map(o => rectOfObj(settledState, o)), 'stress masonry')
})

it('reflows earlier pending records in an empty 720-wide Rows frame so two sibling images do not overlap', () => {
  const emptyRows: BoardState = {
    title: 'Rows', wires: [],
    frames: [makeFrame('r', { left: 0, top: 0, width: 720, height: 400, layout: 'rows' })],
    objects: [],
  }
  const p1 = by('r1', 1, [picture(1, { place: { in: 'r' } })])
  const p2 = by('r2', 2, [picture(1, { place: { in: 'r' } })])
  const batch = resolvePendingBatch(emptyRows, [p1, p2], sizer)
  const r1 = (batch.proposals.find(p => p.proposal.id === 'r1')!.resolved.get(1) as Extract<ResolvedItem, { kind: 'add-image' }>).record
  const r2 = (batch.proposals.find(p => p.proposal.id === 'r2')!.resolved.get(1) as Extract<ResolvedItem, { kind: 'add-image' }>).record
  const b1 = rectOfObj(emptyRows, r1)
  const b2 = rectOfObj(emptyRows, r2)
  expect(b1.right).toBeLessThan(b2.left)
  assertPairwiseDisjoint([b1, b2], 'empty rows 2 images')
})
