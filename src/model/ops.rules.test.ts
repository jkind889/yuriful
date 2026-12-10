import { describe, expect, it } from 'vitest'
import { valuesEqual } from './doc.ts'
import { applyOps, applyOpsChecked, diffBoards, invertOps, OpError } from './ops.ts'
import type { BoardState, Op, OpStack } from './ops.ts'
import {
  ALL_EDIT_KINDS, APPEARANCE_BLUE, APPEARANCE_WARM, APPEARANCE_WITH_PRESETS,
  assertValidBoard, boardStateEqual, clone, generateSequence, loadFrozenReferencePairs,
  makeBlocksText, makeBoard, makeCaption, makeCompactText, makeFrame, makeFullBoard,
  makeImage, makeWire, toBoardDoc,
} from './opsRules.testkit.ts'
import type { EditKind, FrozenPair, SeededSequence } from './opsRules.testkit.ts'
import { keepLinks, plainTextOf } from './textDoc.ts'
import type { BlockNode, FrameRecord, FrameWireRecord, ObjectRecord } from './types.ts'

const SEED_COUNT = 200
const STEPS_PER_SEED = 25

let cachedSequences: SeededSequence[] | undefined
const getSeededSequences = (): SeededSequence[] => (cachedSequences ??= Array.from({ length: SEED_COUNT }, (_, s) => generateSequence(s + 1, STEPS_PER_SEED)))
let cachedFrozenPairs: Promise<FrozenPair[]> | undefined
const getFrozenPairs = (): Promise<FrozenPair[]> => (cachedFrozenPairs ??= loadFrozenReferencePairs())

/** Every seeded step; `edits` is how many edits it made (one for most steps, two to four for the rest). */
function forEachSeedStep(fn: (before: BoardState, after: BoardState, kind: EditKind, ctx: string, edits: number) => void): void {
  for (const seq of getSeededSequences()) {
    for (let step = 0; step < seq.steps.length; step++) {
      const s = seq.steps[step]!
      fn(s.before, s.after, s.kind, `seed=${seq.seed} step=${step} (${s.kinds.join(', ')})`, s.kinds.length)
    }
  }
}

const stackRecords = (board: BoardState, stack: OpStack): readonly { id: string }[] =>
  stack === 'frame' ? board.frames : stack === 'object' ? board.objects : (board.wires ?? [])
const objById = (board: BoardState, id: string): ObjectRecord => board.objects.find((o) => o.id === id)!
const sortedKeys = (obj: Record<string, unknown> | undefined): string[] => Object.keys(obj ?? {}).sort()
const sortedStrings = (arr: readonly string[] | undefined): string[] => [...(arr ?? [])].sort()

function expectRoundTrip(a: BoardState, b: BoardState, ops: readonly Op[], label: string): void {
  expect(boardStateEqual(applyOps(clone(a), ops), b), `${label}: applyOps`).toBe(true)
  const checked = applyOpsChecked(clone(a), ops)
  expect(checked.ok, `${label}: applyOpsChecked ok`).toBe(true)
  if (checked.ok) expect(boardStateEqual(checked.board, b), `${label}: checked board`).toBe(true)
  expect(boardStateEqual(applyOps(clone(b), invertOps(ops)), a), `${label}: inverse`).toBe(true)
}

function expectRule14Refusal(board: BoardState, ops: readonly Op[], expectedIndex: number, label: string): void {
  const before = clone(board)
  let caught: unknown
  try { applyOps(board, ops) } catch (err) { if (!(err instanceof OpError)) throw err; caught = err }
  expect(caught, `${label}: OpError`).toBeInstanceOf(OpError)
  if (caught instanceof OpError) {
    expect(caught.index, `${label}: OpError.index`).toBe(expectedIndex)
    expect(caught.message.trim().length, `${label}: OpError.message`).toBeGreaterThan(0)
  }
  expect(board, `${label}: unchanged after applyOps`).toEqual(before)

  const res = applyOpsChecked(board, ops)
  expect(res.ok, `${label}: applyOpsChecked refuses`).toBe(false)
  if (!res.ok) {
    expect(res.index, `${label}: ApplyResult.index`).toBe(expectedIndex)
    expect(res.reason.trim().length, `${label}: ApplyResult.reason`).toBeGreaterThan(0)
  }
  expect(board, `${label}: unchanged after applyOpsChecked`).toEqual(before)
}

function expectRule15Refusal(board: BoardState, ops: readonly Op[], target: string | null | { optional: string }, label: string): void {
  const before = clone(board)
  const res = applyOpsChecked(board, ops)
  expect(res.ok, `${label}: refuses`).toBe(false)
  if (!res.ok) {
    expect(res.index, `${label}: index is null`).toBeNull()
    expect(res.reason.trim().length, `${label}: reason`).toBeGreaterThan(0)
    if (target === null) expect(res.recordId, `${label}: board-level omits recordId`).toBeUndefined()
    else if (typeof target === 'string') expect(res.recordId, `${label}: recordId`).toBe(target)
    else if (res.recordId !== undefined) expect(res.recordId, `${label}: optional recordId`).toBe(target.optional)
  }
  expect(board, `${label}: board unchanged`).toEqual(before)
}

// ---- Testkit self-checks (PASS against stub) -----------------------------------------------

describe('testkit: builders, seeded generator, and frozen references', () => {
  it('builds valid boards covering every record kind', () => {
    assertValidBoard(makeBoard(), 'empty')
    const full = makeFullBoard()
    assertValidBoard(full, 'full')
    expect(full.frames.length).toBeGreaterThan(0)
    expect(full.objects.some((o) => o.type === 'image')).toBe(true)
    expect(full.objects.some((o) => o.type === 'text' && !o.blocks && !o.captionOf)).toBe(true)
    expect(full.objects.some((o) => o.type === 'text' && o.blocks !== undefined)).toBe(true)
    expect(full.objects.some((o) => o.type === 'text' && o.captionOf !== undefined)).toBe(true)
    expect((full.wires ?? []).length).toBeGreaterThan(0)
  })
  it('seeded generator is deterministic, valid under parseDoc across 200 seeds, and covers every grid row', () => {
    expect(generateSequence(42, 12)).toEqual(generateSequence(42, 12))
    expect(generateSequence(1, 10)).not.toEqual(generateSequence(2, 10))
    const seen = new Set<string>(), seqs = getSeededSequences()
    expect(seqs.length).toBe(SEED_COUNT)
    for (const seq of seqs) { expect(seq.steps.length).toBe(STEPS_PER_SEED); for (const s of seq.steps) seen.add(s.kind) }
    for (const kind of ALL_EDIT_KINDS) expect(seen.has(kind), `missing edit kind: ${kind}`).toBe(true)
    // Some steps make several edits, and some of those lists mix a restack with an add or a remove.
    const steps = seqs.flatMap((s) => s.steps), multi = steps.filter((s) => s.kinds.length > 1)
    expect(multi.length).toBeGreaterThan(steps.length / 5)
    expect(multi.length).toBeLessThan(steps.length / 2)
    expect(multi.every((s) => s.kinds.length >= 2 && s.kinds.length <= 4 && s.kind === s.kinds[0])).toBe(true)
    const mixed = multi.filter((s) => { const kinds = new Set(diffBoards(s.before, s.after).map((o) => o.op)); return kinds.has('restack') && (kinds.has('add') || kinds.has('remove')) })
    expect(mixed.length).toBeGreaterThan(20)
    // Some pastes copy a group: a frame with a member, an image with its caption, and a wire between two copied frames, all new.
    const groupPastes = steps.filter((s) => {
      const adds = diffBoards(s.before, s.after).flatMap((o) => (o.op === 'add' ? [o] : []))
      const newIds = new Set(adds.map((o) => o.record.id))
      const has = (stack: OpStack, test: (r: Record<string, unknown>) => boolean) => adds.some((o) => o.stack === stack && test(o.record as unknown as Record<string, unknown>))
      return s.kinds.includes('duplicateOrPaste') &&
        has('object', (r) => typeof r.frameId === 'string' && newIds.has(r.frameId)) &&
        has('object', (r) => typeof r.captionOf === 'string' && newIds.has(r.captionOf)) &&
        has('wire', (r) => newIds.has(r.fromFrameId as string) && newIds.has(r.toFrameId as string))
    })
    expect(groupPastes.length).toBeGreaterThan(10)
  })
  it('loads consecutive valid scene pairs from the frozen references', async () => {
    const pairs = await getFrozenPairs()
    expect(pairs.length).toBeGreaterThan(1000)
    for (const p of pairs.slice(0, 20)) { assertValidBoard(p.a, `${p.label} a`); assertValidBoard(p.b, `${p.label} b`) }
  })
})

// ---- Rules 1 to 6: the operations ----------------------------------------------------------

describe('rule 1: an operation is one of five kinds (add, remove, set, restack, board)', () => {
  it('produces only the five kinds with valid shapes and applies all five', () => {
    const a = makeFullBoard(), b = clone(a)
    b.title = 'Updated Studio'; b.frames.push(makeFrame('f4', { left: 900, top: 500 }))
    b.objects = b.objects.filter((o) => o.id !== 'i2'); b.objects[0]!.left += 30
    b.frames.splice(1, 0, b.frames.splice(0, 1)[0]!)
    assertValidBoard(b, 'rule 1 b')
    const ops = diffBoards(a, b)
    for (const op of ops) {
      expect(['add', 'remove', 'set', 'restack', 'board']).toContain(op.op)
      if (op.op === 'add') expect(op.record.id.length).toBeGreaterThan(0)
      if (op.op === 'remove') expect(op.was.record.id).toBe(op.id)
      if (op.op === 'set') expect(sortedKeys(op.set).length + sortedStrings(op.unset).length).toBeGreaterThan(0)
      if (op.op === 'restack') expect(op.after === null || typeof op.after === 'string').toBe(true)
      if (op.op === 'board') expect(op.title !== undefined || op.appearance !== undefined).toBe(true)
    }
    expect(new Set(ops.map((o) => o.op))).toEqual(new Set(['add', 'remove', 'set', 'restack', 'board']))
    expectRoundTrip(a, b, ops, 'rule 1')
  })
})

describe('rule 2: frames, items and wires are three separate stacks', () => {
  it('tags add, remove, set and restack with the record stack and keeps stacks independent', () => {
    const f1 = makeFrame('f1'), f2 = makeFrame('f2', { left: 500 }), i1 = makeImage('i1')
    const w1 = makeWire('w1', 'f1', 'f2'), w2 = makeWire('w2', 'f2', 'f1')
    const base = makeBoard({ frames: [f1, f2], objects: [i1, makeCompactText('t1'), makeBlocksText('b1'), makeCaption('c1', 'i1')], wires: [w1, w2] })
    const fAdded = clone(base); fAdded.frames.unshift(makeFrame('f0', { left: -400 }))
    expect(diffBoards(base, fAdded)).toEqual([{ op: 'add', stack: 'frame', record: fAdded.frames[0]!, after: null }])
    const oRestacked = clone(base); oRestacked.objects.unshift(oRestacked.objects.pop()!)
    const oOps = diffBoards(base, oRestacked)
    expect(oOps).toHaveLength(1); expect(oOps[0]).toMatchObject({ op: 'restack', stack: 'object', id: 'c1', after: null })
    const wSet = clone(base); wSet.wires![0]!.arrow = true
    const wOps = diffBoards(base, wSet)
    expect(wOps).toHaveLength(1); expect(wOps[0]).toMatchObject({ op: 'set', stack: 'wire', id: 'w1' })
    const wRem = clone(base); wRem.wires = [w1]
    const wRemOps = diffBoards(base, wRem)
    expect(wRemOps).toHaveLength(1); expect(wRemOps[0]).toMatchObject({ op: 'remove', stack: 'wire', id: 'w2' })
    expectRoundTrip(base, wRem, wRemOps, 'rule 2 wire remove')
  })
})

describe('rule 3: stack places are named by neighbour or null, never by index', () => {
  it('uses null for back and neighbour id otherwise, and keeps meaning when earlier items are inserted', () => {
    const i1 = makeImage('i1'), i2 = makeImage('i2', { left: 200 }), i3 = makeImage('i3', { left: 320 }), a = makeBoard({ objects: [i1, i2] })
    expect(diffBoards(a, makeBoard({ objects: [i3, i1, i2] }))).toEqual([{ op: 'add', stack: 'object', record: i3, after: null }])
    const opsAfter1 = diffBoards(a, makeBoard({ objects: [i1, i3, i2] }))
    expect(opsAfter1).toEqual([{ op: 'add', stack: 'object', record: i3, after: 'i1' }])
    const bigger = makeBoard({ objects: [makeImage('i0'), makeImage('i0b'), i1, i2] })
    expect(applyOps(bigger, opsAfter1).objects.map((o) => o.id)).toEqual(['i0', 'i0b', 'i1', 'i3', 'i2'])
    expect(applyOps(bigger, [{ op: 'restack', stack: 'object', id: 'i0', after: 'i1', was: { after: null } }]).objects.map((o) => o.id)).toEqual(['i0b', 'i1', 'i0', 'i2'])
  })
})

describe('rule 4: set replaces a field whole, never patches inside', () => {
  it('replaces crop, spans, headings, and blocks as whole values in set and was', () => {
    const a = makeFullBoard(), b = clone(a)
    const imgB = objById(b, 'i1'); if (imgB.type === 'image') imgB.crop = { x: 10, y: 12, width: 140, height: 90 }
    const tB = objById(b, 't1'); if (tB.type === 'text') { tB.spans = [{ start: 11, end: 22, bold: true, link: 'f2' }]; tB.headings = [1] }
    const nextBlocks: BlockNode[] = [
      { type: 'taskList', items: [{ checked: true, blocks: [{ type: 'paragraph', content: [{ text: 'Check ' }, { text: 'Cover', link: 'f1' }] }] }, { checked: true, blocks: [{ type: 'paragraph', content: [{ text: 'Done', code: true }] }] }] },
      { type: 'divider' },
    ]
    const blkB = objById(b, 'b1'); if (blkB.type === 'text') blkB.blocks = nextBlocks
    assertValidBoard(b, 'rule 4 b')
    const ops = diffBoards(a, b)
    expect(ops).toHaveLength(3)
    const byId = new Map<string, Op>(ops.map((o) => [o.op === 'set' ? o.id : '', o]))
    const imgOp = byId.get('i1'), tOp = byId.get('t1'), bOp = byId.get('b1')
    expect(imgOp?.op === 'set' && imgOp.set?.crop).toEqual({ x: 10, y: 12, width: 140, height: 90 })
    expect(imgOp?.op === 'set' && imgOp.was.set?.crop).toEqual({ x: 10, y: 12, width: 120, height: 90 })
    expect(tOp?.op === 'set' && tOp.set?.spans).toEqual([{ start: 11, end: 22, bold: true, link: 'f2' }])
    expect(tOp?.op === 'set' && tOp.was.set?.spans).toEqual([{ start: 11, end: 22, italic: true, link: 'f2' }])
    expect(tOp?.op === 'set' && tOp.set?.headings).toEqual([1])
    expect(tOp?.op === 'set' && tOp.was.set?.headings).toEqual([2])
    expect(bOp?.op === 'set' && bOp.set?.blocks).toEqual(nextBlocks)
    expect(bOp?.op === 'set' && bOp.was.set?.blocks).toEqual((objById(a, 'b1') as { blocks?: BlockNode[] }).blocks)
    expectRoundTrip(a, b, ops, 'rule 4')
  })
})

describe('rule 5: every operation carries what was there before and invertOps turns a list around', () => {
  it('carries was on remove, set, restack, board and restores prior board across multi-op lists', () => {
    const a = makeBoard({ title: 'Before', frames: [makeFrame('f1'), makeFrame('f2', { left: 500 })], objects: [makeImage('i1', { locked: true })], appearance: APPEARANCE_WARM })
    const b = makeBoard({ title: 'After', frames: [], objects: [makeImage('i1', { crop: { x: 0, y: 0, width: 50, height: 50 } })] })
    const ops = diffBoards(a, b), setOp = ops.find((o) => o.op === 'set' && o.id === 'i1')
    expect(setOp?.op).toBe('set')
    if (setOp?.op === 'set') {
      expect(setOp.set).toEqual({ crop: { x: 0, y: 0, width: 50, height: 50 } })
      expect(sortedStrings(setOp.unset)).toEqual(['locked'])
      expect(setOp.was.set).toEqual({ locked: true })
      expect(sortedStrings(setOp.was.unset)).toEqual(['crop'])
    }
    expect(ops.some((o) => o.op === 'board')).toBe(true)
    const opsSnap = clone(ops), inv = invertOps(ops)
    expect(ops).toEqual(opsSnap)
    expect(boardStateEqual(applyOps(clone(b), inv), a)).toBe(true)
    expect(invertOps([])).toEqual([])
  })
})

describe('rule 6: viewport (pan and zoom) is never an operation', () => {
  it('ignores viewport-only differences and emits no viewport operation alongside edits', () => {
    const base = makeFullBoard(), docA = toBoardDoc(base, { zoom: 1, panX: 0, panY: 0 })
    expect(diffBoards(docA, toBoardDoc(base, { zoom: 2.5, panX: -320, panY: 140 }))).toEqual([])
    const moved = clone(base); moved.objects[0]!.left += 25
    const docMoved = toBoardDoc(moved, { zoom: 0.5, panX: 500, panY: -200 }), ops = diffBoards(docA, docMoved)
    expect(ops).toHaveLength(1); expect(ops[0]?.op).toBe('set')
    expectRoundTrip(docA, docMoved, ops, 'rule 6')
  })
})

// ---- Rules 7 to 12: diffing properties over 200 seeds and frozen references ----------------

describe('rule 7: diffBoards is deterministic and pure from the two boards alone', () => {
  it(`is deterministic and leaves inputs unmutated across ${SEED_COUNT} seeds`, () => {
    forEachSeedStep((before, after, _kind, ctx) => {
      const a1 = clone(before), b1 = clone(after)
      expect(valuesEqual(diffBoards(a1, b1), diffBoards(clone(before), clone(after))), `${ctx}: deterministic`).toBe(true)
      expect(a1, `${ctx}: a not mutated`).toEqual(before)
      expect(b1, `${ctx}: b not mutated`).toEqual(after)
    })
  })
  it('is deterministic across all frozen reference scene pairs', async () => {
    for (const p of await getFrozenPairs()) expect(valuesEqual(diffBoards(p.a, p.b), diffBoards(clone(p.a), clone(p.b))), `ref=${p.label}`).toBe(true)
  })
})

describe('rule 8: applying diffBoards(a, b) to a gives b (with title and appearance)', () => {
  it(`round-trips every step across ${SEED_COUNT} seeds without mutating inputs`, () => {
    forEachSeedStep((before, after, _kind, ctx) => {
      const ops = diffBoards(before, after), aIn = clone(before), opsSnap = clone(ops)
      expect(boardStateEqual(applyOps(aIn, ops), after), `${ctx}: applyOps`).toBe(true)
      expect(aIn, `${ctx}: board not mutated`).toEqual(before)
      expect(ops, `${ctx}: ops not mutated`).toEqual(opsSnap)
      const checked = applyOpsChecked(clone(before), ops)
      expect(checked.ok, `${ctx}: checked ok`).toBe(true)
      if (checked.ok) expect(boardStateEqual(checked.board, after), `${ctx}: checked board`).toBe(true)
    })
  })
  it('round-trips every consecutive pair of frozen reference scenes', async () => {
    for (const p of await getFrozenPairs()) {
      const ops = diffBoards(p.a, p.b)
      expect(boardStateEqual(applyOps(clone(p.a), ops), p.b), `ref=${p.label}: applyOps`).toBe(true)
      const checked = applyOpsChecked(clone(p.a), ops)
      expect(checked.ok, `ref=${p.label}: checked ok`).toBe(true)
      if (checked.ok) expect(boardStateEqual(checked.board, p.b), `ref=${p.label}: checked board`).toBe(true)
    }
  })
  it('applies title-only and appearance-only changes (set, change, clear) as one board op', () => {
    const a = makeBoard({ title: 'First' }), bTitle = makeBoard({ title: 'Second' })
    const bWarm = makeBoard({ title: 'First', appearance: APPEARANCE_WARM }), bBlue = makeBoard({ title: 'First', appearance: APPEARANCE_BLUE })
    expect(diffBoards(a, bTitle)).toEqual([{ op: 'board', title: { to: 'Second', was: 'First' } }])
    expect(boardStateEqual(applyOps(clone(a), diffBoards(a, bTitle)), bTitle)).toBe(true)
    expect(diffBoards(a, bWarm)).toEqual([{ op: 'board', appearance: { to: APPEARANCE_WARM, was: null } }])
    expect(boardStateEqual(applyOps(clone(a), diffBoards(a, bWarm)), bWarm)).toBe(true)
    expect(diffBoards(bWarm, bBlue)).toEqual([{ op: 'board', appearance: { to: APPEARANCE_BLUE, was: APPEARANCE_WARM } }])
    expect(boardStateEqual(applyOps(clone(bWarm), diffBoards(bWarm, bBlue)), bBlue)).toBe(true)
    const clrOps = diffBoards(bBlue, a)
    expect(clrOps).toEqual([{ op: 'board', appearance: { to: null, was: APPEARANCE_BLUE } }])
    const cleared = applyOps(clone(bBlue), clrOps)
    expect(cleared.appearance).toBeUndefined(); expect(boardStateEqual(cleared, a)).toBe(true)
  })
})

describe('rule 9: applying invertOps(diffBoards(a, b)) to b gives a (with title and appearance)', () => {
  it(`reverses every step across ${SEED_COUNT} seeds without mutating inputs`, () => {
    forEachSeedStep((before, after, _kind, ctx) => {
      const inv = invertOps(diffBoards(before, after)), bIn = clone(after)
      expect(boardStateEqual(applyOps(bIn, inv), before), `${ctx}: applyOps inverse`).toBe(true)
      expect(bIn, `${ctx}: b not mutated`).toEqual(after)
      const checked = applyOpsChecked(clone(after), inv)
      expect(checked.ok, `${ctx}: checked inverse ok`).toBe(true)
      if (checked.ok) expect(boardStateEqual(checked.board, before), `${ctx}: checked inverse`).toBe(true)
    })
  })
  it('reverses every consecutive pair of frozen reference scenes', async () => {
    for (const p of await getFrozenPairs()) expect(boardStateEqual(applyOps(clone(p.b), invertOps(diffBoards(p.a, p.b))), p.a), `ref=${p.label}`).toBe(true)
  })
  it('reverses title and appearance changes (absent -> set -> changed -> absent)', () => {
    const states = [makeBoard({ title: 'One' }), makeBoard({ title: 'Two' }), makeBoard({ title: 'Two', appearance: APPEARANCE_WITH_PRESETS }), makeBoard({ title: 'Three', appearance: APPEARANCE_BLUE }), makeBoard({ title: 'Three' })]
    for (let i = 0; i + 1 < states.length; i++) expect(boardStateEqual(applyOps(clone(states[i + 1]!), invertOps(diffBoards(states[i]!, states[i + 1]!))), states[i]!), `step ${i}`).toBe(true)
  })
})

describe('rule 10: two equal boards give an empty list', () => {
  it(`returns [] for every equal board across ${SEED_COUNT} seeds and equivalent shapes`, () => {
    expect(diffBoards(makeBoard(), makeBoard())).toEqual([])
    const full = makeFullBoard(); expect(diffBoards(full, clone(full))).toEqual([])
    const a: BoardState = { title: 'Same', frames: [], objects: [makeImage('i1', { crop: { x: 1, y: 2, width: 30, height: 40 } })] }
    const b: BoardState = { title: 'Same', frames: [], objects: [{ ...makeImage('i1'), crop: { height: 40, width: 30, y: 2, x: 1 } }], wires: [], appearance: undefined }
    expect(diffBoards(a, b)).toEqual([])
    forEachSeedStep((_before, after, _kind, ctx) => { expect(diffBoards(after, clone(after)), ctx).toEqual([]) })
  })
})

describe('rule 11: a change costs what it changes', () => {
  it('moving one record is one set and restacking one record is one restack regardless of board size', () => {
    const big = makeBoard({
      frames: Array.from({ length: 20 }, (_, i) => makeFrame(`f${i}`, { left: i * 50 })),
      objects: Array.from({ length: 100 }, (_, i) => (i % 2 === 0 ? makeImage(`o${i}`, { left: i * 10 }) : makeCompactText(`o${i}`, { left: i * 10 }))),
      wires: Array.from({ length: 15 }, (_, i) => makeWire(`w${i}`, `f${i}`, `f${i + 1}`)),
    })
    const moved = clone(big); moved.objects[42]!.left += 15; moved.objects[42]!.top -= 8
    const moveOps = diffBoards(big, moved)
    expect(moveOps).toHaveLength(1); expect(moveOps[0]).toMatchObject({ op: 'set', stack: 'object', id: 'o42' })
    if (moveOps[0]?.op === 'set') { expect(sortedKeys(moveOps[0].set)).toEqual(['left', 'top']); expect(sortedStrings(moveOps[0].unset)).toEqual([]) }
    const objFront = clone(big); objFront.objects.push(...objFront.objects.splice(5, 1))
    expect(diffBoards(big, objFront)).toEqual([{ op: 'restack', stack: 'object', id: 'o5', after: 'o99', was: { after: 'o4' } }])
    const frameBack = clone(big); frameBack.frames.unshift(...frameBack.frames.splice(17, 1))
    expect(diffBoards(big, frameBack)).toEqual([{ op: 'restack', stack: 'frame', id: 'f17', after: null, was: { after: 'f16' } }])
    const wireMid = clone(big); wireMid.wires!.splice(3, 0, wireMid.wires!.splice(12, 1)[0]!)
    expect(diffBoards(big, wireMid)).toEqual([{ op: 'restack', stack: 'wire', id: 'w12', after: 'w2', was: { after: 'w11' } }])
  })
  it(`touches only changed records and changed fields across ${SEED_COUNT} seeds`, () => {
    forEachSeedStep((before, after, kind, ctx, edits) => {
      const ops = diffBoards(before, after)
      for (const op of ops) {
        if (op.op !== 'set') continue
        const recA = stackRecords(before, op.stack).find((r) => r.id === op.id) as Record<string, unknown> | undefined
        const recB = stackRecords(after, op.stack).find((r) => r.id === op.id) as Record<string, unknown> | undefined
        expect(recA && recB && !valuesEqual(recA, recB), `${ctx}: set targets changed ${op.id}`).toBe(true)
        for (const [k, v] of Object.entries(op.set ?? {})) {
          expect(v, `${ctx}: no undefined on ${op.id}.${k}`).not.toBeUndefined()
          expect(valuesEqual(recA?.[k], v), `${ctx}: ${op.id}.${k} changed`).toBe(false)
        }
        for (const k of op.unset ?? []) {
          expect(recA?.[k], `${ctx}: unset ${op.id}.${k} was present`).not.toBeUndefined()
          expect(recB?.[k], `${ctx}: unset ${op.id}.${k} now absent`).toBeUndefined()
        }
      }
      // One edit per step only: a step of several edits may restack and change other records too.
      if (edits === 1 && kind === 'restack' && !boardStateEqual(before, after)) { expect(ops.length, `${ctx}: 1 restack`).toBe(1); expect(ops[0]?.op, `${ctx}: restack`).toBe('restack') }
    })
  })
})

/** What holds for any list from `diffBoards`, whatever the edits: nothing in it does nothing, and no record is set or restacked twice. */
function expectNoWastedOps(ops: readonly Op[], ctx: string): void {
  const setIds = new Set<string>(), restackIds = new Set<string>()
  for (const op of ops) {
    if (op.op === 'restack') {
      expect(op.after, `${ctx}: restack of ${op.id} moves it`).not.toBe(op.was.after)
      const key = `${op.stack}:${op.id}`
      expect(restackIds.has(key), `${ctx}: ${op.id} restacked once`).toBe(false)
      restackIds.add(key)
    } else if (op.op === 'set') {
      expect(Object.keys(op.set ?? {}).length + (op.unset ?? []).length, `${ctx}: set of ${op.id} changes a field`).toBeGreaterThan(0)
      // Every field it names really changes: no value written that the field already had, no absent field taken away.
      for (const [k, v] of Object.entries(op.set ?? {})) expect(valuesEqual(op.was.set?.[k], v), `${ctx}: set of ${op.id}.${k} writes a new value`).toBe(false)
      for (const k of op.unset ?? []) expect(op.was.unset?.includes(k) ?? false, `${ctx}: set of ${op.id} takes away ${k}, which was there`).toBe(false)
      const key = `${op.stack}:${op.id}`
      expect(setIds.has(key), `${ctx}: ${op.id} set once`).toBe(false)
      setIds.add(key)
    } else if (op.op === 'board') {
      expect(op.title !== undefined || op.appearance !== undefined, `${ctx}: board operation changes something`).toBe(true)
      if (op.title) expect(op.title.to, `${ctx}: board operation changes the title`).not.toBe(op.title.was)
      if (op.appearance) expect(valuesEqual(op.appearance.to, op.appearance.was), `${ctx}: board operation changes the appearance`).toBe(false)
    }
  }
}

describe('rule 11: no list holds an operation that does nothing, on any step', () => {
  it(`holds for every seeded step across ${SEED_COUNT} seeds, several edits included, and every frozen reference pair`, async () => {
    forEachSeedStep((before, after, _kind, ctx) => expectNoWastedOps(diffBoards(before, after), ctx))
    for (const p of await getFrozenPairs()) expectNoWastedOps(diffBoards(p.a, p.b), `ref=${p.label}`)
  })
})

describe('rule 12: a record whose id is in both boards is never removed and added again', () => {
  it(`never removes or re-adds surviving ids across ${SEED_COUNT} seeds and frozen references`, async () => {
    const check = (a: BoardState, b: BoardState, label: string) => {
      const ops = diffBoards(a, b)
      for (const stack of ['frame', 'object', 'wire'] as const) {
        const aById = new Map(stackRecords(a, stack).map((r) => [r.id, r])), bById = new Map(stackRecords(b, stack).map((r) => [r.id, r]))
        for (const [id, recA] of aById) {
          const recB = bById.get(id)
          if (!recB || (stack === 'object' && (recA as ObjectRecord).type !== (recB as ObjectRecord).type)) continue
          expect(ops.some((o) => (o.op === 'remove' && o.id === id) || (o.op === 'add' && o.record.id === id)), `${label}: ${stack} ${id}`).toBe(false)
        }
      }
    }
    forEachSeedStep((before, after, _kind, ctx) => check(before, after, ctx))
    for (const p of await getFrozenPairs()) check(p.a, p.b, `ref=${p.label}`)
  })
  it('uses set/restack for heavy edits + reorder, and allows remove+add only for image <-> text type change', () => {
    const a = makeFullBoard(), b = clone(a)
    b.frames[0] = { ...b.frames[0]!, name: 'Renamed', left: 99, top: 88, width: 610, height: 420, locked: true }; b.frames.push(b.frames.shift()!)
    const img = objById(b, 'i1'); if (img.type === 'image') Object.assign(img, { left: 22, top: 33, angle: 45, scaleX: 2, scaleY: 1.5, locked: true })
    b.objects[b.objects.findIndex((o) => o.id === 't1')] = makeBlocksText('t1', [{ type: 'codeBlock', text: 'switched' }], { frameId: 'f2' })
    b.objects[b.objects.findIndex((o) => o.id === 'b1')] = makeCompactText('b1', { text: 'back to compact', frameId: 'f1' })
    b.wires![0] = makeWire('w1', 'f2', 'f1', { fromEdge: 'left', toEdge: 'right' }); b.wires!.push(b.wires!.shift()!)
    assertValidBoard(b, 'rule 12 heavy')
    const ops = diffBoards(a, b)
    expect(ops.every((o) => o.op === 'set' || o.op === 'restack')).toBe(true)
    expectRoundTrip(a, b, ops, 'rule 12 heavy')
    const imgBoard = makeBoard({ objects: [makeImage('x1')] }), txtBoard = makeBoard({ objects: [makeCompactText('x1')] }), swapOps = diffBoards(imgBoard, txtBoard)
    expect(swapOps.some((o) => o.op === 'remove' && o.id === 'x1')).toBe(true); expect(swapOps.some((o) => o.op === 'add' && o.record.id === 'x1')).toBe(true)
    expectRoundTrip(imgBoard, txtBoard, swapOps, 'rule 12 type change')
  })
})

// ---- First grid: Records against changes (every row, every applicable record kind) ---------

describe('grid: records against changes (rows 1 to 14)', () => {
  it('row 1 (create): one add with its place for frame, image, compact text, blocks text, caption, wire', () => {
    const f1 = makeFrame('f1'), f2 = makeFrame('f2', { left: 500 }), i1 = makeImage('i1'), base = makeBoard({ frames: [f1, f2], objects: [i1] })
    const cases: Array<[string, OpStack, string, string | null, BoardState]> = [
      ['frame', 'frame', 'f3', 'f2', makeBoard({ frames: [f1, f2, makeFrame('f3', { left: 900 })], objects: [i1] })],
      ['image', 'object', 'i2', 'i1', makeBoard({ frames: [f1, f2], objects: [i1, makeImage('i2', { left: 200 })] })],
      ['compact text', 'object', 't1', null, makeBoard({ frames: [f1, f2], objects: [makeCompactText('t1'), i1] })],
      ['blocks text', 'object', 'b1', 'i1', makeBoard({ frames: [f1, f2], objects: [i1, makeBlocksText('b1')] })],
      ['caption', 'object', 'c1', 'i1', makeBoard({ frames: [f1, f2], objects: [i1, makeCaption('c1', 'i1')] })],
      ['wire', 'wire', 'w1', null, makeBoard({ frames: [f1, f2], objects: [i1], wires: [makeWire('w1', 'f1', 'f2')] })],
    ]
    for (const [label, stack, id, after, next] of cases) {
      const ops = diffBoards(base, next)
      expect(ops, label).toHaveLength(1); expect(ops[0], label).toMatchObject({ op: 'add', stack, after })
      if (ops[0]?.op === 'add') expect(ops[0].record.id, label).toBe(id)
      expectRoundTrip(base, next, ops, `grid row 1 ${label}`)
    }
  })

  it('row 2 (delete an item): one remove for frame, image, compact text, blocks text, caption, wire', () => {
    const base = makeFullBoard(); base.frames.push(makeFrame('fFree', { left: 1200 }))
    const cases: Array<[string, OpStack, string, (b: BoardState) => void]> = [
      ['frame', 'frame', 'fFree', (b) => { b.frames = b.frames.filter((f) => f.id !== 'fFree') }],
      ['image', 'object', 'i2', (b) => { b.objects = b.objects.filter((o) => o.id !== 'i2') }],
      ['compact text', 'object', 't1', (b) => { b.objects = b.objects.filter((o) => o.id !== 't1') }],
      ['blocks text', 'object', 'b1', (b) => { b.objects = b.objects.filter((o) => o.id !== 'b1') }],
      ['caption', 'object', 'c1', (b) => { b.objects = b.objects.filter((o) => o.id !== 'c1') }],
      ['wire', 'wire', 'w2', (b) => { b.wires = b.wires!.filter((w) => w.id !== 'w2') }],
    ]
    for (const [label, stack, id, mutate] of cases) {
      const next = clone(base); mutate(next)
      const ops = diffBoards(base, next)
      expect(ops, label).toHaveLength(1); expect(ops[0], label).toMatchObject({ op: 'remove', stack, id })
      expectRoundTrip(base, next, ops, `grid row 2 ${label}`)
    }
  })

  it('row 3 (delete an image that has a caption): removes for both', () => {
    const base = makeFullBoard(), next = clone(base)
    next.objects = next.objects.filter((o) => o.id !== 'i1' && o.id !== 'c1')
    const ops = diffBoards(base, next)
    expect(ops).toHaveLength(2); expect(ops.every((o) => o.op === 'remove' && o.stack === 'object')).toBe(true)
    expect(ops.map((o) => (o.op === 'remove' ? o.id : '')).sort()).toEqual(['c1', 'i1'])
    expectRoundTrip(base, next, ops, 'grid row 3')
  })

  it('row 4 (delete a frame with members, wires and text links): removes frame and wires, sets members and linking texts', () => {
    const base = makeFullBoard()
    base.objects.push(makeCompactText('tLink', { text: 'See Cover', spans: [{ start: 4, end: 9, link: 'f1' }] }))
    const next = clone(base)
    next.frames = next.frames.filter((f) => f.id !== 'f1'); next.wires = next.wires!.filter((w) => w.fromFrameId !== 'f1' && w.toFrameId !== 'f1')
    next.objects = next.objects.map((o) => { const c = { ...o }; if (c.frameId === 'f1') delete c.frameId; return c.type === 'text' ? keepLinks(c, (id) => id !== 'f1') : c })
    assertValidBoard(next, 'grid row 4 next')
    const ops = diffBoards(base, next), sets = ops.filter((o) => o.op === 'set')
    expect(ops.filter((o) => o.op === 'remove').map((o) => `${o.stack}:${o.id}`).sort()).toEqual(['frame:f1', 'wire:w1'])
    expect(sets.map((o) => o.id).sort()).toEqual(['b1', 'c1', 'i1', 't1', 'tLink'])
    for (const id of ['i1', 't1', 'c1']) { const s = sets.find((o) => o.id === id)!; expect(sortedStrings(s.unset)).toContain('frameId'); expect(s.was.set?.frameId).toBe('f1') }
    expect(sortedStrings(sets.find((o) => o.id === 'tLink')!.unset)).toContain('spans')
    expect(sortedKeys(sets.find((o) => o.id === 'b1')!.set)).toContain('blocks')
    expectRoundTrip(base, next, ops, 'grid row 4')
  })

  it('row 5 (move, resize, turn): one set of changed fields for every applicable record kind', () => {
    const base = makeFullBoard()
    const cases: Array<[string, OpStack, string, string[], (b: BoardState) => void]> = [
      ['move frame', 'frame', 'f1', ['left', 'top'], (b) => { b.frames[0]!.left += 12; b.frames[0]!.top += 8 }],
      ['resize frame', 'frame', 'f1', ['height', 'width'], (b) => { b.frames[0]!.width += 40; b.frames[0]!.height += 20 }],
      ['move image', 'object', 'i1', ['left', 'top'], (b) => { objById(b, 'i1').left += 10; objById(b, 'i1').top += 5 }],
      ['resize image', 'object', 'i1', ['scaleX', 'scaleY'], (b) => { const o = objById(b, 'i1'); if (o.type === 'image') { o.scaleX = 1.5; o.scaleY = 1.5 } }],
      ['turn image', 'object', 'i1', ['angle'], (b) => { objById(b, 'i1').angle = 30 }],
      ['move compact', 'object', 't1', ['left', 'top'], (b) => { objById(b, 't1').left += 5; objById(b, 't1').top += 5 }],
      ['resize compact', 'object', 't1', ['width'], (b) => { const o = objById(b, 't1'); if (o.type === 'text') o.width = 300 }],
      ['turn compact', 'object', 't1', ['angle'], (b) => { objById(b, 't1').angle = 15 }],
      ['move blocks', 'object', 'b1', ['left', 'top'], (b) => { objById(b, 'b1').left += 9; objById(b, 'b1').top += 9 }],
      ['resize blocks', 'object', 'b1', ['width'], (b) => { const o = objById(b, 'b1'); if (o.type === 'text') o.width = 340 }],
      ['turn blocks', 'object', 'b1', ['angle'], (b) => { objById(b, 'b1').angle = 20 }],
      ['move caption', 'object', 'c1', ['left', 'top'], (b) => { objById(b, 'c1').left += 4; objById(b, 'c1').top += 4 }],
      ['resize caption', 'object', 'c1', ['width'], (b) => { const o = objById(b, 'c1'); if (o.type === 'text') o.width = 210 }],
      ['turn caption', 'object', 'c1', ['angle'], (b) => { objById(b, 'c1').angle = 10 }],
    ]
    for (const [label, stack, id, fields, mutate] of cases) {
      const next = clone(base); mutate(next)
      const ops = diffBoards(base, next)
      expect(ops, label).toHaveLength(1); expect(ops[0], label).toMatchObject({ op: 'set', stack, id })
      if (ops[0]?.op === 'set') expect(sortedKeys(ops[0].set), label).toEqual(fields)
      expectRoundTrip(base, next, ops, `grid row 5 ${label}`)
    }
  })

  it('row 6 (move a frame with its members): one set per record that moved', () => {
    const base = makeFullBoard(), next = clone(base)
    next.frames[0]!.left += 40; next.frames[0]!.top += 25
    for (const o of next.objects) if (o.frameId === 'f1') { o.left += 40; o.top += 25 }
    const ops = diffBoards(base, next)
    expect(ops).toHaveLength(4); expect(ops.every((o) => o.op === 'set')).toBe(true)
    expect(ops.map((o) => (o.op === 'set' ? `${o.stack}:${o.id}` : '')).sort()).toEqual(['frame:f1', 'object:c1', 'object:i1', 'object:t1'])
    expectRoundTrip(base, next, ops, 'grid row 6')
  })

  it('row 7 (bring forward, send back, to front, to back, layer drag): one restack for every record kind', () => {
    const base = makeFullBoard(); base.wires!.push(makeWire('w3', 'f1', 'f3', { fromEdge: 'bottom', toEdge: 'left' }))
    const move = <T>(arr: T[], from: number, to: number) => arr.splice(to, 0, arr.splice(from, 1)[0]!)
    const cases: Array<[string, OpStack, readonly string[], string | null | undefined, (b: BoardState) => void]> = [
      ['frame bring forward', 'frame', ['f1', 'f2'], undefined, (b) => move(b.frames, 0, 1)],
      ['frame to back', 'frame', ['f3'], null, (b) => move(b.frames, 2, 0)],
      ['image to front', 'object', ['i1'], 'c1', (b) => move(b.objects, 0, 4)],
      ['compact text send back', 'object', ['t1', 'i2'], undefined, (b) => move(b.objects, 2, 1)],
      ['blocks text layer drag', 'object', ['b1'], null, (b) => move(b.objects, 3, 0)],
      ['caption send back', 'object', ['c1', 'b1'], undefined, (b) => move(b.objects, 4, 3)],
      ['wire to front', 'wire', ['w1'], 'w3', (b) => move(b.wires!, 0, 2)],
    ]
    for (const [label, stack, allowedIds, exactAfter, mutate] of cases) {
      const next = clone(base); mutate(next)
      const ops = diffBoards(base, next)
      expect(ops, label).toHaveLength(1); expect(ops[0], label).toMatchObject({ op: 'restack', stack })
      if (ops[0]?.op === 'restack') { expect(allowedIds, label).toContain(ops[0].id); if (exactAfter !== undefined) expect(ops[0].after, label).toBe(exactAfter) }
      expectRoundTrip(base, next, ops, `grid row 7 ${label}`)
    }
  })

  it('row 8 (words, formatting, compact <-> blocks): one set with gone fields taken away', () => {
    const base = makeFullBoard()
    const wCompact = clone(base), tW = objById(wCompact, 't1')
    if (tW.type === 'text') { tW.text = 'Title line\nNew words'; tW.spans = [{ start: 11, end: 20, italic: true }] }
    expect(diffBoards(base, wCompact)).toHaveLength(1); expectRoundTrip(base, wCompact, diffBoards(base, wCompact), 'row 8 compact')
    const wCap = clone(base), cW = objById(wCap, 'c1')
    if (cW.type === 'text') cW.text = 'New caption words'
    expect(diffBoards(base, wCap)[0]).toMatchObject({ op: 'set', stack: 'object', id: 'c1', set: { text: 'New caption words' } })
    const toBlocks = clone(base), t2b = objById(toBlocks, 't1'), rich: BlockNode[] = [{ type: 'codeBlock', text: 'hello' }]
    if (t2b.type === 'text') { delete t2b.spans; delete t2b.headings; t2b.blocks = rich; t2b.text = plainTextOf(rich) }
    const ops2b = diffBoards(base, toBlocks)
    expect(ops2b).toHaveLength(1)
    if (ops2b[0]?.op === 'set') { expect(sortedKeys(ops2b[0].set)).toEqual(['blocks', 'text']); expect(sortedStrings(ops2b[0].unset)).toEqual(['headings', 'spans']) }
    expectRoundTrip(base, toBlocks, ops2b, 'row 8 compact -> blocks')
    const toCompact = clone(base), b2c = objById(toCompact, 'b1')
    if (b2c.type === 'text') { delete b2c.blocks; b2c.text = 'Plain again'; b2c.spans = [{ start: 0, end: 5, bold: true }] }
    const ops2c = diffBoards(base, toCompact)
    expect(ops2c).toHaveLength(1)
    if (ops2c[0]?.op === 'set') { expect(sortedKeys(ops2c[0].set)).toEqual(['spans', 'text']); expect(sortedStrings(ops2c[0].unset)).toEqual(['blocks']) }
    expectRoundTrip(base, toCompact, ops2c, 'row 8 blocks -> compact')
  })

  it('row 9 (lock/unlock, crop, paper, fixed height): one set; defaults taken away, never false or undefined', () => {
    const base = makeFullBoard()
    const check = (label: string, stack: OpStack, id: string, field: string, mode: 'on' | 'change' | 'off', mutate: (b: BoardState) => void) => {
      const next = clone(base); mutate(next)
      const ops = diffBoards(base, next)
      expect(ops, label).toHaveLength(1); expect(ops[0], label).toMatchObject({ op: 'set', stack, id })
      if (ops[0]?.op === 'set') {
        if (mode === 'off') { expect(sortedStrings(ops[0].unset), label).toEqual([field]); expect(sortedKeys(ops[0].set), label).toEqual([]); expect(ops[0].was.set?.[field], label).not.toBeUndefined() }
        else { expect(sortedKeys(ops[0].set), label).toEqual([field]); expect(ops[0].set?.[field], label).not.toBeUndefined(); expect(ops[0].set?.[field], label).not.toBe(false); if (mode === 'on') expect(sortedStrings(ops[0].was.unset), label).toEqual([field]) }
      }
      expectRoundTrip(base, next, ops, `grid row 9 ${label}`)
    }
    check('lock frame', 'frame', 'f1', 'locked', 'on', (b) => { b.frames[0]!.locked = true })
    check('unlock frame', 'frame', 'f2', 'locked', 'off', (b) => { delete b.frames[1]!.locked })
    check('lock image', 'object', 'i1', 'locked', 'on', (b) => { objById(b, 'i1').locked = true })
    check('unlock image', 'object', 'i2', 'locked', 'off', (b) => { delete objById(b, 'i2').locked })
    check('lock compact', 'object', 't1', 'locked', 'on', (b) => { objById(b, 't1').locked = true })
    check('lock blocks', 'object', 'b1', 'locked', 'on', (b) => { objById(b, 'b1').locked = true })
    check('lock caption', 'object', 'c1', 'locked', 'on', (b) => { objById(b, 'c1').locked = true })
    check('add crop', 'object', 'i2', 'crop', 'on', (b) => { const o = objById(b, 'i2'); if (o.type === 'image') o.crop = { x: 0, y: 0, width: 80, height: 60 } })
    check('change crop', 'object', 'i1', 'crop', 'change', (b) => { const o = objById(b, 'i1'); if (o.type === 'image') o.crop = { x: 5, y: 5, width: 90, height: 70 } })
    check('remove crop', 'object', 'i1', 'crop', 'off', (b) => { const o = objById(b, 'i1'); if (o.type === 'image') delete o.crop })
    check('paper off compact', 'object', 't1', 'surface', 'off', (b) => { const o = objById(b, 't1'); if (o.type === 'text') delete o.surface })
    check('paper on blocks', 'object', 'b1', 'surface', 'on', (b) => { const o = objById(b, 'b1'); if (o.type === 'text') o.surface = 'card' })
    check('paper on caption', 'object', 'c1', 'surface', 'on', (b) => { const o = objById(b, 'c1'); if (o.type === 'text') o.surface = 'card' })
    check('fixed height on compact', 'object', 't1', 'height', 'on', (b) => { const o = objById(b, 't1'); if (o.type === 'text') o.height = 140 })
    check('fixed height off blocks', 'object', 'b1', 'height', 'off', (b) => { const o = objById(b, 'b1'); if (o.type === 'text') delete o.height })
    check('fixed height on caption', 'object', 'c1', 'height', 'on', (b) => { const o = objById(b, 'c1'); if (o.type === 'text') o.height = 90 })
  })

  it('row 10 (join a frame, leave a frame): one set of frameId for image, compact text, blocks text, caption', () => {
    const base = makeFullBoard()
    for (const [label, id, nextOwner] of [['image joins', 'i2', 'f2'], ['image leaves', 'i1', undefined], ['compact leaves', 't1', undefined], ['blocks switches', 'b1', 'f3'], ['caption leaves', 'c1', undefined]] as const) {
      const next = clone(base), rec = objById(next, id)
      if (nextOwner) rec.frameId = nextOwner; else delete rec.frameId
      const ops = diffBoards(base, next)
      expect(ops, label).toHaveLength(1); expect(ops[0], label).toMatchObject({ op: 'set', stack: 'object', id })
      if (ops[0]?.op === 'set') { if (nextOwner) expect(ops[0].set, label).toEqual({ frameId: nextOwner }); else expect(sortedStrings(ops[0].unset), label).toEqual(['frameId']) }
      expectRoundTrip(base, next, ops, `grid row 10 ${label}`)
    }
  })

  it('row 11 (attach, detach, move a caption): one set on the caption', () => {
    const base = makeFullBoard()
    const attached = clone(base), tAtt = objById(attached, 't1')
    if (tAtt.type === 'text') { tAtt.captionOf = 'i2'; tAtt.captionSide = 'right'; tAtt.captionPosition = 0.25 }
    expect(diffBoards(base, attached)).toHaveLength(1); expectRoundTrip(base, attached, diffBoards(base, attached), 'row 11 attach')
    const moved = clone(base), cMov = objById(moved, 'c1')
    if (cMov.type === 'text') { delete cMov.captionSide; cMov.captionPosition = 0.75; cMov.top += 120 }
    const opsMov = diffBoards(base, moved)
    expect(opsMov).toHaveLength(1); if (opsMov[0]?.op === 'set') expect(sortedStrings(opsMov[0].unset)).toEqual(['captionSide'])
    expectRoundTrip(base, moved, opsMov, 'row 11 move')
    const detached = clone(base), cDet = objById(detached, 'c1')
    if (cDet.type === 'text') { delete cDet.captionOf; delete cDet.captionSide; delete cDet.captionPosition }
    const opsDet = diffBoards(base, detached)
    expect(opsDet).toHaveLength(1); if (opsDet[0]?.op === 'set') expect(sortedStrings(opsDet[0].unset)).toEqual(['captionOf', 'captionPosition', 'captionSide'])
    expectRoundTrip(base, detached, opsDet, 'row 11 detach')
  })

  it('row 12 (rename a frame; arrowhead on/off on a wire; flip a wire): one set each', () => {
    const base = makeFullBoard()
    const ren = clone(base); ren.frames[0]!.name = 'Opening Spread'
    const opsRen = diffBoards(base, ren)
    expect(opsRen).toHaveLength(1); expect(opsRen[0]).toMatchObject({ op: 'set', stack: 'frame', id: 'f1', set: { name: 'Opening Spread' }, was: { set: { name: 'Cover' } } })
    if (opsRen[0]?.op === 'set') expect(sortedStrings(opsRen[0].unset)).toEqual([])
    expectRoundTrip(base, ren, opsRen, 'row 12 rename')
    const arrowOff = clone(base); delete arrowOff.wires![0]!.arrow
    const opsOff = diffBoards(base, arrowOff)
    expect(opsOff).toHaveLength(1)
    if (opsOff[0]?.op === 'set') { expect(sortedStrings(opsOff[0].unset)).toEqual(['arrow']); expect(sortedKeys(opsOff[0].set)).toEqual([]); expect(opsOff[0].was.set).toEqual({ arrow: true }) }
    expectRoundTrip(base, arrowOff, opsOff, 'row 12 arrow off')
    const arrowOn = clone(base); arrowOn.wires![1]!.arrow = true
    expect(diffBoards(base, arrowOn)[0]).toMatchObject({ op: 'set', stack: 'wire', id: 'w2', set: { arrow: true } })
    const flipped = clone(base), w = flipped.wires![0]!
    ;[w.fromFrameId, w.fromEdge, w.toFrameId, w.toEdge] = [w.toFrameId, w.toEdge, w.fromFrameId, w.fromEdge]
    const opsFlip = diffBoards(base, flipped)
    expect(opsFlip).toHaveLength(1); if (opsFlip[0]?.op === 'set') expect(sortedKeys(opsFlip[0].set)).toEqual(['fromEdge', 'fromFrameId', 'toEdge', 'toFrameId'])
    expectRoundTrip(base, flipped, opsFlip, 'row 12 flip')
  })

  it('row 13 (duplicate and paste): adds only across all record kinds', () => {
    const base = makeFullBoard(), pasted = clone(base)
    pasted.frames.push(makeFrame('f1Copy', { left: 1000 }), makeFrame('f2Copy', { left: 1500 }))
    pasted.objects.push(makeImage('i1Copy', { left: 1020, frameId: 'f1Copy' }), makeCompactText('t1Copy', { left: 1040 }), makeBlocksText('b1Copy', undefined, { left: 1060 }), makeCaption('c1Copy', 'i1Copy', { left: 1020 }))
    pasted.wires!.push(makeWire('w1Copy', 'f1Copy', 'f2Copy'))
    const ops = diffBoards(base, pasted)
    expect(ops).toHaveLength(7); expect(ops.every((o) => o.op === 'add')).toBe(true)
    expectRoundTrip(base, pasted, ops, 'grid row 13')
  })

  it('row 14 (title; appearance): one board operation for title alone or appearance alone', () => {
    const base = makeFullBoard()
    const tOnly = clone(base); tOnly.title = 'Issue 05'
    expect(diffBoards(base, tOnly)).toEqual([{ op: 'board', title: { to: 'Issue 05', was: 'Studio Spread' } }])
    const aOnly = clone(base); aOnly.appearance = APPEARANCE_WITH_PRESETS
    expect(diffBoards(base, aOnly)).toEqual([{ op: 'board', appearance: { to: APPEARANCE_WITH_PRESETS, was: APPEARANCE_WARM } }])
    expectRoundTrip(base, aOnly, diffBoards(base, aOnly), 'grid row 14 appearance')
    const both = clone(base); both.title = 'Issue 06'; delete both.appearance
    const opsBoth = diffBoards(base, both)
    expect(opsBoth.every((o) => o.op === 'board')).toBe(true)
    expectRoundTrip(base, both, opsBoth, 'grid row 14 both')
  })
})

// ---- Rules 13 to 16: applying operations and refusals --------------------------------------

describe('rule 13: a list is applied whole or not at all', () => {
  it('leaves the board unchanged when a later op fails rule 14 or the final board fails rule 15', () => {
    const base = makeFullBoard()
    const prefix: Op[] = [{ op: 'board', title: { to: 'Changed', was: base.title } }, { op: 'set', stack: 'frame', id: 'f1', set: { left: 55 }, was: { set: { left: 0 } } }]
    expectRule14Refusal(base, [...prefix, { op: 'restack', stack: 'object', id: 'missing', after: null, was: { after: null } }], 2, 'rule 13 + 14')
    expectRule15Refusal(base, [...prefix, { op: 'add', stack: 'object', record: makeImage('iBad', { frameId: 'no-frame' }), after: 'c1' }], 'iBad', 'rule 13 + 15')
  })
  it('never mutates the input board even when applying succeeds', () => {
    const base = makeFullBoard(), snap = clone(base)
    const op: Op = { op: 'set', stack: 'object', id: 'i1', set: { left: 777 }, was: { set: { left: 80 } } }
    expect(applyOps(base, [op]).objects[0]!.left).toBe(777); expect(base).toEqual(snap)
    expect(applyOpsChecked(base, [op]).ok).toBe(true); expect(base).toEqual(snap)
  })
})

describe('rule 14: refuses missing records, taken ids, missing neighbours, and mismatched was', () => {
  it('refuses naming a record that is not there (remove, set, restack, and wrong stack)', () => {
    const base = makeFullBoard()
    expectRule14Refusal(base, [{ op: 'remove', stack: 'object', id: 'ghost', was: { record: makeImage('ghost'), after: null } }], 0, 'remove missing')
    expectRule14Refusal(base, [{ op: 'set', stack: 'frame', id: 'ghost', set: { left: 1 }, was: { set: { left: 0 } } }], 0, 'set missing')
    expectRule14Refusal(base, [{ op: 'restack', stack: 'wire', id: 'ghost', after: null, was: { after: null } }], 0, 'restack missing')
    expectRule14Refusal(base, [{ op: 'set', stack: 'object', id: 'f1', set: { left: 1 }, was: { set: { left: 0 } } }], 0, 'wrong stack')
  })
  it('refuses adding an id that is already taken', () => {
    const base = makeFullBoard()
    expectRule14Refusal(base, [{ op: 'add', stack: 'frame', record: makeFrame('f1'), after: null }], 0, 'duplicate frame')
    expectRule14Refusal(base, [{ op: 'add', stack: 'object', record: makeImage('i1'), after: null }], 0, 'duplicate object')
    expectRule14Refusal(base, [{ op: 'add', stack: 'wire', record: makeWire('w1', 'f1', 'f3'), after: null }], 0, 'duplicate wire')
  })
  it('refuses naming a neighbour that is not there (add, restack, and wrong stack)', () => {
    const base = makeFullBoard()
    expectRule14Refusal(base, [{ op: 'add', stack: 'object', record: makeImage('iNew'), after: 'missing' }], 0, 'add missing neighbour')
    expectRule14Refusal(base, [{ op: 'restack', stack: 'frame', id: 'f1', after: 'missing', was: { after: null } }], 0, 'restack missing neighbour')
    expectRule14Refusal(base, [{ op: 'add', stack: 'object', record: makeImage('iNew'), after: 'f1' }], 0, 'neighbour wrong stack')
  })
  it('refuses set when was does not match (wrong value, absent field in was.set, present field in was.unset)', () => {
    const base = makeFullBoard()
    expectRule14Refusal(base, [{ op: 'set', stack: 'frame', id: 'f1', set: { left: 10 }, was: { set: { left: 999 } } }], 0, 'wrong was.set')
    expectRule14Refusal(base, [{ op: 'set', stack: 'frame', id: 'f1', unset: ['locked'], was: { set: { locked: true } } }], 0, 'absent in was.set')
    expectRule14Refusal(base, [{ op: 'set', stack: 'frame', id: 'f2', set: { locked: true }, was: { unset: ['locked'] } }], 0, 'present in was.unset')
  })
  it('refuses remove when was.record or was.after does not match', () => {
    const base = makeFullBoard(), wrongRec: FrameRecord = { ...base.frames[1]!, name: 'Wrong' }
    expectRule14Refusal(base, [{ op: 'remove', stack: 'frame', id: 'f2', was: { record: wrongRec, after: 'f1' } }], 0, 'wrong was.record')
    expectRule14Refusal(base, [{ op: 'remove', stack: 'frame', id: 'f2', was: { record: clone(base.frames[1]!), after: null } }], 0, 'wrong was.after')
  })
  it('refuses restack when was.after does not match', () => {
    expectRule14Refusal(makeFullBoard(), [{ op: 'restack', stack: 'frame', id: 'f3', after: null, was: { after: 'f1' } }], 0, 'restack wrong was.after')
  })
  it('refuses board when title.was or appearance.was does not match', () => {
    const base = makeFullBoard()
    expectRule14Refusal(base, [{ op: 'board', title: { to: 'Next', was: 'Wrong' } }], 0, 'wrong title.was')
    expectRule14Refusal(base, [{ op: 'board', appearance: { to: null, was: APPEARANCE_BLUE } }], 0, 'wrong appearance.was')
    expectRule14Refusal(base, [{ op: 'board', appearance: { to: APPEARANCE_BLUE, was: null } }], 0, 'null appearance.was on present')
    expectRule14Refusal(makeBoard(), [{ op: 'board', appearance: { to: APPEARANCE_WARM, was: APPEARANCE_BLUE } }], 0, 'appearance.was on absent')
  })
})

describe('rule 15: refuses when resulting board does not pass parseDoc round-trip', () => {
  it('refuses an item owned by a frame that does not exist', () => {
    expectRule15Refusal(makeFullBoard(), [{ op: 'add', stack: 'object', record: makeImage('iOrphan', { frameId: 'no-frame' }), after: 'c1' }], 'iOrphan', 'add missing frameId')
    const small = makeBoard({ frames: [makeFrame('f1')], objects: [makeImage('i1', { frameId: 'f1' })] })
    expectRule15Refusal(small, [{ op: 'remove', stack: 'frame', id: 'f1', was: { record: clone(small.frames[0]!), after: null } }], 'i1', 'remove frame leaving member')
  })
  it('refuses a caption of an image that does not exist or a duplicate caption', () => {
    expectRule15Refusal(makeFullBoard(), [{ op: 'add', stack: 'object', record: makeCaption('cOrphan', 'no-image'), after: 'c1' }], 'cOrphan', 'missing image')
    const small = makeBoard({ objects: [makeImage('i1'), makeCaption('c1', 'i1')] })
    expectRule15Refusal(small, [{ op: 'remove', stack: 'object', id: 'i1', was: { record: clone(small.objects[0]!), after: null } }], 'c1', 'remove image leaving caption')
    expectRule15Refusal(small, [{ op: 'add', stack: 'object', record: makeCaption('c2', 'i1'), after: 'c1' }], 'c2', 'duplicate caption')
  })
  it('refuses a wire to a frame that does not exist or a self-wire', () => {
    const f1 = makeFrame('f1'), f2 = makeFrame('f2', { left: 500 }), w1 = makeWire('w1', 'f1', 'f2'), base = makeBoard({ frames: [f1, f2], wires: [w1] })
    expectRule15Refusal(base, [{ op: 'add', stack: 'wire', record: makeWire('wBad', 'f1', 'missing'), after: 'w1' }], 'wBad', 'wire missing frame')
    expectRule15Refusal(base, [{ op: 'remove', stack: 'frame', id: 'f2', was: { record: clone(f2), after: 'f1' } }], 'w1', 'remove frame leaving wire')
    expectRule15Refusal(base, [{ op: 'add', stack: 'wire', record: makeWire('wSelf', 'f1', 'f1'), after: 'w1' }], 'wSelf', 'self-wire')
  })
  it('refuses a text linking to a frame that does not exist', () => {
    const base = makeBoard({ frames: [makeFrame('f1')], objects: [makeCompactText('t1', { text: 'Go here', spans: [{ start: 0, end: 2, link: 'f1' }] })] })
    expectRule15Refusal(base, [{ op: 'remove', stack: 'frame', id: 'f1', was: { record: clone(base.frames[0]!), after: null } }], 't1', 'dangling link')
  })
  it('refuses values outside their limits (lenient drops, hard rejects, and blank title)', () => {
    const base = makeFullBoard()
    expectRule15Refusal(base, [{ op: 'set', stack: 'object', id: 'i1', set: { crop: { x: -5, y: 0, width: 50, height: 50 } }, was: { set: { crop: { x: 10, y: 12, width: 120, height: 90 } } } }], 'i1', 'negative crop x')
    expectRule15Refusal(base, [{ op: 'set', stack: 'object', id: 'c1', set: { captionPosition: 2 }, was: { set: { captionPosition: 0.5 } } }], 'c1', 'captionPosition > 1')
    expectRule15Refusal(base, [{ op: 'set', stack: 'frame', id: 'f1', set: { locked: false }, was: { unset: ['locked'] } }], 'f1', 'locked: false')
    expectRule15Refusal(base, [{ op: 'set', stack: 'object', id: 't1', set: { fontSize: 0 }, was: { set: { fontSize: 20 } } }], { optional: 't1' }, 'fontSize 0')
    expectRule15Refusal(base, [{ op: 'set', stack: 'frame', id: 'f1', set: { width: 0 }, was: { set: { width: 500 } } }], { optional: 'f1' }, 'frame width 0')
    expectRule15Refusal(base, [{ op: 'set', stack: 'object', id: 'i1', set: { scaleX: 0 }, was: { set: { scaleX: 1 } } }], { optional: 'i1' }, 'image scaleX 0')
    expectRule15Refusal(base, [{ op: 'board', title: { to: '   ', was: base.title } }], null, 'blank title')
  })
  it('refuses a text whose words and blocks disagree or whose blocks are non-canonical / malformed', () => {
    const base = makeFullBoard(), b1 = objById(base, 'b1')
    const oldText = b1.type === 'text' ? b1.text : '', oldBlocks = b1.type === 'text' ? b1.blocks : []
    expectRule15Refusal(base, [{ op: 'set', stack: 'object', id: 'b1', set: { text: 'does not match blocks' }, was: { set: { text: oldText } } }], 'b1', 'text/blocks mismatch')
    expectRule15Refusal(base, [{ op: 'set', stack: 'object', id: 'b1', set: { text: 'hi', blocks: [{ type: 'paragraph', content: [{ text: 'hi' }] }] }, was: { set: { text: oldText, blocks: oldBlocks } } }], 'b1', 'compact-only blocks')
    expectRule15Refusal(base, [{ op: 'set', stack: 'object', id: 'b1', set: { blocks: [] }, was: { set: { blocks: oldBlocks } } }], { optional: 'b1' }, 'empty blocks')
  })
})

describe('rule 16: refusal names the first operation at fault or offending record with a readable reason', () => {
  it('names the first faulty operation when several operations in a list are invalid', () => {
    const base = makeFullBoard()
    expectRule14Refusal(base, [
      { op: 'board', title: { to: 'Valid First', was: base.title } },
      { op: 'set', stack: 'frame', id: 'missing-1', set: { left: 1 }, was: { set: { left: 0 } } },
      { op: 'set', stack: 'frame', id: 'missing-2', set: { left: 2 }, was: { set: { left: 0 } } },
    ], 1, 'first of multiple faults')
  })
  it('names the later operation when an earlier valid operation causes it to fail', () => {
    const f1 = makeFrame('f1'), f2 = makeFrame('f2', { left: 500 }), base = makeBoard({ frames: [f1, f2] })
    expectRule14Refusal(base, [
      { op: 'remove', stack: 'frame', id: 'f1', was: { record: clone(f1), after: null } },
      { op: 'board', title: { to: 'Still ok', was: base.title } },
      { op: 'restack', stack: 'frame', id: 'f2', after: 'f1', was: { after: null } },
    ], 2, 'invalidated by earlier op')
  })
  it('reports index: null with recordId for record faults and without recordId for board-level faults under rule 15', () => {
    const base = makeBoard({ frames: [makeFrame('f1')], objects: [makeImage('i1')] }), badWire: FrameWireRecord = makeWire('wBad', 'f1', 'missing')
    expectRule15Refusal(base, [{ op: 'add', stack: 'wire', record: badWire, after: null }], 'wBad', 'rule 16 recordId')
    expectRule15Refusal(base, [{ op: 'board', title: { to: '   ', was: base.title } }], null, 'rule 16 board-level')
  })
})
