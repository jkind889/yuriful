import { describe, expect, it } from 'vitest'
import { parseDoc, sceneEqual, valuesEqual } from './doc.ts'
import { applyOps, applyOpsChecked, diffBoards, invertOps, OpError } from './ops.ts'
import type { BoardState, Op } from './ops.ts'
import { plainTextOf } from './textDoc.ts'
import type { BlockNode, FrameRecord, ImageRecord, ObjectRecord, TextRecord } from './types.ts'

const blocks: BlockNode[] = [
  { type: 'bulletList', items: [{ blocks: [{ type: 'paragraph', content: [{ text: 'one' }] }] }, { blocks: [{ type: 'paragraph', content: [{ text: 'two', bold: true }] }] }] },
]

/** A small board with one of every kind of record: frames, an image with a caption, a compact text linking to a frame, a `blocks` text, a cropped image and a wire. */
function fixture(): BoardState {
  return {
    title: 'Moodboard',
    frames: [
      { id: 'f1', name: 'Spread', left: 0, top: 0, width: 400, height: 300 },
      { id: 'f2', name: 'Other', left: 600, top: 0, width: 200, height: 200 },
    ],
    objects: [
      { id: 'i1', type: 'image', assetId: 'a1', left: 10, top: 10, angle: 0, scaleX: 1, scaleY: 1, frameId: 'f1' },
      { id: 'c1', type: 'text', text: 'caption', fontSize: 14, width: 100, left: 10, top: 120, angle: 0, captionOf: 'i1', frameId: 'f1' },
      { id: 't1', type: 'text', text: 'see spread', fontSize: 20, width: 200, left: 500, top: 400, angle: 0, spans: [{ start: 4, end: 10, link: 'f1' }] },
      { id: 't2', type: 'text', text: plainTextOf(blocks), fontSize: 16, width: 200, left: 500, top: 500, angle: 0, blocks },
      { id: 'i2', type: 'image', assetId: 'a2', left: 900, top: 10, angle: 15, scaleX: 0.5, scaleY: 0.5, crop: { x: 0, y: 0, width: 50, height: 40 } },
    ],
    wires: [{ id: 'w1', fromFrameId: 'f1', fromEdge: 'right', toFrameId: 'f2', toEdge: 'left' }],
  }
}

const EMPTY: BoardState = { title: 'Moodboard', frames: [], objects: [] }

/** A copy of `board` changed by `f`. */
function edit(board: BoardState, f: (b: BoardState) => void): BoardState {
  const b = structuredClone(board)
  f(b)
  return b
}
const item = <T extends ObjectRecord = TextRecord>(b: BoardState, id: string): T => b.objects.find((o) => o.id === id) as T
const frame = (b: BoardState, id: string): FrameRecord => b.frames.find((f) => f.id === id) as FrameRecord
const move = <T>(list: T[], from: number, to: number) => list.splice(to, 0, ...list.splice(from, 1))

function same(x: BoardState, y: BoardState): boolean {
  return sceneEqual(x, y) && x.title === y.title && valuesEqual(x.appearance ?? null, y.appearance ?? null)
}

/** Rules 8 and 9 for one pair, and the operations. */
function roundTrip(a: BoardState, b: BoardState): Op[] {
  const ops = diffBoards(a, b)
  expect(same(applyOps(a, ops), b), 'the list applied to the first board gives the second').toBe(true)
  expect(same(applyOps(b, invertOps(ops)), a), 'the reversed list applied to the second board gives the first').toBe(true)
  return ops
}

function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object') {
    for (const x of Object.values(v)) deepFreeze(x)
    Object.freeze(v)
  }
  return v
}

/** A board of `n` images side by side, ids `n0` to `n{n-1}`, back to front. */
function large(n: number): BoardState {
  return { title: 'Large', frames: [], objects: Array.from({ length: n }, (_, i): ImageRecord => ({ id: `n${i}`, type: 'image', assetId: `a${i}`, left: i * 10, top: 0, angle: 0, scaleX: 1, scaleY: 1 })) }
}

// --- The frozen references -------------------------------------------------------------------

const referenceFiles: Record<string, unknown> = {
  ...import.meta.glob('/src/editor/testing/fabric-reference/*.json', { eager: true, import: 'default' }),
  ...import.meta.glob('/e2e/fabric-reference/**/*.json', { eager: true, import: 'default' }),
}

/** Every scene in a reference file, in the order the file holds it. A stored board is read with `parseDoc`. */
function scenesIn(value: unknown): BoardState[] {
  const out: BoardState[] = []
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk)
    if (!v || typeof v !== 'object') return
    const o = v as Record<string, unknown>
    if (Array.isArray(o.objects)) {
      if ('version' in o) {
        const doc = parseDoc(o)
        if (doc) out.push({ title: 'Reference', frames: doc.frames, objects: doc.objects, ...(doc.wires && { wires: doc.wires }) })
      } else {
        out.push({ title: 'Reference', frames: (o.frames as FrameRecord[]) ?? [], objects: o.objects as ObjectRecord[], ...(Array.isArray(o.wires) && { wires: o.wires as BoardState['wires'] }) })
      }
      return
    }
    for (const x of Object.values(o)) walk(x)
  }
  walk(value)
  return out
}

describe('the frozen references', () => {
  const sequences = Object.keys(referenceFiles)
    .sort()
    .map((f) => [f, scenesIn(referenceFiles[f])] as const)

  it('every pair of consecutive scenes round-trips, its inverse gives the first back, and it is always the same list (rules 7, 8, 9, 12)', () => {
    let pairs = 0
    let changed = 0
    const failures: string[] = []
    for (const [file, scenes] of sequences) {
      for (let i = 1; i < scenes.length; i++) {
        const a = scenes[i - 1] as BoardState
        const b = scenes[i] as BoardState
        const before = structuredClone([a, b])
        pairs++
        const where = `${file} #${i}`
        try {
          const ops = diffBoards(a, b)
          if (ops.length > 0) changed++
          if (!same(applyOps(a, ops), b)) failures.push(`${where}: forward`)
          if (!same(applyOps(b, invertOps(ops)), a)) failures.push(`${where}: inverse`)
          if (JSON.stringify(diffBoards(structuredClone(a), structuredClone(b))) !== JSON.stringify(ops)) failures.push(`${where}: not deterministic`)
          const checked = applyOpsChecked(a, ops)
          if (!checked.ok) failures.push(`${where}: refused: ${checked.reason}`)
          // Rule 12: an id both removed and added is only ever an item that changed between image and text.
          const removed = new Map(ops.flatMap((op) => (op.op === 'remove' ? [[op.id, op.was.record] as const] : [])))
          for (const op of ops) {
            if (op.op !== 'add') continue
            const was = removed.get(op.record.id)
            if (was && 'type' in was && 'type' in op.record && was.type === op.record.type) failures.push(`${where}: ${op.record.id} removed and added again`)
          }
          if (!valuesEqual([a, b], before)) failures.push(`${where}: an argument changed`)
        } catch (e) {
          failures.push(`${where}: threw ${String(e)}`)
        }
      }
    }
    expect(failures).toEqual([])
    expect(pairs).toBeGreaterThan(1000)
    expect(changed).toBeGreaterThan(500)
  })

  it('every scene compared with an equal copy of itself gives an empty list (rule 10)', () => {
    let scenes = 0
    for (const [, list] of sequences)
      for (const s of list) {
        scenes++
        expect(diffBoards(s, structuredClone(s))).toEqual([])
      }
    expect(scenes).toBeGreaterThan(1000)
  })
})

// --- Working out a list ----------------------------------------------------------------------

describe('diffBoards', () => {
  it('the fixture is a board the app stores and reads back exactly, and creating it from nothing is one add per record (rule 15, grid: create)', () => {
    const ops = roundTrip(EMPTY, fixture())
    expect(applyOpsChecked(EMPTY, ops).ok).toBe(true)
    expect(ops.map((op) => op.op)).toEqual(['add', 'add', 'add', 'add', 'add', 'add', 'add', 'add'])
    // Rule 3: each place is the neighbour behind, the first of each stack at the back.
    expect(ops.map((op) => (op.op === 'add' ? [op.stack, op.record.id, op.after] : null))).toEqual([
      ['frame', 'f1', null],
      ['frame', 'f2', 'f1'],
      ['object', 'i1', null],
      ['object', 'c1', 'i1'],
      ['object', 't1', 'c1'],
      ['object', 't2', 't1'],
      ['object', 'i2', 't2'],
      ['wire', 'w1', null],
    ])
  })

  it('equal boards give an empty list, whatever their key order, undefined fields, missing wires or view (rules 6, 10)', () => {
    const a = fixture()
    const b = edit(a, (x) => {
      x.objects = x.objects.map((o) => Object.fromEntries(Object.entries(o).reverse()) as unknown as ObjectRecord)
      ;(item(x, 't1') as unknown as Record<string, unknown>).locked = undefined
    })
    expect(diffBoards(a, b)).toEqual([])
    expect(diffBoards({ ...EMPTY, wires: [] }, EMPTY)).toEqual([])
    const withView = { ...a, version: 3, viewport: { zoom: 2, panX: 40, panY: -10 } }
    expect(diffBoards(a, withView)).toEqual([])
  })

  it('the same two boards always give the same list, whatever their key order (rule 7)', () => {
    const a = fixture()
    const b = edit(a, (x) => {
      item(x, 't1').left = 99
      item(x, 't1').fontSize = 30
      delete item(x, 't1').spans
    })
    const reversed = (board: BoardState) => edit(board, (x) => {
      x.objects = x.objects.map((o) => Object.fromEntries(Object.entries(o).reverse()) as unknown as ObjectRecord)
    })
    // Compared as text: the order of keys and of field names is part of "the same list".
    expect(JSON.stringify(diffBoards(reversed(a), reversed(b)))).toBe(JSON.stringify(diffBoards(a, b)))
    expect(JSON.stringify(diffBoards(reversed(b), reversed(a)))).toBe(JSON.stringify(diffBoards(b, a)))
    expect(diffBoards(a, b)).toEqual([{ op: 'set', stack: 'object', id: 't1', set: { fontSize: 30, left: 99 }, unset: ['spans'], was: { set: { fontSize: 20, left: 500, spans: [{ start: 4, end: 10, link: 'f1' }] } } }])
  })

  it('a move, resize or turn is one set of the fields that changed, carrying their old values (rules 5, 11)', () => {
    const a = fixture()
    expect(roundTrip(a, edit(a, (x) => Object.assign(item(x, 'i2'), { left: 950, top: 20 })))).toEqual([
      { op: 'set', stack: 'object', id: 'i2', set: { left: 950, top: 20 }, was: { set: { left: 900, top: 10 } } },
    ])
    expect(roundTrip(a, edit(a, (x) => Object.assign(item<ImageRecord>(x, 'i2'), { scaleX: 2, scaleY: 2, angle: 90 })))).toHaveLength(1)
    expect(roundTrip(a, edit(a, (x) => Object.assign(frame(x, 'f2'), { width: 250 })))).toEqual([{ op: 'set', stack: 'frame', id: 'f2', set: { width: 250 }, was: { set: { width: 200 } } }])
    // A frame moved with its members: one set per record that moved.
    const moved = roundTrip(a, edit(a, (x) => {
      for (const r of [frame(x, 'f1'), item(x, 'i1'), item(x, 'c1')]) r.left += 5
    }))
    expect(moved.map((op) => (op.op === 'set' ? op.id : op.op))).toEqual(['f1', 'i1', 'c1'])
  })

  it('moving one item or bringing it to the front on a board of 500 costs one operation (rule 11)', () => {
    const a = large(500)
    expect(roundTrip(a, edit(a, (x) => { (x.objects[250] as ImageRecord).left = -1 }))).toHaveLength(1)
    const front = roundTrip(a, edit(a, (x) => move(x.objects, 10, 499)))
    expect(front).toEqual([{ op: 'restack', stack: 'object', id: 'n10', after: 'n499', was: { after: 'n9' } }])
    expect(roundTrip(a, edit(a, (x) => move(x.objects, 300, 0)))).toEqual([{ op: 'restack', stack: 'object', id: 'n300', after: null, was: { after: 'n299' } }])
    expect(roundTrip(a, edit(a, (x) => move(x.objects, 40, 41)))).toHaveLength(1) // bring forward
    expect(roundTrip(a, edit(a, (x) => move(x.objects, 40, 39)))).toHaveLength(1) // send backward
    expect(roundTrip(a, edit(a, (x) => move(x.frames, 0, 0)))).toEqual([])
    const f = fixture()
    expect(roundTrip(f, edit(f, (x) => move(x.frames, 0, 1)))).toHaveLength(1)
  })

  it('deleting an image with its caption removes both, the second naming the neighbour it has once the first is gone (rule 5)', () => {
    const a = fixture()
    const b = edit(a, (x) => { x.objects = x.objects.filter((o) => o.id !== 'i1' && o.id !== 'c1') })
    const ops = roundTrip(a, b)
    expect(ops).toEqual([
      { op: 'remove', stack: 'object', id: 'i1', was: { record: a.objects[0], after: null } },
      { op: 'remove', stack: 'object', id: 'c1', was: { record: a.objects[1], after: null } },
    ])
    // Two neighbours in the middle of a stack: the second cannot name the first.
    const big = large(10)
    const gone = roundTrip(big, edit(big, (x) => x.objects.splice(4, 2)))
    expect(gone.map((op) => (op.op === 'remove' ? [op.id, op.was.after] : null))).toEqual([['n4', 'n3'], ['n5', 'n3']])
  })

  it('a restack in the same list as a remove carries the neighbour it has once the remove is done (rule 5)', () => {
    const img = (id: string): ImageRecord => ({ id, type: 'image', assetId: id, left: 0, top: 0, angle: 0, scaleX: 1, scaleY: 1 })
    const a: BoardState = { title: 'Mixed', frames: [], objects: [img('a'), img('b'), img('c')] }
    const b: BoardState = { title: 'Mixed', frames: [], objects: [img('c'), img('a')] }
    const ops = roundTrip(a, b)
    expect(ops).toEqual([
      { op: 'remove', stack: 'object', id: 'b', was: { record: img('b'), after: 'a' } },
      { op: 'restack', stack: 'object', id: 'c', after: null, was: { after: 'a' } },
    ])
    expect(applyOpsChecked(b, invertOps(ops))).toEqual({ ok: true, board: a })
  })

  it('deleting a frame removes it and its wires, and takes the owner and the link away from what pointed at it (grid: delete a frame)', () => {
    const a = fixture()
    const b = edit(a, (x) => {
      x.frames = x.frames.filter((f) => f.id !== 'f1')
      delete x.wires
      delete item(x, 'i1').frameId
      delete item(x, 'c1').frameId
      delete item(x, 't1').spans
    })
    const ops = roundTrip(a, b)
    expect(ops.map((op) => `${op.op} ${op.op === 'board' ? '' : op.op === 'add' ? op.record.id : op.id}`)).toEqual(['remove f1', 'remove w1', 'set i1', 'set c1', 'set t1'])
    expect(ops[2]).toEqual({ op: 'set', stack: 'object', id: 'i1', unset: ['frameId'], was: { set: { frameId: 'f1' } } })
    // The frame goes before its members' owners are taken away; only the final board is checked.
    expect(applyOpsChecked(a, ops).ok).toBe(true)
  })

  it('a field that returns to its default is taken away, never set to false or undefined (grid: lock, crop, paper, fixed height)', () => {
    const a = fixture()
    const locked = edit(a, (x) => { item(x, 't2').locked = true })
    expect(roundTrip(a, locked)).toEqual([{ op: 'set', stack: 'object', id: 't2', set: { locked: true }, was: { unset: ['locked'] } }])
    expect(roundTrip(locked, a)).toEqual([{ op: 'set', stack: 'object', id: 't2', unset: ['locked'], was: { set: { locked: true } } }])
    // An editor record holding `undefined` for a field that went away gives the same.
    expect(diffBoards(locked, edit(a, (x) => { (item(x, 't2') as unknown as Record<string, unknown>).locked = undefined }))).toEqual(diffBoards(locked, a))
    expect(roundTrip(a, edit(a, (x) => { delete item<ImageRecord>(x, 'i2').crop }))).toEqual([
      { op: 'set', stack: 'object', id: 'i2', unset: ['crop'], was: { set: { crop: { x: 0, y: 0, width: 50, height: 40 } } } },
    ])
    const paper = edit(a, (x) => Object.assign(item(x, 't1'), { surface: 'card', height: 300 }))
    expect(roundTrip(a, paper)).toEqual([{ op: 'set', stack: 'object', id: 't1', set: { height: 300, surface: 'card' }, was: { unset: ['height', 'surface'] } }])
    expect(roundTrip(paper, a)).toEqual([{ op: 'set', stack: 'object', id: 't1', unset: ['height', 'surface'], was: { set: { height: 300, surface: 'card' } } }])
    for (const op of [...diffBoards(a, locked), ...diffBoards(locked, a), ...diffBoards(paper, a)])
      if (op.op === 'set') for (const v of Object.values(op.set ?? {})) expect(v === false || v === undefined).toBe(false)
  })

  it('a value with parts is replaced whole: spans, blocks, a crop; the compact form to blocks and back (rules 4, 11)', () => {
    const a = fixture()
    const bolder = edit(a, (x) => { item(x, 't1').spans = [{ start: 0, end: 3, bold: true }, { start: 4, end: 10, link: 'f1' }] })
    expect(roundTrip(a, bolder)).toEqual([
      { op: 'set', stack: 'object', id: 't1', set: { spans: [{ start: 0, end: 3, bold: true }, { start: 4, end: 10, link: 'f1' }] }, was: { set: { spans: [{ start: 4, end: 10, link: 'f1' }] } } },
    ])
    const richer: BlockNode[] = [{ type: 'blockquote', blocks: [{ type: 'paragraph', content: [{ text: 'see spread' }] }] }]
    const toBlocks = edit(a, (x) => {
      delete item(x, 't1').spans
      item(x, 't1').blocks = richer
    })
    const there = roundTrip(a, toBlocks)
    expect(there).toEqual([{ op: 'set', stack: 'object', id: 't1', set: { blocks: richer }, unset: ['spans'], was: { set: { spans: [{ start: 4, end: 10, link: 'f1' }] }, unset: ['blocks'] } }])
    expect(roundTrip(toBlocks, a)).toHaveLength(1)
    const words = roundTrip(a, edit(a, (x) => {
      const t = item(x, 't2')
      t.blocks = structuredClone(blocks)
      ;((t.blocks[0] as { items: Array<{ blocks: BlockNode[] }> }).items[0]?.blocks[0] as { content: Array<{ text: string }> }).content[0]!.text = 'uno'
      t.text = plainTextOf(t.blocks)
    }))
    expect(words).toHaveLength(1)
    expect(Object.keys((words[0] as { set: object }).set)).toEqual(['blocks', 'text'])
  })

  it('joining or leaving a frame, attaching a caption, renaming a frame and an arrowhead or flip of a wire are one set each (grid)', () => {
    const a = fixture()
    const one = (b: BoardState) => expect(roundTrip(a, b)).toHaveLength(1)
    one(edit(a, (x) => { item(x, 't2').frameId = 'f2' }))
    one(edit(a, (x) => { delete item(x, 'i1').frameId }))
    one(edit(a, (x) => { item(x, 't2').captionOf = 'i2' }))
    one(edit(a, (x) => { item(x, 'c1').captionSide = 'left' }))
    one(edit(a, (x) => { frame(x, 'f1').name = 'Renamed' }))
    one(edit(a, (x) => { x.wires![0]!.arrow = true }))
    one(edit(a, (x) => { x.wires![0] = { id: 'w1', fromFrameId: 'f2', fromEdge: 'left', toFrameId: 'f1', toEdge: 'right' } }))
  })

  it('duplicating adds, and a record kept under its id is never removed and added again unless it changes between image and text (rules 11, 12)', () => {
    const a = fixture()
    const dup = roundTrip(a, edit(a, (x) => x.objects.splice(3, 0, { ...item(x, 't1'), id: 't1b', left: 520 })))
    expect(dup).toEqual([{ op: 'add', stack: 'object', record: { ...item(a, 't1'), id: 't1b', left: 520 }, after: 't1' }])
    const swapped = roundTrip(a, edit(a, (x) => { x.objects[4] = { id: 'i2', type: 'text', text: 'now a text', fontSize: 12, width: 80, left: 0, top: 0, angle: 0 } }))
    expect(swapped.map((op) => op.op)).toEqual(['remove', 'add'])
  })

  it('a change of title or appearance is one board operation; no appearance is null (rule 1, grid: title, appearance)', () => {
    const a = fixture()
    const style = { background: '#222222', pattern: 'grid' as const, patternColor: '#444444' }
    expect(roundTrip(a, { ...a, title: 'Renamed' })).toEqual([{ op: 'board', title: { to: 'Renamed', was: 'Moodboard' } }])
    const dark = { ...a, appearance: { style } }
    expect(roundTrip(a, dark)).toEqual([{ op: 'board', appearance: { to: { style }, was: null } }])
    expect(roundTrip(dark, a)).toEqual([{ op: 'board', appearance: { to: null, was: { style } } }])
    const both = roundTrip(a, { ...dark, title: 'Both' })
    expect(both).toEqual([{ op: 'board', title: { to: 'Both', was: 'Moodboard' }, appearance: { to: { style }, was: null } }])
    expect(applyOpsChecked(a, both).ok).toBe(true)
  })

  it('never changes its arguments, and every record it hands out is a copy', () => {
    const a = deepFreeze(fixture())
    const b = deepFreeze(edit(a, (x) => {
      x.objects.splice(1, 1)
      item(x, 't1').left = 1
      move(x.objects, 0, 3)
      x.title = 'New'
      x.objects.push({ id: 'n', type: 'text', text: 'new', fontSize: 10, width: 50, left: 0, top: 0, angle: 0, spans: [{ start: 0, end: 3, bold: true }] })
    }))
    const ops = deepFreeze(diffBoards(a, b))
    const forward = applyOps(a, ops)
    const inverse = deepFreeze(invertOps(ops))
    applyOps(b, inverse)
    // Changing what came out changes neither the boards nor the list.
    const added = ops.find((op) => op.op === 'add')!
    expect(added.op === 'add' && added.record).not.toBe(b.objects.at(-1))
    ;(item(forward, 'n').spans![0] as { end: number }).end = 1
    expect(added.op === 'add' && (added.record as TextRecord).spans![0]!.end).toBe(3)
    expect(inverse.find((op) => op.op === 'remove')).not.toBe(added)
  })
})

// --- Applying a list -------------------------------------------------------------------------

/** Rule 14: the list is refused at `index` with a reason mentioning `words`, and neither the board nor the list changed. */
function refused(board: BoardState, ops: Op[], index: number | null, words: RegExp, recordId?: string) {
  const before = structuredClone([board, ops])
  deepFreeze(board)
  deepFreeze(ops)
  const result = applyOpsChecked(board, ops)
  expect(result.ok).toBe(false)
  if (result.ok) return
  expect(result.index).toBe(index)
  expect(result.reason).toMatch(words)
  if (recordId !== undefined) expect(result.recordId).toBe(recordId)
  if (index !== null) {
    let thrown: unknown
    try {
      applyOps(board, ops)
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeInstanceOf(OpError)
    expect((thrown as OpError).index).toBe(index)
    expect((thrown as OpError).message).toBe(result.reason)
  }
  expect(valuesEqual([board, ops], before)).toBe(true)
}

describe('applyOps and applyOpsChecked', () => {
  const a = fixture()
  const okMove: Op = { op: 'set', stack: 'object', id: 'i2', set: { left: 1 }, was: { set: { left: 900 } } }

  it('applies a list whole, or not at all (rule 13)', () => {
    refused(a, [okMove, { op: 'remove', stack: 'object', id: 'zz', was: { record: a.objects[0]!, after: null } }], 1, /item "zz"/)
    const result = applyOpsChecked(a, [okMove])
    expect(result.ok && item<ImageRecord>(result.board, 'i2').left).toBe(1)
  })

  it('refuses an operation that names a record that is not there (rule 14)', () => {
    refused(a, [{ op: 'set', stack: 'object', id: 'nope', set: { left: 1 }, was: { set: { left: 0 } } }], 0, /^set item "nope": there is no item "nope"/)
    refused(a, [{ op: 'restack', stack: 'frame', id: 'i1', after: null, was: { after: null } }], 0, /there is no frame "i1" on the board \("i1" is a item\)/)
    refused(a, [okMove, { op: 'remove', stack: 'wire', id: 'w9', was: { record: a.wires![0]!, after: null } }], 1, /^remove wire "w9"/)
  })

  it('refuses an add of an id that is taken, in its own stack or another (rule 14)', () => {
    refused(a, [{ op: 'add', stack: 'object', record: { ...a.objects[0]!, id: 't1' }, after: null }], 0, /the id "t1" is already taken by a item/)
    refused(a, [{ op: 'add', stack: 'object', record: { ...a.objects[0]!, id: 'f2' }, after: null }], 0, /already taken by a frame/)
  })

  it('refuses a neighbour that is not there, or not in the same stack (rule 14)', () => {
    refused(a, [{ op: 'add', stack: 'object', record: { ...a.objects[0]!, id: 'new' }, after: 'ghost' }], 0, /no item "ghost" for it to go in front of/)
    refused(a, [{ op: 'restack', stack: 'object', id: 't1', after: 'f1', was: { after: 'c1' } }], 0, /no item "f1" for it to go in front of \("f1" is a frame\)/)
    refused(a, [{ op: 'restack', stack: 'object', id: 't1', after: 't1', was: { after: 'c1' } }], 0, /in front of itself/)
  })

  it('refuses a "before" that does not match the board, for every kind of operation (rule 14)', () => {
    refused(a, [{ ...okMove, was: { set: { left: 899 } } }], 0, /the field "left" was said to be 899 but is 900/)
    refused(a, [{ ...okMove, was: { unset: ['left'] } }], 0, /"left" was said to be absent but is 900/)
    refused(a, [{ ...okMove, was: { set: { left: 900, top: 10 } } }], 0, /names the fields "left", "top", not the fields it changes \("left"\)/)
    refused(a, [{ op: 'set', stack: 'object', id: 't2', set: { locked: true }, was: { set: { locked: true } } }], 0, /"locked" was said to be true but is absent/)
    refused(a, [{ op: 'remove', stack: 'object', id: 'i2', was: { record: { ...a.objects[4]!, left: 0 }, after: 't2' } }], 0, /not the one on the board \("left" differ\)/)
    refused(a, [{ op: 'remove', stack: 'object', id: 'i2', was: { record: a.objects[4]!, after: null } }], 0, /said to be at the back but is in front of "t2"/)
    refused(a, [{ op: 'restack', stack: 'object', id: 'i2', after: null, was: { after: 't1' } }], 0, /in front of "t1" but is in front of "t2"/)
    refused(a, [{ op: 'board', title: { to: 'X', was: 'Other' } }], 0, /^board change: the title was said to be "Other" but is "Moodboard"/)
    refused(a, [{ op: 'board', appearance: { to: null, was: { presets: [] } } }], 0, /the appearance was said to be/)
  })

  it('checks every "before" against the board as the operations before it left it', () => {
    // The spike's list without "before" values would pass here; this one names the first remove as the second's neighbour.
    const big = large(10)
    const ops = diffBoards(big, edit(big, (x) => x.objects.splice(4, 2)))
    const wrong = structuredClone(ops)
    ;(wrong[1] as { was: { after: string } }).was.after = 'n4'
    refused(big, wrong, 1, /said to be in front of "n4" but is in front of "n3"/)
  })

  it('refuses an operation that is not well formed, without throwing', () => {
    refused(a, [{ op: 'move' } as unknown as Op], 0, /"move" is not a kind of operation/)
    refused(a, [{ ...okMove, stack: 'layer' } as unknown as Op], 0, /"layer" is not a stack/)
    refused(a, [{ op: 'set', stack: 'object', id: 'i2', set: { id: 'x' }, was: { set: { id: 'i2' } } }], 0, /cannot change the id/)
    refused(a, [{ op: 'set', stack: 'object', id: 'i2', set: { left: undefined }, was: { set: { left: 900 } } }], 0, /gives the field "left" no value/)
    refused(a, [null as unknown as Op], 0, /not an operation/)
  })

  it('refuses a list whose board would not read back exactly, naming the record (rules 15, 16)', () => {
    // An item owned by a frame that does not exist: the loader would quietly drop the owner.
    refused(a, [{ op: 'set', stack: 'object', id: 't2', set: { frameId: 'gone' }, was: { unset: ['frameId'] } }], null, /item "t2" would change \("frameId"\)/, 't2')
    // A caption of an image that does not exist.
    refused(a, [{ op: 'set', stack: 'object', id: 't2', set: { captionOf: 'gone' }, was: { unset: ['captionOf'] } }], null, /item "t2" would change \("captionOf"\)/, 't2')
    // A wire to a frame that does not exist.
    refused(a, [{ op: 'add', stack: 'wire', record: { id: 'w2', fromFrameId: 'f2', fromEdge: 'top', toFrameId: 'gone', toEdge: 'top' }, after: 'w1' }], null, /wire "w2" would be dropped/, 'w2')
    // A value outside its limits: the loader refuses the whole board.
    refused(a, [{ op: 'set', stack: 'object', id: 'i2', set: { scaleX: 0 }, was: { set: { scaleX: 0.5 } } }], null, /the loader would refuse item "i2"/, 'i2')
    refused(a, [{ op: 'set', stack: 'frame', id: 'f2', set: { width: -5 }, was: { set: { width: 200 } } }], null, /the loader would refuse frame "f2"/, 'f2')
    // A text whose words and blocks disagree.
    refused(a, [{ op: 'set', stack: 'object', id: 't2', set: { text: 'something else' }, was: { set: { text: item(a, 't2').text } } }], null, /item "t2"/, 't2')
    // A link to a frame that does not exist, and a blank title.
    refused(a, [{ op: 'set', stack: 'object', id: 't1', set: { spans: [{ start: 0, end: 3, link: 'gone' }] }, was: { set: { spans: item(a, 't1').spans } } }], null, /item "t1" would change \("spans"\)/, 't1')
    refused(a, [{ op: 'board', title: { to: '   ', was: 'Moodboard' } }], null, /the title would read back as "Untitled board"/)
  })

  it('checks only the board a list gives, not the boards in between (rule 15)', () => {
    const ops: Op[] = [
      { op: 'set', stack: 'object', id: 't2', set: { frameId: 'f3' }, was: { unset: ['frameId'] } },
      { op: 'add', stack: 'frame', record: { id: 'f3', name: 'Late', left: 0, top: 0, width: 10, height: 10 }, after: 'f2' },
    ]
    const result = applyOpsChecked(a, ops)
    expect(result.ok).toBe(true)
    expect(result.ok && item(result.board, 't2').frameId).toBe('f3')
  })

  /** Never throws for a bad list: refused at `index` with a readable reason, the board unchanged. Neither list nor board is cloned or frozen (some of these lists cannot be). */
  function refusedWithoutThrowing(board: BoardState, ops: unknown, index: number | null, words: RegExp) {
    const before = structuredClone(board)
    const result = applyOpsChecked(board, ops as Op[])
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.index).toBe(index)
    expect(result.reason).toMatch(words)
    expect(valuesEqual(board, before)).toBe(true)
    if (index !== null) {
      let thrown: unknown
      try {
        applyOps(board, ops as Op[])
      } catch (e) {
        thrown = e
      }
      expect(thrown).toBeInstanceOf(OpError)
      expect((thrown as OpError).index).toBe(index)
    }
  }

  it('refuses a list that is not a list, without throwing', () => {
    refusedWithoutThrowing(a, null, null, /is not a list/)
    refusedWithoutThrowing(a, { 0: okMove, length: 1 }, null, /is not a list/)
  })

  it('refuses a value nested 20,000 deep at the operation that holds it, without throwing', () => {
    const deep: unknown = JSON.parse(`${'['.repeat(20_000)}${']'.repeat(20_000)}`)
    const ops = [okMove, { op: 'set', stack: 'object', id: 't2', set: { blocks: deep }, was: { set: { blocks: item(a, 't2').blocks } } }]
    refusedWithoutThrowing(a, ops, 1, /^operation: it holds a value nested too deep, or one that contains itself$/)
  })

  it('refuses a value that contains itself at the operation that holds it, without throwing', () => {
    const cycle: Record<string, unknown> = { x: 0, y: 0, width: 10, height: 10 }
    cycle.self = cycle
    const ops = [okMove, { op: 'set', stack: 'object', id: 'i2', set: { crop: cycle }, was: { set: { crop: item<ImageRecord>(a, 'i2').crop } } }]
    refusedWithoutThrowing(a, ops, 1, /^operation: it holds a value nested too deep, or one that contains itself$/)
  })

  it('refuses an operation whose kind or stack cannot be turned into words, without throwing', () => {
    const hostile = { toString: () => { throw new Error('no words here') } }
    refusedWithoutThrowing(a, [okMove, { op: hostile }], 1, /^operation: it holds a value that cannot be read \(no words here\)$/)
    refusedWithoutThrowing(a, [{ ...okMove, stack: hostile }], 0, /^operation: it holds a value that cannot be read/)
  })

  // `JSON.parse` makes `__proto__` an ordinary own key, as a list sent from elsewhere would hold it.
  const bare: BoardState = { title: 'Board', frames: [], objects: [] }
  const PROTO_REASON = /^operation: it holds a field named "__proto__", which no record has$/

  it('refuses an add whose record holds a key named __proto__, at its index', () => {
    const ops: unknown = JSON.parse('[{"op":"add","stack":"object","after":null,"record":{"id":"example","type":"image","assetId":"asset","left":0,"top":0,"angle":0,"scaleX":1,"scaleY":1,"__proto__":{"frameId":"missing"}}}]')
    refusedWithoutThrowing(bare, ops, 0, PROTO_REASON)
  })

  it('refuses a set that gives a field named __proto__, at its index', () => {
    const ops: unknown = JSON.parse('[{"op":"set","stack":"object","id":"i2","set":{"left":1},"was":{"set":{"left":900}}},{"op":"set","stack":"object","id":"i2","set":{"__proto__":{"frameId":"missing"}},"was":{"unset":["__proto__"]}}]')
    refusedWithoutThrowing(a, ops, 1, PROTO_REASON)
  })

  it('refuses a value that holds a key named __proto__ one level down, at its index', () => {
    const ops: unknown = JSON.parse('[{"op":"set","stack":"object","id":"i2","set":{"crop":{"x":0,"y":0,"width":5,"height":5,"__proto__":{"frameId":"missing"}}},"was":{"set":{"crop":{"x":0,"y":0,"width":50,"height":40}}}}]')
    refusedWithoutThrowing(a, ops, 0, PROTO_REASON)
  })

  it('refuses a board operation whose appearance holds a key named __proto__, at its index', () => {
    const ops: unknown = JSON.parse('[{"op":"board","title":{"to":"New","was":"Moodboard"}},{"op":"board","appearance":{"to":{"style":{"background":"#222222","pattern":"grid","patternColor":"#444444"},"__proto__":{"presets":[]}},"was":null}}]')
    refusedWithoutThrowing(a, ops, 1, PROTO_REASON)
  })

  it('gives every record of an accepted board, and every value in it, the plain object prototype', () => {
    const plain = (v: unknown): boolean => (Array.isArray(v) ? v.every(plain) : v && typeof v === 'object' ? Object.getPrototypeOf(v) === Object.prototype && Object.values(v).every(plain) : true)
    const ops: unknown = JSON.parse('[{"op":"add","stack":"object","after":null,"record":{"id":"example","type":"image","assetId":"asset","left":0,"top":0,"angle":0,"scaleX":1,"scaleY":1,"crop":{"x":0,"y":0,"width":5,"height":5}}},{"op":"set","stack":"object","id":"example","set":{"left":4},"was":{"set":{"left":0}}}]')
    const result = applyOpsChecked(bare, ops as Op[])
    expect(result.ok).toBe(true)
    if (!result.ok) return
    for (const record of result.board.objects) expect(Object.getPrototypeOf(record)).toBe(Object.prototype)
    expect(plain(result.board)).toBe(true)
  })

  it('copies a key named __proto__ as a key, never as a prototype, in diffBoards and invertOps', () => {
    // No board the app loads holds such a key (the loader builds every record from named fields); this checks the copy itself.
    const odd = JSON.parse('{"id":"example","type":"image","assetId":"asset","left":0,"top":0,"angle":0,"scaleX":1,"scaleY":1,"__proto__":{"frameId":"missing"}}') as ImageRecord
    const changed = JSON.parse('{"id":"example","type":"image","assetId":"asset","left":0,"top":0,"angle":0,"scaleX":1,"scaleY":1,"__proto__":{"frameId":"other"}}') as ImageRecord
    const added = diffBoards(bare, { ...bare, objects: [odd] })
    const set = diffBoards({ ...bare, objects: [odd] }, { ...bare, objects: [changed] })
    const record = (added[0] as unknown as { record: Record<string, unknown> }).record
    expect(Object.getPrototypeOf(record)).toBe(Object.prototype)
    expect(Object.keys(record)).toContain('__proto__')
    expect(record.frameId).toBeUndefined()
    const fieldsOf = set[0] as { set: object; was: { set: object } }
    expect(Object.getPrototypeOf(fieldsOf.set)).toBe(Object.prototype)
    expect(Object.getPrototypeOf(fieldsOf.was.set)).toBe(Object.prototype)
    expect(Object.keys(fieldsOf.set)).toEqual(['__proto__'])
    const back = invertOps(added)[0] as unknown as { was: { record: Record<string, unknown> } }
    expect(Object.getPrototypeOf(back.was.record)).toBe(Object.prototype)
    expect(Object.keys(back.was.record)).toContain('__proto__')
    // Such a list is then refused, like any other that holds the key.
    expect(applyOpsChecked(bare, added)).toMatchObject({ ok: false, index: 0 })
  })

  it('refuses a board that holds an id twice instead of throwing', () => {
    const twice = edit(a, (x) => x.objects.push({ ...item(x, 't1') }))
    expect(applyOpsChecked(twice, [])).toEqual({ ok: false, index: null, recordId: 't1', reason: 'the id "t1" is used twice on the board' })
  })

  it('leaves out wires and appearance when there are none, and keeps no view', () => {
    const out = applyOps({ ...a, appearance: { style: { background: '#222222', pattern: 'grid', patternColor: '#444444' } } }, [
      { op: 'remove', stack: 'wire', id: 'w1', was: { record: a.wires![0]!, after: null } },
      { op: 'board', appearance: { to: null, was: { style: { background: '#222222', pattern: 'grid', patternColor: '#444444' } } } },
    ])
    expect(Object.keys(out)).toEqual(['frames', 'objects', 'title'])
  })
})

describe('invertOps', () => {
  it('turns every kind of operation around and reverses the list (rules 5, 9)', () => {
    const ops: Op[] = [
      { op: 'board', title: { to: 'B', was: 'A' } },
      { op: 'remove', stack: 'object', id: 'x', was: { record: { id: 'x', type: 'image', assetId: 'a', left: 0, top: 0, angle: 0, scaleX: 1, scaleY: 1 }, after: 'w' } },
      { op: 'set', stack: 'frame', id: 'f', set: { name: 'N' }, unset: ['locked'], was: { set: { name: 'M', locked: true } } },
      { op: 'restack', stack: 'wire', id: 'w1', after: null, was: { after: 'w0' } },
      { op: 'add', stack: 'frame', record: { id: 'g', name: 'G', left: 0, top: 0, width: 1, height: 1 }, after: 'f' },
    ]
    expect(invertOps(ops)).toEqual([
      { op: 'remove', stack: 'frame', id: 'g', was: { record: { id: 'g', name: 'G', left: 0, top: 0, width: 1, height: 1 }, after: 'f' } },
      { op: 'restack', stack: 'wire', id: 'w1', after: 'w0', was: { after: null } },
      { op: 'set', stack: 'frame', id: 'f', set: { name: 'M', locked: true }, was: { set: { name: 'N' }, unset: ['locked'] } },
      { op: 'add', stack: 'object', record: { id: 'x', type: 'image', assetId: 'a', left: 0, top: 0, angle: 0, scaleX: 1, scaleY: 1 }, after: 'w' },
      { op: 'board', title: { to: 'A', was: 'B' } },
    ])
    expect(invertOps(invertOps(ops))).toEqual(ops)
  })
})
