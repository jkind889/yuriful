// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { parseDoc, serializeDoc } from '../model/doc.ts'
import { applyOps, diffBoards, invertOps } from '../model/ops.ts'
import type { BoardState, Op } from '../model/ops.ts'
import {
  APPEARANCE_BLUE,
  APPEARANCE_WARM,
  boardStateEqual as exactBoardStateEqual,
  clone,
  makeBlocksText,
  makeBoard,
  makeCaption,
  makeCompactText,
  makeFrame,
  makeFullBoard,
  makeImage,
  makeWire,
  toBoardDoc,
} from '../model/opsRules.testkit.ts'
import { stripItemCodes } from '../model/itemCodes.ts'
import { DEFAULT_TITLE } from '../model/types.ts'
import type { BoardDoc, SaveState, StoredAsset } from '../model/types.ts'
import { Autosaver, CONFLICT_MESSAGE, NEWER_BUILD_MESSAGE } from './autosave.ts'
import { ABSENT, BoardConflictError, MissingAssetError, NewerBoardError, StorageBusyError, UnstorableBoardError } from './boardStore.ts'
import type { AssetBytes, BoardStore, OpEntry, RevisionToken } from './boardStore.ts'

/**
 * Boards equal besides the label codes a save gives (rule L3 of the Slice 6 plan, tested in
 * `src/model/itemCodes.rules.test.ts`): the fixtures here have none. The store's own rule 18 checks stay exact.
 */
const boardStateEqual = (a: BoardState, b: BoardState): boolean => exactBoardStateEqual(stripItemCodes(a), stripItemCodes(b))
/** The operations besides those that only give a record its code. */
const besideCodes = (ops: readonly Op[]): Op[] => ops.filter((op) => !(op.op === 'set' && [...Object.keys(op.set ?? {}), ...(op.unset ?? [])].every((k) => k === 'code')))

const STORED: RevisionToken = { kind: 'rev', rev: 'stored' }
const LEGACY: RevisionToken = { kind: 'legacy', updatedAt: 100, docJson: '{"version":1}' }
const EMPTY_BOARD: BoardState = { title: DEFAULT_TITLE, frames: [], objects: [] }

function tokenKey(token: RevisionToken): string {
  if (token.kind === 'absent') return 'absent'
  if (token.kind === 'rev') return `rev:${token.rev}`
  return `legacy:${token.updatedAt}:${token.docJson}`
}

interface RecordedCall {
  doc: BoardDoc
  expected: RevisionToken
  bytes: AssetBytes
  entry: OpEntry | undefined
  ok: boolean
  rev?: RevisionToken
  error?: Error
}

interface RecordedSave {
  doc: BoardDoc
  expected: RevisionToken
  bytes: AssetBytes
  entry: OpEntry | undefined
  rev: RevisionToken
}

function setup() {
  const boardsByRev = new Map<string, BoardState>([[tokenKey(ABSENT), clone(EMPTY_BOARD)]])
  const calls: RecordedCall[] = []
  const saves: RecordedSave[] = []
  const entries: OpEntry[] = []
  const statuses: SaveState[] = []
  const conflicts: string[] = []
  const timers: Array<{ fn: () => void; ms: number; live: boolean }> = []
  const session = new Map<string, StoredAsset>()
  const gate = { fail: null as Error | null, hold: null as Promise<void> | null, attempts: 0 }

  let clock = 1000
  let currentDoc: BoardDoc = toBoardDoc(EMPTY_BOARD)
  let getDocCalls = 0
  let getDocOverride: (() => BoardDoc) | null = null

  const store: BoardStore = {
    load: async () => null,
    pruneAssets: async () => {},
    save: async (doc, expected, bytes, entry) => {
      gate.attempts++
      const snapDoc = clone(doc)
      const snapEntry = entry ? clone(entry) : undefined
      if (gate.hold) await gate.hold
      if (gate.fail) {
        const err = gate.fail
        calls.push({ doc: snapDoc, expected, bytes, entry: snapEntry, ok: false, error: err })
        throw err
      }
      const rev: RevisionToken = { kind: 'rev', rev: `r${saves.length + 1}` }
      if (snapEntry !== undefined) {
        // Rule 18 store invariant: every committed entry replays from its base revision to the saved board and reverses back.
        expect(snapEntry.ops.length, 'committed entry must not be empty').toBeGreaterThan(0)
        const baseBoard = boardsByRev.get(tokenKey(snapEntry.base))
        expect(baseBoard, `store knows board at entry.base (${tokenKey(snapEntry.base)})`).toBeDefined()
        const applied = applyOps(clone(baseBoard!), snapEntry.ops)
        expect(exactBoardStateEqual(applied, snapDoc), 'rule 18: applyOps(boardAt(entry.base), entry.ops) equals saved board').toBe(true)
        const readBack = parseDoc(serializeDoc(snapDoc))
        expect(readBack, 'rule 18: saved board reads back via parseDoc').not.toBeNull()
        expect(exactBoardStateEqual(applied, readBack!), 'rule 18: applied board equals stored read-back').toBe(true)
        const reversed = applyOps(clone(snapDoc), invertOps(snapEntry.ops))
        expect(exactBoardStateEqual(reversed, baseBoard!), 'rule 18: invertOps restores boardAt(entry.base)').toBe(true)
        entries.push(snapEntry)
      }
      boardsByRev.set(tokenKey(rev), snapDoc)
      saves.push({ doc: snapDoc, expected, bytes, entry: snapEntry, rev })
      calls.push({ doc: snapDoc, expected, bytes, entry: snapEntry, ok: true, rev })
      return rev
    },
  }

  const saver = new Autosaver({
    store,
    getDoc: () => {
      getDocCalls++
      return getDocOverride ? getDocOverride() : clone(currentDoc)
    },
    bytes: (id) => session.get(id),
    onStatus: (s) => statuses.push(s),
    onConflict: (m) => conflicts.push(m),
    now: () => clock,
    setTimer: (fn, ms) => {
      const t = { fn, ms, live: true }
      timers.push(t)
      return t
    },
    clearTimer: (h) => {
      ;(h as (typeof timers)[number]).live = false
    },
  })

  const load = (token: RevisionToken, board?: BoardState) => {
    const state = clone(board ?? EMPTY_BOARD)
    boardsByRev.set(tokenKey(token), state)
    currentDoc = toBoardDoc(state)
    if (board === undefined) saver.markLoaded(token)
    else saver.markLoaded(token, clone(board))
  }

  const setDoc = (doc: BoardDoc) => {
    currentDoc = clone(doc)
  }

  const setBoard = (state: BoardState) => {
    currentDoc = toBoardDoc(clone(state))
  }

  const fireTimers = () => {
    for (const t of timers.filter((x) => x.live)) {
      t.live = false
      t.fn()
    }
  }

  const settle = () => new Promise<void>((r) => setTimeout(r, 0))

  const fire = async () => {
    fireTimers()
    await settle()
  }

  const holdNext = () => {
    let release!: () => void
    gate.hold = new Promise<void>((r) => {
      release = () => {
        gate.hold = null
        r()
      }
    })
    return { release }
  }

  return {
    saver,
    calls,
    saves,
    entries,
    statuses,
    conflicts,
    timers,
    session,
    gate,
    boardsByRev,
    load,
    setDoc,
    setBoard,
    setClock: (ms: number) => {
      clock = ms
    },
    setGetDocOverride: (fn: (() => BoardDoc) | null) => {
      getDocOverride = fn
    },
    getDocCalls: () => getDocCalls,
    fireTimers,
    settle,
    fire,
    holdNext,
  }
}

// ============================================================================================
// Rules 17 to 27 & Second grid ("Saves against entries")
// ============================================================================================

describe('rule 17: each successful save produces one entry with ops, author, at, and base', () => {
  it('produces one entry per successful save with author person, clock time, and base revision', async () => {
    const a = setup()
    const b0 = makeBoard({ title: 'Draft', frames: [makeFrame('f1')], objects: [makeImage('i1', { frameId: 'f1' })] })
    a.load(STORED, b0)

    a.setClock(2500)
    const b1 = clone(b0)
    b1.frames[0]!.left += 30
    b1.objects.push(makeCompactText('t1', { frameId: 'f1' }))
    a.setBoard(b1)
    a.saver.markDirty()
    await a.fire()

    expect(a.saves).toHaveLength(1)
    expect(a.entries).toHaveLength(1)
    const e1 = a.entries[0]!
    expect(e1.author).toEqual({ kind: 'person', device: '' }) // the tab does not know its device; the vault names it (Slice 2, rule 22)
    expect(e1.at).toBe(2500)
    expect(e1.base).toEqual(STORED)
    expect(e1.ops.some((o) => o.op === 'set' && o.stack === 'frame' && o.id === 'f1')).toBe(true)
    expect(e1.ops.some((o) => o.op === 'add' && o.stack === 'object' && o.record.id === 't1')).toBe(true)

    a.setClock(4100)
    const b2 = clone(b1)
    const t = b2.objects.find((o) => o.id === 't1')!
    if (t.type === 'text') t.text = 'Updated note'
    a.setBoard(b2)
    a.saver.markDirty()
    await a.fire()

    expect(a.saves).toHaveLength(2)
    expect(a.entries).toHaveLength(2)
    const e2 = a.entries[1]!
    expect(e2.author).toEqual({ kind: 'person', device: '' })
    expect(e2.at).toBe(4100)
    expect(e2.base).toEqual({ kind: 'rev', rev: 'r1' })
    expect(e2.ops).toHaveLength(1)
    expect(e2.ops[0]).toMatchObject({ op: 'set', stack: 'object', id: 't1', set: { text: 'Updated note' } })
  })

  it('stamps entry.at when the save starts and preserves a legacy revision token as base', async () => {
    const a = setup()
    const b0 = makeBoard({ objects: [makeImage('i1')] })
    a.load(LEGACY, b0)

    a.setClock(5000)
    const b1 = clone(b0)
    b1.objects[0]!.left += 50
    a.setBoard(b1)
    const held = a.holdNext()
    a.saver.markDirty()
    a.fireTimers()

    a.setClock(6200)
    held.release()
    await a.saver.flush()

    expect(a.entries).toHaveLength(1)
    expect(a.entries[0]!.at).toBe(5000)
    expect(a.entries[0]!.base).toEqual(LEGACY)
    expect(a.saver.state).toEqual({ kind: 'saved', at: 6200 })
  })
})

describe('rule 18: applying an entry reproduces the stored board and its inverse restores the base', () => {
  it('replays forward to the parseDoc read-back and backward to the base across frames, items, wires, title and appearance', async () => {
    const a = setup()
    const b0 = makeFullBoard()
    a.load(STORED, b0)

    const b1 = clone(b0)
    b1.frames.push(makeFrame('f4', { left: 920 }))
    b1.objects.push(makeBlocksText('b2', [{ type: 'codeBlock', text: 'const x = 1' }], { frameId: 'f4' }))
    b1.wires!.push(makeWire('w3', 'f3', 'f4', { arrow: true }))
    a.setBoard(b1)
    a.saver.markDirty()
    await a.fire()

    const b2 = clone(b1)
    b2.title = 'Revisited Spread'
    b2.appearance = APPEARANCE_BLUE
    b2.objects = b2.objects.filter((o) => o.id !== 'c1')
    a.setBoard(b2)
    a.saver.markDirty()
    await a.fire()

    expect(a.entries).toHaveLength(2)
    // Store invariant already checked each save; verify chain from STORED -> r1 -> r2 directly.
    const after1 = applyOps(clone(b0), a.entries[0]!.ops)
    expect(boardStateEqual(after1, parseDoc(serializeDoc(a.saves[0]!.doc))!)).toBe(true)
    const after2 = applyOps(after1, a.entries[1]!.ops)
    expect(boardStateEqual(after2, parseDoc(serializeDoc(a.saves[1]!.doc))!)).toBe(true)
    const back1 = applyOps(after2, invertOps(a.entries[1]!.ops))
    expect(boardStateEqual(back1, b1)).toBe(true)
    const back0 = applyOps(back1, invertOps(a.entries[0]!.ops))
    expect(boardStateEqual(back0, b0)).toBe(true)
  })
})

describe('rule 19: failed saves produce no entry and the next successful save covers everything', () => {
  it('storage error then retry(): no entry for the failure, one entry on retry with base unchanged', async () => {
    const a = setup()
    const b0 = makeBoard({ objects: [makeCompactText('t1')] })
    a.load(STORED, b0)

    const b1 = clone(b0)
    b1.objects[0]!.left += 45
    a.setBoard(b1)
    a.gate.fail = new Error('quota exceeded')
    a.saver.markDirty()
    await a.fire()

    expect(a.saves).toHaveLength(0)
    expect(a.entries).toHaveLength(0)
    expect(a.gate.attempts).toBe(1)

    a.gate.fail = null
    await a.saver.retry()

    expect(a.saves).toHaveLength(1)
    expect(a.entries).toHaveLength(1)
    expect(a.entries[0]!.base).toEqual(STORED)
    expect(a.saves[0]!.expected).toEqual(STORED)
    expect(a.entries[0]!.ops).toHaveLength(1)
  })

  it('several failures in a row with changes between each, then a success: one entry covers all changes, none missing and none twice', async () => {
    const a = setup()
    const b0 = makeBoard({ frames: [makeFrame('f1')], objects: [makeImage('i1', { frameId: 'f1' })] })
    a.load(STORED, b0)

    a.gate.fail = new Error('disk full')
    const b1 = clone(b0)
    b1.frames[0]!.name = 'Cover v2'
    a.setBoard(b1)
    a.saver.markDirty()
    await a.fire()

    const b2 = clone(b1)
    b2.objects.push(makeCompactText('t2', { frameId: 'f1' }))
    a.setBoard(b2)
    a.saver.markDirty()
    await a.fire()

    const b3 = clone(b2)
    b3.objects[0]!.left += 100
    a.setBoard(b3)
    a.saver.markDirty()
    await a.fire()

    expect(a.saves).toHaveLength(0)
    expect(a.entries).toHaveLength(0)
    expect(a.gate.attempts).toBe(3)

    a.gate.fail = null
    await a.saver.retry()

    expect(a.saves).toHaveLength(1)
    expect(a.entries).toHaveLength(1)
    const entry = a.entries[0]!
    expect(entry.base).toEqual(STORED)
    // Exactly one op per changed/added record (f1 rename, i1 move, t2 add): nothing missing, nothing duplicated.
    expect(entry.ops).toHaveLength(3)
    expect(entry.ops.filter((o) => o.op === 'set' && o.id === 'f1')).toHaveLength(1)
    expect(entry.ops.filter((o) => o.op === 'set' && o.id === 'i1')).toHaveLength(1)
    expect(entry.ops.filter((o) => o.op === 'add' && o.record.id === 't2')).toHaveLength(1)
  })

  it('UnstorableBoardError produces no entry; the next good save covers everything since the last success', async () => {
    const a = setup()
    const b0 = makeBoard({ objects: [makeCompactText('t1', { text: 'Short' })] })
    a.load(STORED, b0)

    const bTooLong = clone(b0)
    if (bTooLong.objects[0]!.type === 'text') bTooLong.objects[0]!.text = 'Oversized draft'
    bTooLong.objects.push(makeImage('i2'))
    a.setBoard(bTooLong)
    a.gate.fail = new UnstorableBoardError()
    a.saver.markDirty()
    await a.fire()

    expect(a.saves).toHaveLength(0)
    expect(a.entries).toHaveLength(0)

    // User shortens the text (keeping i2); the next save succeeds and covers everything since STORED.
    a.gate.fail = null
    const bFixed = clone(bTooLong)
    if (bFixed.objects[0]!.type === 'text') bFixed.objects[0]!.text = 'Trimmed'
    a.setBoard(bFixed)
    a.saver.markDirty()
    await a.fire()

    expect(a.saves).toHaveLength(1)
    expect(a.entries).toHaveLength(1)
    expect(a.entries[0]!.base).toEqual(STORED)
    expect(a.entries[0]!.ops).toHaveLength(2)
  })

  it('MissingAssetError and StorageBusyError produce no entry; the next good save covers everything', async () => {
    for (const err of [new MissingAssetError(), new StorageBusyError()]) {
      const a = setup()
      const b0 = makeBoard({ objects: [makeCompactText('t1')] })
      a.load(STORED, b0)

      const b1 = clone(b0)
      b1.objects.push(makeImage('i1'))
      a.setBoard(b1)
      a.gate.fail = err
      a.saver.markDirty()
      await a.fire()

      expect(a.saves, err.name).toHaveLength(0)
      expect(a.entries, err.name).toHaveLength(0)

      a.gate.fail = null
      await a.saver.retry()

      expect(a.saves, err.name).toHaveLength(1)
      expect(a.entries, err.name).toHaveLength(1)
      expect(a.entries[0]!.base, err.name).toEqual(STORED)
      expect(besideCodes(a.entries[0]!.ops), err.name).toHaveLength(1)
    }
  })
})

describe('rule 20: conflict or newer-build refusal produces no entry and stops saving for good', () => {
  it('BoardConflictError produces no entry and blocks all later saves and entries', async () => {
    const a = setup()
    const b0 = makeBoard({ objects: [makeImage('i1')] })
    a.load(STORED, b0)

    const b1 = clone(b0)
    b1.objects[0]!.left += 20
    a.setBoard(b1)
    a.gate.fail = new BoardConflictError()
    a.saver.markDirty()
    await a.fire()

    expect(a.saves).toHaveLength(0)
    expect(a.entries).toHaveLength(0)
    expect(a.gate.attempts).toBe(1)

    a.gate.fail = null
    const b2 = clone(b1)
    b2.objects.push(makeCompactText('t2'))
    a.setBoard(b2)
    a.saver.markDirty()
    await a.saver.retry()
    await a.saver.flush()
    a.fireTimers()
    await a.saver.flush()

    expect(a.gate.attempts).toBe(1)
    expect(a.saves).toHaveLength(0)
    expect(a.entries).toHaveLength(0)
  })

  it('NewerBoardError produces no entry and blocks all later saves and entries', async () => {
    const a = setup()
    const b0 = makeBoard({ objects: [makeImage('i1')] })
    a.load(STORED, b0)

    const b1 = clone(b0)
    b1.objects[0]!.top += 35
    a.setBoard(b1)
    a.gate.fail = new NewerBoardError()
    a.saver.markDirty()
    await a.fire()

    expect(a.saves).toHaveLength(0)
    expect(a.entries).toHaveLength(0)
    expect(a.gate.attempts).toBe(1)

    a.gate.fail = null
    a.saver.markDirty()
    await a.saver.retry()
    await a.saver.flush()

    expect(a.gate.attempts).toBe(1)
    expect(a.saves).toHaveLength(0)
    expect(a.entries).toHaveLength(0)
  })
})

describe('rule 21: an entry holds exactly what the save holds', () => {
  it('calls getDoc exactly once per save and builds the entry from that exact board', async () => {
    const a = setup()
    const b0 = makeBoard({ objects: [makeCompactText('t1', { text: 'Initial' })] })
    a.load(STORED, b0)

    const bFirst = clone(b0)
    if (bFirst.objects[0]!.type === 'text') bFirst.objects[0]!.text = 'Words so far'
    const bSecond = clone(b0)
    if (bSecond.objects[0]!.type === 'text') bSecond.objects[0]!.text = 'Different second call'

    let calls = 0
    a.setGetDocOverride(() => (++calls === 1 ? toBoardDoc(bFirst) : toBoardDoc(bSecond)))
    a.saver.markDirty()
    await a.fire()

    expect(a.getDocCalls()).toBe(1)
    expect(a.saves).toHaveLength(1)
    expect(a.entries).toHaveLength(1)
    expect(boardStateEqual(a.saves[0]!.doc, bFirst)).toBe(true)
    expect(boardStateEqual(applyOps(clone(b0), a.entries[0]!.ops), bFirst)).toBe(true)
  })

  it('change marked dirty while a save is in flight: first entry holds what first save saved, second holds the rest from r1', async () => {
    const a = setup()
    const b0 = makeBoard({ frames: [makeFrame('f1')], objects: [makeImage('i1', { frameId: 'f1' })] })
    a.load(STORED, b0)

    const b1 = clone(b0)
    b1.objects[0]!.left += 40
    a.setBoard(b1)
    const held = a.holdNext()
    a.saver.markDirty()
    a.fireTimers()
    expect(a.saver.state.kind).toBe('saving')

    // Change while the first save is in flight.
    const b2 = clone(b1)
    b2.objects.push(makeCompactText('t2', { frameId: 'f1' }))
    a.setBoard(b2)
    a.saver.markDirty()

    held.release()
    await a.settle()
    await a.fire()

    expect(a.saves).toHaveLength(2)
    expect(a.entries).toHaveLength(2)
    expect(a.getDocCalls()).toBe(2)

    expect(a.saves[0]!.expected).toEqual(STORED)
    expect(a.entries[0]!.base).toEqual(STORED)
    expect(boardStateEqual(applyOps(clone(b0), a.entries[0]!.ops), b1)).toBe(true)

    expect(a.saves[1]!.expected).toEqual({ kind: 'rev', rev: 'r1' })
    expect(a.entries[1]!.base).toEqual({ kind: 'rev', rev: 'r1' })
    expect(boardStateEqual(applyOps(clone(b1), a.entries[1]!.ops), b2)).toBe(true)
  })
})

describe('rule 22: undo and redo are changes like any other', () => {
  it('undo straight after a save, then save: the second entry reverses the first in effect', async () => {
    const a = setup()
    const b0 = makeFullBoard()
    a.load(STORED, b0)

    const b1 = clone(b0)
    b1.frames[0]!.left += 60
    b1.objects.push(makeCompactText('tNew', { frameId: 'f1' }))
    a.setBoard(b1)
    a.saver.markDirty()
    await a.fire()

    // Undo straight back to b0 and save again.
    a.setBoard(b0)
    a.saver.markDirty()
    await a.fire()

    expect(a.entries).toHaveLength(2)
    const [e1, e2] = a.entries as [OpEntry, OpEntry]
    expect(e2.base).toEqual({ kind: 'rev', rev: 'r1' })
    const viaEntry2 = applyOps(clone(a.saves[0]!.doc), e2.ops) // the board as stored, with the codes the save gave it
    const viaInvert1 = applyOps(clone(a.saves[0]!.doc), invertOps(e1.ops))
    expect(boardStateEqual(viaEntry2, viaInvert1)).toBe(true)
    expect(boardStateEqual(viaEntry2, b0)).toBe(true)
    expect(boardStateEqual(applyOps(clone(a.saves[1]!.doc), invertOps(e2.ops)), b1)).toBe(true)
  })

  it('multiple undo steps before a save produce one entry covering them all, and redo records its own entry', async () => {
    const a = setup()
    const b0 = makeBoard({ objects: [makeImage('i1')] })
    const b2 = clone(b0)
    b2.objects[0]!.left += 80
    b2.objects.push(makeCompactText('t1'), makeCompactText('t2'))
    a.load(STORED, b2)

    // Two undo steps happen before the debounce fires: board goes back to b0.
    a.setBoard(b0)
    a.saver.markDirty()
    await a.fire()

    expect(a.entries).toHaveLength(1)
    expect(a.entries[0]!.base).toEqual(STORED)
    expect(boardStateEqual(applyOps(clone(b2), a.entries[0]!.ops), b0)).toBe(true)

    // Redo back to b2 and save.
    a.setBoard(b2)
    a.saver.markDirty()
    await a.fire()

    expect(a.entries).toHaveLength(2)
    expect(a.entries[1]!.base).toEqual({ kind: 'rev', rev: 'r1' })
    expect(boardStateEqual(applyOps(clone(b0), a.entries[1]!.ops), b2)).toBe(true)
  })
})

describe('rule 23: view-only saves and loading produce no entry', () => {
  it('loading a board with nothing changed produces no save and no entry', async () => {
    const a = setup()
    a.load(STORED, makeFullBoard())
    await a.saver.flush()
    await a.saver.retry()
    expect(a.saves).toHaveLength(0)
    expect(a.entries).toHaveLength(0)

    const b = setup()
    b.load(ABSENT)
    await b.saver.flush()
    await b.saver.retry()
    expect(b.saves).toHaveLength(0)
    expect(b.entries).toHaveLength(0)
  })

  it('only the view changed saves as today with no entry', async () => {
    const a = setup()
    const b0 = makeFullBoard()
    a.load(STORED, b0)

    a.setDoc(toBoardDoc(b0, { zoom: 2.25, panX: -180, panY: 95 }))
    a.saver.markDirty()
    await a.fire()

    expect(a.saves).toHaveLength(1)
    expect(a.saves[0]!.doc.viewport).toEqual({ zoom: 2.25, panX: -180, panY: 95 })
    expect(a.saves[0]!.entry).toBeUndefined()
    expect(a.entries).toHaveLength(0)
    expect(a.saver.state.kind).toBe('saved')
  })

  it('a real change after a view-only save produces an entry starting from the view-only save revision', async () => {
    const a = setup()
    const b0 = makeBoard({ objects: [makeImage('i1')] })
    a.load(STORED, b0)

    a.setDoc(toBoardDoc(b0, { zoom: 1.5, panX: 40, panY: -20 }))
    a.saver.markDirty()
    await a.fire()
    expect(a.saves).toHaveLength(1)
    expect(a.saves[0]!.entry).toBeUndefined()

    const b1 = clone(b0)
    b1.objects[0]!.left += 15
    a.setDoc(toBoardDoc(b1, { zoom: 1.5, panX: 40, panY: -20 }))
    a.saver.markDirty()
    await a.fire()

    expect(a.saves).toHaveLength(2)
    expect(a.entries).toHaveLength(1)
    expect(a.entries[0]!.base).toEqual({ kind: 'rev', rev: 'r1' })
    expect(boardStateEqual(applyOps(clone(b0), a.entries[0]!.ops), b1)).toBe(true)
  })
})

describe('rule 24: first save of a new board produces an entry adding everything on it', () => {
  it('markLoaded(ABSENT) then first save with DEFAULT_TITLE adds every record and omits a title op', async () => {
    const a = setup()
    a.load(ABSENT)

    const f1 = makeFrame('f1')
    const f2 = makeFrame('f2', { left: 520 })
    const i1 = makeImage('i1', { frameId: 'f1' })
    const t1 = makeCompactText('t1', { frameId: 'f1' })
    const b1 = makeBlocksText('b1', undefined, { frameId: 'f2' })
    const c1 = makeCaption('c1', 'i1', { frameId: 'f1' })
    const w1 = makeWire('w1', 'f1', 'f2')
    const initial = makeBoard({ title: DEFAULT_TITLE, frames: [f1, f2], objects: [i1, t1, b1, c1], wires: [w1] })
    a.setBoard(initial)
    a.saver.markDirty()
    await a.fire()

    expect(a.saves).toHaveLength(1)
    expect(a.saves[0]!.expected).toEqual(ABSENT)
    expect(a.entries).toHaveLength(1)
    const entry = a.entries[0]!
    expect(entry.base).toEqual(ABSENT)
    expect(entry.ops).toHaveLength(7)
    expect(entry.ops.every((o) => o.op === 'add')).toBe(true)
    expect(entry.ops.some((o) => o.op === 'board')).toBe(false)
  })

  it('markLoaded(ABSENT) then first save with non-default title and appearance records both alongside the adds', async () => {
    const a = setup()
    a.load(ABSENT)

    const initial = makeBoard({
      title: 'My New Zine',
      frames: [makeFrame('f1')],
      objects: [makeImage('i1', { frameId: 'f1' })],
      appearance: APPEARANCE_WARM,
    })
    a.setBoard(initial)
    a.saver.markDirty()
    await a.fire()

    expect(a.entries).toHaveLength(1)
    const entry = a.entries[0]!
    expect(entry.base).toEqual(ABSENT)
    expect(entry.ops.filter((o) => o.op === 'add')).toHaveLength(2)
    const boardOps = entry.ops.filter((o) => o.op === 'board')
    expect(boardOps.length).toBeGreaterThanOrEqual(1)
    expect(boardOps.some((o) => o.title?.was === DEFAULT_TITLE && o.title.to === 'My New Zine')).toBe(true)
    expect(boardOps.some((o) => o.appearance?.was === null)).toBe(true)
  })
})

describe('rule 25: a change to title or appearance alone produces one board operation', () => {
  it('changing title alone produces an entry with one board operation', async () => {
    const a = setup()
    const b0 = makeFullBoard()
    a.load(STORED, b0)

    const b1 = clone(b0)
    b1.title = 'Renamed Studio'
    a.setBoard(b1)
    a.saver.markDirty()
    await a.fire()

    expect(a.entries).toHaveLength(1)
    expect(besideCodes(a.entries[0]!.ops)).toEqual([{ op: 'board', title: { to: 'Renamed Studio', was: b0.title } }])
  })

  it('changing appearance alone (set, change, clear) produces one board operation each time', async () => {
    const a = setup()
    const b0 = makeBoard({ title: 'Plain', objects: [makeImage('i1')] })
    a.load(STORED, b0)

    const b1 = clone(b0)
    b1.appearance = APPEARANCE_WARM
    a.setBoard(b1)
    a.saver.markDirty()
    await a.fire()
    expect(a.entries).toHaveLength(1)
    expect(besideCodes(a.entries[0]!.ops)).toEqual([{ op: 'board', appearance: { to: APPEARANCE_WARM, was: null } }])

    const b2 = clone(b1)
    b2.appearance = APPEARANCE_BLUE
    a.setBoard(b2)
    a.saver.markDirty()
    await a.fire()
    expect(a.entries).toHaveLength(2)
    expect(besideCodes(a.entries[1]!.ops)).toEqual([{ op: 'board', appearance: { to: APPEARANCE_BLUE, was: APPEARANCE_WARM } }])

    const b3 = clone(b2)
    delete b3.appearance
    a.setBoard(b3)
    a.saver.markDirty()
    await a.fire()
    expect(a.entries).toHaveLength(3)
    expect(a.entries[2]!.ops).toEqual([{ op: 'board', appearance: { to: null, was: APPEARANCE_BLUE } }])
  })
})

describe('rule 26: working out an entry can never stop or fail a save and folds into the next entry', () => {
  it('saves without an entry when diffBoards throws, reports saved, and folds both saves into the next good entry from the same base', async () => {
    const a = setup()
    const b0 = makeBoard({ frames: [makeFrame('f1')], objects: [makeImage('i1', { frameId: 'f1' })] })
    a.load(STORED, b0)

    // Duplicate id in the same stack makes diffBoards throw.
    const bBad = clone(b0)
    bBad.frames[0]!.left += 50
    bBad.objects.push(makeImage('dup'), makeImage('dup', { left: 260 }))
    expect(() => diffBoards(b0, bBad)).toThrow()

    a.setClock(3000)
    a.setBoard(bBad)
    a.saver.markDirty()
    await a.fire()

    expect(a.saves).toHaveLength(1)
    expect(a.saves[0]!.expected).toEqual(STORED)
    expect(boardStateEqual(a.saves[0]!.doc, bBad)).toBe(true)
    expect(a.saves[0]!.entry).toBeUndefined()
    expect(a.entries).toHaveLength(0)
    expect(a.saver.state).toEqual({ kind: 'saved', at: 3000 })

    // Next good save keeps f1's move from the un-diffable save and adds t2, without the duplicate id.
    const bGood = clone(b0)
    bGood.frames[0]!.left += 50
    bGood.objects.push(makeCompactText('t2', { frameId: 'f1' }))
    a.setClock(4500)
    a.setBoard(bGood)
    a.saver.markDirty()
    await a.fire()

    expect(a.saves).toHaveLength(2)
    expect(a.saves[1]!.expected).toEqual({ kind: 'rev', rev: 'r1' })
    expect(a.entries).toHaveLength(1)
    const recovered = a.entries[0]!
    expect(recovered.base).toEqual(STORED)
    expect(recovered.at).toBe(4500)
    expect(boardStateEqual(applyOps(clone(b0), recovered.ops), bGood)).toBe(true)
    expect(recovered.ops.some((o) => o.op === 'set' && o.stack === 'frame' && o.id === 'f1')).toBe(true)
    expect(recovered.ops.some((o) => o.op === 'add' && o.stack === 'object' && o.record.id === 't2')).toBe(true)

    // A third normal save now starts from r2.
    const b3 = clone(bGood)
    b3.frames[0]!.name = 'After Recovery'
    a.setBoard(b3)
    a.saver.markDirty()
    await a.fire()

    expect(a.entries).toHaveLength(2)
    expect(a.entries[1]!.base).toEqual({ kind: 'rev', rev: 'r2' })
  })
})

describe('rule 27: entry travels in the same save call, dispose finishes in-flight with its entry, and save states are unchanged', () => {
  it('passes doc, expected, bytes, and entry together in one store.save call', async () => {
    const a = setup()
    a.session.set('asset-i1', { id: 'asset-i1', name: 'i1.png', type: 'image/png', bytes: new ArrayBuffer(4) })
    const b0 = makeBoard({ objects: [makeImage('i1')] })
    a.load(STORED, b0)

    const b1 = clone(b0)
    b1.objects[0]!.left += 10
    a.setBoard(b1)
    a.saver.markDirty()
    await a.fire()

    expect(a.calls).toHaveLength(1)
    const call = a.calls[0]!
    expect(call.ok).toBe(true)
    expect(call.expected).toEqual(STORED)
    expect(call.bytes('asset-i1')?.id).toBe('asset-i1')
    expect(call.entry).toBeDefined()
    expect(call.entry!.base).toEqual(STORED)
  })

  it('dispose() while a save is held open finishes that save with its entry and saves nothing afterwards', async () => {
    const a = setup()
    const b0 = makeBoard({ objects: [makeImage('i1')] })
    a.load(STORED, b0)

    const b1 = clone(b0)
    b1.objects[0]!.left += 25
    a.setBoard(b1)
    const held = a.holdNext()
    a.saver.markDirty()
    a.fireTimers()
    expect(a.gate.attempts).toBe(1)

    const b2 = clone(b1)
    b2.objects.push(makeCompactText('tAfterDispose'))
    a.setBoard(b2)
    a.saver.markDirty()
    a.saver.dispose()
    const statusesAtDispose = a.statuses.length

    held.release()
    await new Promise((r) => setTimeout(r, 0))
    await a.saver.flush()
    await a.saver.retry()
    a.saver.markDirty()
    a.saver.markLoaded(ABSENT)

    expect(a.gate.attempts).toBe(1)
    expect(a.saves).toHaveLength(1)
    expect(a.entries).toHaveLength(1)
    expect(a.entries[0]!.base).toEqual(STORED)
    expect(boardStateEqual(applyOps(clone(b0), a.entries[0]!.ops), b1)).toBe(true)
    expect(a.timers.filter((t) => t.live)).toHaveLength(0)
    expect(a.statuses).toHaveLength(statusesAtDispose)
  })

  it('reports the exact same onStatus transitions for success, failure, and refusal as today', async () => {
    // 1. Success from ABSENT and from STORED
    const s = setup()
    s.setClock(1234)
    s.load(ABSENT)
    expect(s.saver.state).toEqual({ kind: 'new' })
    s.statuses.length = 0
    s.setBoard(makeBoard({ objects: [makeCompactText('t1')] }))
    s.saver.markDirty()
    await s.fire()
    expect(s.statuses).toEqual([{ kind: 'dirty' }, { kind: 'saving' }, { kind: 'saved', at: 1234 }])
    expect(s.saver.hasUnsavedChanges).toBe(false)

    // 2. Retryable failure then retry
    const f = setup()
    f.setClock(1234)
    f.load(STORED, makeBoard())
    expect(f.saver.state).toEqual({ kind: 'saved', at: 1234 })
    f.statuses.length = 0
    f.setBoard(makeBoard({ title: 'Changed' }))
    f.gate.fail = new Error('quota exceeded')
    f.saver.markDirty()
    await f.fire()
    expect(f.statuses).toEqual([{ kind: 'dirty' }, { kind: 'saving' }, { kind: 'error', message: 'quota exceeded' }])
    expect(f.saver.hasUnsavedChanges).toBe(true)

    f.statuses.length = 0
    f.gate.fail = null
    await f.saver.retry()
    expect(f.statuses).toEqual([{ kind: 'saving' }, { kind: 'saved', at: 1234 }])
    expect(f.saver.hasUnsavedChanges).toBe(false)

    // 3. Refusals (BoardConflictError and NewerBoardError)
    for (const [err, msg] of [
      [new BoardConflictError(), CONFLICT_MESSAGE],
      [new NewerBoardError(), NEWER_BUILD_MESSAGE],
    ] as const) {
      const r = setup()
      r.load(STORED, makeBoard())
      r.statuses.length = 0
      r.setBoard(makeBoard({ title: 'Conflicting' }))
      r.gate.fail = err
      r.saver.markDirty()
      await r.fire()
      expect(r.statuses).toEqual([{ kind: 'dirty' }, { kind: 'saving' }, { kind: 'unavailable', message: msg }])
      expect(r.conflicts).toEqual([msg])
      expect(r.saver.hasUnsavedChanges).toBe(false)
    }
  })
})
