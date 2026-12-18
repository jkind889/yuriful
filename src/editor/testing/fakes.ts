import { afterAll, afterEach } from 'vitest'
import { DEFAULT_VIEWPORT, parseDoc, sceneEqual, serializeDoc, valuesEqual } from '../../model/doc.ts'
import { applyOps, diffBoards, invertOps } from '../../model/ops.ts'
import type { BoardState } from '../../model/ops.ts'
import { DEFAULT_TITLE, DOC_VERSION, isVideoMime } from '../../model/types.ts'
import type { BoardDoc, StoredAsset, TextRecord } from '../../model/types.ts'
import type { AssetBytes, BoardStore, LoadedBoard, OpEntry, RevisionToken } from '../../persistence/boardStore.ts'
import type { AssetSource } from '../assets.ts'
import type { CardMeasurer } from '../sceneLayer.ts'

/**
 * jsdom lays nothing out, and has none of the few layout calls the text engine's view makes
 * (scrolling the caret into view, a point to a position): they find nothing. Call it before an
 * editor edits text (in `beforeEach`); the returned function puts jsdom back (in `afterEach`).
 */
export function stubTextLayout(): () => void {
  const none = () => Object.assign([], { item: () => null }) as unknown as DOMRectList
  const zero = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} }) as DOMRect
  Object.defineProperty(Range.prototype, 'getClientRects', { value: none, configurable: true })
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { value: zero, configurable: true })
  Object.defineProperty(document, 'elementFromPoint', { value: () => null, configurable: true })
  return () => {
    delete (Range.prototype as { getClientRects?: unknown }).getClientRects
    delete (Range.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect
    delete (document as { elementFromPoint?: unknown }).elementFromPoint
  }
}

export interface Deferred<T> {
  promise: Promise<T>
  resolve: (v: T) => void
  reject: (e: unknown) => void
}
export function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const SIZE_KEYS = ['drawnHeight', 'sourceWidth', 'sourceHeight', 'code']

/**
 * A copy of `value` (a record, a board, a list, or anything holding them) without what a save adds
 * to frames and cards on its own: the sizes (`drawnHeight`, `sourceWidth`, `sourceHeight`: rules Z1
 * to Z3 of the Slice 4 plan) and the label `code` (rule L3 of the Slice 6 plan). For a test about
 * what a save stores besides them: both have tests of their own (`src/model/sizes.rules.test.ts`,
 * `src/editor/Editor.sizes.test.ts`, `src/model/itemCodes.rules.test.ts`, `src/editor/Editor.codes.test.ts`).
 */
export function withoutSizes<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => withoutSizes(v)) as T
  if (typeof value !== 'object' || value === null) return value
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) if (!SIZE_KEYS.includes(k)) out[k] = withoutSizes(v)
  return out as T
}

/** What a test stores: the token defaults to a revisioned row. */
export type StoredBoard = Omit<LoadedBoard, 'token'> & { token?: RevisionToken }

export interface SpySave {
  doc: BoardDoc
  /** The token the editor believed was stored when it saved. */
  expected: RevisionToken
  /** Ids of referenced assets the editor could supply bytes for at save time. */
  assets: string[]
  /** What the save said it changed, when it passed an entry. */
  entry?: OpEntry
}

// ---- The entry invariant (agent canvas plan, rules 17 to 27) ---------------------------------

/**
 * Faults `SpyStore` found in the entries it was given. A save never fails for one (that would
 * change what the test sees); the test that caused it fails when it ends, with the difference.
 */
const entryFaults: string[] = []
function reportEntryFaults() {
  if (entryFaults.length === 0) return
  const faults = entryFaults.splice(0)
  throw new Error(`SpyStore: ${faults.length} save(s) broke the entry invariant (rule 18):\n\n${faults.join('\n\n')}`)
}
afterEach(reportEntryFaults)
afterAll(reportEntryFaults) // a save that landed after the last test ended

/** The board as the store would write it and read it back; null when it would not read back. */
function readBack(board: BoardState): BoardState | null {
  const doc: BoardDoc = { version: DOC_VERSION, ...board, viewport: { ...DEFAULT_VIEWPORT } }
  try {
    return parseDoc(structuredClone(serializeDoc(doc)))
  } catch {
    return null
  }
}

/** Equal as they read back from storage (rule 18): records by `sceneEqual`, title and appearance. */
function sameStored(x: BoardState, y: BoardState): boolean {
  const a = readBack(x)
  const b = readBack(y)
  return !!a && !!b && sceneEqual(a, b) && a.title === b.title && valuesEqual(a.appearance ?? null, b.appearance ?? null)
}
const revisionKey = (token: RevisionToken) => JSON.stringify(token)

/** What turns `from` into `to`, for a message: the operations, cut short when long. */
function difference(from: BoardState, to: BoardState): string {
  let text: string
  try {
    text = JSON.stringify(diffBoards(from, to))
  } catch (e) {
    text = `(could not be worked out: ${String(e)})`
  }
  return text.length > 1500 ? `${text.slice(0, 1500)}...` : text
}

/**
 * In-memory BoardStore whose load() and save() can be held open, recording every
 * write attempt. Each successful save returns a fresh revision token.
 */
export class SpyStore implements BoardStore {
  readonly gate = deferred<LoadedBoard | null>()
  /** Successful saves, in order. */
  readonly saves: SpySave[] = []
  /** Every save call, including held and failed ones. */
  readonly attempts: SpySave[] = []
  readonly prunes: Array<{ keep: string[]; expected: RevisionToken }> = []
  holdLoad = true
  /** While set, save() waits on it before finishing. */
  saveGate: Deferred<void> | null = null
  /** While set, save() rejects with it (after any gate). */
  saveError: Error | null = null
  /** The entries of successful saves, in order. */
  readonly entries: OpEntry[] = []
  /**
   * Whether each successful save is checked against its entry (on by default). Off only for a
   * test that makes the entry impossible to work out on purpose.
   */
  checkEntries = true
  private seq = 0
  private readonly stored: LoadedBoard | null
  /**
   * The board held at each revision this store has had: the one it was constructed with exactly
   * as `load` hands it out (a test may seed a board the loader would tidy), then each saved board
   * as it reads back from storage.
   */
  private readonly boards = new Map<string, BoardState>()

  constructor(stored: StoredBoard | null) {
    this.stored = stored ? { ...stored, token: stored.token ?? { kind: 'rev', rev: 'stored' } } : null
    if (this.stored) {
      this.boards.set(revisionKey(this.stored.token), this.stored.doc)
    } else {
      this.boards.set(revisionKey({ kind: 'absent' }), { title: DEFAULT_TITLE, frames: [], objects: [] })
    }
  }

  /**
   * Rule 18 on every successful save: the entry applied to the board at its base gives the board
   * now stored, and turned around gives the base back; a save without an entry changed nothing
   * but the view since the revision it was made against.
   */
  private checkEntry(save: SpySave, token: RevisionToken) {
    const now = readBack(save.doc)
    if (now) this.boards.set(revisionKey(token), now)
    if (!this.checkEntries) return
    const where = `save ${this.saves.length} (expected ${revisionKey(save.expected)})`
    const fault = (message: string) => entryFaults.push(`${where}: ${message}`)
    if (!now) return fault('the board it stores would not read back')
    const { entry } = save
    if (!entry) {
      const before = this.boards.get(revisionKey(save.expected))
      if (!before) return fault('it carries no entry, and the store never held the revision it was made against')
      if (!sameStored(before, now)) fault(`it carries no entry, but the board changed: ${difference(before, now)}`)
      return
    }
    if (entry.ops.length === 0) return fault('its entry has an empty list')
    const base = this.boards.get(revisionKey(entry.base))
    if (!base) return fault(`its entry starts from ${revisionKey(entry.base)}, a revision the store never held`)
    try {
      const applied = applyOps(base, entry.ops)
      if (!sameStored(applied, now)) fault(`its entry applied to the board at its base is not the board stored; what is still missing: ${difference(applied, now)}`)
    } catch (e) {
      fault(`its entry does not apply to the board at its base: ${e instanceof Error ? e.message : String(e)}`)
    }
    try {
      const back = applyOps(now, invertOps(entry.ops))
      if (!sameStored(back, base)) fault(`its entry turned around does not give the board at its base; what is still missing: ${difference(back, base)}`)
    } catch (e) {
      fault(`its entry turned around does not apply to the board stored: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  releaseLoad() {
    this.gate.resolve(this.stored)
  }
  failLoad(e: unknown) {
    this.gate.reject(e)
  }
  load() {
    return this.holdLoad ? this.gate.promise : Promise.resolve(this.stored)
  }
  async save(doc: BoardDoc, expected: RevisionToken, bytes: AssetBytes, entry?: OpEntry): Promise<RevisionToken> {
    const assets = doc.objects.flatMap((o) => (o.type === 'image' && bytes(o.assetId) ? [o.assetId] : []))
    const attempt: SpySave = { doc, expected, assets: [...new Set(assets)], ...(entry && { entry }) }
    this.attempts.push(attempt)
    if (this.saveGate) await this.saveGate.promise
    if (this.saveError) throw this.saveError
    this.saves.push(attempt)
    if (entry) this.entries.push(entry)
    const token: RevisionToken = { kind: 'rev', rev: `spy-${++this.seq}` }
    this.checkEntry(attempt, token)
    return token
  }
  async pruneAssets(keep: ReadonlySet<string>, expected: RevisionToken) {
    this.prunes.push({ keep: [...keep], expected })
  }
}

/**
 * Asset source that "decodes" instantly as 200 x 100, except for ids (or file names) in
 * `broken`. A file named like `wide-400x100.png` decodes at that size, and a decode can be held
 * open by file name with `hold(name)` (released by resolving the returned deferred).
 */
export class FakeAssets implements AssetSource {
  readonly loaded: string[] = []
  private readonly cache = new Map<string, { el: HTMLImageElement; asset: StoredAsset }>()
  private readonly holds = new Map<string, Deferred<void>>()
  constructor(private readonly broken: ReadonlySet<string> = new Set()) {}
  hold(name: string): Deferred<void> {
    const d = deferred<void>()
    this.holds.set(name, d)
    return d
  }
  get(id: string) {
    return this.cache.get(id)?.el
  }
  bytes(id: string) {
    return this.cache.get(id)?.asset ?? this.videos.get(id)?.asset
  }
  async load(asset: StoredAsset) {
    const held = this.holds.get(asset.name)
    if (held) {
      this.holds.delete(asset.name)
      await held.promise
    }
    if (this.broken.has(asset.id) || this.broken.has(asset.name)) throw new Error(`${asset.name} could not be decoded as an image.`)
    this.loaded.push(asset.id)
    const m = /(\d+)x(\d+)\.\w+$/.exec(asset.name)
    const el = { naturalWidth: m ? Number(m[1]) : 200, naturalHeight: m ? Number(m[2]) : 100 } as HTMLImageElement
    this.cache.set(asset.id, { el, asset })
    return el
  }
  private readonly videos = new Map<string, { url: string; asset: StoredAsset }>()
  videoUrl(id: string) {
    return this.videos.get(id)?.url
  }
  async loadVideo(asset: StoredAsset) {
    if (this.broken.has(asset.id) || this.broken.has(asset.name)) throw new Error(`${asset.name} could not be loaded as a video.`)
    this.loaded.push(asset.id)
    const url = asset.url ?? `blob:fake-video-${asset.id}`
    this.videos.set(asset.id, { url, asset })
    return url
  }
  decode(asset: StoredAsset): Promise<unknown> {
    return isVideoMime(asset.type) ? this.loadVideo(asset) : this.load(asset)
  }
  dispose() {
    this.cache.clear()
    this.videos.clear()
  }
}

/**
 * Sizes text cards without layout (jsdom lays nothing out): the editor's size authority
 * in unit tests (plan Section 6). A line is 1.25 font sizes tall, a heading line 2, 1.5 or 1.25
 * times that; the height is at least the drawn minimum height. The narrowest width is half a
 * font size per character of the longest space-separated word. Every result is deterministic.
 */
export class FakeCardMeasurer implements CardMeasurer {
  readonly heights: string[] = []
  measureHeight(_el: HTMLElement, rec: TextRecord): number {
    this.heights.push(rec.id)
    if (rec.height !== undefined) return rec.height
    const scale: Record<number, number> = { 1: 2, 2: 1.5, 3: 1.25 }
    const laid = rec.text.split('\n').reduce((sum, _line, i) => sum + rec.fontSize * 1.25 * (scale[rec.headings?.[i] ?? 0] ?? 1), 0)
    return Math.max(rec.minHeight ?? 0, laid)
  }
  measureMinWidth(_el: HTMLElement, rec: TextRecord): number {
    const longest = Math.max(0, ...rec.text.split(/\s+/).map((w) => Array.from(w).length))
    return Math.ceil(longest * rec.fontSize * 0.5 * 100) / 100
  }
}
