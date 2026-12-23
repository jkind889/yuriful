/**
 * The `BoardStore` the tab uses with a vault (agent canvas, Slice 2 plan, rules 14 to 19 and 28),
 * talking to the server's routes (`vaultApi.ts`) with `fetch`. No browser-only API: it runs in the
 * tab and, for tests, in Node.
 *
 * It builds the board file's text itself (`writeBoardFile`), so it knows the revision a save will
 * give before the server answers (`textRevision`, worked out without waiting). An ordinary save
 * sends the change in the small form and that revision (rule 14a); the whole board goes only when
 * there is no change to send or the server asks for it. Images the vault lacks are sent before the
 * save that names them, once the server has said which (rule 15). Clean-up does nothing (rule 13).
 *
 * Rules 28a to 28e: given the key of the folder the tab opened, it sends it with every request, and
 * a server on another folder (which refuses it) is to the tab a Yuriful that is not running.
 *
 * One store holds one board of the folder (Slice 3 plan, B37): a board file named when it is made
 * (the page names its address's board, step 3c), or one chosen from the list as it first loads, or
 * a new board, which its first save creates (B4) and which it holds from then on. A board whose file
 * has gone since this store held it is looked for by its id ("For step 3c").
 */
import type { TabBoard } from '../model/boardAddress.ts'
import type { BoardOrigin, ReadBoardFile } from '../model/boardFile.ts'
import { markAgentBoardOpened } from './viewStore.ts'
import { readBoardFile, writeBoardFile } from '../model/boardFile.ts'
import { referencedAssetIds } from '../model/doc.ts'
import { fontFormat, fontName, isLibraryFontId, type FontLibrary } from '../model/fontLibrary.ts'
import { newId } from '../model/id.ts'
import { diffBoards } from '../model/ops.ts'
import type { BoardState } from '../model/ops.ts'
import { compactOps } from '../model/opsCompact.ts'
import { DEFAULT_TITLE, DOC_VERSION, isVideoMime } from '../model/types.ts'
import type { BoardDoc, StoredAsset, Viewport } from '../model/types.ts'
import { followWikiLinks, noteRename } from '../model/wikiIndex.ts'
import type { WikiRename } from '../model/wikiLinks.ts'
import { imageNameOfFile, imageTypeOfFileName } from '../model/vaultNames.ts'
import {
  ALREADY_DECIDED,
  SUPERSEDED,
  BEING_EDITED,
  BoardConflictError,
  BoardDeletedError,
  MissingAssetError,
  NewerBoardError,
  StorageBusyError,
  UnreadableBoardError,
  UnstorableBoardError,
  VaultElsewhereError,
  VaultUnreachableError,
  tokensMatch,
} from './boardStore.ts'
import type { AssetBytes, BoardStore, LoadedBoard, OpEntry, RevisionToken } from './boardStore.ts'
import { cannotWriteMessage, heldSentence } from './cannotWrite.ts'
import { actionRefusal, setBoardDirectEdits } from './listActions.ts'
import { createNoteApi } from './noteApi.ts'
import type { NoteApi } from './noteApi.ts'
import { createProposalsApi } from './proposalsClient.ts'
import type { ProposalsApi } from './proposalsClient.ts'
import { textRevision } from './sha256.ts'
import type { BoardList, BoardRow, ImageAnswer, ImageUpload, LoadAnswer, OtherVaultAnswer, ProposalAcceptance, SaveAnswer, SaveRequest, VaultAnswer } from './vaultApi.ts'
import { NEW_BOARD, PREVIEW_DRAWING, PREVIEW_DRAWING_HEADER, PREVIEW_REVISION_HEADER, VAULT_HEADER } from './vaultApi.ts'
import { createViewStore, viewFor } from './viewStore.ts'
import type { ViewStore } from './viewStore.ts'

export { VaultUnreachableError } from './boardStore.ts'
export { cannotWriteMessage } from './cannotWrite.ts'

/** What a closing page may send, with room to spare under the browser's 64 KB for all such requests (measurement M1). */
const CLOSING_LIMIT = 60_000

/** A refusal that gives no reason of its own: the private link's, for a device or a request it does not let through. */
export const NOT_ACCEPTED = 'The computer didn’t accept this, so nothing was saved. Check the board there.'

export interface HttpBoardStoreOptions {
  /** The server's address, such as `http://127.0.0.1:5173`; the page's own when absent. */
  baseUrl?: string
  /** Sent as `Authorization: Bearer`. The tab leaves it out: its cookie carries the token. */
  token?: string
  /** Where this browser keeps its own view of each board (rule 26); the page's local storage when absent. */
  views?: ViewStore
  /**
   * Rule 28a: the key of the folder the tab opened, from `GET /api/vault` as the tab started, and
   * `folder`, that folder's own name. Every other request carries the key; absent, none does.
   */
  vault?: { key: string; folder: string }
  /**
   * The board this store holds: a board file's name, null for a new board, or how to choose one from
   * the folder's list as it first loads (null from it: a new board). Absent: `firstInNameOrder`.
   */
  board?: string | null | BoardChoice
  /**
   * Told the board's id and file each time either becomes known or changes (point 4), and at which
   * moment: `opened` when a board has loaded or a new board's first save is answered; `renamed` when a
   * later save or live update names another file.
   */
  onBoard?: (board: TabBoard, moment: BoardMoment) => void
}

/** When a store tells the page its board (point 4): opened, or renamed after opening. */
export type BoardMoment = 'opened' | 'renamed'

/** Chooses the board a store holds from the folder's list, or null for a new board. */
export type BoardChoice = (rows: readonly BoardRow[]) => string | null

/** The first board file in file-name order, or a new board in a folder with none: for a page that names no board file (a folder with none, where another tab's first copy may land). */
export const firstInNameOrder: BoardChoice = (rows) => rows.map((r) => r.file).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))[0] ?? null

/**
 * An asset this tab can upload, or undefined: a video that only streams from a folder (`url`, no bytes and
 * no file) has nothing here to send, and is never uploaded as an empty file.
 */
const sendable = (asset: StoredAsset | undefined): StoredAsset | undefined =>
  asset && asset.bytes.byteLength === 0 && !asset.blob && Boolean(asset.url) ? undefined : asset

const boardPath = (file: string | null) => `/api/boards/${encodeURIComponent(file ?? NEW_BOARD)}`
type OpenFile = Extract<LoadAnswer, { state: 'ok' }>

const isOtherVault = (v: unknown): v is OtherVaultAnswer =>
  typeof v === 'object' && v !== null && (v as Record<string, unknown>).error === 'other-vault' && typeof (v as Record<string, unknown>).folder === 'string'

/** A board nobody has touched (rule 18 and the grid's first row): a new vault writes nothing until the first edit. */
const untouched = (board: BoardState): boolean =>
  board.title === DEFAULT_TITLE && board.frames.length === 0 && board.objects.length === 0 && !board.wires?.length && !board.appearance

const stateOf = (doc: BoardDoc): BoardState => ({
  title: doc.title,
  frames: doc.frames,
  objects: doc.objects,
  ...(doc.wires && doc.wires.length > 0 && { wires: doc.wires }),
  ...(doc.appearance && { appearance: doc.appearance }),
})

/** A failure the server answered knowing nothing of the board was written: the board file held (rule 17), or a write the folder refused (rule W1). */
const isRefusedUnwritten = (status: number, answer: SaveAnswer | ImageAnswer): boolean =>
  !answer.ok && ((status === 503 && answer.error === 'busy') || (status === 507 && answer.error === 'cannot-write'))

function errorOf(answer: Exclude<SaveAnswer | ImageAnswer, { ok: true }>): Error {
  switch (answer.error) {
    case 'conflict':
      return answer.outside ? new BoardConflictError('This board was changed outside Yuriful.', true) : new BoardConflictError()
    case 'newer':
      return new NewerBoardError()
    case 'missing':
      return new MissingAssetError()
    case 'unstorable':
      // The folder's own reason (two files holding an image's id, say) is what the person reads.
      return answer.detail ? new UnstorableBoardError(answer.detail) : new UnstorableBoardError()
    case 'busy':
      return new StorageBusyError(heldSentence(answer.file, 'Retry'))
    case 'cannot-write':
      // Rules W4 and W5: the state of rule 17, with what stopped the write. `place` starts with the vault folder's name.
      return new StorageBusyError(cannotWriteMessage(answer, answer.place.split('/')[0]!))
    case 'need-board':
      return new Error('Yuriful could not take this save.')
    case 'bad-request':
      return new Error(answer.detail)
    case 'deleted':
      return new BoardDeletedError() // B32
    case 'being-edited':
      return new Error(BEING_EDITED)
    case 'decided':
      return new Error(ALREADY_DECIDED)
    case 'superseded':
      return new Error(SUPERSEDED)
    default:
      return new Error(NOT_ACCEPTED)
  }
}

export class HttpBoardStore implements BoardStore {
  private readonly base: string
  private readonly headers: Record<string, string>
  private device: string | null = null
  private origin?: BoardOrigin
  private directEdits = false
  private boardId: string | null = null
  /** The id a new board is given; kept until a save of it succeeds, so a retry writes the same text. */
  private newBoardId: string | null = null
  /** The revision last loaded or saved, and the revision this build would write for that same board (rule 18). */
  private last: { rev: string; canonical: string } | null = null
  /**
   * Rule 19: every revision the folder may hold because of this tab, with the order it was sent in:
   * each ordinary save whose answer never came, and each closing save (rule 36). Every save names all
   * of them, whichever revision each was made against and in whatever order their answers were lost.
   * A save that is answered forgets those sent before it: Yuriful took them first, and holds its board now.
   */
  private readonly lost = new Map<string, number>()
  /** How many saves this tab has sent, the closing ones included: the order `lost` keeps. */
  private sent = 0
  /**
   * Rule 15: the images the vault holds in files of their own, as far as this tab knows: loaded from
   * them, or sent and taken. Any other image is sent before the save that first names it; the server
   * writes it only when no file in assets/ holds its whole id already (rules 12 and 13).
   */
  private readonly held = new Set<string>()
  /** The board at `last.rev`: what a closing save is worked out from (rule 36). */
  private lastBoard: BoardState | null = null
  /** The ordinary save on its way, from the moment its request is made until its answer: a closing save is made against it. */
  private pending: { board: BoardState; rev: string } | null = null
  /**
   * The revision of the last closing save sent, so that one hide heard twice (`pagehide` and
   * `visibilitychange`) sends it once. Forgotten once a save succeeds or a save of another board is made.
   */
  private closing: string | null = null
  private readonly views: ViewStore
  private readonly vault: { key: string; folder: string } | null
  /** The board file this store holds, or null for a new board until its first save names its file (B4). */
  private file: string | null = null
  /** How the board is chosen from the list, until it has been (then null). */
  private choice: BoardChoice | null
  /**
   * How a board is chosen from the list when none was named: chosen again at each load while this
   * store holds no board file (a folder with no board, where another tab's first copy may have landed since).
   */
  private readonly chooser: BoardChoice | null
  /** The id of the board chosen, as the list gave it, when it could be read. */
  private listedId: string | null = null
  private readonly onBoard: ((board: TabBoard, moment: BoardMoment) => void) | null
  /** The id and file last told to `onBoard`. */
  private told = ''

  constructor(opts: HttpBoardStoreOptions = {}) {
    this.base = (opts.baseUrl ?? '').replace(/\/+$/, '')
    this.vault = opts.vault ?? null
    if (typeof opts.board === 'function' || opts.board === undefined) this.choice = this.chooser = opts.board ?? firstInNameOrder
    else {
      this.choice = this.chooser = null
      this.file = opts.board
    }
    this.headers = { ...(opts.token && { Authorization: `Bearer ${opts.token}` }), ...(this.vault && { [VAULT_HEADER]: this.vault.key }) }
    this.views = opts.views ?? createViewStore()
    this.onBoard = opts.onBoard ?? null
    this.notes = createNoteApi((path, init) => this.request(path, init))
    this.fonts = {
      list: () => this.getJson('/api/fonts'),
      read: async (id) => {
        if (!isLibraryFontId(id)) throw new Error('Invalid font id.')
        const response = await this.request(`/api/fonts/${id}`)
        if (!response.ok) throw new Error('A saved font is missing or unreadable.')
        return new Uint8Array(await response.arrayBuffer())
      },
      importFont: async (name, bytes) => {
        fontName(name)
        fontFormat(bytes)
        const response = await this.request('/api/fonts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', 'X-Yuriful-Name': encodeURIComponent(name) },
          body: new Uint8Array(bytes),
        })
        const answer = await response.json()
        if (!response.ok) throw new Error(answer.detail ?? 'Could not import the font.')
        return answer
      },
    }
    this.proposals = createProposalsApi((path, init) => this.request(path, init), { held: (id) => this.held.add(id) })
  }

  /** The note routes of this folder (Slice 5), through this store's requests. */
  readonly notes: NoteApi

  readonly fonts: FontLibrary

  /** The proposal routes of this folder (Slice 7, T44), through this store's requests. An image fetched for a proposal is held (T39). */
  readonly proposals: ProposalsApi

  boardFile(): string | null {
    return this.file
  }

  /** T9: see `BoardStore.followNoteRename`. Asks the server for the board file and changes nothing unless it is exactly the expected board. */
  followNoteRename(from: string, to: string, updatedBoards: readonly string[]): Promise<RevisionToken | null> {
    return this.followLinkRename([noteRename(from, to)], updatedBoards)
  }

  isBoard(id: string) {
    return this.boardId === id
  }

  async setDirectEdits(enabled: boolean): Promise<boolean> {
    const file = this.file
    if (file === null || this.boardId === null) throw new Error('Save this board first.')
    const answer = await setBoardDirectEdits(file, this.boardId, enabled, undefined, (path, init) => this.request(path, init))
    if (!answer?.ok) {
      const shown = { action: 'direct-edits' as const, file, name: this.lastBoard?.title ?? file }
      throw new Error(actionRefusal(answer, shown, this.vault?.folder ?? 'this folder'))
    }
    this.directEdits = answer.directEdits
    return this.directEdits
  }

  async followLinkRename(changes: readonly WikiRename[], updatedBoards: readonly string[]): Promise<RevisionToken | null> {
    const file = this.file
    if (file === null || !updatedBoards.includes(file) || !this.last || !this.lastBoard || this.boardId === null || this.pending || this.lost.size > 0) return null
    const before = this.last
    let answer: LoadAnswer
    try {
      answer = await this.getJson<LoadAnswer>(boardPath(file))
    } catch {
      return null
    }
    if (answer.state !== 'ok' || this.file !== file || this.last !== before || this.pending || !this.lastBoard) return null
    const expected = followWikiLinks(this.lastBoard, changes)
    const text = writeBoardFile(expected, { origin: this.origin, id: this.boardId, savedBy: answer.device })
    if (text === null || textRevision(text) !== answer.rev) return null
    this.last = { rev: answer.rev, canonical: answer.rev }
    this.lastBoard = expected
    return { kind: 'rev', rev: answer.rev }
  }

  private tell(moment: BoardMoment): void {
    if (this.file === null || this.boardId === null || !this.onBoard) return
    const told = JSON.stringify([this.boardId, this.file])
    if (told === this.told) return
    this.told = told
    this.onBoard({ id: this.boardId, file: this.file }, moment)
  }

  /**
   * The id the first save of a new board gives it, when every tab making that board must give the same
   * one: the first copy (point 7, rule O7). A second tab's copy is then a save to the file the first one
   * made (B4a), refused as before, instead of a second board.
   */
  setNewBoardId(id: string): void {
    if (this.last === null) this.newBoardId = id
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    let res: Response
    try {
      res = await globalThis.fetch(`${this.base}${path}`, { ...init, headers: { ...this.headers, ...(init.headers as Record<string, string> | undefined) } })
    } catch {
      throw new VaultUnreachableError()
    }
    if (this.vault) {
      // Rule 28e: Yuriful on another folder. It refused this request (rule 28d), or, when this tab
      // has never had that folder's page open, refused the token of this tab's own folder.
      if (res.status === 409) {
        const answer: unknown = await res.clone().json().catch(() => null)
        if (isOtherVault(answer)) throw new VaultElsewhereError(answer.folder, this.vault.folder)
      }
      if (res.status === 401) throw new VaultUnreachableError()
    }
    return res
  }

  private async getJson<T>(path: string): Promise<T> {
    const res = await this.request(path)
    if (!res.ok) throw new Error(`Yuriful refused to answer (${res.status}).`)
    return (await res.json()) as T
  }

  private async fetchInfo(): Promise<void> {
    const info = await this.getJson<VaultAnswer>('/api/vault')
    // Rule 28a: the only request without the key's check; its answer must be this tab's own folder.
    if (this.vault && info.vault !== this.vault.key) throw new VaultElsewhereError(info.folder, this.vault.folder)
    this.device = info.device
    await this.choose()
    this.boardId ??= this.listedId
  }

  /** Chooses the board this store holds from the folder's list (B8), once. */
  private async choose(): Promise<void> {
    const choice = this.choice
    if (!choice) return
    const list = await this.getJson<BoardList>('/api/boards')
    this.file = choice(list.boards)
    this.listedId = list.boards.find((r) => r.file === this.file)?.id ?? null
    this.choice = null
  }

  private async followBoard(answer: LoadAnswer): Promise<LoadAnswer> {
    const id = this.boardId
    if (answer.state !== 'gone' || !id) return answer
    const row = (await this.getJson<BoardList>('/api/boards')).boards.find(r => r.id === id)
    return row ? this.getJson<LoadAnswer>(boardPath(row.file)) : answer
  }

  async load(): Promise<LoadedBoard | null> {
    if (this.file === null && this.chooser) this.choice = this.chooser
    const chosen = this.choice
    await this.choose()
    let answer = this.file === null ? null : await this.getJson<LoadAnswer>(boardPath(this.file))
    // A board chosen from the list that went between the list and its load is chosen again, twice at most.
    for (let again = 0; chosen && answer?.state === 'gone' && again < 2; again++) {
      this.choice = chosen
      await this.choose()
      answer = this.file === null ? null : await this.getJson<LoadAnswer>(boardPath(this.file))
    }
    // "For step 3c": the board this store held has another name now, and is found by its id.
    if (answer?.state === 'gone') answer = await this.followBoard(answer)
    if (answer) this.device = answer.device
    if (answer?.state === 'busy') throw new StorageBusyError(heldSentence(answer.file, 'Reload'))
    if (answer?.state === 'gone') throw new BoardConflictError('This board was changed outside Yuriful.', true)
    this.lost.clear()
    this.held.clear()
    if (answer === null) {
      // A new board (rule 18, B4): nothing is written until the first edit, whose save creates its file.
      // There is no board to load, so the device a closing save is written for comes from the vault itself.
      await this.fetchInfo()
      this.last = null
      this.lastBoard = null
      this.origin = undefined
      this.directEdits = false
      this.boardId = null
      return null
    }
    if (answer.state !== 'ok') throw answer.state === 'newer' ? new NewerBoardError() : new UnreadableBoardError()
    const read = readBoardFile(answer.text)
    if (!read.ok) throw read.reason === 'newer' ? new NewerBoardError() : new UnreadableBoardError()
    const assets = await this.loadAssets(answer)
    const loaded = this.loadedBoard(answer, read, assets)
    this.takeBoard(answer, read, loaded)
    if (this.origin && assets.size === answer.images.length) markAgentBoardOpened(read.meta.id)
    this.tell('opened')
    return loaded
  }

  currentRev(): string | null {
    return this.last?.rev ?? null
  }

  /** A live read must still be current after fetching media and preparing it for display. */
  async reloadExternal(boardFile?: string, prepare?: (loaded: LoadedBoard) => Promise<boolean>, expectedRev?: string): Promise<LoadedBoard | null> {
    const before = this.last
    const available = () => this.last === before && this.pending === null && this.lost.size === 0
    if (!this.boardId || !available()) return null
    let answer: LoadAnswer
    try {
      answer = await this.followBoard(await this.getJson<LoadAnswer>(boardPath(boardFile ?? this.file ?? '')))
    } catch {
      return null
    }
    if (answer.state !== 'ok' || !available()) return null
    if (expectedRev !== undefined && answer.rev !== expectedRev) return null
    const read = readBoardFile(answer.text)
    if (!read.ok || read.meta.id !== this.boardId) return null
    // The board this store holds: nothing new to be missing, and `prepare` says there is nothing to show.
    const same = answer.rev === before?.rev
    if (!same && answer.images.some(([, file]) => file === null)) {
      throw new Error('This board was updated, but one of its new files is missing. Reload to see the latest version.')
    }
    const assets = await this.loadAssets(answer)
    if (!available()) return null
    for (const id of referencedAssetIds(read.board.objects)) {
      if (!same && !this.held.has(id) && !assets.has(id)) {
        throw new Error('This board was updated, but its new files could not be loaded. Reload to see the latest version.')
      }
    }
    const loaded = this.loadedBoard(answer, read, assets)
    if (prepare && (!(await prepare(loaded)) || !available())) return null
    const renamed = this.file !== answer.file
    this.takeBoard(answer, read, loaded)
    if (renamed) this.tell('renamed')
    return loaded
  }

  private loadedBoard(answer: OpenFile, read: Extract<ReadBoardFile, { ok: true }>, assets: Map<string, StoredAsset>): LoadedBoard {
    const doc: BoardDoc = { version: DOC_VERSION, ...read.board, viewport: viewFor(this.views, read.meta.id) }
    return { doc, assets, token: { kind: 'rev', rev: answer.rev }, agentBoard: Boolean(read.meta.origin), directEdits: Boolean(read.meta.origin && answer.directEdits),
      ...(answer.outdatedPictures && { outdatedPictures: answer.outdatedPictures }) }
  }

  private takeBoard(answer: OpenFile, read: Extract<ReadBoardFile, { ok: true }>, loaded: LoadedBoard) {
    this.device = answer.device
    this.file = answer.file
    this.boardId = read.meta.id
    this.origin = read.meta.origin
    this.directEdits = Boolean(loaded.directEdits)
    const canonical = writeBoardFile(read.board, { ...read.meta, savedBy: answer.device })
    this.last = { rev: answer.rev, canonical: canonical === null ? answer.rev : textRevision(canonical) }
    this.lastBoard = read.board
    for (const id of loaded.assets.keys()) this.held.add(id)
  }

  private async loadAssets(answer: OpenFile) {
    // An image whose file is missing is left out; the editor then opens the board read-only (rule 24).
    // An image is named after its file without the id, so saving it again writes the same file name.
    const assets = new Map<string, StoredAsset>()
    await Promise.all(
      answer.images.map(async ([id, file]) => {
        if (file === null || this.held.has(id)) return
        const type = imageTypeOfFileName(file)
        if (isVideoMime(type)) {
          // A video streams from its file when it plays: only whether it is there is asked now (Slice V1).
          const res = await this.request(`/api/assets/${encodeURIComponent(file)}`, { method: 'HEAD' })
          if (res.status === 404) return
          if (!res.ok) throw new Error(`Yuriful could not find the video ${file} (${res.status}).`)
          assets.set(id, { id, name: imageNameOfFile(file), type, bytes: new ArrayBuffer(0), url: `${this.base}/api/assets/${encodeURIComponent(file)}` })
          return
        }
        const res = await this.request(`/api/assets/${encodeURIComponent(file)}`)
        if (res.status === 404) return
        if (!res.ok) throw new Error(`Yuriful could not send the image ${file} (${res.status}).`)
        assets.set(id, { id, name: imageNameOfFile(file), type, bytes: await res.arrayBuffer() })
      }),
    )
    return assets
  }

  async save(doc: BoardDoc, expected: RevisionToken, bytes: AssetBytes, entry?: OpEntry, accept?: ProposalAcceptance): Promise<RevisionToken> {
    if (expected.kind === 'legacy') throw new BoardConflictError() // a browser row never names a vault's board
    const board = stateOf(doc)
    // Rule 9: a board that would not load again is refused before anything is asked of the server.
    if (this.device === null) {
      if (writeBoardFile(board, { id: 'board', savedBy: '' }) === null) throw new UnstorableBoardError()
      await this.fetchInfo()
    }
    if (expected.kind === 'rev' && this.boardId === null) await this.fetchInfo()
    const id = expected.kind === 'absent' ? (this.newBoardId ??= newId()) : (this.boardId ?? newId())
    // Rule 26: the view is kept in this browser, whatever happens to the save.
    this.views.set(id, doc.viewport)
    const text = writeBoardFile(board, { id, origin: this.origin, savedBy: this.device ?? '' })
    if (text === null) throw new UnstorableBoardError()
    const rev = textRevision(text)
    const base = expected.kind === 'rev' ? expected.rev : null
    // A save made against a board while this store holds no board file: no board is there to save it to,
    // which the server answers for a file that is gone (a board changed outside).
    if (base !== null && this.file === null) throw errorOf({ ok: false, error: 'conflict', outside: true })
    // A save of another board: a closing save of this one is due again at the next hide (rule 36).
    if (rev !== this.closing) this.closing = null
    const mine = [...this.lost.keys()]

    // Rule 18: nothing is written for a new vault until the first edit, and nothing is sent for the
    // same board as the one stored (only the view changed). Rules 14 and 19: neither is answered from
    // memory while a save this tab sent may have been written; the save goes, so the file holds this board.
    // An accepted proposal goes even when the board has all of it already: the decision is stored too.
    if (mine.length === 0 && !accept) {
      if (expected.kind === 'absent' && untouched(board)) return expected
      if (base !== null && this.last?.rev === base && (rev === base || rev === this.last.canonical)) return expected
    }
    const withOps = entry !== undefined && entry.ops.length > 0 && tokensMatch(entry.base, expected)
    const request: SaveRequest = {
      base,
      id, // "A save says which board it is for"
      rev,
      ...(mine.length > 0 && { mine }),
      ...(withOps && { ops: compactOps(entry.ops) }),
      // Rule 14a: the whole board only when there is no change to send from a board the server holds.
      ...((!withOps || base === null || mine.length > 0) && { text }),
      ...(entry && { author: entry.author, at: entry.at }),
      ...(accept && { accept }),
    }

    this.pending = { board, rev }
    try {
      return await this.send(request, text, board, id, bytes, base, mine)
    } finally {
      if (this.pending?.rev === rev) this.pending = null
    }
  }

  /** The images the vault lacks, then the save itself (rules 14a and 15). */
  private async send(request: SaveRequest, text: string, board: BoardState, id: string, bytes: AssetBytes, base: string | null, mine: string[]): Promise<RevisionToken> {
    // Rule 15: images new to this tab go first, all of them or none (a refusal below then writes nothing).
    const ids = [...referencedAssetIds(board.objects)]
    const fresh = ids.filter((assetId) => !this.held.has(assetId)).map((assetId) => ({ assetId, asset: sendable(bytes(assetId)) }))
    if (fresh.every((f) => f.asset)) {
      for (const { assetId, asset } of fresh) await this.putImage(assetId, asset!, { name: asset!.name, type: asset!.type, base, id, ...(mine.length > 0 && { mine }), ids })
    }

    let { answer, order } = await this.post(request)
    for (let round = 0; round < 3 && !answer.ok; round++) {
      if (answer.error === 'need-board' && request.text === undefined) {
        request.text = text
      } else if (answer.error === 'missing') {
        // Nothing is sent unless every missing image can be, so a refusal writes nothing.
        const supplied = answer.ids.map((assetId) => ({ assetId, asset: sendable(bytes(assetId)) }))
        if (supplied.some((s) => !s.asset)) throw new MissingAssetError()
        for (const { assetId, asset } of supplied) await this.putImage(assetId, asset!, { name: asset!.name, type: asset!.type, base, id, ...(mine.length > 0 && { mine }), ids })
      } else break
      ;({ answer, order } = await this.post(request))
    }
    if (!answer.ok) throw errorOf(answer)
    for (const { assetId } of fresh) this.held.add(assetId) // The save also verified Inbox assets already on disk.
    // Saves sent before this one were taken first, so the folder holds none of them now. A closing save
    // sent since, made against this one (rule 36), may still arrive: the next save names it, as rule 19 does.
    for (const [lostRev, sentAt] of [...this.lost]) if (sentAt < order) this.lost.delete(lostRev)
    this.closing = null
    this.boardId = id
    this.newBoardId = null
    this.file = answer.file // B4: a new board holds the file its first save created; B4a: or the one already holding it
    this.last = { rev: answer.rev, canonical: answer.rev }
    this.lastBoard = board
    // Point 4: a save made from no board (`base` null) is a new board's first; a later one can only rename it.
    this.tell(base === null ? 'opened' : 'renamed')
    return { kind: 'rev', rev: answer.rev }
  }

  /**
   * Rule 36: the closing save. Sent at once, marked for the browser to deliver after the page has
   * gone, as the small request of rule 14a: what changed since the board the server will hold when it
   * arrives. That is the board of the save already on its way when there is one (requests are taken
   * one at a time, and that one was sent first), otherwise the board last loaded or saved. A new
   * vault's first board is small and goes whole. It is never awaited; if the page stays, its revision
   * is kept as one whose answer did not come, so the next save carries on from it either way (rule 19).
   * Nothing is sent for a board naming an image the vault does not hold yet (rule 36a).
   */
  sendClosing(doc: BoardDoc, expected: RevisionToken): boolean {
    if (expected.kind === 'legacy' || this.device === null) return false
    const from: { board: BoardState | null; rev: string | null } | null =
      this.pending ??
      (expected.kind === 'rev' && this.last?.rev === expected.rev && this.lastBoard ? { board: this.lastBoard, rev: expected.rev }
      : expected.kind === 'absent' && this.last === null ? { board: null, rev: null }
      : null)
    if (!from) return false
    const id = from.rev === null ? (this.newBoardId ??= newId()) : this.boardId
    if (id === null) return false
    this.views.set(id, doc.viewport)
    const board = stateOf(doc)
    if ([...referencedAssetIds(board.objects)].some((assetId) => !this.held.has(assetId))) return false
    const text = writeBoardFile(board, { id, origin: this.origin, savedBy: this.device })
    if (text === null) return false
    const rev = textRevision(text)
    if (rev === from.rev || rev === this.closing) return false
    let request: SaveRequest
    if (from.board) {
      let ops
      try {
        ops = diffBoards(from.board, board)
      } catch {
        return false
      }
      if (ops.length === 0) return false
      request = { base: from.rev, id, rev, ops: compactOps(ops), at: Date.now() }
    } else {
      if (untouched(board)) return false
      request = { base: null, id, rev, text, at: Date.now() }
    }
    const body = JSON.stringify(request)
    if (new TextEncoder().encode(body).length > CLOSING_LIMIT) return false
    try {
      void globalThis
        .fetch(`${this.base}${boardPath(this.file)}/save`, { method: 'POST', keepalive: true, headers: { ...this.headers, 'Content-Type': 'application/json' }, body })
        .catch(() => {})
    } catch {
      return false
    }
    this.closing = rev
    this.lost.set(rev, ++this.sent)
    return true
  }

  /** One save request, and its place in the order this tab sent saves in. */
  private async post(request: SaveRequest): Promise<{ answer: SaveAnswer; order: number }> {
    const order = ++this.sent
    // Rule 19: a save whose answer never comes may have been written; the next save may then find it.
    const lostIt = () => this.lost.set(request.rev, Math.max(order, this.lost.get(request.rev) ?? 0))
    let res: Response
    try {
      res = await this.request(`${boardPath(this.file)}/save`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) })
    } catch (e) {
      if (!(e instanceof VaultElsewhereError)) lostIt() // another folder refused it before reading it
      throw e
    }
    if (res.status === 401 || res.status === 403) {
      // Yuriful's own refusal has a `detail`. The private link's has none.
      const refusal = (await res.json().catch(() => null)) as { error?: unknown; detail?: unknown } | null
      throw new Error(refusal?.error === 'refused' && refusal.detail === undefined ? NOT_ACCEPTED : `Yuriful refused this tab (${res.status}).`)
    }
    try {
      const answer = (await res.json()) as SaveAnswer
      // A held board file (rule 17) and a write the folder refused (rule W5) were answered with nothing
      // of the board written: neither is a lost answer. Any other failure of the server may have written it.
      if (res.status >= 500 && !isRefusedUnwritten(res.status, answer)) throw new Error('internal')
      return { answer, order }
    } catch {
      lostIt()
      throw new VaultUnreachableError()
    }
  }

  private async putImage(id: string, asset: StoredAsset, upload: ImageUpload): Promise<void> {
    const head = new TextEncoder().encode(`${JSON.stringify(upload)}
`)
    let body: BodyInit
    if (asset.blob) {
      // A large file is sent as it is, never copied into memory first (Slice V1).
      body = new Blob([head, asset.blob])
    } else {
      const bytes = new Uint8Array(head.length + asset.bytes.byteLength)
      bytes.set(head)
      bytes.set(new Uint8Array(asset.bytes), head.length)
      body = bytes
    }
    const res = await this.request(`/api/assets/${encodeURIComponent(id)}?board=${encodeURIComponent(this.file ?? NEW_BOARD)}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body })
    let answer: ImageAnswer
    try {
      answer = (await res.json()) as ImageAnswer
    } catch {
      throw new VaultUnreachableError()
    }
    // The private editor can still answer while the vault is restarting.
    // Retry uploads just like saves, preserving specific filesystem errors.
    if (res.status >= 500 && !isRefusedUnwritten(res.status, answer)) throw new VaultUnreachableError()
    if (!answer.ok) throw errorOf(answer)
    this.held.add(id)
  }

  /**
   * Rules V2 and V5: the view is kept in this browser for the board this tab has open, or for the id
   * a new vault's first board will be given, so that save writes it under the same id. It is written
   * at once, every time, so a tab closed straight after a pan still has it. Nothing is sent.
   */
  saveView(view: Viewport): void {
    this.views.set(this.boardId ?? (this.newBoardId ??= newId()), view)
  }

  /** Rule 13: an image stays in `assets/` when the board stops using it. Nothing is sent. */
  async pruneAssets(): Promise<void> {}

  /**
   * Rule L7 of the Slice 6 plan: a frame's picture, for the board this store holds (followed by its id
   * through a rename, as a save is). Sends nothing before the board has a file. Rejects when the vault
   * does not take it; the caller tries again after a later save.
   */
  async saveFramePreview(frameId: string, blob: Blob, revision: string): Promise<void> {
    if (this.file === null) return
    const id = this.boardId === null ? '' : `?id=${encodeURIComponent(this.boardId)}`
    const headers: Record<string, string> = { 'Content-Type': blob.type || 'image/webp', [PREVIEW_DRAWING_HEADER]: String(PREVIEW_DRAWING) }
    if (revision) headers[PREVIEW_REVISION_HEADER] = revision
    const res = await this.request(`${boardPath(this.file)}/previews/${encodeURIComponent(frameId)}${id}`, { method: 'PUT', headers, body: blob })
    if (!res.ok) throw new Error(`Yuriful did not keep the frame picture (${res.status}).`)
  }
}
