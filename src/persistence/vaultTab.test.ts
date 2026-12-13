// @vitest-environment node
/// <reference types="node" />
/**
 * Slice 2c, the tab's side of a vault: the view kept in the browser (rules 18, 26, 27), the save that
 * cannot reach Yuriful (rule 29), the closing save (rule 36), the app's choice of store (points 6 to
 * 8) and the words that name where a board is kept.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { BoardDoc, SaveState, Viewport } from '../model/types.ts'
import { describeSave } from '../ui/Header.tsx'
import { Autosaver, CONFLICT_MESSAGE, OUTSIDE_CHANGE_MESSAGE, UNREACHABLE_RETRY_MS } from './autosave.ts'
import { ABSENT, BoardConflictError, StorageBusyError, UnreadableBoardError, UnstorableBoardError, VaultUnreachableError } from './boardStore.ts'
import type { BoardStore, RevisionToken } from './boardStore.ts'
import { chooseStore, unreachableStore } from './chooseStore.ts'
import { HttpBoardStore } from './httpBoardStore.ts'
import { describeLoadFailure, STARTUP_UNREACHABLE_MESSAGE } from './hydrate.ts'
import type { SaveRequest } from './vaultApi.ts'
import { createViewStore, viewKey } from './viewStore.ts'
import type { ViewStore } from './viewStore.ts'
import { firstBoardFilePath, having, makeAsset, none, plainDoc, vaultStartFetch, withVault } from './vaultRules.testkit.ts'
import fs from 'node:fs'
import { ownBoardChoice } from './testing/vaultHarness.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

/** A Storage held in memory. */
function memoryStorage(): Storage {
  const m = new Map<string, string>()
  return {
    get length() {
      return m.size
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  }
}

const memoryViews = (): ViewStore & { storage: Storage } => {
  const storage = memoryStorage()
  return Object.assign(createViewStore(() => storage), { storage })
}

describe('viewStore (rules 26 and 27)', { tags: ['base-only'] }, () => {
  it('keeps one view per board id and gives back exactly what was set', () => {
    const views = memoryViews()
    views.set('board-a', { zoom: 1.5625, panX: -120, panY: 33.5 })
    views.set('board-b', { zoom: 0.5, panX: 10, panY: 20 })
    expect(views.get('board-a')).toEqual({ zoom: 1.5625, panX: -120, panY: 33.5 })
    expect(views.get('board-b')).toEqual({ zoom: 0.5, panX: 10, panY: 20 })
    expect(views.get('board-c')).toBeNull()
    expect(views.storage.getItem(viewKey('board-a'))).toBe('{"zoom":1.5625,"panX":-120,"panY":33.5}')
  })

  it('ignores what it cannot read and never throws when storage is unavailable', () => {
    const views = memoryViews()
    views.storage.setItem(viewKey('x'), 'not json')
    expect(views.get('x')).toBeNull()
    views.storage.setItem(viewKey('y'), '{"zoom":0,"panX":0,"panY":0}')
    expect(views.get('y')).toBeNull()
    const broken = createViewStore(() => {
      throw new Error('denied')
    })
    expect(() => broken.set('a', { zoom: 1, panX: 0, panY: 0 })).not.toThrow()
    expect(broken.get('a')).toBeNull()
  })
})

const VIEW: Viewport = { zoom: 2, panX: -300, panY: 140 }

describe('HttpBoardStore and the view (rules 8, 18, 26, 27)', () => {
  it('a board opens at this browser’s view for it, another browser opens it at the default, and the file never holds the view', async () => {
    await withVault('yuriful-tab-view-', undefined, async (harness) => {
      const mine = memoryViews()
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice })
      await store.load()
      const doc = { ...plainDoc('Viewed'), viewport: VIEW }
      const t1 = await store.save(doc, ABSENT, none)
      const file = firstBoardFilePath(harness.folder)!
      const bytes = fs.readFileSync(file)
      expect(bytes.toString('utf8')).not.toContain('viewport')

      // Only the view changes: nothing is sent and the file is untouched, but the view is kept.
      const moved = { ...doc, viewport: { zoom: 3, panX: 5, panY: 6 } }
      expect(await store.save(moved, t1, none)).toEqual(t1)
      expect(fs.readFileSync(file).equals(bytes)).toBe(true)

      const again = await new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice }).load()
      expect(again!.doc.viewport).toEqual({ zoom: 3, panX: 5, panY: 6 })
      const elsewhere = await new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice }).load()
      expect(elsewhere!.doc.viewport).toEqual({ zoom: 1, panX: 0, panY: 0 })
    })
  })

  it('an untouched new board writes nothing when only its view changes, and stays new', async () => {
    await withVault('yuriful-tab-untouched-', undefined, async (harness) => {
      const views = memoryViews()
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views, board: ownBoardChoice })
      expect(await store.load()).toBeNull()
      const doc: BoardDoc = { ...createEmptyDoc(), viewport: VIEW }
      expect(await store.save(doc, ABSENT, none)).toEqual(ABSENT)
      expect(firstBoardFilePath(harness.folder)).toBeNull()
      // The first edit then saves, with the same board id the view was kept under.
      const t = await store.save({ ...doc, title: 'Now named' }, ABSENT, none)
      expect(t.kind).toBe('rev')
      const reopened = await new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views, board: ownBoardChoice }).load()
      expect(reopened!.doc.viewport).toEqual(VIEW)
    })
  })
})

/** The Autosaver with timers under the test's control and a store it can make fail. */
function saverWith(store: Partial<BoardStore> & Pick<BoardStore, 'save'>) {
  const statuses: SaveState[] = []
  const conflicts: string[] = []
  const timers: Array<{ fn: () => void; ms: number; live: boolean }> = []
  const saver = new Autosaver({
    store: { load: async () => null, pruneAssets: async () => {}, ...store },
    getDoc: () => ({ ...createEmptyDoc(), title: 'Board' }),
    bytes: () => undefined,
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
  /** Fires the one live timer and waits for the save it starts; returns its delay. */
  const fireNext = async (): Promise<number> => {
    const [t, ...rest] = live()
    expect(rest).toHaveLength(0)
    t!.live = false
    t!.fn()
    // Lets the save it started settle (a flush here would start a second one).
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
    return t!.ms
  }
  return { saver, statuses, conflicts, live, fireNext }
}

describe('Autosaver: Yuriful not running (rule 29)', { tags: ['base-only'] }, () => {
  it('shows "Can’t reach Yuriful", tries again by itself after 2 s, then at growing intervals up to 30 s, and stops once a save goes through', async () => {
    let reachable = false
    let attempts = 0
    const a = saverWith({
      save: async () => {
        attempts++
        if (!reachable) throw new VaultUnreachableError()
        return { kind: 'rev', rev: `r${attempts}` }
      },
    })
    a.saver.markLoaded({ kind: 'rev', rev: 'r0' })
    a.saver.markDirty()
    expect(await a.fireNext()).toBe(500) // the ordinary half second
    expect(a.saver.state).toEqual({ kind: 'error', message: 'Can’t reach Yuriful. Changes stay in this tab and save when it is back.', unreachable: true })
    expect(a.saver.hasUnsavedChanges).toBe(true) // so leaving raises the browser's warning

    const waits: number[] = []
    for (let i = 0; i < 6; i++) waits.push(await a.fireNext())
    expect(waits).toEqual([2000, 4000, 8000, 16000, 30000, 30000])
    expect(UNREACHABLE_RETRY_MS).toEqual([2000, 4000, 8000, 16000, 30000])
    // An automatic try keeps the label: it never flashes "Saving…".
    expect(a.statuses.map((s) => s.kind)).toEqual(['saved', 'dirty', 'saving', ...Array<string>(7).fill('error')])

    reachable = true
    await a.fireNext()
    expect(a.saver.state.kind).toBe('saved')
    expect(a.live()).toHaveLength(0)
  })

  it('Retry saves at once, without waiting for the next automatic try, and a later failure starts again from 2 s', async () => {
    let reachable = false
    const a = saverWith({
      save: async () => {
        if (!reachable) throw new VaultUnreachableError()
        return { kind: 'rev', rev: 'r1' }
      },
    })
    a.saver.markLoaded({ kind: 'rev', rev: 'r0' })
    a.saver.markDirty()
    await a.fireNext()
    await a.fireNext() // 2 s
    expect(a.live()[0]!.ms).toBe(4000)
    reachable = true
    await a.saver.retry()
    expect(a.saver.state.kind).toBe('saved')
    expect(a.live()).toHaveLength(0)

    reachable = false
    a.saver.markDirty()
    await a.fireNext()
    expect(a.live()[0]!.ms).toBe(2000)
  })

  it('a save refused for any other reason is not tried again by itself', async () => {
    const a = saverWith({
      save: async () => {
        throw new StorageBusyError('Moodboard.board.jsonl is open in another program. Close it there, then Retry.')
      },
    })
    a.saver.markLoaded({ kind: 'rev', rev: 'r0' })
    a.saver.markDirty()
    await a.fireNext()
    expect(a.saver.state).toEqual({ kind: 'error', message: 'Moodboard.board.jsonl is open in another program. Close it there, then Retry.' })
    expect(a.live()).toHaveLength(0)
  })
})

describe('Autosaver: conflicts name who changed the board (rules 34 and 35)', { tags: ['base-only'] }, () => {
  it('another tab, or something outside Yuriful', async () => {
    for (const [error, message] of [
      [new BoardConflictError(), CONFLICT_MESSAGE],
      [new BoardConflictError('This board was changed outside Yuriful.', true), OUTSIDE_CHANGE_MESSAGE],
    ] as const) {
      const a = saverWith({
        save: async () => {
          throw error
        },
      })
      a.saver.markLoaded({ kind: 'rev', rev: 'r0' })
      a.saver.markDirty()
      await a.fireNext()
      expect(a.conflicts).toEqual([message])
      expect(a.saver.state).toEqual({ kind: 'unavailable', message })
    }
  })
})

describe('Autosaver.hide (rule 36)', { tags: ['base-only'] }, () => {
  it('sends the closing save at once, from the handler, while a save is still on its way, then saves as before', async () => {
    let release: () => void = () => {}
    const sent: Array<{ title: string; expected: RevisionToken }> = []
    const saves: string[] = []
    const a = saverWith({
      save: async (doc) => {
        saves.push(doc.title)
        await new Promise<void>((r) => (release = r))
        return { kind: 'rev', rev: `r${saves.length}` }
      },
      sendClosing: (doc, expected) => {
        sent.push({ title: doc.title, expected })
        return true
      },
    })
    a.saver.markLoaded({ kind: 'rev', rev: 'r0' })
    a.saver.markDirty()
    a.live()[0]!.live = false
    void a.saver.flush() // a save on its way
    a.saver.markDirty() // and an edit after it
    a.saver.hide()
    expect(sent).toEqual([{ title: 'Board', expected: { kind: 'rev', rev: 'r0' } }]) // already sent, without waiting
    release()
  })

  it('sends nothing when every change is saved, and the browser’s own store (no closing save) only saves as before', async () => {
    const sent: string[] = []
    const a = saverWith({ save: async () => ({ kind: 'rev', rev: 'r1' }), sendClosing: (doc) => (sent.push(doc.title), true) })
    a.saver.markLoaded({ kind: 'rev', rev: 'r0' })
    a.saver.hide()
    expect(sent).toEqual([])

    let saved = 0
    const b = saverWith({ save: async () => ({ kind: 'rev', rev: `r${++saved}` }) })
    b.saver.markLoaded({ kind: 'rev', rev: 'r0' })
    b.saver.markDirty()
    b.saver.hide()
    await b.saver.flush()
    expect(saved).toBe(1)
  })
})

/** Every request the store sends, with its JSON body and options. */
function watchRequests(): Array<{ url: string; init: RequestInit | undefined; body: SaveRequest | null }> {
  const seen: Array<{ url: string; init: RequestInit | undefined; body: SaveRequest | null }> = []
  const real = globalThis.fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    seen.push({ url: String(input), init, body: typeof init?.body === 'string' ? (JSON.parse(init.body) as SaveRequest) : null })
    return real(input, init)
  })
  return seen
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20))
}

describe('HttpBoardStore.sendClosing (rule 36)', () => {
  it('sends the change in the small form, marked to outlive the page, against the board last saved; it reaches the file, and the next save carries on from it', async () => {
    await withVault('yuriful-tab-closing-', undefined, async (harness) => {
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice })
      await store.load()
      const b1 = plainDoc('Before close')
      const t1 = await store.save(b1, ABSENT, none)
      const seen = watchRequests()
      const b2 = { ...b1, title: 'After close' }
      expect(store.sendClosing(b2, t1)).toBe(true)
      expect(seen).toHaveLength(1) // sent before this line, synchronously
      expect(seen[0]!.init).toMatchObject({ method: 'POST', keepalive: true })
      expect(seen[0]!.body).toMatchObject({ base: (t1 as { rev: string }).rev })
      expect(seen[0]!.body!.text).toBeUndefined()
      expect(seen[0]!.body!.ops!.length).toBeGreaterThan(0)
      expect(JSON.stringify(seen[0]!.body).length).toBeLessThan(1000)
      // The same hide heard twice sends once.
      expect(store.sendClosing(b2, t1)).toBe(false)

      await until(() => fs.readFileSync(firstBoardFilePath(harness.folder)!, 'utf8').includes('After close'))
      expect(fs.readFileSync(firstBoardFilePath(harness.folder)!, 'utf8')).toContain('After close')

      // The page stayed (a tab switch): the ordinary save made against t1 finds the closing save there and carries on.
      const t2 = await store.save({ ...b2, title: 'Still here' }, t1, none)
      expect(t2.kind).toBe('rev')
      expect(fs.readFileSync(firstBoardFilePath(harness.folder)!, 'utf8')).toContain('Still here')
    })
  })

  it('is made against the save still on its way, so that it lands after it', async () => {
    await withVault('yuriful-tab-closing-pending-', undefined, async (harness) => {
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice })
      await store.load()
      const t1 = await store.save(plainDoc('One'), ABSENT, none)
      const seen = watchRequests()
      const pending = store.save(plainDoc('Two'), t1, none) // on its way
      await until(() => seen.length > 0)
      const onItsWay = seen[0]!.body!.rev
      expect(store.sendClosing(plainDoc('Three'), t1)).toBe(true)
      expect(seen[1]!.body!.base).toBe(onItsWay)
      await pending
      await until(() => fs.readFileSync(firstBoardFilePath(harness.folder)!, 'utf8').includes('Three'))
      expect(fs.readFileSync(firstBoardFilePath(harness.folder)!, 'utf8')).toContain('Three')
    })
  })

  it('sends nothing for a board naming an image the vault does not hold yet (rule 36a)', async () => {
    await withVault('yuriful-tab-closing-image-', undefined, async (harness) => {
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice })
      await store.load()
      const t1 = await store.save(plainDoc('No image'), ABSENT, none)
      const seen = watchRequests()
      expect(store.sendClosing(plainDoc('With image', ['img-1']), t1)).toBe(false)
      expect(seen).toHaveLength(0)
      // Once it is held, the closing save goes.
      const asset = makeAsset('img-1', 'a.png', 'image/png', 3)
      const t2 = await store.save(plainDoc('With image', ['img-1']), t1, having(asset))
      expect(store.sendClosing(plainDoc('With image, moved', ['img-1']), t2)).toBe(true)
    })
  })
})

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('chooseStore (points 6 to 8)', { tags: ['base-only'] }, () => {
  const stores = { browserStore: () => ({ name: 'browser' }) as unknown as BoardStore, vaultStore: () => ({ name: 'vault' }) as unknown as BoardStore }

  it('a vault’s answer: the vault, named by its folder', async () => {
    const choice = await chooseStore({ ...stores, fetch: vaultStartFetch({ format: 1, folder: 'Studio', device: 'naky' }) })
    expect(choice).toMatchObject({ kind: 'vault', folder: 'Studio', store: { name: 'vault' } })
  })

  it('an answer that is not a vault’s (the page itself, or not found): the browser’s own storage', async () => {
    const html = await chooseStore({ ...stores, fetch: async () => new Response('<!doctype html>', { status: 200, headers: { 'Content-Type': 'text/html' } }) })
    expect(html).toMatchObject({ kind: 'browser', store: { name: 'browser' } })
    const missing = await chooseStore({ ...stores, fetch: async () => new Response('', { status: 404 }) })
    expect(missing.kind).toBe('browser')
  })

  it('no answer, or a vault that refused: nothing is opened, and loading says why', async () => {
    const gone = await chooseStore({
      ...stores,
      fetch: async () => {
        throw new TypeError('Failed to fetch')
      },
    })
    expect(gone).toEqual({ kind: 'unreachable', store: unreachableStore })
    const refused = await chooseStore({ ...stores, fetch: async () => json(401, { ok: false, error: 'refused', detail: 'no token' }) })
    expect(refused.kind).toBe('unreachable')
    await expect(unreachableStore.load()).rejects.toBeInstanceOf(VaultUnreachableError)
    expect(describeLoadFailure(new VaultUnreachableError())).toBe(STARTUP_UNREACHABLE_MESSAGE)
  })
})

describe('a save the folder cannot store says the folder’s own reason (R1)', () => {
  const ODD_IMAGE = 'The image cover.png has an id with no letter or digit, so it cannot have a file name.'
  const TWO_FILES = 'Two files in assets hold the id of the image cover.png.'
  const DEFAULT = new UnstorableBoardError().message

  /** The save route answers `unstorable` with `detail`; every other request reaches the vault. */
  function refuseSaves(detail: string) {
    const real = globalThis.fetch
    return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) =>
      String(input).endsWith('/save')
        ? new Response(JSON.stringify({ ok: false, error: 'unstorable', detail }), { status: 422, headers: { 'Content-Type': 'application/json' } })
        : real(input, init),
    )
  }

  it('the store: the image upload’s and the save’s refusals carry exactly the folder’s sentence, and the board file is untouched', async () => {
    await withVault('yuriful-tab-unstorable-', undefined, async (harness) => {
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice })
      await store.load()
      const t1 = await store.save(plainDoc('Before'), ABSENT, none)
      const file = firstBoardFilePath(harness.folder)!
      const before = fs.readFileSync(file)

      // The image upload: an id with no letter or digit cannot be told apart in a file name.
      const odd = makeAsset('---', 'cover.png', 'image/png', 7)
      const imageRefused: unknown = await store.save(plainDoc('With an odd image', ['---']), t1, having(odd)).catch((e: unknown) => e)
      expect(imageRefused).toBeInstanceOf(UnstorableBoardError)
      expect((imageRefused as Error).message).toBe(ODD_IMAGE)

      // The save itself (as a folder with two files holding one image's id answers it).
      const spy = refuseSaves(TWO_FILES)
      const saveRefused: unknown = await store.save(plainDoc('Renamed'), t1, none).catch((e: unknown) => e)
      expect(saveRefused).toBeInstanceOf(UnstorableBoardError)
      expect((saveRefused as Error).message).toBe(TWO_FILES)
      // An answer with no sentence keeps the sentence it always had.
      spy.mockRestore()
      refuseSaves('')
      const noDetail: unknown = await store.save(plainDoc('Renamed again'), t1, none).catch((e: unknown) => e)
      expect((noDetail as Error).message).toBe(DEFAULT)
      vi.restoreAllMocks()

      expect(fs.readFileSync(file).equals(before)).toBe(true)
      // Once the cause is gone, the same store saves.
      expect((await store.save(plainDoc('Renamed'), t1, none)).kind).toBe('rev')
    })
  })

  it('the person reads the folder’s sentence in the header, the edits stay, and Retry saves once the cause is gone', async () => {
    await withVault('yuriful-tab-unstorable-words-', undefined, async (harness) => {
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice })
      await store.load()
      const t1 = await store.save(plainDoc('Before'), ABSENT, none)
      const file = firstBoardFilePath(harness.folder)!
      const before = fs.readFileSync(file)
      const odd = makeAsset('---', 'cover.png', 'image/png', 7)
      let doc: BoardDoc = plainDoc('With an odd image', ['---'])
      const saver = new Autosaver({ store, getDoc: () => doc, bytes: having(odd), onStatus: () => {} })
      try {
        saver.markLoaded(t1)
        saver.markDirty()
        await saver.flush()
        expect(saver.state).toEqual({ kind: 'error', message: ODD_IMAGE })
        expect(saver.hasUnsavedChanges).toBe(true)
        expect(describeSave(saver.state, 'Studio')).toEqual({ label: 'Couldn’t save', tone: 'bad', detail: ODD_IMAGE })
        expect(fs.readFileSync(file).equals(before)).toBe(true)

        doc = plainDoc('Without it')
        await saver.retry()
        expect(saver.state.kind).toBe('saved')
        // B20: the save retitles the board, so its file follows the new title.
        expect(fs.existsSync(file)).toBe(false)
        expect(fs.readFileSync(firstBoardFilePath(harness.folder)!, 'utf8')).toContain('Without it')
      } finally {
        saver.dispose()
      }
    })
  })
})

describe('the words name where the board is kept', { tags: ['base-only'] }, () => {
  it('the header, with the browser’s storage exactly as before and with a vault', () => {
    expect(describeSave({ kind: 'saved', at: 1 })).toMatchObject({ label: 'Saved on this device' })
    expect(describeSave({ kind: 'saved', at: 1 }, 'Studio')).toMatchObject({ label: 'Saved to Studio' })
    expect(describeSave({ kind: 'new' }).detail).toBe('Nothing on this board yet. Changes save automatically on this device.')
    expect(describeSave({ kind: 'new' }, 'Studio').detail).toBe('Nothing on this board yet. Changes save automatically to Studio.')
    const gone = { kind: 'error', message: 'Can’t reach Yuriful. Changes stay in this tab and save when it is back.', unreachable: true } as const
    expect(describeSave(gone, 'Studio')).toMatchObject({ label: 'Can’t reach Yuriful', detail: gone.message })
    expect(describeSave({ kind: 'error', message: 'x' }, 'Studio')).toMatchObject({ label: 'Couldn’t save' })
  })

  it('why a board opens read-only: unchanged for the browser, the vault named in its place', () => {
    const busy = new StorageBusyError('Moodboard.board.jsonl is open in another program. Close it there, then Reload.')
    expect(describeLoadFailure(busy)).toBe('Storage is held by another yuriful tab, so the board could not be loaded. Close other yuriful tabs, then reload this one.')
    expect(describeLoadFailure(busy, 'Studio')).toBe('Moodboard.board.jsonl is open in another program. Close it there, then Reload.')
    expect(describeLoadFailure(new Error('quota'))).toBe('Local storage is unavailable (quota). The board is read-only because changes could not be saved.')
    expect(describeLoadFailure(new Error('Yuriful refused to answer (500).'), 'Studio')).toBe('Studio is unavailable (Yuriful refused to answer (500).). The board is read-only because changes could not be saved.')
    expect(describeLoadFailure(new UnreadableBoardError(), 'Studio')).toBe(describeLoadFailure(new UnreadableBoardError()))
  })
})
