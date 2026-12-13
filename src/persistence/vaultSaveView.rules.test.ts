// @vitest-environment node
/// <reference types="node" />
/**
 * Slice 2e (docs/agent-canvas-slice-2-plan.md, rules V2, V4, V5, V7 and rule 18):
 * `HttpBoardStore.saveView(view)` remembers the browser's view for the open board (or the board a
 * new vault will make at its first save) without ever asking the server or writing to the folder.
 */
import fs from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_VIEWPORT, createEmptyDoc } from '../model/doc.ts'
import { clone } from '../model/opsRules.testkit.ts'
import type { BoardDoc, Viewport } from '../model/types.ts'
import { ABSENT, IndexedDbBoardStore, VaultUnreachableError, tokensMatch } from './boardStore.ts'
import type { BoardStore } from './boardStore.ts'
import { HttpBoardStore } from './httpBoardStore.ts'
import type { SaveRequest } from './vaultApi.ts'
import { createViewStore } from './viewStore.ts'
import type { ViewStore } from './viewStore.ts'
import { fingerprintVault, firstBoardFilePath, listBoardFiles, makeEntry, none, plainDoc, withVault } from './vaultRules.testkit.ts'
import { ownBoardChoice } from './testing/vaultHarness.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

const VIEW_A: Viewport = { zoom: 1.75, panX: -140, panY: 85 }
const VIEW_B: Viewport = { zoom: 2.25, panX: 40, panY: -65 }

/** An in-memory `Storage` standing for one browser profile's localStorage. */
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

interface ObservedRequest {
  method: string
  url: string
  body: SaveRequest | null
}

/** Records every HTTP request made through `globalThis.fetch`, forwarding each to the real server. */
function watchRequests(): ObservedRequest[] {
  const seen: ObservedRequest[] = []
  const real = globalThis.fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as SaveRequest) : null
    seen.push({ method: init?.method ?? 'GET', url: String(input), body })
    return real(input, init)
  })
  return seen
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10))
}

describe('HttpBoardStore.saveView (Slice 2e, rules V2, V4, V5, V7 and rule 18)', () => {
  it('rule V2: saveView remembers the view for a saved board in the same store and in a new store on the same browser storage, without asking the server or changing the folder', async () => {
    await withVault('yuriful-saveview-v2-saved-', undefined, async (harness) => {
      const mine = memoryViews()
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice })
      await store.load()
      const t1 = await store.save(plainDoc('Viewed'), ABSENT, none)
      const before = fingerprintVault(harness.folder)
      const boardBytes = fs.readFileSync(firstBoardFilePath(harness.folder)!)
      const historyBefore = await harness.history()

      const seen = watchRequests()
      store.saveView(VIEW_A)
      store.saveView(VIEW_B)

      expect(seen).toEqual([])
      expect(fingerprintVault(harness.folder)).toBe(before)
      expect(fs.readFileSync(firstBoardFilePath(harness.folder)!).equals(boardBytes)).toBe(true)
      expect(await harness.history()).toEqual(historyBefore)

      vi.restoreAllMocks()

      const sameStore = await store.load()
      expect(sameStore).not.toBeNull()
      expect(tokensMatch(sameStore!.token, t1)).toBe(true)
      expect(sameStore!.doc.viewport).toEqual(VIEW_B)

      const newStoreSameBrowser = await new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice }).load()
      expect(newStoreSameBrowser).not.toBeNull()
      expect(newStoreSameBrowser!.doc.viewport).toEqual(VIEW_B)

      const otherBrowser = await new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice }).load()
      expect(otherBrowser).not.toBeNull()
      expect(otherBrowser!.doc.viewport).toEqual(DEFAULT_VIEWPORT)
    })
  })

  it('rule V2: saveView after load on a fresh store (with no save in that store) remembers the view without asking the server', async () => {
    await withVault('yuriful-saveview-v2-loaded-', undefined, async (harness) => {
      await harness.store().save(plainDoc('Preexisting'), ABSENT, none)
      const before = fingerprintVault(harness.folder)

      const mine = memoryViews()
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice })
      const loaded = await store.load()
      expect(loaded!.doc.viewport).toEqual(DEFAULT_VIEWPORT)

      const seen = watchRequests()
      store.saveView(VIEW_A)
      expect(seen).toEqual([])
      expect(fingerprintVault(harness.folder)).toBe(before)

      vi.restoreAllMocks()

      const reopened = await new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice }).load()
      expect(reopened!.doc.viewport).toEqual(VIEW_A)
    })
  })

  it('rule V2: saveView isolates views by board id and by browser storage', async () => {
    await withVault('yuriful-saveview-v2-board1-', undefined, async (vault1) => {
      await withVault('yuriful-saveview-v2-board2-', undefined, async (vault2) => {
        const sameBrowser = memoryViews()
        const otherBrowser = memoryViews()

        const store1 = new HttpBoardStore({ baseUrl: vault1.url, token: vault1.token, views: sameBrowser, board: ownBoardChoice })
        await store1.load()
        await store1.save(plainDoc('Board One'), ABSENT, none)

        const store2 = new HttpBoardStore({ baseUrl: vault2.url, token: vault2.token, views: otherBrowser, board: ownBoardChoice })
        await store2.load()
        await store2.save(plainDoc('Board Two'), ABSENT, none)

        store1.saveView(VIEW_A)

        // Another board id on the same browser storage opens at the default view.
        const board2OnSameBrowser = await new HttpBoardStore({ baseUrl: vault2.url, token: vault2.token, views: sameBrowser, board: ownBoardChoice }).load()
        expect(board2OnSameBrowser!.doc.title).toBe('Board Two')
        expect(board2OnSameBrowser!.doc.viewport).toEqual(DEFAULT_VIEWPORT)

        // The same board on another browser storage opens at the default view.
        const board1OnOtherBrowser = await new HttpBoardStore({ baseUrl: vault1.url, token: vault1.token, views: otherBrowser, board: ownBoardChoice }).load()
        expect(board1OnOtherBrowser!.doc.title).toBe('Board One')
        expect(board1OnOtherBrowser!.doc.viewport).toEqual(DEFAULT_VIEWPORT)

        // The original board on the same browser storage still opens at VIEW_A.
        const board1OnSameBrowser = await new HttpBoardStore({ baseUrl: vault1.url, token: vault1.token, views: sameBrowser, board: ownBoardChoice }).load()
        expect(board1OnSameBrowser!.doc.viewport).toEqual(VIEW_A)
      })
    })
  })

  it('rule V2: saveView while a save is in flight makes no request and its newer view survives when the in-flight save settles', async () => {
    await withVault('yuriful-saveview-v2-inflight-', undefined, async (harness) => {
      const mine = memoryViews()
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice })
      await store.load()
      const t1 = await store.save(plainDoc('Base'), ABSENT, none)

      const real = globalThis.fetch
      const seen: ObservedRequest[] = []
      let releaseSave!: () => void
      let saveHeld = false
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as SaveRequest) : null
        seen.push({ method: init?.method ?? 'GET', url: String(input), body })
        const res = await real(input, init)
        if (String(input).endsWith('/save')) {
          saveHeld = true
          await new Promise<void>((resolve) => {
            releaseSave = resolve
          })
        }
        return res
      })

      const inFlight = store.save({ ...plainDoc('In flight'), viewport: VIEW_A }, t1, none)
      await until(() => saveHeld)

      const requestsBefore = seen.length
      store.saveView(VIEW_B)
      expect(seen).toHaveLength(requestsBefore)

      releaseSave()
      await inFlight
      vi.restoreAllMocks()

      expect((await store.load())!.doc.viewport).toEqual(VIEW_B)
      expect((await new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice }).load())!.doc.viewport).toEqual(VIEW_B)
    })
  })

  it('rule V4: saveView while Yuriful is unreachable makes no request, does not throw, and the view loads once Yuriful is back', async () => {
    await withVault('yuriful-saveview-v4-offline-', undefined, async (harness) => {
      const mine = memoryViews()
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice })
      await store.load()
      await store.save(plainDoc('Offline board'), ABSENT, none)

      await harness.stop()
      const seen = watchRequests()
      expect(() => store.saveView(VIEW_A)).not.toThrow()
      expect(seen).toEqual([])
      vi.restoreAllMocks()

      await harness.start()
      expect((await store.load())!.doc.viewport).toEqual(VIEW_A)
      expect((await new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice }).load())!.doc.viewport).toEqual(VIEW_A)
    })
  })

  it('rule V5: on a new vault never saved, saveView writes nothing, makes no request, a new store before any save sees no board, and the first save keeps that view', async () => {
    await withVault('yuriful-saveview-v5-new-', undefined, async (harness) => {
      const mine = memoryViews()
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice })
      expect(await store.load()).toBeNull()
      const before = fingerprintVault(harness.folder)

      const seen = watchRequests()
      store.saveView(VIEW_A)
      store.saveView(VIEW_B)

      expect(seen).toEqual([])
      expect(fingerprintVault(harness.folder)).toBe(before)
      expect(listBoardFiles(harness.folder)).toEqual([])
      vi.restoreAllMocks()

      // Before any edit is saved, a fresh store on the same browser storage loads nothing (editor opens at default view).
      const beforeSave = await new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice }).load()
      expect(beforeSave).toBeNull()
      expect(listBoardFiles(harness.folder)).toEqual([])

      // ASSUMED: the first save carries the live viewport (as Editor.getDoc() does), because
      // HttpBoardStore.save also stores `doc.viewport` for `firstCopy` and existing `vaultTab.test.ts` tests.
      const firstDoc: BoardDoc = { ...plainDoc('First saved'), viewport: VIEW_B }
      const t1 = await store.save(firstDoc, ABSENT, none)
      expect(t1.kind).toBe('rev')
      expect(fs.readFileSync(firstBoardFilePath(harness.folder)!, 'utf8')).not.toContain('viewport')

      const reopened = await new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice }).load()
      expect(reopened!.doc.title).toBe('First saved')
      expect(reopened!.doc.viewport).toEqual(VIEW_B)

      const otherBrowser = await new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice }).load()
      expect(otherBrowser!.doc.viewport).toEqual(DEFAULT_VIEWPORT)
    })
  })

  it('rule V5: on a new vault never saved, saveView never leaks onto a board saved first by another store', async () => {
    await withVault('yuriful-saveview-v5-other-tab-', undefined, async (harness) => {
      const mine = memoryViews()
      const unsavedTab = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice })
      expect(await unsavedTab.load()).toBeNull()
      unsavedTab.saveView(VIEW_A)

      const otherTab = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: memoryViews(), board: ownBoardChoice })
      await otherTab.load()
      await otherTab.save(plainDoc('Saved by other tab'), ABSENT, none)

      // Reloading in the first browser opens the other tab's board at the default view, not VIEW_A.
      const reloaded = await new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice }).load()
      expect(reloaded!.doc.title).toBe('Saved by other tab')
      expect(reloaded!.doc.viewport).toEqual(DEFAULT_VIEWPORT)
    })
  })

  it('rule V2 and rule 18: saveView does not change what a later save sends or whether a view-only save is skipped', async () => {
    await withVault('yuriful-saveview-r18-', undefined, async (harness) => {
      const mine = memoryViews()
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice })
      await store.load()
      const b1 = plainDoc('Rule 18')
      const t1 = await store.save(b1, ABSENT, none)
      const before = fingerprintVault(harness.folder)

      const seen = watchRequests()
      store.saveView(VIEW_A)
      expect(seen).toEqual([])

      // Rule 18: a save in which only the view changed still sends nothing and writes nothing.
      const sameToken = await store.save({ ...b1, viewport: VIEW_A }, t1, none)
      expect(tokensMatch(sameToken, t1)).toBe(true)
      expect(seen).toEqual([])
      expect(fingerprintVault(harness.folder)).toBe(before)

      // A real edit still sends the compact operations form (rule 14a) without the whole board or viewport.
      const b2: BoardDoc = { ...clone(b1), viewport: VIEW_A }
      b2.objects[0]!.left += 50
      const t2 = await store.save(b2, t1, none, makeEntry(b1, b2, t1, harness.device))
      const saves = seen.filter((r) => r.url.endsWith('/save'))
      expect(saves).toHaveLength(1)
      expect(saves[0]!.body!.text).toBeUndefined()
      expect(saves[0]!.body).toMatchObject({
        base: (t1 as { rev: string }).rev,
        rev: (t2 as { rev: string }).rev,
        ops: [{ op: 'set', stack: 'object' }],
      })
      expect(JSON.stringify(saves[0]!.body)).not.toContain('viewport')

      vi.restoreAllMocks()
      const reopened = await new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice }).load()
      expect(reopened!.doc.objects[0]!.left).toBe(b2.objects[0]!.left)
      expect(reopened!.doc.viewport).toEqual(VIEW_A)
    })
  })

  it('rule V2 and rule 18 (lost answer): saveView after a lost save answer sends nothing and does not suppress the next save', async () => {
    await withVault('yuriful-saveview-r18-lost-', undefined, async (harness) => {
      const mine = memoryViews()
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice })
      await store.load()
      const A = plainDoc('A')
      const tA = await store.save(A, ABSENT, none)

      const real = globalThis.fetch
      vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (input, init) => {
        const res = await real(input, init)
        await res.arrayBuffer()
        throw new TypeError('the answer never came')
      })
      await expect(store.save(plainDoc('B'), tA, none)).rejects.toBeInstanceOf(VaultUnreachableError)
      vi.restoreAllMocks()

      const seen = watchRequests()
      store.saveView(VIEW_A)
      expect(seen).toEqual([])

      // Rule 18 S1 exception: reverting to A while B may have landed must still be sent, naming B in `mine`.
      const t = await store.save({ ...A, viewport: VIEW_A }, tA, none)
      expect(tokensMatch(t, tA)).toBe(true)
      const saves = seen.filter((r) => r.url.endsWith('/save'))
      expect(saves).toHaveLength(1)
      expect(saves[0]!.body!.mine).toHaveLength(1)

      vi.restoreAllMocks()
      const reloaded = await new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice }).load()
      expect(reloaded!.doc.title).toBe('A')
      expect(reloaded!.doc.viewport).toEqual(VIEW_A)
    })
  })

  it('rule V5 and rule 18: on a new vault, saveView followed by saving an untouched board still sends nothing and writes no board file', async () => {
    await withVault('yuriful-saveview-v5-untouched-', undefined, async (harness) => {
      const mine = memoryViews()
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: mine, board: ownBoardChoice })
      expect(await store.load()).toBeNull()

      const seen = watchRequests()
      store.saveView(VIEW_A)
      const token = await store.save({ ...createEmptyDoc(), viewport: VIEW_A }, ABSENT, none)
      expect(token).toEqual(ABSENT)
      expect(seen).toEqual([])
      expect(listBoardFiles(harness.folder)).toEqual([])
    })
  })

  it('rule V2: saveView never throws and never asks the server when browser storage is unavailable', async () => {
    await withVault('yuriful-saveview-v2-broken-storage-', undefined, async (harness) => {
      const broken = createViewStore(() => {
        throw new Error('storage denied')
      })
      const store = new HttpBoardStore({ baseUrl: harness.url, token: harness.token, views: broken, board: ownBoardChoice })
      await store.load()
      await store.save(plainDoc('Private window'), ABSENT, none)

      const seen = watchRequests()
      expect(() => store.saveView(VIEW_A)).not.toThrow()
      expect(seen).toEqual([])
    })
  })

  it('rule V7: HttpBoardStore provides saveView, and IndexedDbBoardStore (browser storage) does not', { tags: ['base-only'] }, () => {
    const httpStore = new HttpBoardStore({ views: memoryViews(), board: ownBoardChoice })
    const browserStore: BoardStore = new IndexedDbBoardStore(undefined)
    expect(typeof httpStore.saveView).toBe('function')
    expect('saveView' in browserStore).toBe(false)
    expect(browserStore.saveView).toBeUndefined()
  })
})
