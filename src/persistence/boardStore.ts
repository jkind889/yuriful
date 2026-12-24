import { isLoadableDoc, parseDoc, referencedAssetIds, serializeDoc } from '../model/doc.ts'
import type { FontLibrary } from '../model/fontLibrary.ts'
import { newId } from '../model/id.ts'
import type { Op } from '../model/ops.ts'
import { isVideoMime, VIDEO_IDB_MAX_BYTES } from '../model/types.ts'
import type { BoardDoc, StoredAsset, StoredDoc, Viewport } from '../model/types.ts'
import type { WikiRename } from '../model/wikiLinks.ts'
import { browserFonts } from './browserFonts.ts'
import { request, transactionDone } from './indexedDb.ts'
import type { NoteApi } from './noteApi.ts'
import type { ProposalsApi } from './proposalsClient.ts'
import type { ProposalAcceptance } from './vaultApi.ts'

/**
 * What a tab believes is stored, captured when it loaded or last saved. Every write
 * re-checks it inside its own transaction, so a tab whose view is stale can never
 * overwrite (or prune under) a board another tab has changed.
 */
export type RevisionToken =
  /** No row at all. */
  | { kind: 'absent' }
  /** A row written by this build: an opaque id that changes on every write. */
  | { kind: 'rev'; rev: string }
  /**
   * A row written by milestone 1, which has no revision id. It is identified by its
   * timestamp and its exact document, so two legacy rows that match are byte-identical
   * documents and writing over them loses nothing. `updatedAt` is null when the row has
   * no numeric timestamp. `docJson` is null when the stored document cannot be
   * serialized; such a token never matches anything.
   */
  | { kind: 'legacy'; updatedAt: number | null; docJson: string | null }

export const ABSENT: RevisionToken = { kind: 'absent' }

export interface LoadedBoard {
  doc: BoardDoc
  assets: Map<string, StoredAsset>
  token: RevisionToken
  /**
   * True only when a pre-fence wired board (written with wires into a v2/v3 database) was
   * loaded and should be atomically promoted to database/wire version 4 before editing begins.
   */
  needsWireFence?: boolean
  /** True when the board was created by an agent (`meta.origin` is present). */
  agentBoard?: boolean
  /** True when the owner enabled direct agent edits on this agent-created board. */
  directEdits?: boolean
  /** Frames whose saved picture an earlier version of the drawing code made: drawn again once the board is open. */
  outdatedPictures?: string[]
}

/** Supplies the original bytes of an asset this session has seen, if it still has them. */
export type AssetBytes = (assetId: string) => StoredAsset | undefined

/** Thrown by load() when something is stored but cannot be understood. */
export class UnreadableBoardError extends Error {
  constructor(message = 'The saved board could not be read.') {
    super(message)
    this.name = 'UnreadableBoardError'
  }
}

/** The database was written by a newer build; this one must neither read nor write it. */
export class NewerBoardError extends Error {
  constructor(message = 'This board was saved by a newer version of yuriful.') {
    super(message)
    this.name = 'NewerBoardError'
  }
}

/**
 * The stored board is not the one this tab loaded or last saved. Nothing was written. `outside` is
 * true when something other than Yuriful changed it (a vault's board file edited in another
 * program; rules 34 and 35), false when another tab did.
 */
export class BoardConflictError extends Error {
  readonly outside: boolean
  constructor(message = 'This board was changed in another tab.', outside = false) {
    super(message)
    this.name = 'BoardConflictError'
    this.outside = outside
  }
}

/** B32: the sentence a tab shows when its board lies in this computer's bin. */
export const BOARD_DELETED_MESSAGE = 'This board was deleted. Restore it from the board list to keep working on it.'

/** B32: the board was deleted into this computer's bin. Nothing was written, and nothing is tried again. */
export class BoardDeletedError extends Error {
  constructor() {
    super(BOARD_DELETED_MESSAGE)
    this.name = 'BoardDeletedError'
  }
}

/**
 * Yuriful's server could not be reached, or answered in a way that leaves open whether the save was
 * written (rule 29). Retry later.
 */
export class VaultUnreachableError extends Error {
  constructor(message = 'Can’t reach Yuriful. Changes stay in this tab and save when it is back.') {
    super(message)
    this.name = 'VaultUnreachableError'
  }
}

/**
 * Rule 28e: Yuriful now runs on another folder than the one this tab opened, `folder`. To the tab
 * that is Yuriful not running: nothing was written, it tries again by itself, and it saves once
 * Yuriful runs on its own folder, `own`, again.
 */
export class VaultElsewhereError extends VaultUnreachableError {
  constructor(
    readonly folder: string,
    own: string,
  ) {
    super(`Yuriful is running on ${folder} now. This tab’s changes will save when it runs on ${own} again.`)
    this.name = 'VaultElsewhereError'
  }
}

/** The document references an image whose bytes are neither stored nor available. Nothing was written. */
export class MissingAssetError extends Error {
  constructor(message = 'An image on this board has no stored data, so the board was not saved.') {
    super(message)
    this.name = 'MissingAssetError'
  }
}

/** Rule D3 of the phone view: why a phone's save is refused while a tab holds something unsaved. Nothing was written. */
export const BEING_EDITED = 'This board is being edited on the computer, so try again in a moment.'
/** Rule D3: a phone's Accept of what was decided meanwhile, there or on another phone. Nothing was written. */
export const ALREADY_DECIDED = 'This was already accepted or rejected, so nothing was saved.'
/** An Accept of a proposal another one has replaced. Nothing was written. */
export const SUPERSEDED = 'This was combined into another proposal, so nothing was saved.'

/** Storage did not become available in time (another tab is holding it). Nothing was written; retry later. */
export class StorageBusyError extends Error {
  constructor(message = 'Storage is held by another yuriful tab. Close other yuriful tabs, then Retry.') {
    super(message)
    this.name = 'StorageBusyError'
  }
}

/**
 * The document would not read back (for example a text over the size limits), so it was not
 * written and the database was not upgraded. Retrying the same board fails the same way.
 */
export class UnstorableBoardError extends Error {
  constructor(message = 'Something on this board cannot be stored, such as a text that is too long, so the board was not saved.') {
    super(message)
    this.name = 'UnstorableBoardError'
  }
}

/** Who made a recorded change to the board (agent canvas Slice 2 plan, rule 22). */
export type EntryAuthor =
  | { kind: 'agent'; name: string; run: string }
  | { kind: 'person'; device: string }
  | { kind: 'yuriful'; why: 'import' | 'duplicate' }
  | { kind: 'unrecorded' }

/** What one successful save changed (agent canvas plan, rule 17). */
export interface OpEntry {
  /** From the board at `base` to the board this save stores. Never empty: a save that changed nothing but the view carries no entry. */
  ops: Op[]
  /** Who made the change. */
  author: EntryAuthor
  /** When the save started, in milliseconds since the epoch. */
  at: number
  /** The revision of the board the list starts from. */
  base: RevisionToken
}

export interface BoardStore {
  /** Shared by all boards in this folder, or kept separately in this browser. */
  readonly fonts?: FontLibrary
  /** Resolves null when nothing has been saved yet (the token is then `ABSENT`). */
  load(): Promise<LoadedBoard | null>
  /**
   * Atomically writes the document, provided the stored board still matches `expected`,
   * together with the bytes of any referenced asset that is not stored. Resolves with
   * the token of the new revision only once the write is durable. Never writes a document
   * that would not load again: such a save rejects with `UnstorableBoardError`. `entry` is what
   * this save changed, when anything but the view did; a store that keeps entries writes it
   * together with the board. `accept`, for a phone's Accept: the proposal's rows this save applies, stored as one
   * decision with it.
   */
  save(doc: BoardDoc, expected: RevisionToken, bytes: AssetBytes, entry?: OpEntry, accept?: ProposalAcceptance): Promise<RevisionToken>
  /** Best-effort cleanup of asset bytes the document no longer references. Does nothing when `expected` is stale. */
  pruneAssets(keep: ReadonlySet<string>, expected: RevisionToken): Promise<void>
  /**
   * Rule 36: the closing save, sent at once from the handler that hears the page being hidden,
   * small enough for the browser to deliver after the page has gone, and not waiting for a save
   * already on its way. Its answer is never awaited. A store without it (the browser's own) saves
   * on page hide as it always has. False when nothing was sent.
   */
  sendClosing?(doc: BoardDoc, expected: RevisionToken): boolean
  /**
   * Present only on a store that keeps the view outside the board (a vault). Remembers `view` for this
   * browser and the board this store has open, or will make at its first save. Never asks the server.
   * With it, a view change is not a change to save (rules V1 to V6); without it (the browser's own
   * store), the view is part of the stored board and a view change is saved like any other (rule V7).
   */
  saveView?(view: Viewport): void
  /**
   * Present only on a store of a folder of many boards (a vault, Slice 3). Gives the new board this
   * store makes at its first save the id `id`, so that every tab making the same board (the first copy,
   * point 7 and rule O7) makes it with the same id, and the one that lands second is refused (B4a).
   */
  setNewBoardId?(id: string): void
  /**
   * Present only on a store that keeps frame pictures beside the board (a vault, Slice 6 plan, rule L7).
   * Stores `blob` (WebP, or PNG) as the picture of the frame `frameId` of the board this store has open,
   * drawn from the board of revision `revision` ('' when not known). Called after a save is written,
   * never as part of one; a rejection changes nothing of the board or its saving.
   */
  saveFramePreview?(frameId: string, blob: Blob, revision: string): Promise<void>
  /** Present only on a store of a folder (a vault, Slice 5): the note routes. The browser's own storage has no notes. */
  readonly notes?: NoteApi
  /** Present only on a store of a folder (Slice 7, T44): the proposal routes. The browser's own storage has none (T29). */
  readonly proposals?: ProposalsApi
  /** Present only on a vault's store: the board file this store holds, or null before a new board's first save. */
  boardFile?(): string | null
  /**
   * Present only on a vault's store (T9): a rename of the note `from` to `to` has rewritten the board
   * files `updatedBoards`. When this store's board is one of them and the file now holds exactly the
   * board last loaded or saved with its cards of `from` naming `to`, the store takes the file's new
   * revision as its own and gives it (the next save is then no conflict); otherwise null, and nothing changes.
   */
  followNoteRename?(from: string, to: string, updatedBoards: readonly string[]): Promise<RevisionToken | null>
  followLinkRename?(changes: readonly WikiRename[], updatedBoards: readonly string[]): Promise<RevisionToken | null>
  isBoard?(id: string): boolean
  /** Present only on a vault's store: toggles direct agent edits for this agent-created board. */
  setDirectEdits?(enabled: boolean): Promise<boolean>
  /** Present only on a vault's store: the board revision this store currently holds, or null. */
  currentRev?(): string | null
  /**
   * Present only on a vault's store: reloads the current board after an external direct edit or
   * rename (by `boardFile` or board id), adopting its revision and file name only while no local
   * save is pending or lost and (when given) the loaded revision matches `expectedRev`.
   * Returns null if skipped or unavailable.
   */
  reloadExternal?(boardFile?: string, prepare?: (loaded: LoadedBoard) => Promise<boolean>, expectedRev?: string): Promise<LoadedBoard | null>
}

const DB_NAME = 'yuriful'
/**
 * The newest database version this build reads and writes. A database is promoted to the
 * version its board's wire version needs (`DB_VERSION_FOR_WIRE`) by the first save that needs
 * it, and is never demoted: version 2 holds (or has held) a board with frames, which
 * milestone 1 cannot open; version 3 holds (or has held) a board with a rich text, which
 * builds that stop at version 2 cannot open; version 4 holds (or has held) a board with
 * visual frame wires, which builds that stop at version 3 cannot open (so they fail closed
 * read-only rather than stripping wires on save). Anything newer opens read-only.
 */
const FENCED_DB_VERSION = 5
const DB_VERSION_FOR_WIRE: Readonly<Record<StoredDoc['version'], number>> = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5 }
const BOARDS = 'boards'
const ASSETS = 'assets'
/** There is a single board; the key leaves room for a board list later. */
const CURRENT_BOARD = 'current'
const DEFAULT_DEADLINE_MS = 5000
const OVERTAKEN = 'A newer save replaced this one before it could be written.'

/** As written. On read every field is untrusted. */
interface BoardRow {
  id: string
  doc: StoredDoc
  rev: string
  updatedAt: number
}

const describe = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

/** instanceof breaks across realms (iframes, test environments); the tag does not. */
const isArrayBuffer = (v: unknown): v is ArrayBuffer => Object.prototype.toString.call(v) === '[object ArrayBuffer]'
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function abortQuietly(tx: IDBTransaction) {
  try {
    tx.abort()
  } catch {
    /* already finished */
  }
}

function tokenOf(row: unknown): RevisionToken {
  if (!isRecord(row)) return ABSENT
  if (typeof row.rev === 'string') return { kind: 'rev', rev: row.rev }
  let docJson: string | null
  try {
    docJson = JSON.stringify(row.doc) ?? null
  } catch {
    docJson = null
  }
  const updatedAt = typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt) ? row.updatedAt : null
  return { kind: 'legacy', updatedAt, docJson }
}

/** Different kinds never match, so a legacy write over a revisioned row (or the reverse) is always a mismatch. */
export function tokensMatch(actual: RevisionToken, expected: RevisionToken): boolean {
  if (actual.kind === 'absent') return expected.kind === 'absent'
  if (actual.kind === 'rev') return expected.kind === 'rev' && actual.rev === expected.rev
  // Equal JSON means byte-identical documents, so a write over the row loses nothing even
  // when neither row has a usable timestamp (null on both sides).
  return expected.kind === 'legacy' && actual.docJson !== null && actual.docJson === expected.docJson && actual.updatedAt === expected.updatedAt
}

function ensureStores(db: IDBDatabase) {
  if (!db.objectStoreNames.contains(BOARDS)) db.createObjectStore(BOARDS, { keyPath: 'id' })
  if (!db.objectStoreNames.contains(ASSETS)) db.createObjectStore(ASSETS, { keyPath: 'id' })
}

/**
 * The single write routine. Runs entirely inside `tx` (which must cover both stores)
 * and throws without having put the row when anything is wrong; the caller aborts.
 */
async function writeBoard(tx: IDBTransaction, wire: StoredDoc, expected: RevisionToken, bytes: AssetBytes): Promise<string> {
  const boards = tx.objectStore(BOARDS)
  const assets = tx.objectStore(ASSETS)
  const row: unknown = await request(boards.get(CURRENT_BOARD))
  if (!tokensMatch(tokenOf(row), expected)) throw new BoardConflictError()
  // A document is never written with a reference that has no stored bytes.
  const referenced = referencedAssetIds(wire.objects)
  if (referenced.size > 0) {
    const stored = new Set<IDBValidKey>(await request(assets.getAllKeys()))
    for (const id of referenced) {
      if (stored.has(id)) continue
      const asset = bytes(id)
      // A video that only streams from a folder has no bytes here to store, and a file (`blob`) not read
      // before the transaction cannot be read inside it.
      if (!asset || (asset.bytes.byteLength === 0 && (asset.url || (asset.blob?.size ?? 0) > 0))) throw new MissingAssetError()
      checkBrowserVideoSize(asset)
      // Only the canonical row: a streaming `url` or a `blob` is never stored.
      assets.put({ id: asset.id, name: asset.name, type: asset.type, bytes: asset.bytes })
    }
  }
  const next: BoardRow = { id: CURRENT_BOARD, doc: wire, rev: newId(), updatedAt: Date.now() }
  boards.put(next)
  return next.rev
}

export const BROWSER_VIDEO_TOO_LARGE = 'This video is larger than 50 MB and cannot be saved in browser storage. Open a local folder to use videos up to 250 MB.'

/** The browser's own storage takes videos up to `VIDEO_IDB_MAX_BYTES`, counted on the bytes or the file they come from. */
function checkBrowserVideoSize(asset: StoredAsset) {
  if (!isVideoMime(asset.type)) return
  if (Math.max(asset.bytes.byteLength, asset.blob?.size ?? 0) > VIDEO_IDB_MAX_BYTES) throw new UnstorableBoardError(BROWSER_VIDEO_TOO_LARGE)
}

/**
 * The bytes `writeBoard` stores, with the bytes of any asset that holds only a file (`blob`) read first:
 * nothing can be awaited outside IndexedDB inside its transaction. A video over the browser's limit is
 * refused here, before its file is read.
 */
async function withBlobBytes(db: IDBDatabase, wire: StoredDoc, bytes: AssetBytes): Promise<AssetBytes> {
  const needing = [...referencedAssetIds(wire.objects)].filter((id) => {
    const asset = bytes(id)
    return asset !== undefined && asset.bytes.byteLength === 0 && asset.blob !== undefined && asset.blob.size > 0
  })
  if (needing.length === 0) return bytes
  // Only what is not stored yet is read (an autosave must not read a large file each time).
  const stored = new Set<IDBValidKey>(await request(db.transaction(ASSETS, 'readonly').objectStore(ASSETS).getAllKeys()))
  const read = new Map<string, StoredAsset>()
  for (const id of needing) {
    const asset = bytes(id)
    if (!asset?.blob || stored.has(id)) continue
    checkBrowserVideoSize(asset)
    read.set(id, { id: asset.id, name: asset.name, type: asset.type, bytes: await asset.blob.arrayBuffer() })
  }
  return read.size === 0 ? bytes : (id) => read.get(id) ?? bytes(id)
}

const isDomainError = (e: unknown) => e instanceof BoardConflictError || e instanceof MissingAssetError || e instanceof StorageBusyError || e instanceof UnstorableBoardError

/**
 * Whether this browser holds Yuriful's database, found out without opening it (opening creates it).
 * Null when the browser cannot list its databases.
 */
export async function browserHoldsDatabase(factory: IDBFactory | undefined = globalThis.indexedDB): Promise<boolean | null> {
  if (!factory) return false
  if (typeof factory.databases !== 'function') return null
  try {
    return (await factory.databases()).some((d) => d.name === DB_NAME)
  } catch {
    return null
  }
}

export interface IndexedDbBoardStoreOptions {
  /** How long a save that upgrades the database (a first frame, a first rich text) may wait for other tabs to let go before failing with a retryable error. */
  deadlineMs?: number
  /**
   * How long any open may wait. An open only waits when it is queued behind a promotion
   * (this tab's or another's) that other tabs are blocking. Longer than `deadlineMs` by
   * default so that a merely slow start never turns a board read-only.
   */
  openDeadlineMs?: number
}

export class IndexedDbBoardStore implements BoardStore {
  readonly fonts: FontLibrary
  private dbPromise: Promise<IDBDatabase> | null = null
  private readonly deadlineMs: number
  private readonly openDeadlineMs: number
  /** Identifies the newest promotion attempt; an older one that runs late must not write. */
  private fenceSeq = 0

  constructor(
    private readonly factory: IDBFactory | undefined = globalThis.indexedDB,
    opts: IndexedDbBoardStoreOptions = {},
  ) {
    this.deadlineMs = opts.deadlineMs ?? DEFAULT_DEADLINE_MS
    this.openDeadlineMs = opts.openDeadlineMs ?? this.deadlineMs * 3
    this.fonts = browserFonts(this.factory, this.openDeadlineMs)
  }

  private open(): Promise<IDBDatabase> {
    if (!this.factory) return Promise.reject(new Error('IndexedDB is not available in this browser.'))
    if (!this.dbPromise) {
      const opening = this.connect(this.factory)
      this.dbPromise = opening
      // A failed open must be retryable.
      opening.catch(() => {
        if (this.dbPromise === opening) this.dbPromise = null
      })
    }
    return this.dbPromise
  }

  /** Keeps `db` as this store's connection, giving it up as soon as another tab needs to change the version. */
  private adopt(db: IDBDatabase): Promise<IDBDatabase> {
    const mine = Promise.resolve(db)
    const release = () => {
      db.close()
      if (this.dbPromise === mine) this.dbPromise = null
    }
    db.onversionchange = release
    db.onclose = release
    this.dbPromise = mine
    return mine
  }

  /**
   * Opens without naming a version: connects to whatever exists (version 1, 2 or 3), or
   * creates version 1 with the two stores. Never changes an existing database.
   */
  private connect(factory: IDBFactory): Promise<IDBDatabase> {
    return new Promise<IDBDatabase>((resolve, reject) => {
      let req: IDBOpenDBRequest
      try {
        req = factory.open(DB_NAME)
      } catch (e) {
        reject(new Error(describe(e, 'Could not open local storage.')))
        return
      }
      let abandoned = false
      // An open normally answers at once. It only waits when it is queued behind a promotion
      // request that other tabs are blocking; then it gives up with a retryable error.
      const timer = setTimeout(() => {
        abandoned = true
        reject(new StorageBusyError())
      }, this.openDeadlineMs)
      req.onupgradeneeded = () => ensureStores(req.result) // only when the database did not exist
      req.onsuccess = () => {
        clearTimeout(timer)
        const db = req.result
        if (abandoned) {
          db.close()
          return
        }
        if (db.version > FENCED_DB_VERSION) {
          db.close()
          reject(new NewerBoardError())
          return
        }
        void this.adopt(db)
        resolve(db)
      }
      req.onerror = () => {
        clearTimeout(timer)
        if (!abandoned) reject(new Error(describe(req.error, 'Could not open local storage.')))
      }
    })
  }

  async load(): Promise<LoadedBoard | null> {
    const db = await this.open()
    const tx = db.transaction([BOARDS, ASSETS], 'readonly')
    const row: unknown = await request(tx.objectStore(BOARDS).get(CURRENT_BOARD))
    if (row === undefined) return null
    const doc = parseDoc(isRecord(row) ? row.doc : undefined)
    if (!doc) throw new UnreadableBoardError()
    const all = (await request(tx.objectStore(ASSETS).getAll())) as StoredAsset[]
    const assets = new Map<string, StoredAsset>()
    for (const a of all) {
      if (a && typeof a.id === 'string' && isArrayBuffer(a.bytes)) assets.set(a.id, a)
    }
    const needsWireFence = (doc.wires?.length ?? 0) > 0 && db.version < 4
    return { doc, assets, token: tokenOf(row), ...(needsWireFence && { needsWireFence: true }) }
  }

  /** `entry` is accepted and ignored: this store keeps no entries, and its rows and database version are exactly as without one (rule 27). */
  async save(doc: BoardDoc, expected: RevisionToken, bytes: AssetBytes, entry?: OpEntry): Promise<RevisionToken> {
    void entry
    // What is written must load again: checked before anything is opened, upgraded or written.
    // A document that cannot even be prepared for writing (one that is not a tree, say) is
    // refused the same way.
    let wire: StoredDoc | null
    try {
      wire = serializeDoc(doc)
      if (!isLoadableDoc(wire)) wire = null
    } catch {
      wire = null
    }
    if (!wire) throw new UnstorableBoardError()
    let db = await this.open()
    bytes = await withBlobBytes(db, wire, bytes)
    const needed = DB_VERSION_FOR_WIRE[wire.version]
    if (db.version < needed) {
      // The first save of a board with a frame (version 2) or a rich text (version 3):
      // promote the database and write the board in one atomic step, so a build that
      // would drop what it does not know can never open (and flatten) it.
      const fenced = await this.fence(wire, expected, bytes, needed)
      if ('token' in fenced) return fenced.token
      db = fenced.db // another tab promoted first: an ordinary write on that connection
      // The reopened database may still be too old (it was deleted and recreated meanwhile):
      // never write a wire version into a database below the one it needs.
      if (db.version < needed) throw new StorageBusyError()
    }
    const rev = await this.transact(db, (tx) => writeBoard(tx, wire, expected, bytes))
    return { kind: 'rev', rev }
  }

  async pruneAssets(keep: ReadonlySet<string>, expected: RevisionToken): Promise<void> {
    const db = await this.open()
    await this.transact(db, async (tx) => {
      const row: unknown = await request(tx.objectStore(BOARDS).get(CURRENT_BOARD))
      // Stale view (the board changed since `keep` was computed): deleting could remove bytes it now needs.
      if (!tokensMatch(tokenOf(row), expected)) return
      const store = tx.objectStore(ASSETS)
      const keys = (await request(store.getAllKeys())) as IDBValidKey[]
      for (const k of keys) if (typeof k === 'string' && !keep.has(k)) store.delete(k)
    })
  }

  /** Runs `work` in one read-write transaction over both stores; any failure aborts all of it. */
  private async transact<T>(db: IDBDatabase, work: (tx: IDBTransaction) => Promise<T>): Promise<T> {
    let tx: IDBTransaction
    try {
      tx = db.transaction([BOARDS, ASSETS], 'readwrite')
    } catch (e) {
      throw new Error(describe(e, 'Could not write to local storage.'), { cause: e })
    }
    const done = transactionDone(tx)
    done.catch(() => {}) // surfaced via the awaits below; avoid an unhandled duplicate
    let result: T
    try {
      result = await work(tx)
    } catch (e) {
      abortQuietly(tx)
      await done.catch(() => {})
      if (isDomainError(e)) throw e
      throw new Error(describe(e, 'Could not write to local storage.'), { cause: e })
    }
    try {
      await done
    } catch (e) {
      throw new Error(describe(e, 'Could not write to local storage (it may be full).'), { cause: e })
    }
    return result
  }

  /**
   * Promotes the database to `version` and writes the board inside the very same
   * `versionchange` transaction. Either both happen or neither does: a conflict, missing
   * bytes, a failed write or an expired attempt aborts the upgrade, which leaves the row
   * and the database version exactly as they were.
   */
  private fence(wire: StoredDoc, expected: RevisionToken, bytes: AssetBytes, version: number): Promise<{ token: RevisionToken } | { db: IDBDatabase }> {
    const factory = this.factory
    if (!factory) return Promise.reject(new Error('IndexedDB is not available in this browser.'))
    const attempt = ++this.fenceSeq
    return this.releaseConnection().then(
      () =>
        new Promise((resolve, reject) => {
          let req: IDBOpenDBRequest
          try {
            req = factory.open(DB_NAME, version)
          } catch (e) {
            reject(new Error(describe(e, 'Could not open local storage.')))
            return
          }
          let expired = false
          let rev: string | null = null
          let failure: unknown = null
          // `blocked` is not an error: the request waits for other tabs. We only wait so long.
          const timer = setTimeout(() => {
            expired = true
            reject(new StorageBusyError())
          }, this.deadlineMs)

          req.onupgradeneeded = () => {
            const tx = req.transaction
            // Throwing here aborts the upgrade, which is the only safe outcome without a transaction to write in.
            if (!tx) throw new Error('IndexedDB gave no upgrade transaction.')
            // An attempt that was given up on, or replaced by a newer one, must never write,
            // however late it finally gets to run.
            if (expired) {
              abortQuietly(tx)
              return
            }
            if (attempt !== this.fenceSeq) {
              failure = new StorageBusyError(OVERTAKEN)
              abortQuietly(tx)
              return
            }
            clearTimeout(timer) // from here on the outcome is decided by the transaction alone
            ensureStores(req.result)
            tx.addEventListener('error', (event) => {
              failure ??= (event.target as IDBRequest | null)?.error ?? null // the request that failed says why
            })
            tx.addEventListener('abort', () => {
              failure ??= tx.error // e.g. out of space at commit, with no failing request
            })
            writeBoard(tx, wire, expected, bytes).then(
              (written) => {
                rev = written
              },
              (e: unknown) => {
                failure = e
                abortQuietly(tx)
              },
            )
          }
          req.onsuccess = () => {
            clearTimeout(timer)
            const db = req.result
            if (expired) {
              db.close() // nobody is waiting for this connection any more
              return
            }
            void this.adopt(db)
            if (rev !== null) resolve({ token: { kind: 'rev', rev } })
            else if (attempt !== this.fenceSeq) reject(new StorageBusyError(OVERTAKEN)) // a newer save owns the board now
            else resolve({ db }) // no upgrade ran: the database was already promoted
          }
          req.onerror = (event) => {
            event.preventDefault()
            clearTimeout(timer)
            if (expired) return
            if (failure === null && req.error?.name === 'VersionError') {
              // Another tab promoted the database past `version` first (to 3 while this
              // save asked for 2): nothing to upgrade, so write on the regular path.
              if (attempt !== this.fenceSeq) reject(new StorageBusyError(OVERTAKEN))
              else this.open().then((db) => resolve({ db }), reject)
              return
            }
            if (isDomainError(failure)) reject(failure)
            else reject(new Error(describe(failure ?? req.error, 'Could not write to local storage (it may be full).'), { cause: failure ?? req.error }))
          }
        }),
    )
  }

  /** Closes this store's own connection so that it cannot block its own version change. */
  private async releaseConnection(): Promise<void> {
    const current = this.dbPromise
    this.dbPromise = null
    if (!current) return
    try {
      ;(await current).close()
    } catch {
      /* it never opened */
    }
  }
}
