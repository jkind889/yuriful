// @vitest-environment node
/// <reference types="node" />
/**
 * Slice 2d, the first copy (rules 30 to 33a), tested without a browser: the browser's storage is a
 * real `IndexedDbBoardStore` over fake-indexeddb, the vault is the real server on a temporary folder
 * (`startVault`), and the tab's store is the real `HttpBoardStore`.
 */
import { IDBFactory } from 'fake-indexeddb'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseDoc, serializeDoc } from '../model/doc.ts'
import { diffBoards } from '../model/ops.ts'
import type { BoardState } from '../model/ops.ts'
import { DEFAULT_TITLE } from '../model/types.ts'
import type { BoardDoc, StoredAsset, Viewport } from '../model/types.ts'
import { imageFileName } from '../model/vaultNames.ts'
import {
  ABSENT,
  BoardConflictError,
  browserHoldsDatabase,
  IndexedDbBoardStore,
  MissingAssetError,
  NewerBoardError,
  StorageBusyError,
  UnreadableBoardError,
  UnstorableBoardError,
  VaultElsewhereError,
  VaultUnreachableError,
} from './boardStore.ts'
import type { BoardStore, LoadedBoard, OpEntry, RevisionToken } from './boardStore.ts'
import { chooseStore } from './chooseStore.ts'
import {
  COPIED_MARK_KEY,
  copiedNotice,
  copyFailedMessage,
  copyFailureReason,
  firstCopy,
  movedToVaultMessage,
  openingOf,
  openMovedBoard,
} from './firstCopy.ts'
import type { FirstCopyOutcome } from './firstCopy.ts'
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

/** A board with everything a board can carry: frames, a cropped and a locked image, a caption, linked and rich text, a wire, an appearance. */
function completeDoc(title = 'Album review: Blonde'): BoardDoc {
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
      {
        type: 'text',
        id: 'txt-rich',
        frameId: 'f1',
        left: 160,
        top: 300,
        angle: 0,
        text: 'Pressing notes\nCheck 2016 gatefold',
        fontSize: 16,
        width: 300,
        height: 140,
        surface: 'card',
        blocks: [
          { type: 'heading', level: 2, content: [{ text: 'Pressing notes' }] },
          { type: 'taskList', items: [{ checked: false, blocks: [{ type: 'paragraph', content: [{ text: 'Check 2016 gatefold' }] }] }] },
        ],
      },
    ],
    wires: [{ id: 'w1', fromFrameId: 'f1', fromEdge: 'right', toFrameId: 'f2', toEdge: 'left', arrow: true }],
    viewport: BROWSER_VIEW,
    appearance: { style: { background: '#f3e9d6', pattern: 'grid', patternColor: '#cdbda0' } },
  })
  if (!doc) throw new Error('fixture does not parse')
  return doc
}

/** A frameless board as milestone 1 wrote it. */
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

const EMPTY: BoardState = { title: DEFAULT_TITLE, frames: [], objects: [] }

/** Everything in the browser's database, read without going through the store: version, store names, rows and asset bytes. */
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

/** Puts a raw row (and assets) into the browser's database, at `version` when given. */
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

/** Seeds the browser's storage through today's store, as the app would have written it. */
async function seedBrowser(factory: IDBFactory, doc: BoardDoc, assets: StoredAsset[]): Promise<void> {
  const seeding = new IndexedDbBoardStore(factory)
  await seeding.save(doc, ABSENT, (id) => assets.find((a) => a.id === id))
  for (const extra of assets) if (!doc.objects.some((o) => o.type === 'image' && o.assetId === extra.id)) await putRaw(factory, null, [extra])
}

/** The browser's store as the tab finds it: null when the browser holds no Yuriful database. */
const browserOf = (factory: IDBFactory, opts?: { openDeadlineMs?: number }) => async (): Promise<BoardStore | null> =>
  (await browserHoldsDatabase(factory)) === false ? null : new IndexedDbBoardStore(factory, opts)

/** A browser store that records every call, so a test can say it was never written to or pruned. */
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

function copyInto(h: VaultHarness, factory: IDBFactory, extra: { views?: ViewStore; marks?: Storage; store?: BoardStore; now?: () => number } = {}) {
  const marks = extra.marks ?? memoryStorage()
  const views = extra.views ?? memoryViews()
  const store = extra.store ?? vaultStore(h, views)
  return {
    marks,
    views,
    store,
    run: () => firstCopy({ folder: folderOf(h), vault: store, browser: browserOf(factory), decode, marks, now: extra.now }),
  }
}

const assetFiles = (h: VaultHarness) => listDirEntries(path.join(h.folder, 'assets'))
const expectVaultEmpty = (h: VaultHarness, before: string) => {
  expect(listBoardFiles(h.folder)).toEqual([])
  expect(snapshotTree(path.join(h.folder, 'boards'))).toBe('[]')
  expect(snapshotTree(h.folder)).toBe(before)
}

// ---- the grid, "Vault has no board" ---------------------------------------------------------

describe('the first copy, vault has no board (rules 30 to 32; points 1 to 7)', () => {
  it('the browser holds nothing: a new board, nothing written in the vault, no database made, no mark', async () => {
    await withVault('yuriful-copy-nothing-', undefined, async (h) => {
      const factory = new IDBFactory()
      const before = snapshotTree(h.folder)
      const copy = copyInto(h, factory)
      expect(await copy.run()).toEqual({ kind: 'new' })
      expect(await factory.databases()).toEqual([]) // point 2: none is made
      expectVaultEmpty(h, before)
      expect(copy.marks.getItem(COPIED_MARK_KEY)).toBeNull()
    })
  })

  it('the browser holds a database with no board: a new board, and the database is left exactly as it was', async () => {
    await withVault('yuriful-copy-norow-', undefined, async (h) => {
      const factory = new IDBFactory()
      await putRaw(factory, null, [ORPHAN])
      const dbBefore = await rawDb(factory)
      const before = snapshotTree(h.folder)
      const copy = copyInto(h, factory)
      expect(await copy.run()).toEqual({ kind: 'new' })
      expect(await rawDb(factory)).toBe(dbBefore)
      expectVaultEmpty(h, before)
      expect(copy.marks.getItem(COPIED_MARK_KEY)).toBeNull()
    })
  })

  it('the browser holds an untitled board with nothing on it: a new board, no copy, no mark', async () => {
    await withVault('yuriful-copy-blank-', undefined, async (h) => {
      const factory = new IDBFactory()
      await putRaw(factory, { doc: { version: 1, title: DEFAULT_TITLE, objects: [], viewport: BROWSER_VIEW }, rev: 'r1', updatedAt: 1 })
      const dbBefore = await rawDb(factory)
      const before = snapshotTree(h.folder)
      const copy = copyInto(h, factory)
      expect(await copy.run()).toEqual({ kind: 'new' })
      expect(await rawDb(factory)).toBe(dbBefore)
      expectVaultEmpty(h, before)
      expect(copy.marks.getItem(COPIED_MARK_KEY)).toBeNull()
    })
  })

  it('a complete board is copied: one board file, each used image once with its bytes, one history line by Yuriful, the view kept, the mark written, the browser untouched', async () => {
    await withVault('yuriful-copy-complete-', undefined, async (h) => {
      const factory = new IDBFactory()
      const doc = completeDoc()
      await seedBrowser(factory, doc, [FRONT, BACK, ORPHAN])
      const dbBefore = await rawDb(factory)
      const copy = copyInto(h, factory, { now: () => 1_733_250_000_123 })

      expect(await copy.run()).toEqual({ kind: 'copied', notice: copiedNotice(folderOf(h)) })

      // The board, read back by another tab, is the browser's in everything but the view.
      expect(listBoardFiles(h.folder)).toHaveLength(1)
      const other = vaultStore(h)
      const loaded = (await other.load())!
      expect(stateOf(loaded.doc)).toEqual(stateOf(doc))
      expect(loaded.doc.viewport).toEqual({ zoom: 1, panX: 0, panY: 0 }) // another browser: the default view (rule 27)
      // Only the images the board uses, under their rule 12 names, with their bytes.
      expect(assetFiles(h)).toEqual([imageFileName(FRONT), imageFileName(BACK)].sort())
      for (const a of [FRONT, BACK]) expect([...fs.readFileSync(path.join(h.folder, 'assets', imageFileName(a)))]).toEqual([...new Uint8Array(a.bytes)])
      // One history line, by Yuriful, from nothing.
      const history = await h.history()
      expect(history).toHaveLength(1)
      expect(history[0]!.author).toEqual({ kind: 'yuriful', why: 'import' })
      expect(history[0]!.base).toBeNull()
      expect(history[0]!.at).toBe(1_733_250_000_123)
      // The view is kept for this browser: the same tab's store, and a fresh store over the same browser storage.
      const mine = (await vaultStore(h, copy.views).load())!
      expect(mine.doc.viewport).toEqual(BROWSER_VIEW)
      // The mark, after the acknowledged save.
      expect(JSON.parse(copy.marks.getItem(COPIED_MARK_KEY)!)).toEqual({ folder: folderOf(h), at: 1_733_250_000_123 })
      // Rule 31: the browser's storage is byte for byte what it was, the unused image included.
      expect(await rawDb(factory)).toBe(dbBefore)
    })
  })

  it('a milestone 1 board is copied in the newest shape, and the browser database stays at version 1 without a revision', async () => {
    await withVault('yuriful-copy-m1-', undefined, async (h) => {
      const factory = new IDBFactory()
      const { doc, assets } = milestone1Doc()
      await new LegacyStoreV1(factory).save(doc, assets.map((a) => ({ id: a.id, name: a.name, type: a.type, bytes: a.bytes })))
      const dbBefore = await rawDb(factory)
      expect(dbBefore).toContain('"version":1')
      const copy = copyInto(h, factory)
      expect((await copy.run()).kind).toBe('copied')
      const loaded = (await vaultStore(h).load())!
      expect(stateOf(loaded.doc)).toEqual(stateOf(parseDoc(doc)!))
      expect(fs.readFileSync(path.join(h.folder, 'boards', listBoardFiles(h.folder)[0]!), 'utf8').split('\n')[0]).toContain('"format":1')
      expect(await rawDb(factory)).toBe(dbBefore)
      expect((await h.history()).map((l) => l.author)).toEqual([{ kind: 'yuriful', why: 'import' }])
    })
  })

  const notCopied: Array<[string, (factory: IDBFactory) => Promise<void>, string, (partial: BoardDoc | null) => void]> = [
    ['unreadable', (f) => putRaw(f, { doc: { version: 99, junk: true }, rev: 'r1', updatedAt: 1 }), UNREADABLE, (p) => expect(p).toBeNull()],
    ['from a newer build', (f) => putRaw(f, { doc: serializeDoc(completeDoc('From the future')), rev: 'r1', updatedAt: 1 }, [FRONT, BACK], 5), NEWER, (p) => expect(p).toBeNull()],
    [
      'with a missing image',
      (f) => putRaw(f, { doc: serializeDoc(completeDoc('Missing image')), rev: 'r1', updatedAt: 1 }, [FRONT], 4),
      ONE_IMAGE,
      (p) => expect(p?.objects.map((o) => o.id)).toEqual(['img-front', 'cap-front', 'txt-linked', 'txt-rich']),
    ],
    [
      'with an image that will not decode',
      (f) => putRaw(f, { doc: serializeDoc(completeDoc('Broken image')), rev: 'r1', updatedAt: 1 }, [FRONT, { ...BACK, bytes: new Uint8Array([0, 1, 2]).buffer }], 4),
      ONE_IMAGE,
      (p) => expect(p?.objects.some((o) => o.id === 'img-back')).toBe(false),
    ],
  ]

  for (const [what, seed, message, partial] of notCopied) {
    it(`a board ${what} is not copied: today's sentence, the vault stays empty, no mark, the browser untouched (rule 32)`, async () => {
      await withVault('yuriful-copy-not-', undefined, async (h) => {
        const factory = new IDBFactory()
        await seed(factory)
        const dbBefore = await rawDb(factory)
        const before = snapshotTree(h.folder)
        const copy = copyInto(h, factory)
        const outcome = await copy.run()
        expect(outcome.kind).toBe('blocked')
        expect((outcome as Extract<FirstCopyOutcome, { kind: 'blocked' }>).message).toBe(message)
        partial((outcome as Extract<FirstCopyOutcome, { kind: 'blocked' }>).partial)
        expectVaultEmpty(h, before)
        expect(copy.marks.getItem(COPIED_MARK_KEY)).toBeNull()
        expect(await rawDb(factory)).toBe(dbBefore)
      })
    })
  }

  it('storage held by another tab: today’s sentence, nothing copied; once released a new try copies (rule 32, point 5)', async () => {
    await withVault('yuriful-copy-busy-', undefined, async (h) => {
      const factory = new IDBFactory()
      await seedBrowser(factory, completeDoc('Held by another tab'), [FRONT, BACK])
      const dbBefore = await rawDb(factory)
      // Another tab holds a connection that ignores versionchange, and an upgrade waits behind it.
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

      const before = snapshotTree(h.folder)
      const marks = memoryStorage()
      const held = await firstCopy({ folder: folderOf(h), vault: vaultStore(h), browser: browserOf(factory, { openDeadlineMs: 150 }), decode, marks })
      expect(held).toMatchObject({ kind: 'blocked', message: BUSY, partial: null })
      expectVaultEmpty(h, before)
      expect(marks.getItem(COPIED_MARK_KEY)).toBeNull()

      blocker.close()
      await upgradeDone
      expect(await rawDb(factory)).toBe(dbBefore)
      const retry = await firstCopy({ folder: folderOf(h), vault: vaultStore(h), browser: browserOf(factory), decode, marks })
      expect(retry.kind).toBe('copied')
      expect(listBoardFiles(h.folder)).toHaveLength(1)
      expect(await rawDb(factory)).toBe(dbBefore)
    })
  })
})

// ---- point 6: a copy that cannot be saved ------------------------------------------------------

describe('a copy that cannot be saved (point 6)', () => {
  const expectFailed = (outcome: FirstCopyOutcome, folder: string, reason: string, doc: BoardDoc) => {
    expect(outcome).toEqual({ kind: 'blocked', message: copyFailedMessage(folder, reason), partial: doc })
  }

  it('Yuriful gone after it answered: the browser’s board read-only with the reason, no board file, no mark; a later try copies', async () => {
    await withVault('yuriful-copy-gone-', undefined, async (h) => {
      const factory = new IDBFactory()
      const doc = completeDoc()
      await seedBrowser(factory, doc, [FRONT, BACK])
      const dbBefore = await rawDb(factory)
      const copy = copyInto(h, factory)
      await h.stop()
      const outcome = await copy.run()
      expectFailed(outcome, folderOf(h), 'Can’t reach Yuriful', (await new IndexedDbBoardStore(factory).load())!.doc)
      expect((outcome as { message: string }).message).toBe(
        `Your board could not be copied to ${folderOf(h)}: Can’t reach Yuriful. Nothing was changed. Reload to try again.`,
      )
      expect(listBoardFiles(h.folder)).toEqual([])
      expect(copy.marks.getItem(COPIED_MARK_KEY)).toBeNull()
      expect(await rawDb(factory)).toBe(dbBefore)

      await h.start()
      const again = copyInto(h, factory, { marks: copy.marks })
      expect((await again.run()).kind).toBe('copied')
      expect(copy.marks.getItem(COPIED_MARK_KEY)).not.toBeNull()
    })
  })

  it('Yuriful stopped part way, after an image: no board file and no mark; the next try copies and uses the image already there', async () => {
    await withVault('yuriful-copy-cut-', undefined, async (h) => {
      const factory = new IDBFactory()
      await seedBrowser(factory, completeDoc(), [FRONT, BACK])
      const copy = copyInto(h, factory)
      h.stopAfter('image')
      const outcome = await copy.run()
      expect(outcome).toMatchObject({ kind: 'blocked', message: copyFailedMessage(folderOf(h), 'Can’t reach Yuriful') })
      expect(listBoardFiles(h.folder)).toEqual([])
      expect(await h.history()).toEqual([])
      expect(copy.marks.getItem(COPIED_MARK_KEY)).toBeNull()

      await h.start()
      const again = copyInto(h, factory, { marks: copy.marks })
      expect((await again.run()).kind).toBe('copied')
      expect(assetFiles(h)).toEqual([imageFileName(FRONT), imageFileName(BACK)].sort())
      expect(await h.history()).toHaveLength(1)
    })
  })

  it('a board file held by another program: the file named in the reason, nothing written, no mark', async () => {
    await withVault('yuriful-copy-held-', undefined, async (h) => {
      const factory = new IDBFactory()
      const doc = completeDoc()
      await seedBrowser(factory, doc, [FRONT, BACK])
      const real = globalThis.fetch
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) =>
        String(input).endsWith('/api/save')
          ? new Response(JSON.stringify({ ok: false, error: 'busy', file: 'boards/Album review- Blonde.board.jsonl' }), { status: 503, headers: { 'Content-Type': 'application/json' } })
          : real(input, init),
      )
      const copy = copyInto(h, factory)
      const outcome = await copy.run()
      expectFailed(outcome, folderOf(h), 'boards/Album review- Blonde.board.jsonl is open in another program', (await new IndexedDbBoardStore(factory).load())!.doc)
      expect(listBoardFiles(h.folder)).toEqual([])
      expect(copy.marks.getItem(COPIED_MARK_KEY)).toBeNull()
    })
  })

  it('an image the folder refuses: the folder’s own reason without its full stop, no board file, no mark', async () => {
    await withVault('yuriful-copy-refused-image-', undefined, async (h) => {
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
      const copy = copyInto(h, factory)
      const outcome = await copy.run()
      expect(outcome.kind).toBe('blocked')
      const message = (outcome as { message: string }).message
      const prefix = `Your board could not be copied to ${folderOf(h)}: `
      const suffix = '. Nothing was changed. Reload to try again.'
      expect(message.startsWith(prefix)).toBe(true)
      expect(message.endsWith(suffix)).toBe(true)
      const reason = message.slice(prefix.length, -suffix.length)
      expect(reason).toContain('cover.png')
      expect(reason.endsWith('.')).toBe(false)
      expect(listBoardFiles(h.folder)).toEqual([])
      expect(assetFiles(h)).toEqual([])
      expect(copy.marks.getItem(COPIED_MARK_KEY)).toBeNull()
      expect(await rawDb(factory)).toBe(dbBefore)
    })
  })

  it('pinned limit: a copy whose answer is lost after it landed is reported as failed; the vault then has a board, so the next start opens it and no mark is written', async () => {
    await withVault('yuriful-copy-lost-answer-', undefined, async (h) => {
      const factory = new IDBFactory()
      await seedBrowser(factory, completeDoc(), [FRONT, BACK])
      const copy = copyInto(h, factory)
      h.stopAfter('answer')
      expect((await copy.run()).kind).toBe('blocked')
      expect(listBoardFiles(h.folder)).toHaveLength(1)
      expect(copy.marks.getItem(COPIED_MARK_KEY)).toBeNull()
      await h.start()
      const browserBoard = vi.fn(async () => new IndexedDbBoardStore(factory) as BoardStore)
      const choice = await chooseStore({
        fetch: (input, init) => globalThis.fetch(`${h.url}${String(input)}`, { ...init, headers: { Authorization: `Bearer ${h.token}` } }),
        vaultStore: () => vaultStore(h),
        browserBoard,
        storage: () => copy.marks,
      })
      expect(choice.kind).toBe('vault')
      expect((choice as { opening?: unknown }).opening).toBeUndefined()
      expect(browserBoard).not.toHaveBeenCalled()
    })
  })
})

// ---- point 7: two tabs ---------------------------------------------------------------------

describe('two tabs open the empty vault at once (point 7)', () => {
  it('one copy lands, the other is refused and opens the vault’s board; one board, one history line, each image once, one mark', async () => {
    await withVault('yuriful-copy-two-', undefined, async (h) => {
      const factory = new IDBFactory()
      const doc = completeDoc('Two Tabs Board')
      await seedBrowser(factory, doc, [FRONT, BACK])
      const a = copyInto(h, factory)
      const b = copyInto(h, factory)
      const outcomes = await Promise.all([a.run(), b.run()])
      expect(outcomes.map((o) => o.kind).sort()).toEqual(['copied', 'refused'])
      expect(listBoardFiles(h.folder)).toHaveLength(1)
      expect(await h.history()).toHaveLength(1)
      expect(assetFiles(h)).toEqual([imageFileName(FRONT), imageFileName(BACK)].sort())
      const marked = [a.marks, b.marks].filter((m) => m.getItem(COPIED_MARK_KEY) !== null)
      expect(marked).toHaveLength(1)
      expect(openingOf(outcomes.find((o) => o.kind === 'refused')!)).toEqual({ kind: 'load' })
      // The refused tab's store opens the vault's board, the copied one.
      const refusedStore = outcomes[0]!.kind === 'refused' ? a.store : b.store
      expect(stateOf((await refusedStore.load())!.doc)).toEqual(stateOf(doc))
    })
  })

  it('a refusal of either kind (another tab, or a board from a newer build) opens the vault’s board without a notice or mark', async () => {
    for (const error of [new BoardConflictError(), new BoardConflictError('This board was changed outside Yuriful.', true), new NewerBoardError()]) {
      const factory = new IDBFactory()
      await seedBrowser(factory, completeDoc(), [FRONT, BACK])
      const marks = memoryStorage()
      const vault: BoardStore = { load: async () => null, save: () => Promise.reject(error), pruneAssets: async () => {} }
      expect(await firstCopy({ folder: 'Studio', vault, browser: browserOf(factory), decode, marks })).toEqual({ kind: 'refused' })
      expect(marks.getItem(COPIED_MARK_KEY)).toBeNull()
    }
  })
})

// ---- the mark, the entry, the save --------------------------------------------------------------

describe('what the copy hands the vault, and when it writes the mark (points 4 and 8)', () => {
  function deferredSave() {
    let resolve!: (t: RevisionToken) => void
    let reject!: (e: unknown) => void
    const calls: Array<{ doc: BoardDoc; expected: RevisionToken; entry?: OpEntry; bytes: (id: string) => StoredAsset | undefined }> = []
    const promise = new Promise<RevisionToken>((res, rej) => {
      resolve = res
      reject = rej
    })
    const vault: BoardStore = {
      load: async () => null,
      save: (doc, expected, bytes, entry) => {
        calls.push({ doc, expected, bytes, ...(entry && { entry }) })
        return promise
      },
      pruneAssets: async () => {},
    }
    return { vault, calls, resolve, reject }
  }
  const until = async (cond: () => boolean) => {
    for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5))
  }

  it('the mark is written only after the vault acknowledges the save, with the folder’s name and the time', async () => {
    const factory = new IDBFactory()
    await seedBrowser(factory, completeDoc(), [FRONT, BACK])
    const marks = memoryStorage()
    const save = deferredSave()
    const running = firstCopy({ folder: 'Studio Vault', vault: save.vault, browser: browserOf(factory), decode, marks, now: () => 42 })
    await until(() => save.calls.length > 0)
    expect(save.calls).toHaveLength(1)
    expect(marks.getItem(COPIED_MARK_KEY)).toBeNull() // asked, not yet acknowledged
    save.resolve({ kind: 'rev', rev: 'r1' })
    expect(await running).toEqual({ kind: 'copied', notice: 'Your board was copied to Studio Vault. The copy in this browser is unchanged.' })
    expect(JSON.parse(marks.getItem(COPIED_MARK_KEY)!)).toEqual({ folder: 'Studio Vault', at: 42 })
  })

  it('a save that fails writes no mark', async () => {
    const factory = new IDBFactory()
    await seedBrowser(factory, completeDoc(), [FRONT, BACK])
    const marks = memoryStorage()
    const save = deferredSave()
    const running = firstCopy({ folder: 'Studio', vault: save.vault, browser: browserOf(factory), decode, marks })
    await until(() => save.calls.length > 0)
    save.reject(new UnstorableBoardError())
    expect((await running).kind).toBe('blocked')
    expect(marks.getItem(COPIED_MARK_KEY)).toBeNull()
  })

  it('one save of the whole board from nothing, with the images’ bytes and an entry by Yuriful (not a person) from the empty board', async () => {
    const factory = new IDBFactory()
    const doc = completeDoc()
    await seedBrowser(factory, doc, [FRONT, BACK, ORPHAN])
    const save = deferredSave()
    const running = firstCopy({ folder: 'Studio', vault: save.vault, browser: browserOf(factory), decode, marks: memoryStorage(), now: () => 7 })
    await until(() => save.calls.length > 0)
    save.resolve({ kind: 'rev', rev: 'r1' })
    await running
    const call = save.calls[0]!
    expect(call.expected).toEqual(ABSENT)
    expect(stateOf(call.doc)).toEqual(stateOf(doc))
    expect(call.doc.viewport).toEqual(BROWSER_VIEW) // the vault's store keeps it for this browser
    expect(call.entry).toEqual({ ops: diffBoards(EMPTY, doc), author: { kind: 'yuriful', why: 'import' }, at: 7, base: ABSENT })
    expect(new Uint8Array(call.bytes(FRONT.id)!.bytes)).toEqual(new Uint8Array(FRONT.bytes))
    expect(call.bytes(BACK.id)?.name).toBe(BACK.name)
  })

  it('a mark that cannot be written does not undo the copy', async () => {
    const factory = new IDBFactory()
    await seedBrowser(factory, completeDoc(), [FRONT, BACK])
    const save = deferredSave()
    const marks = { setItem: () => { throw new Error('QuotaExceededError') } }
    const running = firstCopy({ folder: 'Studio', vault: save.vault, browser: browserOf(factory), decode, marks })
    await until(() => save.calls.length > 0)
    save.resolve({ kind: 'rev', rev: 'r1' })
    expect((await running).kind).toBe('copied')
  })

  it('the browser’s store is only loaded: never saved to, promoted or pruned, whatever the outcome', async () => {
    for (const result of ['copied', 'failed', 'refused'] as const) {
      const factory = new IDBFactory()
      // A wired board in a version 3 database: today's editor would promote it on load (needsWireFence).
      await putRaw(factory, { doc: serializeDoc(completeDoc()), rev: 'r1', updatedAt: 1 }, [FRONT, BACK], 3)
      const dbBefore = await rawDb(factory)
      const w = watched(new IndexedDbBoardStore(factory))
      const vault: BoardStore = {
        load: async () => null,
        save: async () => {
          if (result === 'failed') throw new VaultUnreachableError()
          if (result === 'refused') throw new BoardConflictError()
          return { kind: 'rev', rev: 'r1' }
        },
        pruneAssets: async () => {},
      }
      await firstCopy({ folder: 'Studio', vault, browser: async () => w.store, decode, marks: memoryStorage() })
      expect(w.calls).toEqual(['load'])
      expect(await rawDb(factory)).toBe(dbBefore)
    }
  })

  it('the browser’s storage is never asked for when it cannot be reached; the vault then opens new', async () => {
    const marks = memoryStorage()
    const vault: BoardStore = { load: async () => null, save: vi.fn(), pruneAssets: async () => {} }
    expect(
      await firstCopy({
        folder: 'Studio',
        vault,
        browser: async () => {
          throw new Error('SecurityError')
        },
        decode,
        marks,
      }),
    ).toEqual({ kind: 'new' })
    expect(vault.save).not.toHaveBeenCalled()
  })
})

describe('copyFailureReason: one clause, no full stop of its own', () => {
  it.each([
    [new VaultUnreachableError(), 'Can’t reach Yuriful'],
    [new VaultElsewhereError('Other Vault', 'Studio'), 'Yuriful is running on Other Vault now'],
    [new StorageBusyError('boards/Notes.board.jsonl is open in another program. Close it there, then Retry.'), 'boards/Notes.board.jsonl is open in another program'],
    [new UnstorableBoardError('Two files in assets hold the id of the image cover.png.'), 'Two files in assets hold the id of the image cover.png'],
    [new UnstorableBoardError(), 'Something on this board cannot be stored, such as a text that is too long, so the board was not saved'],
    [new MissingAssetError(), 'An image on this board has no stored data, so the board was not saved'],
    [new Error('Yuriful refused this tab (403). '), 'Yuriful refused this tab (403)'],
    [new Error(''), 'unknown error'],
    ['not an error', 'unknown error'],
  ])('%s', (error, reason) => {
    expect(copyFailureReason(error)).toBe(reason)
    expect(copyFailedMessage('Studio', copyFailureReason(error))).not.toContain('..')
  })
})

// ---- point 1 and rule 33: which tab looks at all ----------------------------------------------

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('chooseStore: only a vault with no board looks at the browser (point 1, rule 33)', () => {
  const vaultAnswer = (board: unknown) => json(200, { format: 1, folder: 'Studio', device: 'naky', vault: 'k', board })
  const fakeVault = () => ({ load: async () => null, save: vi.fn(), pruneAssets: async () => {} }) as unknown as BoardStore

  it.each([
    ['readable', { file: 'Notes.board.jsonl', rev: 'r', id: 'b', state: 'ok' }],
    ['from a newer build', { file: 'Notes.board.jsonl', rev: 'r', id: 'b', state: 'newer' }],
    ['unreadable', { file: 'Notes.board.jsonl', rev: 'r', id: null, state: 'unreadable' }],
    ['held by another program', { file: 'Notes.board.jsonl', rev: null, id: null, state: 'busy' }],
  ])('a vault whose board is %s: no opening, and the browser’s storage is never asked for', async (_what, board) => {
    const browserBoard = vi.fn(async () => null)
    const browserStore = vi.fn()
    const choice = await chooseStore({ fetch: async () => vaultAnswer(board), vaultStore: fakeVault, browserBoard, browserStore, storage: () => memoryStorage() })
    expect(choice.kind).toBe('vault')
    expect((choice as { opening?: unknown }).opening).toBeUndefined()
    expect(browserBoard).not.toHaveBeenCalled()
    expect(browserStore).not.toHaveBeenCalled()
  })

  it('a vault with no board: an opening, which asks for the browser’s storage once, only when run', async () => {
    const browserBoard = vi.fn(async () => null)
    const choice = await chooseStore({ fetch: async () => vaultAnswer(null), vaultStore: fakeVault, browserBoard, storage: () => memoryStorage() })
    expect(choice.kind).toBe('vault')
    expect(browserBoard).not.toHaveBeenCalled()
    const opening = (choice as { opening?: (d: typeof decode) => Promise<unknown> }).opening!
    expect(await opening(decode)).toEqual({ kind: 'load' })
    expect(browserBoard).toHaveBeenCalledTimes(1)
  })

  it('the default look makes no database in a browser that holds none (point 2), and copies from one that holds a board', async () => {
    await withVault('yuriful-copy-choose-', undefined, async (h) => {
      const factory = new IDBFactory()
      vi.stubGlobal('indexedDB', factory)
      const marks = memoryStorage()
      const views = memoryViews()
      const choose = () =>
        chooseStore({
          fetch: (input, init) => globalThis.fetch(`${h.url}${String(input)}`, { ...init, headers: { Authorization: `Bearer ${h.token}` } }),
          vaultStore: (info) => new HttpBoardStore({ baseUrl: h.url, token: h.token, views, vault: { key: info.vault!, folder: info.folder } }),
          storage: () => marks,
        })
      const empty = await choose()
      expect(await (empty as { opening: (d: typeof decode) => Promise<unknown> }).opening(decode)).toEqual({ kind: 'load' })
      expect(await factory.databases()).toEqual([])

      await seedBrowser(factory, completeDoc(), [FRONT, BACK])
      const dbBefore = await rawDb(factory)
      const full = await choose()
      expect(await (full as { opening: (d: typeof decode) => Promise<unknown> }).opening(decode)).toEqual({ kind: 'load', notice: copiedNotice(folderOf(h)) })
      expect(listBoardFiles(h.folder)).toHaveLength(1)
      expect(await rawDb(factory)).toBe(dbBefore)
      // Rule 33: from now on the vault has a board and the browser is not looked at again.
      const after = await choose()
      expect((after as { opening?: unknown }).opening).toBeUndefined()
    })
  })

  it('browserHoldsDatabase: true, false, and null when the browser cannot list its databases', async () => {
    const factory = new IDBFactory()
    expect(await browserHoldsDatabase(factory)).toBe(false)
    await putRaw(factory, null)
    expect(await browserHoldsDatabase(factory)).toBe(true)
    expect(await browserHoldsDatabase({ open: () => { throw new Error('no') } } as unknown as IDBFactory)).toBeNull()
    expect(await browserHoldsDatabase(undefined)).toBe(false)
  })
})

// ---- rule 33a ----------------------------------------------------------------------------------

describe('rule 33a: the app started without a vault, after the copy (point 8)', () => {
  const notVault = async () => new Response('', { status: 404 })
  const markWith = (value: string) => {
    const s = memoryStorage()
    s.setItem(COPIED_MARK_KEY, value)
    return s
  }

  it('the mark and a board: read-only with the sentence of rule 33a, the whole board shown, nothing saved or pruned', async () => {
    const factory = new IDBFactory()
    const doc = completeDoc()
    await seedBrowser(factory, doc, [FRONT, BACK, ORPHAN])
    const dbBefore = await rawDb(factory)
    const w = watched(new IndexedDbBoardStore(factory))
    const choice = await chooseStore({ fetch: notVault, browserStore: () => w.store, storage: () => markWith(JSON.stringify({ folder: 'Studio Vault', at: 1 })) })
    expect(choice.kind).toBe('browser')
    const opening = await (choice as { opening: (d: typeof decode) => Promise<unknown> }).opening(decode)
    expect(opening).toEqual({ kind: 'blocked', message: movedToVaultMessage('Studio Vault'), partial: (await new IndexedDbBoardStore(factory).load())!.doc })
    expect((opening as { message: string }).message).toBe('This board now lives in your vault Studio Vault. Start Yuriful on that folder to work on it.')
    expect(w.calls).toEqual(['load'])
    expect(await rawDb(factory)).toBe(dbBefore)
  })

  it.each([
    ['no mark', null],
    ['a mark that is not JSON', 'not json'],
    ['a mark without a folder name', JSON.stringify({ at: 1 })],
    ['a mark without a time', JSON.stringify({ folder: 'Studio' })],
  ])('%s: as today, with no opening at all', async (_what, value) => {
    const choice = await chooseStore({ fetch: notVault, browserStore: () => ({}) as BoardStore, storage: () => (value === null ? memoryStorage() : markWith(value)) })
    expect(choice.kind).toBe('browser')
    expect((choice as { opening?: unknown }).opening).toBeUndefined()
  })

  it('storage that cannot be read counts as no mark', async () => {
    const throwing = { getItem: () => { throw new Error('denied') } } as unknown as Storage
    const a = await chooseStore({ fetch: notVault, browserStore: () => ({}) as BoardStore, storage: () => throwing })
    expect((a as { opening?: unknown }).opening).toBeUndefined()
    const b = await chooseStore({
      fetch: notVault,
      browserStore: () => ({}) as BoardStore,
      storage: () => {
        throw new Error('denied')
      },
    })
    expect((b as { opening?: unknown }).opening).toBeUndefined()
  })

  it('the mark and no board: opens as today (loaded from the store)', async () => {
    const factory = new IDBFactory()
    expect(await openMovedBoard(new IndexedDbBoardStore(factory), { folder: 'Studio', at: 1 }, decode)).toEqual({ kind: 'load' })
  })

  it('the mark and a board that today opens read-only: today’s sentence, which says why', async () => {
    const factory = new IDBFactory()
    await putRaw(factory, { doc: { version: 99 }, rev: 'r1', updatedAt: 1 })
    expect(await openMovedBoard(new IndexedDbBoardStore(factory), { folder: 'Studio', at: 1 }, decode)).toEqual({ kind: 'blocked', message: UNREADABLE, partial: null })
    const loaded: LoadedBoard = { doc: completeDoc(), assets: new Map([[FRONT.id, FRONT]]), token: ABSENT }
    const missing: BoardStore = { load: async () => loaded, save: vi.fn(), pruneAssets: vi.fn() }
    expect(await openMovedBoard(missing, { folder: 'Studio', at: 1 }, decode)).toMatchObject({ kind: 'blocked', message: ONE_IMAGE })
  })

  it('a load that fails (storage unavailable) keeps today’s sentence', async () => {
    const failing: BoardStore = { load: () => Promise.reject(new UnreadableBoardError()), save: vi.fn(), pruneAssets: vi.fn() }
    expect(await openMovedBoard(failing, { folder: 'Studio', at: 1 }, decode)).toEqual({ kind: 'blocked', message: UNREADABLE, partial: null })
  })
})
