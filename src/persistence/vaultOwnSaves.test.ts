// @vitest-environment node
/// <reference types="node" />
/**
 * Second review of step 2c: a tab's own saves, from the tab's side, against a real vault. A wrapper
 * around `fetch` decides what happens to each save: it passes, it is written and its answer is lost,
 * it is written and its answer is held until the test lets it go (then delivered or lost), or it never
 * reaches Yuriful. So "written but its answer lost" is real, and the file and the history are what
 * the tests look at.
 *
 * S1 (rules 14 and 19): "Saved" is only said of a board the folder holds.
 * S2 (rules 19 and 36): a tab never goes read-only because of its own saves, the closing save included.
 * S4 (rule 36): a closing save is sent whenever rule 36 calls for one.
 * S5 (rules 34 and 35): a board file that is gone is "changed outside Yuriful", in the tab's words.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readBoardFile } from '../model/boardFile.ts'
import { createEmptyDoc } from '../model/doc.ts'
import { stripItemCodes } from '../model/itemCodes.ts'
import { applyOps } from '../model/ops.ts'
import type { BoardState } from '../model/ops.ts'
import { boardStateEqual, makeBoard } from '../model/opsRules.testkit.ts'
import type { BoardDoc, SaveState } from '../model/types.ts'
import { describeSave } from '../ui/Header.tsx'
import { Autosaver, CONFLICT_MESSAGE, OUTSIDE_CHANGE_MESSAGE } from './autosave.ts'
import { ABSENT, VaultUnreachableError } from './boardStore.ts'
import type { RevisionToken } from './boardStore.ts'
import { HttpBoardStore } from './httpBoardStore.ts'
import type { VaultHarness } from './testing/vaultHarness.ts'
import type { SaveRequest } from './vaultApi.ts'
import { createViewStore } from './viewStore.ts'
import { firstBoardFilePath, listBoardFiles, none, plainDoc, withVault } from './vaultRules.testkit.ts'
import { ownBoardChoice } from './testing/vaultHarness.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

/** What happens to one save: passed; written with its answer lost; written with its answer held; never sent. */
type Fate = 'pass' | 'lose' | 'hold' | 'drop'

interface Held {
  request: SaveRequest
  deliver(): void
  lose(): void
}

/**
 * Wraps `fetch`. `fate` decides each save (`closing` is true for the closing save, sent with
 * `keepalive`); every other request passes. A held save has reached Yuriful and been written or
 * refused; only its answer waits.
 */
function controlSaves() {
  const real = globalThis.fetch
  const sent: Array<{ request: SaveRequest; closing: boolean }> = []
  const held: Held[] = []
  const arrived: Array<Promise<unknown>> = []
  const ctl = {
    sent,
    held,
    fate: ((): Fate => 'pass') as (request: SaveRequest, closing: boolean) => Fate,
    /** Waits until every save sent so far has been taken by Yuriful (the closing save is never awaited by the tab). */
    landed: () => Promise.allSettled(arrived),
    saves: () => sent.filter((s) => !s.closing).map((s) => s.request),
    closings: () => sent.filter((s) => s.closing).map((s) => s.request),
  }
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (!String(input).endsWith('/save')) return real(input, init)
    const request = JSON.parse(init!.body as string) as SaveRequest
    const closing = init?.keepalive === true
    sent.push({ request, closing })
    const fate = ctl.fate(request, closing)
    if (fate === 'drop') throw new TypeError('the save never reached Yuriful')
    const answer = real(input, init)
    arrived.push(answer)
    const res = await answer
    if (fate === 'pass') return res
    if (fate === 'lose') {
      await res.arrayBuffer()
      throw new TypeError('the answer never came')
    }
    return new Promise<Response>((resolve, reject) => {
      held.push({
        request,
        deliver: () => resolve(res),
        lose: () => {
          void res.arrayBuffer()
          reject(new TypeError('the answer never came'))
        },
      })
    })
  })
  return ctl
}

/** Fates taken in turn for the ordinary saves, and one fate for every closing save. */
function inTurn(ordinary: Fate[], closing: Fate = 'pass') {
  return (_r: SaveRequest, isClosing: boolean): Fate => (isClosing ? closing : (ordinary.shift() ?? 'pass'))
}

const views = () => createViewStore(() => undefined)
const storeOn = (harness: VaultHarness) => new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: views(), board: ownBoardChoice })

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10))
}
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r))
}

const fileText = (harness: VaultHarness): string => fs.readFileSync(firstBoardFilePath(harness.folder)!, 'utf8')
const fileBoard = (harness: VaultHarness): BoardState => {
  const read = readBoardFile(fileText(harness))
  if (!read.ok) throw new Error('the board file does not read')
  return read.board
}
const stateOf = (doc: BoardDoc): BoardState => ({ title: doc.title, frames: doc.frames, objects: doc.objects })
const rev = (t: RevisionToken) => (t.kind === 'rev' ? t.rev : null)

/** The file holds `doc`, and the history, applied in order from an empty board, gives exactly the file. */
async function expectFolderHolds(harness: VaultHarness, doc: BoardDoc) {
  const board = fileBoard(harness)
  expect(board.title).toBe(doc.title)
  expect(boardStateEqual(stripItemCodes(board), stateOf(doc))).toBe(true) // besides the codes the save gave (rule L3 of the Slice 6 plan)
  const lines = await harness.history()
  let replayed = makeBoard()
  for (const line of lines) replayed = applyOps(replayed, line.ops)
  expect(boardStateEqual(replayed, board)).toBe(true)
  const loaded = await storeOn(harness).load()
  // A board with nothing on it differs in nothing from the empty board, so no line was written for it.
  if (lines.length === 0) expect(boardStateEqual(board, makeBoard())).toBe(true)
  else expect(lines[lines.length - 1]!.rev).toBe(rev(loaded!.token))
}

/** The Autosaver on a real store, with its timers in the test's hands and the board it saves set by the test. */
function tabOn(harness: VaultHarness, first: BoardDoc) {
  const store = storeOn(harness)
  let doc = first
  const statuses: SaveState[] = []
  const conflicts: string[] = []
  const timers: Array<{ fn: () => void; ms: number; live: boolean }> = []
  const saver = new Autosaver({
    store,
    getDoc: () => doc,
    bytes: none,
    onStatus: (s) => statuses.push(s),
    onConflict: (m) => conflicts.push(m),
    setTimer: (fn, ms) => {
      const t = { fn, ms, live: true }
      timers.push(t)
      return t
    },
    clearTimer: (h) => {
      ;(h as (typeof timers)[number]).live = false
    },
  })
  const live = () => timers.filter((t) => t.live)
  return {
    store,
    saver,
    statuses,
    conflicts,
    live,
    /** The person edits the board to `next`. */
    edit(next: BoardDoc) {
      doc = next
      saver.markDirty()
    },
    /** The edit's half second passes: its save starts. */
    fireDebounce() {
      const t = live().find((x) => x.ms === 500)!
      t.live = false
      t.fn()
    },
  }
}

describe('S1: "Saved" is only said of a board the folder holds (rules 14 and 19)', () => {
  it('A, then B written with its answer lost, then back to A: A is sent, naming B, and the file holds A again', async () => {
    await withVault('yuriful-s1-written-', undefined, async (harness) => {
      const store = storeOn(harness)
      await store.load()
      const A = plainDoc('A')
      const tA = await store.save(A, ABSENT, none)
      const ctl = controlSaves()
      ctl.fate = () => 'lose'
      const B = plainDoc('B')
      await expect(store.save(B, tA, none)).rejects.toBeInstanceOf(VaultUnreachableError)
      expect(fileBoard(harness).title).toBe('B')
      const tB = ctl.saves()[0]!.rev

      ctl.fate = () => 'pass'
      const t = await store.save(A, tA, none)
      expect(rev(t)).toBe(rev(tA))
      expect(ctl.saves()[1]).toMatchObject({ base: rev(tA), rev: rev(tA), mine: [tB] })
      expect(typeof ctl.saves()[1]!.text).toBe('string')
      await expectFolderHolds(harness, A)
    })
  })

  it('the same through the Autosaver: the header says "Saved" only once the file holds A', async () => {
    await withVault('yuriful-s1-header-', undefined, async (harness) => {
      const tab = tabOn(harness, plainDoc('A'))
      const tA = await tab.store.save(plainDoc('A'), ABSENT, none)
      tab.saver.markLoaded(tA, stateOf(plainDoc('A')))
      const ctl = controlSaves()
      ctl.fate = () => 'lose'
      tab.edit(plainDoc('B'))
      await tab.saver.flush()
      expect(tab.saver.state).toMatchObject({ kind: 'error', unreachable: true })
      expect(fileBoard(harness).title).toBe('B')

      ctl.fate = () => 'pass'
      tab.edit(plainDoc('A'))
      await tab.saver.flush()
      expect(tab.saver.state.kind).toBe('saved')
      expect(describeSave(tab.saver.state, 'Studio').label).toBe('Saved to Studio')
      await expectFolderHolds(harness, plainDoc('A'))
      tab.saver.dispose()
    })
  })

  it('A, then B lost before Yuriful wrote it, then back to A: the folder still holds A and nothing is written', async () => {
    await withVault('yuriful-s1-unwritten-', undefined, async (harness) => {
      const store = storeOn(harness)
      await store.load()
      const A = plainDoc('A')
      const tA = await store.save(A, ABSENT, none)
      const before = fs.readFileSync(firstBoardFilePath(harness.folder)!)
      const linesBefore = (await harness.history()).length
      const ctl = controlSaves()
      ctl.fate = () => 'drop'
      await expect(store.save(plainDoc('B'), tA, none)).rejects.toBeInstanceOf(VaultUnreachableError)

      ctl.fate = () => 'pass'
      const t = await store.save(A, tA, none)
      expect(rev(t)).toBe(rev(tA))
      expect(ctl.saves()).toHaveLength(2) // asked, not answered from memory
      expect(fs.readFileSync(firstBoardFilePath(harness.folder)!).equals(before)).toBe(true)
      expect(await harness.history()).toHaveLength(linesBefore)
      await expectFolderHolds(harness, A)
    })
  })

  it('A, then B written with its answer lost, then C: C is written over B', async () => {
    await withVault('yuriful-s1-onward-', undefined, async (harness) => {
      const store = storeOn(harness)
      await store.load()
      const tA = await store.save(plainDoc('A'), ABSENT, none)
      const ctl = controlSaves()
      ctl.fate = () => 'lose'
      await expect(store.save(plainDoc('B'), tA, none)).rejects.toBeInstanceOf(VaultUnreachableError)
      ctl.fate = () => 'pass'
      const tC = await store.save(plainDoc('C'), tA, none)
      expect(tC.kind).toBe('rev')
      await expectFolderHolds(harness, plainDoc('C'))
    })
  })

  it('once that save is answered, a change of view alone sends nothing again (rule 18)', async () => {
    await withVault('yuriful-s1-view-after-', undefined, async (harness) => {
      const store = storeOn(harness)
      await store.load()
      const A = plainDoc('A')
      const tA = await store.save(A, ABSENT, none)
      const ctl = controlSaves()
      ctl.fate = () => 'lose'
      await expect(store.save(plainDoc('B'), tA, none)).rejects.toBeInstanceOf(VaultUnreachableError)
      ctl.fate = () => 'pass'
      await store.save(A, tA, none)
      const asked = ctl.sent.length
      const t = await store.save({ ...A, viewport: { zoom: 2, panX: 4, panY: 5 } }, tA, none)
      expect(rev(t)).toBe(rev(tA))
      expect(ctl.sent).toHaveLength(asked)
    })
  })

  it('with nothing lost, a change of view alone sends nothing (rule 18)', async () => {
    await withVault('yuriful-s1-view-', undefined, async (harness) => {
      const store = storeOn(harness)
      await store.load()
      const A = plainDoc('A')
      const tA = await store.save(A, ABSENT, none)
      const ctl = controlSaves()
      const t = await store.save({ ...A, viewport: { zoom: 2, panX: 4, panY: 5 } }, tA, none)
      expect(rev(t)).toBe(rev(tA))
      expect(ctl.sent).toHaveLength(0)
    })
  })

  describe('a new vault whose first save is the lost one (base null)', () => {
    const untouched = (): BoardDoc => createEmptyDoc()

    it('B written with its answer lost, then back to the untouched board: it is sent, and the file holds it', async () => {
      await withVault('yuriful-s1-new-written-', undefined, async (harness) => {
        const store = storeOn(harness)
        expect(await store.load()).toBeNull()
        const ctl = controlSaves()
        ctl.fate = () => 'lose'
        await expect(store.save(plainDoc('B'), ABSENT, none)).rejects.toBeInstanceOf(VaultUnreachableError)
        expect(fileBoard(harness).title).toBe('B')
        const tB = ctl.saves()[0]!.rev

        ctl.fate = () => 'pass'
        const t = await store.save(untouched(), ABSENT, none)
        expect(t.kind).toBe('rev')
        expect(ctl.saves()[1]).toMatchObject({ base: null, mine: [tB] })
        await expectFolderHolds(harness, untouched())
      })
    })

    it('B lost before Yuriful wrote it, then back to the untouched board: the folder holds that board, and nothing else', async () => {
      await withVault('yuriful-s1-new-unwritten-', undefined, async (harness) => {
        const store = storeOn(harness)
        expect(await store.load()).toBeNull()
        const ctl = controlSaves()
        ctl.fate = () => 'drop'
        await expect(store.save(plainDoc('B'), ABSENT, none)).rejects.toBeInstanceOf(VaultUnreachableError)
        expect(firstBoardFilePath(harness.folder)).toBeNull()

        ctl.fate = () => 'pass'
        const t = await store.save(untouched(), ABSENT, none)
        expect(t.kind).toBe('rev')
        expect(ctl.saves()).toHaveLength(2) // asked, not answered from memory
        await expectFolderHolds(harness, untouched())
      })
    })

    it('B written with its answer lost, then C: C is written over B', async () => {
      await withVault('yuriful-s1-new-onward-', undefined, async (harness) => {
        const store = storeOn(harness)
        expect(await store.load()).toBeNull()
        const ctl = controlSaves()
        ctl.fate = () => 'lose'
        await expect(store.save(plainDoc('B'), ABSENT, none)).rejects.toBeInstanceOf(VaultUnreachableError)
        ctl.fate = () => 'pass'
        expect((await store.save(plainDoc('C'), ABSENT, none)).kind).toBe('rev')
        await expectFolderHolds(harness, plainDoc('C'))
      })
    })

    it('with nothing lost, the untouched board still writes nothing (rule 18)', async () => {
      await withVault('yuriful-s1-new-view-', undefined, async (harness) => {
        const store = storeOn(harness)
        expect(await store.load()).toBeNull()
        const ctl = controlSaves()
        expect(await store.save({ ...untouched(), viewport: { zoom: 2, panX: 1, panY: 1 } }, ABSENT, none)).toEqual(ABSENT)
        expect(ctl.sent).toHaveLength(0)
        expect(firstBoardFilePath(harness.folder)).toBeNull()
      })
    })
  })
})

describe('S2: a tab never goes read-only because of its own saves, the closing save included (rules 19 and 36)', () => {
  /** Saved A0; an ordinary save of A is written and its answer held; the person edits to B and hides the tab. */
  async function hideWhileAIsHeld(harness: VaultHarness, closing: Fate) {
    const A0 = plainDoc('A0')
    const tab = tabOn(harness, A0)
    const t0 = await tab.store.save(A0, ABSENT, none)
    tab.saver.markLoaded(t0, stateOf(A0))
    const ctl = controlSaves()
    ctl.fate = inTurn(['hold'], closing)
    tab.edit(plainDoc('A'))
    tab.fireDebounce()
    await until(() => ctl.held.length === 1)
    expect(fileBoard(harness).title).toBe('A')
    tab.edit(plainDoc('B'))
    tab.saver.hide()
    expect(ctl.closings()).toHaveLength(1)
    expect(ctl.closings()[0]!.base).toBe(ctl.saves()[0]!.rev) // made against A, the save on its way
    await ctl.landed()
    return { tab, ctl }
  }

  /** The person carries on: the next save goes through, and nothing ever said another tab changed the board. */
  async function carriesOn(harness: VaultHarness, tab: ReturnType<typeof tabOn>, last: string) {
    await until(() => tab.saver.state.kind === 'saved' || tab.saver.state.kind === 'unavailable')
    await tab.saver.flush()
    await settle()
    expect(tab.conflicts).toEqual([])
    expect(tab.statuses.some((s) => s.kind === 'unavailable')).toBe(false)
    expect(tab.saver.state.kind).toBe('saved')
    await expectFolderHolds(harness, plainDoc(last))
    tab.edit(plainDoc(`${last}, then more`))
    await tab.saver.flush()
    expect(tab.saver.state.kind).toBe('saved')
    expect(tab.conflicts).toEqual([])
    await expectFolderHolds(harness, plainDoc(`${last}, then more`))
    tab.saver.dispose()
  }

  it('A written with its answer lost, and the closing save of B (made against A) written', async () => {
    await withVault('yuriful-s2-both-', undefined, async (harness) => {
      const { tab, ctl } = await hideWhileAIsHeld(harness, 'pass')
      expect(fileBoard(harness).title).toBe('B')
      ctl.held[0]!.lose()
      await carriesOn(harness, tab, 'B')
    })
  })

  it('A written with its answer lost, and the closing save of B never arriving', async () => {
    await withVault('yuriful-s2-closing-dropped-', undefined, async (harness) => {
      const { tab, ctl } = await hideWhileAIsHeld(harness, 'drop')
      expect(fileBoard(harness).title).toBe('A')
      ctl.held[0]!.lose()
      await carriesOn(harness, tab, 'B')
    })
  })

  it('the closing save of B written, and A’s answer arriving as usual', async () => {
    await withVault('yuriful-s2-answered-', undefined, async (harness) => {
      const { tab, ctl } = await hideWhileAIsHeld(harness, 'pass')
      expect(fileBoard(harness).title).toBe('B')
      ctl.held[0]!.deliver()
      await carriesOn(harness, tab, 'B')
    })
  })

  it('two hides with an edit between: B’s closing save against A, C’s against B, every answer lost', async () => {
    await withVault('yuriful-s2-two-hides-', undefined, async (harness) => {
      const { tab, ctl } = await hideWhileAIsHeld(harness, 'pass')
      // Hiding also saves B as an ordinary save; it waits for A, whose answer is now lost.
      ctl.fate = inTurn(['hold'], 'pass')
      ctl.held[0]!.lose()
      await until(() => ctl.held.length === 2)
      expect(tab.conflicts).toEqual([])
      expect(fileBoard(harness).title).toBe('B')

      // While B's ordinary save waits for its answer, the person edits to C and hides again.
      tab.edit(plainDoc('C'))
      tab.saver.hide()
      expect(ctl.closings()).toHaveLength(2)
      expect(ctl.closings()[1]!.base).toBe(ctl.saves()[1]!.rev) // made against B, the save on its way
      await ctl.landed()
      expect(fileBoard(harness).title).toBe('C')
      ctl.held[1]!.lose()
      await carriesOn(harness, tab, 'C')
    })
  })

  it('two hides with an edit between, Yuriful refusing the second closing save: the next save still carries on', async () => {
    await withVault('yuriful-s2-two-hides-lost-', undefined, async (harness) => {
      const A = plainDoc('A')
      const tab = tabOn(harness, A)
      const tA = await tab.store.save(A, ABSENT, none)
      tab.saver.markLoaded(tA, stateOf(A))
      const ctl = controlSaves()
      ctl.fate = (_r, closing) => (closing ? 'pass' : 'lose')
      tab.edit(plainDoc('B'))
      tab.saver.hide()
      await tab.saver.flush()
      await ctl.landed()
      expect(fileBoard(harness).title).toBe('B')
      tab.edit(plainDoc('C'))
      tab.saver.hide() // made against A, which the folder no longer holds: refused, nothing written
      await tab.saver.flush()
      await ctl.landed()
      expect(ctl.closings()).toHaveLength(2)
      expect(fileBoard(harness).title).toBe('C') // the ordinary save on hide, its answer lost
      expect(tab.conflicts).toEqual([])
      ctl.fate = () => 'pass'
      tab.edit(plainDoc('D'))
      await tab.saver.flush()
      expect(tab.conflicts).toEqual([])
      expect(tab.saver.state.kind).toBe('saved')
      await expectFolderHolds(harness, plainDoc('D'))
      tab.saver.dispose()
    })
  })
})

describe('S4: a closing save is sent whenever rule 36 calls for one', () => {
  it('hide with B, back, save C, type B again and hide: B’s closing save is sent again and reaches the file', async () => {
    await withVault('yuriful-s4-again-', undefined, async (harness) => {
      const store = storeOn(harness)
      await store.load()
      const tA = await store.save(plainDoc('A'), ABSENT, none)
      const ctl = controlSaves()
      expect(store.sendClosing(plainDoc('B'), tA)).toBe(true)
      expect(store.sendClosing(plainDoc('B'), tA)).toBe(false) // the same hide heard twice
      await ctl.landed()
      const tB = await store.save(plainDoc('B'), tA, none) // the ordinary save made as the page hid
      const tC = await store.save(plainDoc('C'), tB, none)
      expect(fileBoard(harness).title).toBe('C')
      expect(store.sendClosing(plainDoc('B'), tC)).toBe(true)
      expect(ctl.closings()).toHaveLength(2)
      await ctl.landed()
      expect(fileBoard(harness).title).toBe('B')
    })
  })

  it('the same without the ordinary save of B in between', async () => {
    await withVault('yuriful-s4-no-flush-', undefined, async (harness) => {
      const store = storeOn(harness)
      await store.load()
      const tA = await store.save(plainDoc('A'), ABSENT, none)
      const ctl = controlSaves()
      expect(store.sendClosing(plainDoc('B'), tA)).toBe(true)
      await ctl.landed()
      const tC = await store.save(plainDoc('C'), tA, none)
      expect(store.sendClosing(plainDoc('B'), tC)).toBe(true)
      await ctl.landed()
      expect(fileBoard(harness).title).toBe('B')
    })
  })

  it('the board moved on to C without saving (Yuriful unreachable), then back to B: hiding sends B again', async () => {
    await withVault('yuriful-s4-moved-on-', undefined, async (harness) => {
      const store = storeOn(harness)
      await store.load()
      const tA = await store.save(plainDoc('A'), ABSENT, none)
      const ctl = controlSaves()
      ctl.fate = (_r, closing) => (closing ? 'pass' : 'drop')
      expect(store.sendClosing(plainDoc('B'), tA)).toBe(true)
      await ctl.landed()
      await expect(store.save(plainDoc('C'), tA, none)).rejects.toBeInstanceOf(VaultUnreachableError)
      expect(store.sendClosing(plainDoc('B'), tA)).toBe(true)
      expect(ctl.closings()).toHaveLength(2)
    })
  })

  it('one hide heard twice, with the hide’s own save of the same board failing between, sends once', async () => {
    await withVault('yuriful-s4-twice-', undefined, async (harness) => {
      const store = storeOn(harness)
      await store.load()
      const tA = await store.save(plainDoc('A'), ABSENT, none)
      const ctl = controlSaves()
      ctl.fate = (_r, closing) => (closing ? 'pass' : 'drop')
      expect(store.sendClosing(plainDoc('B'), tA)).toBe(true)
      await expect(store.save(plainDoc('B'), tA, none)).rejects.toBeInstanceOf(VaultUnreachableError)
      expect(store.sendClosing(plainDoc('B'), tA)).toBe(false)
      expect(ctl.closings()).toHaveLength(1)
    })
  })
})

describe('S5: a board file that is gone is "changed outside Yuriful" (rules 34 and 35)', () => {
  it('the board file moved out of boards/ while the tab is open: nothing is written, and the tab says the board was changed outside Yuriful', async () => {
    await withVault('yuriful-s5-gone-', undefined, async (harness) => {
      const A = plainDoc('A')
      const tab = tabOn(harness, A)
      const tA = await tab.store.save(A, ABSENT, none)
      tab.saver.markLoaded(tA, stateOf(A))
      const file = firstBoardFilePath(harness.folder)!
      const away = path.join(harness.folder, 'moved-away.board.jsonl')
      fs.renameSync(file, away)

      tab.edit(plainDoc('B'))
      await tab.saver.flush()
      expect(tab.conflicts).toEqual([OUTSIDE_CHANGE_MESSAGE])
      expect(tab.conflicts).not.toContain(CONFLICT_MESSAGE)
      expect(tab.saver.state).toEqual({ kind: 'unavailable', message: OUTSIDE_CHANGE_MESSAGE })
      expect(listBoardFiles(harness.folder)).toEqual([])
      expect(fs.readFileSync(away, 'utf8')).toContain('"A"')
      tab.saver.dispose()
    })
  })
})
