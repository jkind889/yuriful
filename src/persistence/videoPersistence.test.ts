// @vitest-environment node
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeBoardFile } from '../model/boardFile.ts'
import { createEmptyDoc } from '../model/doc.ts'
import { VIDEO_IDB_MAX_BYTES } from '../model/types.ts'
import type { BoardDoc, ImageRecord, ObjectRecord, StoredAsset, TextRecord, VideoRecord, Viewport } from '../model/types.ts'
import { ABSENT, BROWSER_VIDEO_TOO_LARGE, IndexedDbBoardStore, MissingAssetError, UnstorableBoardError } from './boardStore.ts'
import type { AssetBytes, BoardStore, LoadedBoard, RevisionToken } from './boardStore.ts'
import { HttpBoardStore } from './httpBoardStore.ts'
import { hydrateBoard } from './hydrate.ts'
import type { LoadAnswer, SaveAnswer } from './vaultApi.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

const bytesOf = (...n: number[]) => new Uint8Array(n).buffer
const png = (id: string, ...b: number[]): StoredAsset => ({ id, name: `${id}.png`, type: 'image/png', bytes: bytesOf(...(b.length > 0 ? b : [1, 2, 3])) })
const mp4 = (id: string, ...b: number[]): StoredAsset => ({ id, name: `${id}.mp4`, type: 'video/mp4', bytes: bytesOf(...(b.length > 0 ? b : [9, 8, 7, 6])) })
const having =
  (...assets: StoredAsset[]): AssetBytes =>
  (id) =>
    assets.find((a) => a.id === id)

const video = (patch: Partial<VideoRecord> = {}): VideoRecord => ({ type: 'video', id: 'v1', left: 0, top: 0, angle: 0, assetId: 'vid', scaleX: 1, scaleY: 1, ...patch })
const image = (patch: Partial<ImageRecord> = {}): ImageRecord => ({ type: 'image', id: 'i1', left: 0, top: 0, angle: 0, assetId: 'img', scaleX: 1, scaleY: 1, ...patch })
const text = (patch: Partial<TextRecord> = {}): TextRecord => ({ type: 'text', id: 't1', left: 0, top: 0, angle: 0, text: 'note', fontSize: 20, width: 200, ...patch })
const docOf = (objects: ObjectRecord[], title = 'Clips'): BoardDoc => ({ ...createEmptyDoc(), title, objects })

interface Raw {
  version: number
  row: { doc: Record<string, unknown> } | undefined
  assets: Record<string, Record<string, unknown>>
}

/** The database version, the row and every asset row as stored, read without the store under test. */
function readRaw(factory: IDBFactory): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const open = factory.open('yuriful')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      if (!db.objectStoreNames.contains('boards')) {
        const version = db.version
        db.close()
        resolve({ version, row: undefined, assets: {} })
        return
      }
      const tx = db.transaction(['boards', 'assets'], 'readonly')
      const rowReq = tx.objectStore('boards').get('current')
      const assetsReq = tx.objectStore('assets').getAll()
      tx.oncomplete = () => {
        const assets: Raw['assets'] = {}
        for (const a of assetsReq.result as Array<Record<string, unknown>>) assets[a.id as string] = a
        resolve({ version: db.version, row: rowReq.result as Raw['row'], assets })
        db.close()
      }
      tx.onerror = () => reject(tx.error)
    }
  })
}

/** A blob that fails the test if it is read: what is refused must be refused before its file is read. */
const unreadableBlob = (size: number): Blob =>
  ({
    size,
    type: 'video/mp4',
    arrayBuffer: () => Promise.reject(new Error('read a file that should have been refused first')),
  }) as unknown as Blob

describe('IndexedDbBoardStore: videos', () => {
  it('the first save of a board with a video promotes the database to version 5 and stores the row as version 5', async () => {
    const factory = new IDBFactory()
    const store = new IndexedDbBoardStore(factory)
    const poster = png('poster')
    const v = mp4('vid')
    await store.save(docOf([video({ posterAssetId: 'poster', keyframeAssetIds: ['k1'] })]), ABSENT, having(v, poster, png('k1')))
    const raw = await readRaw(factory)
    expect(raw.version).toBe(5)
    expect(raw.row!.doc.version).toBe(5)
    expect(Object.keys(raw.assets).sort()).toEqual(['k1', 'poster', 'vid'])
  })

  it('a board without a video does not reach version 5', async () => {
    const factory = new IDBFactory()
    await new IndexedDbBoardStore(factory).save(docOf([image(), text()]), ABSENT, having(png('img')))
    const raw = await readRaw(factory)
    expect(raw.version).toBe(1)
    expect(raw.row!.doc.version).toBe(1)
  })

  it('stores only the canonical asset row: never a streaming address or a file', async () => {
    const factory = new IDBFactory()
    const file = new Blob([new Uint8Array([5, 5, 5])], { type: 'video/mp4' })
    const v: StoredAsset = { ...mp4('vid', 1, 2), url: 'blob:somewhere', blob: file }
    await new IndexedDbBoardStore(factory).save(docOf([video()]), ABSENT, having(v))
    const row = (await readRaw(factory)).assets.vid!
    expect(Object.keys(row).sort()).toEqual(['bytes', 'id', 'name', 'type'])
    expect([...new Uint8Array(row.bytes as ArrayBuffer)]).toEqual([1, 2])
  })

  it('reads the bytes of a video that holds only its file, once: a later save does not read it again', async () => {
    const factory = new IDBFactory()
    const file = new Blob([new Uint8Array([4, 3, 2, 1])], { type: 'video/mp4' })
    const read = vi.spyOn(file, 'arrayBuffer')
    const v: StoredAsset = { id: 'vid', name: 'vid.mp4', type: 'video/mp4', bytes: new ArrayBuffer(0), blob: file }
    const store = new IndexedDbBoardStore(factory)
    const t1 = await store.save(docOf([video()]), ABSENT, having(v))
    expect([...new Uint8Array((await readRaw(factory)).assets.vid!.bytes as ArrayBuffer)]).toEqual([4, 3, 2, 1])
    await store.save(docOf([video({ left: 40 })]), t1, having(v))
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('validates against serialized keyframes: 9 keyframes capped to 8 succeed when only the first 8 have bytes', async () => {
    const factory = new IDBFactory()
    const keys = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8', 'k9']
    const supplied = [mp4('vid'), ...keys.slice(0, 8).map((id) => png(id))]
    await new IndexedDbBoardStore(factory).save(docOf([video({ keyframeAssetIds: keys })]), ABSENT, having(...supplied))
    const raw = await readRaw(factory)
    expect(Object.keys(raw.assets).sort()).toEqual(['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8', 'vid'])
  })

  it('the board loads back with its video bytes and every field', async () => {
    const factory = new IDBFactory()
    const rec = video({ posterAssetId: 'poster', loop: false, trimStartSec: 1, trimEndSec: 2, durationSec: 3 })
    await new IndexedDbBoardStore(factory).save(docOf([rec]), ABSENT, having(mp4('vid'), png('poster')))
    const loaded = await new IndexedDbBoardStore(factory).load()
    expect(loaded!.doc.objects).toEqual([rec])
    expect(loaded!.assets.get('vid')).toMatchObject({ type: 'video/mp4', name: 'vid.mp4' })
    expect(loaded!.assets.get('vid')!.bytes.byteLength).toBe(4)
  })

  it(`refuses a video over 50 MB with the sentence that says why, and writes nothing`, async () => {
    const factory = new IDBFactory()
    const store = new IndexedDbBoardStore(factory)
    const t1 = await store.save(docOf([text()]), ABSENT, having())
    const before = await readRaw(factory)
    const big: StoredAsset = { id: 'vid', name: 'big.mp4', type: 'video/mp4', bytes: new ArrayBuffer(VIDEO_IDB_MAX_BYTES + 1) }
    const failure = store.save(docOf([text(), video()]), t1, having(big))
    await expect(failure).rejects.toBeInstanceOf(UnstorableBoardError)
    await expect(failure).rejects.toThrow(BROWSER_VIDEO_TOO_LARGE)
    expect(BROWSER_VIDEO_TOO_LARGE).toBe('This video is larger than 50 MB and cannot be saved in browser storage. Open a local folder to use videos up to 250 MB.')
    expect(await readRaw(factory)).toEqual(before)
  })

  it('takes a video of exactly 50 MB', async () => {
    const factory = new IDBFactory()
    const edge: StoredAsset = { id: 'vid', name: 'edge.mp4', type: 'video/mp4', bytes: new ArrayBuffer(VIDEO_IDB_MAX_BYTES) }
    await new IndexedDbBoardStore(factory).save(docOf([video()]), ABSENT, having(edge))
    expect((await readRaw(factory)).version).toBe(5)
  })

  it('refuses a file-only video over 50 MB before reading its file', async () => {
    const factory = new IDBFactory()
    const big: StoredAsset = { id: 'vid', name: 'big.mp4', type: 'video/mp4', bytes: new ArrayBuffer(0), blob: unreadableBlob(VIDEO_IDB_MAX_BYTES + 1) }
    await expect(new IndexedDbBoardStore(factory).save(docOf([video()]), ABSENT, having(big))).rejects.toThrow(BROWSER_VIDEO_TOO_LARGE)
    expect((await readRaw(factory)).row).toBeUndefined()
  })

  it('the 50 MB limit is for videos only: a large image is stored as before', async () => {
    const factory = new IDBFactory()
    const big: StoredAsset = { id: 'img', name: 'big.png', type: 'image/png', bytes: new ArrayBuffer(VIDEO_IDB_MAX_BYTES + 1) }
    await new IndexedDbBoardStore(factory).save(docOf([image()]), ABSENT, having(big))
    expect((await readRaw(factory)).assets.img).toBeDefined()
  })

  it('refuses a video that only streams from a folder (no bytes, no file) as missing, and writes nothing', async () => {
    const factory = new IDBFactory()
    const streamed: StoredAsset = { id: 'vid', name: 'vid.mp4', type: 'video/mp4', bytes: new ArrayBuffer(0), url: '/api/assets/vid.mp4' }
    await expect(new IndexedDbBoardStore(factory).save(docOf([video()]), ABSENT, having(streamed))).rejects.toBeInstanceOf(MissingAssetError)
    const raw = await readRaw(factory)
    expect(raw.row).toBeUndefined()
    expect(raw.assets).toEqual({})
  })

  it('refuses a board whose keyframe or poster has no bytes, as for any missing image', async () => {
    const factory = new IDBFactory()
    const store = new IndexedDbBoardStore(factory)
    await expect(store.save(docOf([video({ posterAssetId: 'poster' })]), ABSENT, having(mp4('vid')))).rejects.toBeInstanceOf(MissingAssetError)
    await expect(store.save(docOf([video({ keyframeAssetIds: ['k1'] })]), ABSENT, having(mp4('vid')))).rejects.toBeInstanceOf(MissingAssetError)
    expect((await readRaw(factory)).row).toBeUndefined()
  })
})

// ---- The folder's store, against a fake server -------------------------------------------------------

interface Seen {
  method: string
  url: string
  body: unknown
}

const BASE = 'http://127.0.0.1:5999'
const memoryViews = () => {
  const views = new Map<string, Viewport>()
  return { get: (id: string) => views.get(id) ?? null, set: (id: string, v: Viewport) => void views.set(id, v) }
}

/**
 * A fake vault: one board file `Clips.board.jsonl` holding `objects`, asset files by name, and answers to
 * saves and uploads. Every request is recorded.
 */
function fakeVault(objects: ObjectRecord[], files: Record<string, { status?: number; bytes?: number[] }>, answers: { save?: () => SaveAnswer } = {}) {
  const text = writeBoardFile({ title: 'Clips', frames: [], objects }, { id: 'board-1', savedBy: 'naky' })!
  const seen: Seen[] = []
  const images = Object.keys(files).map((file): [string, string] => [file.replace(/^.*-|\.\w+$/g, ''), file])
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    seen.push({ method, url, body: init?.body })
    const path = url.slice(BASE.length)
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } })
    if (path === '/api/boards/Clips.board.jsonl' && method === 'GET') {
      const answer: LoadAnswer = { state: 'ok', device: 'naky', file: 'Clips.board.jsonl', rev: 'r1', text, images }
      return json(answer)
    }
    if (path === '/api/boards/Clips.board.jsonl/save') return json(answers.save?.() ?? { ok: true, rev: 'r2', file: 'Clips.board.jsonl' })
    if (path.startsWith('/api/assets/') && method === 'PUT') return json({ ok: true, file: 'uploaded' })
    if (path.startsWith('/api/assets/')) {
      const name = decodeURIComponent(path.slice('/api/assets/'.length))
      const f = files[name]
      const status = f?.status ?? (f ? 200 : 404)
      if (method === 'HEAD') return new Response(null, { status })
      return new Response(status === 200 ? new Uint8Array(f?.bytes ?? [1, 2, 3]) : null, { status })
    }
    return json({ error: 'unexpected' }, 500)
  })
  return seen
}

const vaultStore = () => new HttpBoardStore({ baseUrl: BASE, board: 'Clips.board.jsonl', views: memoryViews() })
const assetRequests = (seen: Seen[]) => seen.filter((r) => r.url.includes('/api/assets/'))

describe('HttpBoardStore: videos', () => {
  const rec = video({ posterAssetId: 'poster', keyframeAssetIds: ['k1'] })

  it('loads a video by asking only whether its file is there (HEAD): no bytes are fetched, and it streams from its address', async () => {
    const seen = fakeVault([rec], { 'Clip-vid.mp4': {}, 'Poster-poster.webp': { bytes: [7, 7] }, 'Key-k1.webp': { bytes: [8] } })
    const loaded = (await vaultStore().load())!
    const requests = assetRequests(seen).map((r) => `${r.method} ${r.url.slice(BASE.length)}`).sort()
    expect(requests).toEqual(['GET /api/assets/Key-k1.webp', 'GET /api/assets/Poster-poster.webp', 'HEAD /api/assets/Clip-vid.mp4'])
    const v = loaded.assets.get('vid')!
    expect(v).toEqual({ id: 'vid', name: 'Clip.mp4', type: 'video/mp4', bytes: new ArrayBuffer(0), url: `${BASE}/api/assets/Clip-vid.mp4` })
    expect(v.bytes.byteLength).toBe(0)
    expect([...new Uint8Array(loaded.assets.get('poster')!.bytes)]).toEqual([7, 7])
    expect(loaded.assets.get('k1')!.bytes.byteLength).toBe(1)
    expect(loaded.doc.objects).toEqual([rec])
  })

  it('a webm streams the same way, with its address escaped', async () => {
    const seen = fakeVault([video()], { 'My clip-vid.webm': {} })
    const loaded = (await vaultStore().load())!
    expect(assetRequests(seen).map((r) => r.method)).toEqual(['HEAD'])
    expect(loaded.assets.get('vid')).toMatchObject({ type: 'video/webm', url: `${BASE}/api/assets/My%20clip-vid.webm` })
  })

  it('a video whose file is gone (404) is left out, and the board opens read-only', async () => {
    fakeVault([rec], { 'Clip-vid.mp4': { status: 404 }, 'Poster-poster.webp': {}, 'Key-k1.webp': {} })
    const store = vaultStore()
    const outcome = await hydrateBoard(store, async () => undefined)
    expect(outcome.kind).toBe('blocked')
    expect(outcome.kind === 'blocked' && outcome.message).toBe('1 saved media item could not be loaded. The board is read-only so the original and its media stay exactly as stored.')
  })

  it('a refusal other than 404 when asking for a video fails the load', async () => {
    fakeVault([rec], { 'Clip-vid.mp4': { status: 500 }, 'Poster-poster.webp': {}, 'Key-k1.webp': {} })
    await expect(vaultStore().load()).rejects.toThrow('Yuriful could not find the video Clip-vid.mp4 (500).')
  })

  it('a loaded video is held: the next save uploads nothing', async () => {
    const seen = fakeVault([rec], { 'Clip-vid.mp4': {}, 'Poster-poster.webp': {}, 'Key-k1.webp': {} })
    const store = vaultStore()
    const loaded = (await store.load())!
    const moved = { ...loaded.doc, objects: [{ ...rec, left: 50 }] }
    await store.save(moved, loaded.token, (id) => loaded.assets.get(id))
    expect(seen.filter((r) => r.method === 'PUT')).toEqual([])
    expect(seen.some((r) => r.url.endsWith('/save'))).toBe(true)
  })

  it('uploads a new video from its file as it is (a Blob), never copied into one buffer', async () => {
    const seen = fakeVault([text()], {})
    const store = vaultStore()
    const loaded = (await store.load())!
    const file = new Blob([new Uint8Array([1, 2, 3, 4, 5])], { type: 'video/mp4' })
    const v: StoredAsset = { id: 'vid', name: 'Clip.mp4', type: 'video/mp4', bytes: new ArrayBuffer(0), blob: file }
    await store.save({ ...loaded.doc, objects: [text(), video()] }, loaded.token, having(v))
    const put = seen.find((r) => r.method === 'PUT')!
    expect(put.url).toBe(`${BASE}/api/assets/vid?board=Clips.board.jsonl`)
    expect(put.body).toBeInstanceOf(Blob)
    const sent = new Uint8Array(await (put.body as Blob).arrayBuffer())
    const newline = sent.indexOf(10)
    expect(JSON.parse(new TextDecoder().decode(sent.slice(0, newline)))).toMatchObject({ name: 'Clip.mp4', type: 'video/mp4' })
    expect([...sent.slice(newline + 1)]).toEqual([1, 2, 3, 4, 5])
  })

  it('uploads an image as before: one Uint8Array', async () => {
    const seen = fakeVault([text()], {})
    const store = vaultStore()
    const loaded = (await store.load())!
    await store.save({ ...loaded.doc, objects: [text(), image()] }, loaded.token, having(png('img', 4, 4)))
    const put = seen.find((r) => r.method === 'PUT')!
    expect(put.body).toBeInstanceOf(Uint8Array)
    expect([...(put.body as Uint8Array).slice(-2)]).toEqual([4, 4])
  })

  it('placing a streamed Inbox video uploads nothing and a later closing save can use the verified assets', async () => {
    const seen = fakeVault([text()], {})
    const store = vaultStore()
    const loaded = (await store.load())!
    const clip = { ...rec, id: 'inbox-vid' }
    const streamed: StoredAsset = { id: 'vid', name: 'Clip.mp4', type: 'video/mp4', bytes: new ArrayBuffer(0), url: '/api/inbox/video/vid' }
    const placed = { ...loaded.doc, objects: [text(), clip] }
    const token = await store.save(placed, loaded.token, having(streamed, png('poster'), png('k1')))
    expect(seen.filter(r => r.method === 'PUT')).toEqual([])
    expect(store.sendClosing({ ...placed, title: 'Reel' }, token)).toBe(true)
  })

  it('never uploads an empty file for a video that only streams: the save is refused as missing', async () => {
    const seen = fakeVault([text()], {}, { save: () => ({ ok: false, error: 'missing', ids: ['vid'] }) })
    const store = vaultStore()
    const loaded = (await store.load())!
    const streamed: StoredAsset = { id: 'vid', name: 'Clip.mp4', type: 'video/mp4', bytes: new ArrayBuffer(0), url: `${BASE}/api/assets/Clip-vid.mp4` }
    await expect(store.save({ ...loaded.doc, objects: [text(), video()] }, loaded.token, having(streamed))).rejects.toBeInstanceOf(MissingAssetError)
    expect(seen.filter((r) => r.method === 'PUT')).toEqual([])
  })
})

// ---- Opening a board: hydrateBoard -------------------------------------------------------------------

const TOKEN: RevisionToken = { kind: 'rev', rev: 'r1' }
function storeOf(loaded: LoadedBoard): BoardStore {
  return { load: async () => loaded, save: async () => TOKEN, pruneAssets: async () => {} }
}
const loadedWith = (objects: ObjectRecord[], assets: StoredAsset[]): LoadedBoard => ({ doc: docOf(objects), assets: new Map(assets.map((a) => [a.id, a])), token: TOKEN })

describe('hydrateBoard: videos', () => {
  const rec = video({ posterAssetId: 'poster', keyframeAssetIds: ['k1', 'k2'] })
  const all = [mp4('vid'), png('poster'), png('k1'), png('k2')]

  it('a video with its poster and keyframes is restored; the video and poster go through decode, the keyframes do not', async () => {
    const decoded: string[] = []
    const outcome = await hydrateBoard(storeOf(loadedWith([rec, text()], all)), async (a) => void decoded.push(a.id))
    expect(outcome.kind).toBe('restored')
    expect(decoded).toEqual(['vid', 'poster'])
  })

  it('a video without a poster needs only its file', async () => {
    const outcome = await hydrateBoard(storeOf(loadedWith([video()], [mp4('vid')])), async () => undefined)
    expect(outcome.kind).toBe('restored')
  })

  it.each<[string, StoredAsset[], (a: StoredAsset) => Promise<unknown>]>([
    ['its file is missing', [png('poster'), png('k1'), png('k2')], async () => undefined],
    ['its poster is missing', [mp4('vid'), png('k1'), png('k2')], async () => undefined],
    ['a keyframe is missing', [mp4('vid'), png('poster'), png('k1')], async () => undefined],
    ['its file cannot be used', all, async (a) => { if (a.id === 'vid') throw new Error('no') }],
    ['its poster cannot be decoded', all, async (a) => { if (a.id === 'poster') throw new Error('no') }],
  ])('opens read-only when %s, showing everything else and saying media', async (_what, assets, decode) => {
    const outcome = await hydrateBoard(storeOf(loadedWith([rec, text(), image()], [...assets, png('img')])), decode)
    expect(outcome.kind).toBe('blocked')
    if (outcome.kind !== 'blocked') return
    expect(outcome.message).toBe('1 saved media item could not be loaded. The board is read-only so the original and its media stay exactly as stored.')
    expect(outcome.partial!.objects.map((o) => o.id)).toEqual(['t1', 'i1'])
  })

  it('counts a failed video and a failed image together', async () => {
    const outcome = await hydrateBoard(storeOf(loadedWith([rec, image()], [])), async () => undefined)
    expect(outcome.kind === 'blocked' && outcome.message).toBe('2 saved media items could not be loaded. The board is read-only so the original and its media stay exactly as stored.')
  })

  it('keeps the sentence about images when only images failed', async () => {
    const outcome = await hydrateBoard(storeOf(loadedWith([video(), image()], [mp4('vid')])), async () => undefined)
    expect(outcome.kind === 'blocked' && outcome.message).toBe('1 saved image could not be loaded. The board is read-only so the original and its images stay exactly as stored.')
  })

  it('refuses media-type mismatches: an image pointing at a video, a video pointing at a picture, or a video poster/keyframe holding a video', async () => {
    const imgAsVid = await hydrateBoard(storeOf(loadedWith([image({ assetId: 'vid' })], [mp4('vid')])), async () => undefined)
    expect(imgAsVid.kind).toBe('blocked')
    const vidAsImg = await hydrateBoard(storeOf(loadedWith([video({ assetId: 'img' })], [png('img')])), async () => undefined)
    expect(vidAsImg.kind).toBe('blocked')
    const posterAsVid = await hydrateBoard(storeOf(loadedWith([video({ posterAssetId: 'pvid' })], [mp4('vid'), mp4('pvid')])), async () => undefined)
    expect(posterAsVid.kind).toBe('blocked')
    const kfAsVid = await hydrateBoard(storeOf(loadedWith([video({ keyframeAssetIds: ['kvid'] })], [mp4('vid'), mp4('kvid')])), async () => undefined)
    expect(kfAsVid.kind).toBe('blocked')
  })
})
