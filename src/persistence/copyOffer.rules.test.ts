// @vitest-environment node
/// <reference types="node" />
/**
 * Slice 2f ("A browser that has already copied its board offers the copy instead of making it"):
 * rules O1 to O10, rule 31 and rule 33a, tested against `copyOfferMessage`, `copyOfferFailedMessage`,
 * `chooseStore` and `CopyOffer.copy()` in `src/persistence/firstCopy.ts` and `src/persistence/chooseStore.ts`.
 *
 * Uses the real vault server on a temporary folder (`withVault`), real `HttpBoardStore`, and real
 * `IndexedDbBoardStore` over fake-indexeddb wherever the existing first-copy tests do.
 */
import { IDBFactory } from 'fake-indexeddb'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseDoc, serializeDoc } from '../model/doc.ts'
import type { BoardState } from '../model/ops.ts'
import { DEFAULT_TITLE } from '../model/types.ts'
import type { BoardDoc, StoredAsset, Viewport } from '../model/types.ts'
import { imageFileName } from '../model/vaultNames.ts'
import {
  ABSENT,
  browserHoldsDatabase,
  IndexedDbBoardStore,
  MissingAssetError,
  StorageBusyError,
  UnstorableBoardError,
  VaultElsewhereError,
  VaultUnreachableError,
} from './boardStore.ts'
import type { BoardStore } from './boardStore.ts'
import { chooseStore } from './chooseStore.ts'
import {
  COPIED_MARK_KEY,
  copiedNotice,
  copyFailureReason,
  copyOfferFailedMessage,
  copyOfferMessage,
  readCopiedMark,
} from './firstCopy.ts'
import type { BoardOpening, CopiedMark, CopyOffer, FirstCopyOutcome } from './firstCopy.ts'
import { HttpBoardStore } from './httpBoardStore.ts'
import { LegacyStoreV1 } from './testing/legacyStoreV1.ts'
import type { LegacyDocV1 } from './testing/legacyStoreV1.ts'
import type { VaultHarness } from './testing/vaultHarness.ts'
import { createViewStore } from './viewStore.ts'
import type { ViewStore } from './viewStore.ts'
import { listBoardFiles, listDirEntries, makeAsset, snapshotTree, withVault } from './vaultRules.testkit.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// ---- words ----------------------------------------------------------------------------------

const UNREADABLE = 'The saved board could not be read. It is shown read-only so it cannot be overwritten.'
const NEWER = 'This board was saved by a newer yuriful. It is read-only here so that nothing in it is lost.'
const ONE_IMAGE = '1 saved image could not be loaded. The board is read-only so the original and its images stay exactly as stored.'
const BUSY = 'Storage is held by another yuriful tab, so the board could not be loaded. Close other yuriful tabs, then reload this one.'

// ---- helpers --------------------------------------------------------------------------------

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const m = new Map<string, string>(Object.entries(initial))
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

function storageWithMark(mark: CopiedMark): Storage {
  return memoryStorage({ [COPIED_MARK_KEY]: JSON.stringify(mark) })
}

const memoryViews = (): ViewStore => {
  const storage = memoryStorage()
  return createViewStore(() => storage)
}

/** Decodes every image except one whose bytes start with 0 (stands for a file that will not decode). */
const decode = async (asset: StoredAsset): Promise<unknown> => {
  if (new Uint8Array(asset.bytes)[0] === 0) throw new Error(`${asset.name} could not be decoded as an image.`)
  return {}
}

const FRONT = makeAsset('3f2a9c1e4b7d4c2a9e1f0a6b5c8d7e2f', 'Front cover.png', 'image/png', 1)
const BACK = makeAsset('51c09e7ff7e90c1551c09e7ff7e90c15', 'Back: detail?.png', 'image/png', 2)
const ORPHAN = makeAsset('9999000011112222333344445555aaaa', 'Unused scan.png', 'image/png', 9)
const BROWSER_VIEW: Viewport = { zoom: 1.5, panX: 110, panY: 70 }

function completeDoc(title = 'Moodboard'): BoardDoc {
  const doc = parseDoc({
    version: 4,
    title,
    frames: [
      { id: 'f1', name: 'Spread A', left: 100, top: 80, width: 520, height: 420 },
      { id: 'f2', name: 'Spread B', left: 680, top: 80, width: 420, height: 360, locked: true },
    ],
    objects: [
      { type: 'image', id: 'img-front', frameId: 'f1', left: 160, top: 120, angle: 0, assetId: FRONT.id, scaleX: 1, scaleY: 1, crop: { x: 2, y: 1, width: 8, height: 6 } },
      { type: 'text', id: 'cap-front', frameId: 'f1', left: 250, top: 120, angle: 0, text: 'Front sleeve study', fontSize: 14, width: 160, captionOf: 'img-front', captionSide: 'right', captionPosition: 0.25 },
      { type: 'image', id: 'img-back', frameId: 'f2', left: 720, top: 130, angle: 15, assetId: BACK.id, scaleX: 0.75, scaleY: 0.75, locked: true },
      { type: 'text', id: 'txt-linked', frameId: 'f1', left: 160, top: 220, angle: 0, text: 'See Spread B notes', fontSize: 18, width: 240, spans: [{ start: 4, end: 12, bold: true, link: 'f2' }] },
    ],
    wires: [{ id: 'w1', fromFrameId: 'f1', fromEdge: 'right', toFrameId: 'f2', toEdge: 'left', arrow: true }],
    viewport: BROWSER_VIEW,
    appearance: { style: { background: '#f3e9d6', pattern: 'grid', patternColor: '#cdbda0' } },
  })
  if (!doc) throw new Error('fixture does not parse')
  return doc
}

function milestone1Doc(): { doc: LegacyDocV1; assets: StoredAsset[] } {
  const parsed = parseDoc({
    version: 1,
    title: 'Old album notes',
    objects: [
      { type: 'image', id: 'm1-img', left: 180, top: 140, angle: 0, assetId: FRONT.id, scaleX: 1, scaleY: 1 },
      { type: 'text', id: 'm1-txt', left: 180, top: 300, angle: 0, text: 'Written in milestone 1', fontSize: 22, width: 260 },
    ],
    viewport: { zoom: 1.25, panX: 60, panY: 40 },
  })!
  return { doc: serializeDoc(parsed) as LegacyDocV1, assets: [FRONT] }
}

const stateOf = (doc: BoardDoc): BoardState => ({
  title: doc.title,
  frames: doc.frames,
  objects: doc.objects,
  ...(doc.wires && doc.wires.length > 0 && { wires: doc.wires }),
  ...(doc.appearance && { appearance: doc.appearance }),
})

async function rawDb(factory: IDBFactory): Promise<string> {
  const names = (await factory.databases()).map((d) => `${d.name}@${d.version}`)
  if (!names.some((n) => n.startsWith('yuriful@'))) return JSON.stringify({ names })
  return new Promise((resolve, reject) => {
    const open = factory.open('yuriful')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const stores = [...db.objectStoreNames]
      const tx = db.transaction(stores, 'readonly')
      const all = stores.map((s) => tx.objectStore(s).getAll())
      tx.oncomplete = () => {
        const rows = all.map((r) =>
          (r.result as Array<Record<string, unknown>>).map((row) => ({ ...row, ...(row.bytes instanceof ArrayBuffer && { bytes: [...new Uint8Array(row.bytes)] }) })),
        )
        const version = db.version
        db.close()
        resolve(JSON.stringify({ names, version, stores, rows }))
      }
      tx.onerror = () => reject(tx.error)
    }
  })
}

function putRaw(factory: IDBFactory, row: Record<string, unknown> | null, assets: StoredAsset[] = [], version?: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = version === undefined ? factory.open('yuriful') : factory.open('yuriful', version)
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains('boards')) open.result.createObjectStore('boards', { keyPath: 'id' })
      if (!open.result.objectStoreNames.contains('assets')) open.result.createObjectStore('assets', { keyPath: 'id' })
    }
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const tx = open.result.transaction(['boards', 'assets'], 'readwrite')
      if (row) tx.objectStore('boards').put({ id: 'current', ...row })
      for (const a of assets) tx.objectStore('assets').put(a)
      tx.oncomplete = () => {
        open.result.close()
        resolve()
      }
      tx.onerror = () => reject(tx.error)
    }
  })
}

async function seedBrowser(factory: IDBFactory, doc: BoardDoc, assets: StoredAsset[]): Promise<void> {
  const seeding = new IndexedDbBoardStore(factory)
  await seeding.save(doc, ABSENT, (id) => assets.find((a) => a.id === id))
  for (const extra of assets) if (!doc.objects.some((o) => o.type === 'image' && o.assetId === extra.id)) await putRaw(factory, null, [extra])
}

const browserOf = (factory: IDBFactory, opts?: { openDeadlineMs?: number }) => async (): Promise<BoardStore | null> =>
  (await browserHoldsDatabase(factory)) === false ? null : new IndexedDbBoardStore(factory, opts)

function watched(store: BoardStore) {
  const calls: string[] = []
  const w: BoardStore = {
    load: () => (calls.push('load'), store.load()),
    save: (...a) => (calls.push('save'), store.save(...a)),
    pruneAssets: (...a) => (calls.push('prune'), store.pruneAssets(...a)),
  }
  return { store: w, calls }
}

const folderOf = (h: VaultHarness) => path.basename(h.folder)
const vaultStore = (h: VaultHarness, views = memoryViews()) => new HttpBoardStore({ baseUrl: h.url, token: h.token, views })
const assetFiles = (h: VaultHarness) => listDirEntries(path.join(h.folder, 'assets'))
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const vaultFetch =
  (h: VaultHarness): typeof globalThis.fetch =>
  (input, init) =>
    globalThis.fetch(`${h.url}${String(input)}`, { ...init, headers: { Authorization: `Bearer ${h.token}` } })

const expectVaultEmpty = (h: VaultHarness, before: string) => {
  expect(listBoardFiles(h.folder)).toEqual([])
  expect(assetFiles(h)).toEqual([])
  expect(snapshotTree(h.folder)).toBe(before)
}

async function openVaultChoice(
  h: VaultHarness,
  opts: {
    browserBoard?: () => Promise<BoardStore | null>
    storage: () => Storage | undefined
    now?: () => number
    views?: ViewStore
  },
): Promise<{
  opening: BoardOpening
  vaultCalls: string[]
  store: BoardStore
  views: ViewStore
}> {
  const views = opts.views ?? memoryViews()
  let vaultCalls: string[] = []
  let createdStore!: BoardStore
  const choice = await chooseStore({
    fetch: vaultFetch(h),
    vaultStore: (info) => {
      const real = new HttpBoardStore({ baseUrl: h.url, token: h.token, views, vault: { key: info.vault!, folder: info.folder } })
      const w = watched(real)
      vaultCalls = w.calls
      createdStore = w.store
      return w.store
    },
    ...(opts.browserBoard && { browserBoard: opts.browserBoard }),
    storage: opts.storage,
    ...(opts.now && { now: opts.now }),
  })
  expect(choice.kind).toBe('vault')
  if (choice.kind !== 'vault' || !choice.opening) throw new Error('expected vault choice with an opening')
  const opening = await choice.opening(decode)
  return { opening, vaultCalls, store: createdStore, views }
}

function expectLoadWithOffer(opening: BoardOpening): CopyOffer {
  expect(opening.kind).toBe('load')
  if (opening.kind !== 'load') throw new Error(`expected load opening, got ${opening.kind}`)
  expect(opening.notice).toBeUndefined()
  expect(opening.offer).toBeDefined()
  return opening.offer!
}

/** Holds fake-indexeddb busy with a blocked version upgrade, returning a release function. */
async function holdFakeDb(factory: IDBFactory): Promise<() => Promise<void>> {
  const blocker = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = factory.open('yuriful')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      open.result.onversionchange = () => {}
      resolve(open.result)
    }
  })
  const upgrade = factory.open('yuriful', blocker.version + 1)
  upgrade.onupgradeneeded = () => upgrade.transaction?.abort()
  const upgradeDone = new Promise<void>((resolve) => {
    upgrade.onerror = (event) => {
      event.preventDefault()
      resolve()
    }
    upgrade.onsuccess = () => {
      upgrade.result.close()
      resolve()
    }
  })
  await new Promise((r) => setTimeout(r, 10))
  return async () => {
    blocker.close()
    await upgradeDone
  }
}

// ---- copyOfferMessage -----------------------------------------------------------------------

describe('copyOfferMessage (rule O3)', () => {
  it('rule O3: omits the year when the mark is from this year and keeps the folder name as stored', () => {
    const mark: CopiedMark = { folder: 'Yuriful', at: new Date(2026, 11, 3, 14, 30).getTime() }
    const now = new Date(2026, 11, 10, 9, 0).getTime()
    expect(copyOfferMessage(mark, now)).toBe('This browser’s board was copied to Yuriful on 3 December.')
  })

  it('rule O3: includes the year when the mark is from an earlier or later year', () => {
    const earlier: CopiedMark = { folder: 'Yuriful', at: new Date(2025, 11, 3, 14, 30).getTime() }
    const now = new Date(2026, 0, 5, 9, 0).getTime()
    expect(copyOfferMessage(earlier, now)).toBe('This browser’s board was copied to Yuriful on 3 December 2025.')

    const later: CopiedMark = { folder: 'Yuriful', at: new Date(2027, 0, 1, 0, 0).getTime() }
    const dec2026 = new Date(2026, 11, 31, 23, 59).getTime()
    expect(copyOfferMessage(later, dec2026)).toBe('This browser’s board was copied to Yuriful on 1 January 2027.')
  })

  it('rule O3: keeps the folder name as stored (spaces, punctuation, non-ASCII)', () => {
    const now = new Date(2026, 6, 15, 12).getTime()
    for (const folder of ['Album-review', 'Studio Archive 2026', 'ジャケット案 2026', 'Notes: Vol. 2']) {
      const mark: CopiedMark = { folder, at: new Date(2026, 5, 1, 10).getTime() }
      expect(copyOfferMessage(mark, now)).toBe(`This browser’s board was copied to ${folder} on 1 June.`)
    }
  })

  it('rule O3: formats days at the edges of a year in local time', () => {
    const jan1Start = new Date(2026, 0, 1, 0, 0).getTime()
    const dec31End = new Date(2026, 11, 31, 23, 59).getTime()
    const prevDec31End = new Date(2025, 11, 31, 23, 59).getTime()

    expect(copyOfferMessage({ folder: 'Yuriful', at: jan1Start }, dec31End)).toBe('This browser’s board was copied to Yuriful on 1 January.')
    expect(copyOfferMessage({ folder: 'Yuriful', at: dec31End }, jan1Start)).toBe('This browser’s board was copied to Yuriful on 31 December.')
    expect(copyOfferMessage({ folder: 'Yuriful', at: prevDec31End }, jan1Start)).toBe('This browser’s board was copied to Yuriful on 31 December 2025.')
  })

  it('rule O3: formats days at the edges of every month in local time, including leap day', () => {
    const now2026 = new Date(2026, 6, 15, 12).getTime()
    const cases: Array<[Date, number, string]> = [
      [new Date(2026, 0, 31, 12), now2026, '31 January'],
      [new Date(2026, 1, 1, 12), now2026, '1 February'],
      [new Date(2026, 1, 28, 12), now2026, '28 February'],
      [new Date(2024, 1, 29, 12), new Date(2024, 2, 1, 12).getTime(), '29 February'],
      [new Date(2024, 1, 29, 12), now2026, '29 February 2024'],
      [new Date(2026, 2, 1, 12), now2026, '1 March'],
      [new Date(2026, 2, 31, 12), now2026, '31 March'],
      [new Date(2026, 3, 30, 12), now2026, '30 April'],
      [new Date(2026, 4, 1, 12), now2026, '1 May'],
      [new Date(2026, 5, 30, 12), now2026, '30 June'],
      [new Date(2026, 6, 31, 12), now2026, '31 July'],
      [new Date(2026, 7, 31, 12), now2026, '31 August'],
      [new Date(2026, 8, 30, 12), now2026, '30 September'],
      [new Date(2026, 9, 31, 12), now2026, '31 October'],
      [new Date(2026, 10, 30, 12), now2026, '30 November'],
      [new Date(2026, 11, 31, 12), now2026, '31 December'],
    ]
    for (const [date, now, expectedDate] of cases) {
      expect(copyOfferMessage({ folder: 'Yuriful', at: date.getTime() }, now), expectedDate).toBe(
        `This browser’s board was copied to Yuriful on ${expectedDate}.`,
      )
    }
  })
})

// ---- copyOfferFailedMessage -----------------------------------------------------------------

describe('copyOfferFailedMessage (rule O6)', () => {
  it('rule O6: formats folder and reason without the reload advice of the automatic first copy', () => {
    expect(copyOfferFailedMessage('Album-review', 'Can’t reach Yuriful')).toBe('Your board could not be copied to Album-review: Can’t reach Yuriful.')
    expect(copyOfferFailedMessage('Studio Vault', 'boards/Notes.board.jsonl is open in another program')).toBe(
      'Your board could not be copied to Studio Vault: boards/Notes.board.jsonl is open in another program.',
    )
  })

  it('rule O6: pairs cleanly with copyFailureReason without doubling the full stop', () => {
    const errors: unknown[] = [
      new VaultUnreachableError(),
      new VaultElsewhereError('Other Vault', 'Album-review'),
      new StorageBusyError('boards/Notes.board.jsonl is open in another program. Close it there, then Retry.'),
      new UnstorableBoardError('Two files in assets hold the id of the image cover.png.'),
      new MissingAssetError(),
      new Error('Yuriful refused this tab (403). '),
    ]
    for (const err of errors) {
      const msg = copyOfferFailedMessage('Album-review', copyFailureReason(err))
      expect(msg.startsWith('Your board could not be copied to Album-review: ')).toBe(true)
      expect(msg.endsWith('.')).toBe(true)
      expect(msg.endsWith('..')).toBe(false)
    }
  })
})

// ---- chooseStore with and without a mark ----------------------------------------------------

describe('chooseStore for a vault answering board: null (rules O1, O2, O3, O10, 31, 33a)', () => {
  const earlierMark: CopiedMark = { folder: 'Yuriful', at: new Date(2026, 11, 3, 10, 0).getTime() }
  const openTime = new Date(2026, 11, 10, 12, 0).getTime()

  it('rule O1: without a mark, the first copy runs by itself as before, writes the mark, and leaves browser storage untouched', async () => {
    await withVault('yuriful-o1-nomark-', undefined, async (h) => {
      const factory = new IDBFactory()
      const doc = completeDoc()
      await seedBrowser(factory, doc, [FRONT, BACK, ORPHAN])
      const dbBefore = await rawDb(factory)
      const marks = memoryStorage()
      const browserWatcher = watched(new IndexedDbBoardStore(factory))

      const { opening } = await openVaultChoice(h, {
        browserBoard: async () => browserWatcher.store,
        storage: () => marks,
        now: () => openTime,
      })

      expect(opening).toEqual({ kind: 'load', notice: copiedNotice(folderOf(h)) })
      expect((opening as { offer?: unknown }).offer).toBeUndefined()
      expect(listBoardFiles(h.folder)).toHaveLength(1)
      expect(assetFiles(h)).toEqual([imageFileName(FRONT), imageFileName(BACK)].sort())
      expect(await h.history()).toHaveLength(1)
      expect(readCopiedMark(marks)).toEqual({ folder: folderOf(h), at: openTime })
      expect(browserWatcher.calls.filter((c) => c !== 'load')).toEqual([])
      expect(await rawDb(factory)).toBe(dbBefore)
    })
  })

  it('rules O2 and O3: with a mark and a browser board, opening resolves to { kind: "load", offer } with copyOfferMessage(mark, now) and asks the vault store nothing', async () => {
    await withVault('yuriful-o2-o3-offer-', undefined, async (h) => {
      const factory = new IDBFactory()
      await seedBrowser(factory, completeDoc(), [FRONT, BACK, ORPHAN])
      const dbBefore = await rawDb(factory)
      const before = snapshotTree(h.folder)
      const marks = storageWithMark(earlierMark)
      const rawMarkBefore = marks.getItem(COPIED_MARK_KEY)
      const browserWatcher = watched(new IndexedDbBoardStore(factory))

      const { opening, vaultCalls } = await openVaultChoice(h, {
        browserBoard: async () => browserWatcher.store,
        storage: () => marks,
        now: () => openTime,
      })

      const offer = expectLoadWithOffer(opening)
      expect(offer.message).toBe(copyOfferMessage(earlierMark, openTime))
      expect(offer.message).toBe('This browser’s board was copied to Yuriful on 3 December.')
      expect(vaultCalls).toEqual([])
      expectVaultEmpty(h, before)
      expect(await h.history()).toEqual([])
      expect(marks.getItem(COPIED_MARK_KEY)).toBe(rawMarkBefore)
      expect(browserWatcher.calls.filter((c) => c !== 'load')).toEqual([])
      expect(await rawDb(factory)).toBe(dbBefore)
    })
  })

  it('rule O3: with a mark and no browser storage (browserBoard returns null), opening resolves to { kind: "load" } with no offer', async () => {
    await withVault('yuriful-o3-nobrowser-', undefined, async (h) => {
      const before = snapshotTree(h.folder)
      const marks = storageWithMark(earlierMark)
      const { opening, vaultCalls } = await openVaultChoice(h, {
        browserBoard: async () => null,
        storage: () => marks,
        now: () => openTime,
      })

      expect(opening).toEqual({ kind: 'load' })
      expect(vaultCalls).toEqual([])
      expectVaultEmpty(h, before)
      expect(readCopiedMark(marks)).toEqual(earlierMark)
    })
  })

  it('rule O3: with a mark and no Yuriful database in the browser, opening resolves to { kind: "load" } with no offer and creates no database (rule 31)', async () => {
    await withVault('yuriful-o3-nodb-', undefined, async (h) => {
      const factory = new IDBFactory()
      vi.stubGlobal('indexedDB', factory)
      const before = snapshotTree(h.folder)
      const marks = storageWithMark(earlierMark)

      const { opening, vaultCalls } = await openVaultChoice(h, {
        storage: () => marks,
        now: () => openTime,
      })

      expect(opening).toEqual({ kind: 'load' })
      expect(await factory.databases()).toEqual([])
      expect(vaultCalls).toEqual([])
      expectVaultEmpty(h, before)
      expect(readCopiedMark(marks)).toEqual(earlierMark)
    })
  })

  it('rule O3: with a mark and a browser database holding no board row, opening resolves to { kind: "load" } with no offer and leaves the database untouched', async () => {
    await withVault('yuriful-o3-norow-', undefined, async (h) => {
      const factory = new IDBFactory()
      await putRaw(factory, null, [ORPHAN])
      const dbBefore = await rawDb(factory)
      const before = snapshotTree(h.folder)
      const marks = storageWithMark(earlierMark)
      const browserWatcher = watched(new IndexedDbBoardStore(factory))

      const { opening, vaultCalls } = await openVaultChoice(h, {
        browserBoard: async () => browserWatcher.store,
        storage: () => marks,
        now: () => openTime,
      })

      expect(opening).toEqual({ kind: 'load' })
      expect(vaultCalls).toEqual([])
      expectVaultEmpty(h, before)
      expect(browserWatcher.calls.filter((c) => c !== 'load')).toEqual([])
      expect(await rawDb(factory)).toBe(dbBefore)
    })
  })

  it('rule O3: with a mark and an untitled empty browser board, opening resolves to { kind: "load" } with no offer and leaves the database untouched', async () => {
    await withVault('yuriful-o3-untitled-empty-', undefined, async (h) => {
      const factory = new IDBFactory()
      await putRaw(factory, { doc: { version: 1, title: DEFAULT_TITLE, objects: [], viewport: BROWSER_VIEW }, rev: 'r1', updatedAt: 1 })
      const dbBefore = await rawDb(factory)
      const before = snapshotTree(h.folder)
      const marks = storageWithMark(earlierMark)
      const browserWatcher = watched(new IndexedDbBoardStore(factory))

      const { opening, vaultCalls } = await openVaultChoice(h, {
        browserBoard: async () => browserWatcher.store,
        storage: () => marks,
        now: () => openTime,
      })

      expect(opening).toEqual({ kind: 'load' })
      expect(vaultCalls).toEqual([])
      expectVaultEmpty(h, before)
      expect(browserWatcher.calls.filter((c) => c !== 'load')).toEqual([])
      expect(await rawDb(factory)).toBe(dbBefore)
    })
  })

  const brokenBoards: Array<[string, (factory: IDBFactory) => Promise<void>]> = [
    ['unreadable', (f) => putRaw(f, { doc: { version: 99, junk: true }, rev: 'r1', updatedAt: 1 })],
    ['from a newer build', (f) => putRaw(f, { doc: serializeDoc(completeDoc('Future board')), rev: 'r1', updatedAt: 1 }, [FRONT, BACK], 5)],
    ['with a missing image', (f) => putRaw(f, { doc: serializeDoc(completeDoc('Missing image')), rev: 'r1', updatedAt: 1 }, [FRONT], 4)],
    ['with an undecodable image', (f) => putRaw(f, { doc: serializeDoc(completeDoc('Broken image')), rev: 'r1', updatedAt: 1 }, [FRONT, { ...BACK, bytes: new Uint8Array([0, 1, 2]).buffer }], 4)],
  ]

  for (const [what, seed] of brokenBoards) {
    it(`rule O3: with a mark and a browser board ${what}, there is an offer and the vault store is asked nothing`, async () => {
      await withVault('yuriful-o3-broken-', undefined, async (h) => {
        const factory = new IDBFactory()
        await seed(factory)
        const dbBefore = await rawDb(factory)
        const before = snapshotTree(h.folder)
        const marks = storageWithMark(earlierMark)
        const browserWatcher = watched(new IndexedDbBoardStore(factory))

        const { opening, vaultCalls } = await openVaultChoice(h, {
          browserBoard: async () => browserWatcher.store,
          storage: () => marks,
          now: () => openTime,
        })

        const offer = expectLoadWithOffer(opening)
        expect(offer.message).toBe(copyOfferMessage(earlierMark, openTime))
        expect(vaultCalls).toEqual([])
        expectVaultEmpty(h, before)
        expect(browserWatcher.calls.filter((c) => c !== 'load')).toEqual([])
        expect(await rawDb(factory)).toBe(dbBefore)
      })
    })
  }

  it('rule O3: with a mark and browser storage held by another tab, there is an offer and the vault store is asked nothing', async () => {
    await withVault('yuriful-o3-busy-', undefined, async (h) => {
      const factory = new IDBFactory()
      await seedBrowser(factory, completeDoc(), [FRONT, BACK])
      const dbBefore = await rawDb(factory)
      const before = snapshotTree(h.folder)
      const marks = storageWithMark(earlierMark)
      const release = await holdFakeDb(factory)
      try {
        const browserWatcher = watched(new IndexedDbBoardStore(factory, { openDeadlineMs: 150 }))
        const { opening, vaultCalls } = await openVaultChoice(h, {
          browserBoard: async () => browserWatcher.store,
          storage: () => marks,
          now: () => openTime,
        })
        const offer = expectLoadWithOffer(opening)
        expect(offer.message).toBe(copyOfferMessage(earlierMark, openTime))
        expect(vaultCalls).toEqual([])
        expectVaultEmpty(h, before)
        expect(browserWatcher.calls.filter((c) => c !== 'load')).toEqual([])
      } finally {
        await release()
      }
      expect(await rawDb(factory)).toBe(dbBefore)
    })
  })

  const unreadableMarks: Array<[string, () => Storage]> = [
    ['not valid JSON', () => memoryStorage({ [COPIED_MARK_KEY]: 'not json' })],
    ['missing folder name', () => memoryStorage({ [COPIED_MARK_KEY]: JSON.stringify({ at: openTime }) })],
    ['empty folder name', () => memoryStorage({ [COPIED_MARK_KEY]: JSON.stringify({ folder: '', at: openTime }) })],
    ['missing timestamp', () => memoryStorage({ [COPIED_MARK_KEY]: JSON.stringify({ folder: 'Yuriful' }) })],
    [
      'storage whose getItem throws',
      () => ({
        ...memoryStorage(),
        getItem: () => {
          throw new Error('Storage access denied')
        },
      }),
    ],
  ]

  for (const [what, makeStorage] of unreadableMarks) {
    it(`rules 33a and O1: an unreadable mark (${what}) counts as no mark, so O1 copies by itself`, async () => {
      await withVault('yuriful-o1-badmark-', undefined, async (h) => {
        const factory = new IDBFactory()
        await seedBrowser(factory, completeDoc(), [FRONT, BACK])
        const dbBefore = await rawDb(factory)
        const marks = makeStorage()

        const { opening } = await openVaultChoice(h, {
          browserBoard: browserOf(factory),
          storage: () => marks,
          now: () => openTime,
        })

        expect(opening).toEqual({ kind: 'load', notice: copiedNotice(folderOf(h)) })
        expect((opening as { offer?: unknown }).offer).toBeUndefined()
        expect(listBoardFiles(h.folder)).toHaveLength(1)
        expect(await h.history()).toHaveLength(1)
        expect(await rawDb(factory)).toBe(dbBefore)
      })
    })
  }

  it('rule 31: with a mark, checking for an offer never saves to, promotes, or prunes a v3 wired board or a v1 board in browser storage', async () => {
    await withVault('yuriful-o3-rule31-', undefined, async (h) => {
      // A wired board in a v3 database (today's editor would promote it on load).
      const factoryV3 = new IDBFactory()
      await putRaw(factoryV3, { doc: serializeDoc(completeDoc()), rev: 'r1', updatedAt: 1 }, [FRONT, BACK, ORPHAN], 3)
      const v3Before = await rawDb(factoryV3)
      const w3 = watched(new IndexedDbBoardStore(factoryV3))
      const res3 = await openVaultChoice(h, {
        browserBoard: async () => w3.store,
        storage: () => storageWithMark(earlierMark),
        now: () => openTime,
      })
      expectLoadWithOffer(res3.opening)
      expect(w3.calls.filter((c) => c !== 'load')).toEqual([])
      expect(await rawDb(factoryV3)).toBe(v3Before)

      // A milestone 1 database at version 1 without a revision.
      const factoryV1 = new IDBFactory()
      const { doc, assets } = milestone1Doc()
      await new LegacyStoreV1(factoryV1).save(doc, assets.map((a) => ({ id: a.id, name: a.name, type: a.type, bytes: a.bytes })))
      const v1Before = await rawDb(factoryV1)
      const w1 = watched(new IndexedDbBoardStore(factoryV1))
      const res1 = await openVaultChoice(h, {
        browserBoard: async () => w1.store,
        storage: () => storageWithMark(earlierMark),
        now: () => openTime,
      })
      expectLoadWithOffer(res1.opening)
      expect(w1.calls.filter((c) => c !== 'load')).toEqual([])
      expect(await rawDb(factoryV1)).toBe(v1Before)
    })
  })

  it.each([
    ['readable', { file: 'Notes.board.jsonl', rev: 'r', id: 'b', state: 'ok' }],
    ['from a newer build', { file: 'Notes.board.jsonl', rev: 'r', id: 'b', state: 'newer' }],
    ['unreadable', { file: 'Notes.board.jsonl', rev: 'r', id: null, state: 'unreadable' }],
    ['held by another program', { file: 'Notes.board.jsonl', rev: null, id: null, state: 'busy' }],
  ])('rule O10: a vault that answers a board (%s) never has an offer and never touches browser storage, even with a mark', async (_what, board) => {
    const browserBoard = vi.fn(async () => null)
    const browserStore = vi.fn()
    const fakeVault = () => ({ load: vi.fn(), save: vi.fn(), pruneAssets: vi.fn() }) as unknown as BoardStore
    const choice = await chooseStore({
      fetch: async () => json(200, { format: 1, folder: 'Yuriful', device: 'naky', vault: 'k', board }),
      vaultStore: fakeVault,
      browserBoard,
      browserStore,
      storage: () => storageWithMark(earlierMark),
      now: () => openTime,
    })

    expect(choice.kind).toBe('vault')
    expect((choice as { opening?: unknown }).opening).toBeUndefined()
    expect(browserBoard).not.toHaveBeenCalled()
    expect(browserStore).not.toHaveBeenCalled()
  })
})

// ---- offer.copy() ---------------------------------------------------------------------------

describe('offer.copy() (rules O4, O5, O6, O7, 31)', () => {
  const earlierMark: CopiedMark = { folder: 'Yuriful', at: new Date(2026, 11, 3, 10, 0).getTime() }
  const openTime = new Date(2026, 11, 10, 12, 0).getTime()
  const copyTime = new Date(2026, 11, 10, 12, 5).getTime()

  it('rules O2 and O4: nothing is copied to the vault until offer.copy() is called', async () => {
    await withVault('yuriful-offer-lazy-', undefined, async (h) => {
      const factory = new IDBFactory()
      await seedBrowser(factory, completeDoc(), [FRONT, BACK])
      const before = snapshotTree(h.folder)
      const marks = storageWithMark(earlierMark)
      let clock = openTime

      const { opening, vaultCalls } = await openVaultChoice(h, {
        browserBoard: browserOf(factory),
        storage: () => marks,
        now: () => clock,
      })

      const offer = expectLoadWithOffer(opening)
      await new Promise((r) => setTimeout(r, 20))
      expect(vaultCalls).toEqual([])
      expectVaultEmpty(h, before)
      expect(await h.history()).toEqual([])
      expect(readCopiedMark(marks)).toEqual(earlierMark)

      clock = copyTime
      expect(await offer.copy()).toEqual({ kind: 'copied', notice: copiedNotice(folderOf(h)) })
      expect(listBoardFiles(h.folder)).toHaveLength(1)
      expect(readCopiedMark(marks)).toEqual({ folder: folderOf(h), at: copyTime })
    })
  })

  it('rule O4: offer.copy() on a complete board copies the board, used images, view, and one history line by Yuriful with base null, updates the mark, and leaves browser storage untouched', async () => {
    await withVault('yuriful-offer-complete-', undefined, async (h) => {
      const factory = new IDBFactory()
      const doc = completeDoc('Moodboard')
      await seedBrowser(factory, doc, [FRONT, BACK, ORPHAN])
      const dbBefore = await rawDb(factory)
      const marks = storageWithMark(earlierMark)
      const browserWatcher = watched(new IndexedDbBoardStore(factory))
      let clock = openTime

      const { opening, views } = await openVaultChoice(h, {
        browserBoard: async () => browserWatcher.store,
        storage: () => marks,
        now: () => clock,
      })
      const offer = expectLoadWithOffer(opening)
      expect(offer.message).toBe(copyOfferMessage(earlierMark, openTime))

      clock = copyTime
      const outcome = await offer.copy()
      expect(outcome).toEqual({ kind: 'copied', notice: copiedNotice(folderOf(h)) })

      // Vault holds the board (without viewport in file; default view for another browser).
      expect(listBoardFiles(h.folder)).toHaveLength(1)
      const other = vaultStore(h)
      const loaded = (await other.load())!
      expect(stateOf(loaded.doc)).toEqual(stateOf(doc))
      expect(loaded.doc.viewport).toEqual({ zoom: 1, panX: 0, panY: 0 })

      // View kept for this browser (rule 27).
      const mine = (await vaultStore(h, views).load())!
      expect(mine.doc.viewport).toEqual(BROWSER_VIEW)

      // Only used images with exact bytes (rule 12, orphan excluded).
      expect(assetFiles(h)).toEqual([imageFileName(FRONT), imageFileName(BACK)].sort())
      for (const a of [FRONT, BACK]) {
        expect([...fs.readFileSync(path.join(h.folder, 'assets', imageFileName(a)))]).toEqual([...new Uint8Array(a.bytes)])
      }

      // One history line by Yuriful with base null.
      const history = await h.history()
      expect(history).toHaveLength(1)
      expect(history[0]!.author).toEqual({ kind: 'yuriful', why: 'import' })
      expect(history[0]!.base).toBeNull()
      expect(history[0]!.at).toBe(copyTime)

      // Mark now names this folder and this time.
      expect(readCopiedMark(marks)).toEqual({ folder: folderOf(h), at: copyTime })

      // Rule 31: browser storage is byte-for-byte unchanged and never saved to or pruned.
      expect(browserWatcher.calls.filter((c) => c !== 'load')).toEqual([])
      expect(await rawDb(factory)).toBe(dbBefore)
    })
  })

  it('rule O4: offer.copy() on a milestone 1 board writes the newest vault shape while keeping the browser database at version 1', async () => {
    await withVault('yuriful-offer-m1-', undefined, async (h) => {
      const factory = new IDBFactory()
      const { doc, assets } = milestone1Doc()
      await new LegacyStoreV1(factory).save(doc, assets.map((a) => ({ id: a.id, name: a.name, type: a.type, bytes: a.bytes })))
      const dbBefore = await rawDb(factory)
      expect(dbBefore).toContain('"version":1')
      const marks = storageWithMark(earlierMark)

      const { opening } = await openVaultChoice(h, {
        browserBoard: browserOf(factory),
        storage: () => marks,
        now: () => copyTime,
      })
      const offer = expectLoadWithOffer(opening)
      expect(await offer.copy()).toEqual({ kind: 'copied', notice: copiedNotice(folderOf(h)) })

      const loaded = (await vaultStore(h).load())!
      expect(stateOf(loaded.doc)).toEqual(stateOf(parseDoc(doc)!))
      expect(fs.readFileSync(path.join(h.folder, 'boards', listBoardFiles(h.folder)[0]!), 'utf8').split('\n')[0]).toContain('"format":1')
      expect((await h.history()).map((l) => l.author)).toEqual([{ kind: 'yuriful', why: 'import' }])
      expect(readCopiedMark(marks)).toEqual({ folder: folderOf(h), at: copyTime })
      expect(await rawDb(factory)).toBe(dbBefore)
    })
  })

  it('rule O5: calling offer.copy() twice at once makes one copy', async () => {
    await withVault('yuriful-offer-twice-', undefined, async (h) => {
      const factory = new IDBFactory()
      await seedBrowser(factory, completeDoc('Concurrent Single Offer'), [FRONT, BACK])
      const dbBefore = await rawDb(factory)
      const marks = storageWithMark(earlierMark)

      const { opening, vaultCalls } = await openVaultChoice(h, {
        browserBoard: browserOf(factory),
        storage: () => marks,
        now: () => copyTime,
      })
      const offer = expectLoadWithOffer(opening)

      // ASSUMED: Calling offer.copy() twice concurrently on the same CopyOffer shares the single
      // in-flight copy, invokes vault.save() once, and resolves both callers to the same copied outcome.
      const [first, second] = await Promise.all([offer.copy(), offer.copy()])
      expect(first).toEqual({ kind: 'copied', notice: copiedNotice(folderOf(h)) })
      expect(second).toEqual({ kind: 'copied', notice: copiedNotice(folderOf(h)) })
      expect(vaultCalls.filter((c) => c === 'save')).toHaveLength(1)
      expect(listBoardFiles(h.folder)).toHaveLength(1)
      expect(assetFiles(h)).toEqual([imageFileName(FRONT), imageFileName(BACK)].sort())
      expect(await h.history()).toHaveLength(1)
      expect(readCopiedMark(marks)).toEqual({ folder: folderOf(h), at: copyTime })
      expect(await rawDb(factory)).toBe(dbBefore)
    })
  })

  const readOnlyCases: Array<[string, (factory: IDBFactory) => Promise<void>, string]> = [
    ['unreadable', (f) => putRaw(f, { doc: { version: 99, junk: true }, rev: 'r1', updatedAt: 1 }), UNREADABLE],
    ['from a newer build', (f) => putRaw(f, { doc: serializeDoc(completeDoc('Future board')), rev: 'r1', updatedAt: 1 }, [FRONT, BACK], 5), NEWER],
    ['with a missing image', (f) => putRaw(f, { doc: serializeDoc(completeDoc('Missing image')), rev: 'r1', updatedAt: 1 }, [FRONT], 4), ONE_IMAGE],
    [
      'with an undecodable image',
      (f) => putRaw(f, { doc: serializeDoc(completeDoc('Broken image')), rev: 'r1', updatedAt: 1 }, [FRONT, { ...BACK, bytes: new Uint8Array([0, 1, 2]).buffer }], 4),
      ONE_IMAGE,
    ],
  ]

  for (const [what, seed, expectedMessage] of readOnlyCases) {
    it(`rule O6: offer.copy() on a browser board ${what} gives blocked with today’s sentence, writes nothing, and leaves the mark as it was`, async () => {
      await withVault('yuriful-o6-ro-', undefined, async (h) => {
        const factory = new IDBFactory()
        await seed(factory)
        const dbBefore = await rawDb(factory)
        const before = snapshotTree(h.folder)
        const marks = storageWithMark(earlierMark)
        const rawMarkBefore = marks.getItem(COPIED_MARK_KEY)

        const { opening } = await openVaultChoice(h, {
          browserBoard: browserOf(factory),
          storage: () => marks,
          now: () => copyTime,
        })
        const offer = expectLoadWithOffer(opening)
        const outcome = await offer.copy()

        expect(outcome.kind).toBe('blocked')
        expect((outcome as Extract<FirstCopyOutcome, { kind: 'blocked' }>).message).toBe(expectedMessage)
        expectVaultEmpty(h, before)
        expect(await h.history()).toEqual([])
        expect(marks.getItem(COPIED_MARK_KEY)).toBe(rawMarkBefore)
        expect(await rawDb(factory)).toBe(dbBefore)
      })
    })
  }

  it('rule O6: offer.copy() when browser storage is held by another tab gives blocked with today’s sentence, writes nothing, and leaves the mark as it was', async () => {
    await withVault('yuriful-o6-idb-busy-', undefined, async (h) => {
      const factory = new IDBFactory()
      await seedBrowser(factory, completeDoc(), [FRONT, BACK])
      const dbBefore = await rawDb(factory)
      const before = snapshotTree(h.folder)
      const marks = storageWithMark(earlierMark)
      const rawMarkBefore = marks.getItem(COPIED_MARK_KEY)
      const release = await holdFakeDb(factory)
      try {
        const { opening } = await openVaultChoice(h, {
          browserBoard: browserOf(factory, { openDeadlineMs: 150 }),
          storage: () => marks,
          now: () => copyTime,
        })
        const offer = expectLoadWithOffer(opening)
        const outcome = await offer.copy()
        expect(outcome).toMatchObject({ kind: 'blocked', message: BUSY, partial: null })
        expectVaultEmpty(h, before)
        expect(await h.history()).toEqual([])
        expect(marks.getItem(COPIED_MARK_KEY)).toBe(rawMarkBefore)
      } finally {
        await release()
      }
      expect(await rawDb(factory)).toBe(dbBefore)
    })
  })

  it('rule O6: offer.copy() when Yuriful is unreachable gives blocked with copyOfferFailedMessage, no board file, and unchanged mark; a later call succeeds once Yuriful is back', async () => {
    await withVault('yuriful-o6-unreachable-', undefined, async (h) => {
      const factory = new IDBFactory()
      const doc = completeDoc('Moodboard')
      await seedBrowser(factory, doc, [FRONT, BACK])
      const dbBefore = await rawDb(factory)
      const marks = storageWithMark(earlierMark)
      const rawMarkBefore = marks.getItem(COPIED_MARK_KEY)

      const { opening } = await openVaultChoice(h, {
        browserBoard: browserOf(factory),
        storage: () => marks,
        now: () => copyTime,
      })
      const offer = expectLoadWithOffer(opening)

      await h.stop()
      const failed = await offer.copy()
      expect(failed).toEqual({
        kind: 'blocked',
        message: copyOfferFailedMessage(folderOf(h), 'Can’t reach Yuriful'),
        partial: (await new IndexedDbBoardStore(factory).load())!.doc,
      })
      expect((failed as { message: string }).message).toBe(`Your board could not be copied to ${folderOf(h)}: Can’t reach Yuriful.`)
      expect(listBoardFiles(h.folder)).toEqual([])
      expect(await h.history()).toEqual([])
      expect(marks.getItem(COPIED_MARK_KEY)).toBe(rawMarkBefore)
      expect(await rawDb(factory)).toBe(dbBefore)

      // ASSUMED: After a failed (blocked) offer.copy(), the in-flight guard clears so calling
      // offer.copy() again (pressing the button again on the strip O6 kept in place) retries and succeeds.
      await h.start()
      expect(await offer.copy()).toEqual({ kind: 'copied', notice: copiedNotice(folderOf(h)) })
      expect(listBoardFiles(h.folder)).toHaveLength(1)
      expect(readCopiedMark(marks)).toEqual({ folder: folderOf(h), at: copyTime })
      expect(await rawDb(factory)).toBe(dbBefore)
    })
  })

  it('rule O6: offer.copy() when the board file is held by another program gives blocked with copyOfferFailedMessage, no board file, and unchanged mark', async () => {
    await withVault('yuriful-o6-held-', undefined, async (h) => {
      const factory = new IDBFactory()
      const doc = completeDoc('Moodboard')
      await seedBrowser(factory, doc, [FRONT, BACK])
      const dbBefore = await rawDb(factory)
      const marks = storageWithMark(earlierMark)
      const rawMarkBefore = marks.getItem(COPIED_MARK_KEY)

      const { opening } = await openVaultChoice(h, {
        browserBoard: browserOf(factory),
        storage: () => marks,
        now: () => copyTime,
      })
      const offer = expectLoadWithOffer(opening)

      const real = globalThis.fetch
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) =>
        String(input).endsWith('/api/save')
          ? json(503, { ok: false, error: 'busy', file: 'boards/Moodboard.board.jsonl' })
          : real(input, init),
      )

      const outcome = await offer.copy()
      expect(outcome).toEqual({
        kind: 'blocked',
        message: copyOfferFailedMessage(folderOf(h), 'boards/Moodboard.board.jsonl is open in another program'),
        partial: (await new IndexedDbBoardStore(factory).load())!.doc,
      })
      expect(listBoardFiles(h.folder)).toEqual([])
      expect(await h.history()).toEqual([])
      expect(marks.getItem(COPIED_MARK_KEY)).toBe(rawMarkBefore)
      expect(await rawDb(factory)).toBe(dbBefore)
    })
  })

  it('rule O6: offer.copy() when the folder refuses an image gives blocked with copyOfferFailedMessage, no board file or image, and unchanged mark', async () => {
    await withVault('yuriful-o6-refused-image-', undefined, async (h) => {
      const factory = new IDBFactory()
      const odd = makeAsset('----', 'cover.png', 'image/png', 4)
      const doc = parseDoc({
        version: 1,
        title: 'Odd image',
        objects: [{ type: 'image', id: 'img-odd', left: 0, top: 0, angle: 0, assetId: odd.id, scaleX: 1, scaleY: 1 }],
        viewport: BROWSER_VIEW,
      })!
      await seedBrowser(factory, doc, [odd])
      const dbBefore = await rawDb(factory)
      const marks = storageWithMark(earlierMark)
      const rawMarkBefore = marks.getItem(COPIED_MARK_KEY)

      const { opening } = await openVaultChoice(h, {
        browserBoard: browserOf(factory),
        storage: () => marks,
        now: () => copyTime,
      })
      const offer = expectLoadWithOffer(opening)
      const outcome = await offer.copy()

      expect(outcome.kind).toBe('blocked')
      const message = (outcome as Extract<FirstCopyOutcome, { kind: 'blocked' }>).message
      const prefix = `Your board could not be copied to ${folderOf(h)}: `
      expect(message.startsWith(prefix)).toBe(true)
      expect(message.endsWith('.')).toBe(true)
      expect(message.endsWith('..')).toBe(false)
      expect(message).not.toContain('Reload to try again.')
      const reason = message.slice(prefix.length, -1)
      expect(reason).toContain('cover.png')
      expect(message).toBe(copyOfferFailedMessage(folderOf(h), reason))
      expect(listBoardFiles(h.folder)).toEqual([])
      expect(assetFiles(h)).toEqual([])
      expect(await h.history()).toEqual([])
      expect(marks.getItem(COPIED_MARK_KEY)).toBe(rawMarkBefore)
      expect(await rawDb(factory)).toBe(dbBefore)
    })
  })

  it('rule O7: offer.copy() when another store’s copy landed first returns refused and leaves this tab’s mark unchanged', async () => {
    await withVault('yuriful-o7-refused-', undefined, async (h) => {
      const factory = new IDBFactory()
      const doc = completeDoc('Moodboard')
      await seedBrowser(factory, doc, [FRONT, BACK])
      const dbBefore = await rawDb(factory)
      const marksA = storageWithMark(earlierMark)
      const marksB = storageWithMark(earlierMark)

      const [resA, resB] = await Promise.all([
        openVaultChoice(h, { browserBoard: browserOf(factory), storage: () => marksA, now: () => copyTime }),
        openVaultChoice(h, { browserBoard: browserOf(factory), storage: () => marksB, now: () => copyTime }),
      ])
      const offerA = expectLoadWithOffer(resA.opening)
      const offerB = expectLoadWithOffer(resB.opening)

      expect(await offerA.copy()).toEqual({ kind: 'copied', notice: copiedNotice(folderOf(h)) })
      expect(await offerB.copy()).toEqual({ kind: 'refused' })

      expect(listBoardFiles(h.folder)).toHaveLength(1)
      expect(assetFiles(h)).toEqual([imageFileName(FRONT), imageFileName(BACK)].sort())
      expect(await h.history()).toHaveLength(1)
      expect(readCopiedMark(marksA)).toEqual({ folder: folderOf(h), at: copyTime })
      expect(readCopiedMark(marksB)).toEqual(earlierMark)
      expect(stateOf((await resB.store.load())!.doc)).toEqual(stateOf(doc))
      expect(await rawDb(factory)).toBe(dbBefore)
    })
  })

  it('rule O7: two offers racing on the same empty vault produce one copied and one refused, with one board file, one history line, and each image once', async () => {
    await withVault('yuriful-o7-race-', undefined, async (h) => {
      const factory = new IDBFactory()
      const doc = completeDoc('Racing Offer Board')
      await seedBrowser(factory, doc, [FRONT, BACK])
      const dbBefore = await rawDb(factory)
      const marksA = storageWithMark(earlierMark)
      const marksB = storageWithMark(earlierMark)

      const [resA, resB] = await Promise.all([
        openVaultChoice(h, { browserBoard: browserOf(factory), storage: () => marksA, now: () => copyTime }),
        openVaultChoice(h, { browserBoard: browserOf(factory), storage: () => marksB, now: () => copyTime }),
      ])
      const offerA = expectLoadWithOffer(resA.opening)
      const offerB = expectLoadWithOffer(resB.opening)

      const outcomes = await Promise.all([offerA.copy(), offerB.copy()])
      expect(outcomes.map((o) => o.kind).sort()).toEqual(['copied', 'refused'])
      expect(listBoardFiles(h.folder)).toHaveLength(1)
      expect(assetFiles(h)).toEqual([imageFileName(FRONT), imageFileName(BACK)].sort())
      expect(await h.history()).toHaveLength(1)
      const updatedMarks = [marksA, marksB].filter((m) => readCopiedMark(m)?.folder === folderOf(h))
      expect(updatedMarks).toHaveLength(1)
      const refusedStore = outcomes[0]!.kind === 'refused' ? resA.store : resB.store
      expect(stateOf((await refusedStore.load())!.doc)).toEqual(stateOf(doc))
      expect(await rawDb(factory)).toBe(dbBefore)
    })
  })
})
