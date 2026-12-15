// @vitest-environment node
/**
 * S3 (rule 29, second review of step 2c): a save that fails because Yuriful cannot be reached is
 * always tried again while anything is unsaved. Whenever the tab shows "Can’t reach Yuriful" with
 * unsaved changes, either a save is on its way or a timer for the next try is set.
 */
import { describe, expect, it } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { BoardDoc, SaveState } from '../model/types.ts'
import { Autosaver } from './autosave.ts'
import { VaultUnreachableError } from './boardStore.ts'
import type { BoardStore, RevisionToken } from './boardStore.ts'

/** One save the test settles by hand. */
interface Pending {
  doc: BoardDoc
  succeed(): void
  fail(): void
}

/** The Autosaver with its timers and its store's answers in the test's hands. Each getDoc is a newer board. */
function setup(opts: { closing?: boolean } = {}) {
  const statuses: SaveState[] = []
  const timers: Array<{ fn: () => void; ms: number; live: boolean }> = []
  const pending: Pending[] = []
  const stored: BoardDoc[] = []
  const closings: string[] = []
  let version = 0
  const store: BoardStore = {
    load: async () => null,
    pruneAssets: async () => {},
    save: (doc) =>
      new Promise<RevisionToken>((resolve, reject) => {
        pending.push({
          doc,
          succeed: () => {
            stored.push(doc)
            resolve({ kind: 'rev', rev: `r${stored.length}` })
          },
          fail: () => reject(new VaultUnreachableError()),
        })
      }),
    ...(opts.closing && { sendClosing: (doc: BoardDoc) => (closings.push(doc.title), true) }),
  }
  const saver = new Autosaver({
    store,
    getDoc: () => ({ ...createEmptyDoc(), title: `v${++version}` }),
    bytes: () => undefined,
    onStatus: (s) => statuses.push(s),
    setTimer: (fn, ms) => {
      const t = { fn, ms, live: true }
      timers.push(t)
      return t
    },
    clearTimer: (h) => {
      ;(h as (typeof timers)[number]).live = false
    },
  })
  saver.markLoaded({ kind: 'rev', rev: 'r0' })
  const live = () => timers.filter((t) => t.live)
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r))
  }
  /** Fires the one live timer. */
  const fire = async (): Promise<number> => {
    const all = live()
    expect(all).toHaveLength(1)
    all[0]!.live = false
    all[0]!.fn()
    await settle()
    return all[0]!.ms
  }
  /** The newest save still waiting for its answer. */
  const last = () => pending[pending.length - 1]!
  const unreachable = () => saver.state.kind === 'error' && (saver.state as { unreachable?: boolean }).unreachable === true
  /** The invariant of S3: unreachable with unsaved changes means a save on its way or a timer set. */
  const somethingComing = (waiting: number) => pending.length > waiting || live().length > 0
  return { saver, statuses, timers, pending, stored, closings, live, settle, fire, last, unreachable, somethingComing, version: () => version }
}

describe('S3: a save that cannot reach Yuriful is always tried again while anything is unsaved (rule 29)', () => {
  it('the reported order: a slow save, an edit whose half second passes while it is on its way, then the slow save fails', async () => {
    const t = setup()
    t.saver.markDirty()
    await t.fire() // the edit's half second: the save starts and waits
    expect(t.pending).toHaveLength(1)
    t.saver.markDirty() // another edit while it is on its way
    await t.fire() // its half second passes: no second save starts, the first is still on its way
    expect(t.pending).toHaveLength(1)
    expect(t.live()).toHaveLength(0)

    t.last().fail()
    await t.settle()
    expect(t.unreachable()).toBe(true)
    expect(t.saver.hasUnsavedChanges).toBe(true)
    expect(t.live().map((x) => x.ms)).toEqual([2000])

    // Yuriful is back: the next try stores the newest board, and the header says it is saved.
    expect(await t.fire()).toBe(2000)
    expect(t.pending).toHaveLength(2)
    t.last().succeed()
    await t.settle()
    expect(t.saver.state.kind).toBe('saved')
    expect(t.stored.map((d) => d.title)).toEqual([`v${t.version()}`])
    expect(t.live()).toHaveLength(0)
  })

  it('an edit during the failing save whose half second has not passed yet: that one timer saves it, no second timer is set', async () => {
    const t = setup()
    t.saver.markDirty()
    await t.fire()
    t.saver.markDirty() // its half second has not passed
    t.last().fail()
    await t.settle()
    expect(t.unreachable()).toBe(true)
    expect(t.live().map((x) => x.ms)).toEqual([500])
    await t.fire()
    expect(t.pending).toHaveLength(2)
    t.last().succeed()
    await t.settle()
    expect(t.saver.state.kind).toBe('saved')
    expect(t.stored.map((d) => d.title)).toEqual([`v${t.version()}`])
  })

  it('the page hidden during the failing save: it is saved again at once, and when that fails too a timer is set', async () => {
    for (const debounced of [false, true]) {
      const t = setup({ closing: true })
      t.saver.markDirty()
      await t.fire()
      t.saver.markDirty()
      if (debounced) await t.fire() // the reported order, then a hide
      t.saver.hide()
      expect(t.closings).toHaveLength(1)
      t.last().fail()
      await t.settle()
      expect(t.pending).toHaveLength(2) // the save made as the page hides
      t.last().fail()
      await t.settle()
      expect(t.unreachable()).toBe(true)
      expect(t.live()).toHaveLength(1)
      await t.fire()
      t.last().succeed()
      await t.settle()
      expect(t.saver.state.kind).toBe('saved')
      expect(t.stored.map((d) => d.title)).toEqual([`v${t.version()}`])
    }
  })

  it('several failures in a row keep the schedule 2, 4, 8, 16, 30, 30 seconds, and something is always coming', async () => {
    const t = setup()
    t.saver.markDirty()
    await t.fire()
    t.saver.markDirty()
    await t.fire() // the reported order again
    const waits: number[] = []
    for (let i = 0; i < 6; i++) {
      const waiting = t.pending.length
      t.last().fail()
      await t.settle()
      expect(t.unreachable()).toBe(true)
      expect(t.somethingComing(waiting)).toBe(true)
      waits.push(await t.fire())
    }
    expect(waits).toEqual([2000, 4000, 8000, 16000, 30000, 30000])
    // The tries made by themselves keep "Can’t reach Yuriful" showing: never "Saving…" between them.
    const sinceFirstFailure = t.statuses.slice(t.statuses.findIndex((s) => s.kind === 'error'))
    expect(sinceFirstFailure.every((s) => s.kind === 'error')).toBe(true)
    t.last().succeed()
    await t.settle()
    expect(t.saver.state.kind).toBe('saved')
    expect(t.stored.map((d) => d.title)).toEqual([`v${t.version()}`])
  })
})
