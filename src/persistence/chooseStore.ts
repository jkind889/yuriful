/**
 * Where the app saves, chosen once as it starts (agent canvas, Slice 2 plan, "The tab and the
 * command (2c)", points 6 to 8): `GET /api/vault`, and for a vault `GET /api/boards`, whose rows say
 * whether the folder has a board (Slice 3 plan, B40).
 *
 * - A vault's answer: the board is kept in that vault (`HttpBoardStore`), and only in that folder:
 *   the store keeps the folder's key from this answer for as long as the page lives (rule 28a).
 *   When the vault has no board, the browser's own board is copied into it first (rules 30 to 32),
 *   the first time only: a browser that holds the mark of rule 33a is offered the copy instead (2f).
 * - An answer that is not a vault's (the plain development server of `npm run dev`): the browser's
 *   own storage, exactly as before; read-only when this browser's board was copied (rule 33a).
 * - No answer, or a vault that refused or failed to answer: nothing is opened from anywhere, so a
 *   browser's own older board never opens, editable, in place of the vault's.
 */
import { routeOf } from '../model/boardAddress.ts'
import type { Place, TabBoard } from '../model/boardAddress.ts'
import type { StoredAsset } from '../model/types.ts'
import type { BoardMemory } from './boardMemory.ts'
import type { BoardStore } from './boardStore.ts'
import { browserHoldsDatabase, IndexedDbBoardStore, VaultUnreachableError } from './boardStore.ts'
import { firstCopy, offerCopy, openingOf, openMovedBoard, readCopiedMark } from './firstCopy.ts'
import type { BoardOpening } from './firstCopy.ts'
import { HttpBoardStore } from './httpBoardStore.ts'
import type { BoardMoment, HttpBoardStoreOptions } from './httpBoardStore.ts'
import type { BoardList, BoardRow, DeletedRow, VaultAnswer, VaultInfo } from './vaultApi.ts'
import { VAULT_HEADER } from './vaultApi.ts'

/**
 * How the board opens, when it is not simply loaded from the chosen store: given the editor's own
 * image decoder, it works out what the editor shows (the first copy, or the board of rule 33a).
 */
export type Opening = (decode: (asset: StoredAsset) => Promise<unknown>) => Promise<BoardOpening>

/**
 * `address`: the address that replaces the one the page opened at (point 3), when the page was given
 * a place. `list`: the board list of a vault (B5, B8 to B15), with the rows it was chosen from and, for
 * an address with no board behind it, the name typed. `vault`: the folder's key, sent with the list
 * when the menu in the header asks for it again (B17, rule 28c).
 */
export type StoreChoice =
  | { kind: 'vault'; store: BoardStore; folder: string; vault?: string; opening?: Opening; address?: string; isNew?: boolean }
  | { kind: 'list'; folder: string; vault: string | null; rows: BoardRow[]; deleted: DeletedRow[]; missing?: string; address?: string }
  | { kind: 'browser'; store: BoardStore; opening?: Opening }
  | { kind: 'unreachable'; store: BoardStore }

/** Stands in for the board when Yuriful could not be reached: loading fails, so the tab opens read-only and saves nothing. */
export const unreachableStore: BoardStore = {
  load: () => Promise.reject(new VaultUnreachableError()),
  save: () => Promise.reject(new VaultUnreachableError()),
  pruneAssets: async () => {},
}

const isVaultInfo = (v: unknown): v is VaultInfo => {
  if (typeof v !== 'object' || v === null) return false
  const { format, folder, device } = v as Record<string, unknown>
  return typeof format === 'number' && typeof folder === 'string' && typeof device === 'string'
}

/** A JSON answer only a vault server gives: one of its own refusals or failures (`{ ok: false, error }`). */
const isVaultRefusal = (v: unknown): boolean => typeof v === 'object' && v !== null && (v as Record<string, unknown>).ok === false && typeof (v as Record<string, unknown>).error === 'string'

export interface ChooseStoreOptions {
  fetch?: typeof globalThis.fetch
  /** The browser's own store, made only when it is the one chosen. */
  browserStore?: () => BoardStore
  /** `board` is the board the page's address names (`HttpBoardStoreOptions.board`); absent when no place was given. */
  vaultStore?: (info: VaultInfo & { vault?: string }, board?: Pick<HttpBoardStoreOptions, 'board' | 'onBoard'>) => BoardStore
  /** Where the page was opened in a vault (step 3c). Absent: the board is chosen as before addresses, first in file-name order. */
  place?: Place
  /** What this browser remembers of the folder's boards (point 4), given the folder's key. */
  memory?: (vault: string) => BoardMemory
  /** Told the board's id and file as it opens and whenever a save names another file (point 6). */
  onBoard?: (board: TabBoard) => void
  /**
   * The browser's own store for the first copy to look at, or null when the browser holds no Yuriful
   * storage. Asked for only when a vault answered that it has no board (point 1).
   */
  browserBoard?: () => Promise<BoardStore | null>
  /** The browser's local storage, where the mark of rule 33a is kept. */
  storage?: () => Storage | undefined
  now?: () => number
}

/** The store for a vault's answer: with its key and folder when the answer has a key (rule 28a). */
const httpStoreFor = (info: VaultInfo & { vault?: string }, board?: Pick<HttpBoardStoreOptions, 'board' | 'onBoard'>): BoardStore =>
  new HttpBoardStore({ ...(typeof info.vault === 'string' && { vault: { key: info.vault, folder: info.folder } }), ...board })

/** Point 2: a browser that holds no Yuriful database (and can say so) gets none made by looking. */
async function existingBrowserStore(): Promise<BoardStore | null> {
  return (await browserHoldsDatabase()) === false ? null : new IndexedDbBoardStore()
}

const pageStorage = (): Storage | undefined => {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

/** The vault's list of boards (B40, B8) and its bin (B29), or null when it could not be had: the tab then opens nothing. Sent with the folder's key (rule 28c). */
export async function boardList(fetchFn: typeof globalThis.fetch, vault: string | undefined): Promise<BoardList | null> {
  try {
    const res = await fetchFn('/api/boards', { headers: { Accept: 'application/json', ...(typeof vault === 'string' && { [VAULT_HEADER]: vault }) }, cache: 'no-store' })
    if (!res.ok) return null
    const list = (await res.json()) as Partial<BoardList> | null
    return Array.isArray(list?.boards) ? { boards: list.boards, deleted: Array.isArray(list.deleted) ? list.deleted : [] } : null
  } catch {
    return null
  }
}

export async function chooseStore(opts: ChooseStoreOptions = {}): Promise<StoreChoice> {
  const fetchFn = opts.fetch ?? ((input, init) => globalThis.fetch(input, init))
  let res: Response
  try {
    res = await fetchFn('/api/vault', { headers: { Accept: 'application/json' }, cache: 'no-store' })
  } catch {
    return { kind: 'unreachable', store: unreachableStore }
  }
  let body: unknown = null
  if ((res.headers.get('content-type') ?? '').includes('application/json')) {
    try {
      body = await res.json()
    } catch {
      return { kind: 'unreachable', store: unreachableStore } // cut off part way: the server went away
    }
  }
  const storage = (): Storage | null => {
    try {
      return (opts.storage ?? pageStorage)() ?? null
    } catch {
      return null
    }
  }
  if (res.ok && isVaultInfo(body)) {
    const info = body as VaultInfo & Partial<Pick<VaultAnswer, 'vault'>>
    // B40: whether the folder has a board is told by the list. A row in any state counts; the bin does not.
    const list = await boardList(fetchFn, info.vault)
    if (list === null) return { kind: 'unreachable', store: unreachableStore }
    const rows = list.boards
    const boards = rows.length
    let store: BoardStore
    let at: { address?: string; isNew?: boolean } = {}
    if (opts.place) {
      // Step 3c, point 3: the list first, then what the address names.
      const memory = typeof info.vault === 'string' ? opts.memory?.(info.vault) : undefined
      const route = routeOf(opts.place, rows, memory?.last() ?? null, memory?.tab() ?? null)
      if (route.address) at = { address: route.address }
      if (route.kind === 'list') return { kind: 'list', folder: info.folder, vault: info.vault ?? null, rows, deleted: list.deleted, ...at, ...(route.missing !== undefined && { missing: route.missing }) }
      // Point 4: the board opened last only when a board opens; a later save that renames it is this tab's alone.
      const onBoard = (board: TabBoard, moment: BoardMoment) => {
        if (moment === 'opened') memory?.opened(board)
        else memory?.renamed(board)
        opts.onBoard?.(board)
      }
      // A new board in a folder with none is chosen from the list at each load, so that another tab's first copy is found (rule O7).
      store = (opts.vaultStore ?? httpStoreFor)(info, { board: route.kind === 'board' ? route.file : boards === 0 ? undefined : null, onBoard })
      // B4, S1: the name is selected on a new board: a page opened at /new, or / in a folder with no board, which lands there (B2).
      if (route.kind === 'new') at.isNew = true
    } else store = (opts.vaultStore ?? httpStoreFor)(info)
    // Point 1: only a vault that answered it has no board looks at the browser's storage; one with a board, in any state, never does.
    const key = typeof info.vault === 'string' ? { vault: info.vault } : {}
    if (boards > 0) return { kind: 'vault', store, folder: info.folder, ...key, ...at }
    const opening: Opening = async (decode) => {
      const marks = storage()
      const copy = { folder: info.folder, vault: store, browser: opts.browserBoard ?? existingBrowserStore, decode, marks, now: opts.now }
      // Rule O1: the copy is made by itself only in a browser without the mark; with it, it is offered (O2, O3).
      const mark = marks ? readCopiedMark(marks) : null
      return mark ? offerCopy(mark, copy) : openingOf(await firstCopy(copy))
    }
    return { kind: 'vault', store, folder: info.folder, ...key, opening, ...at }
  }
  if (isVaultRefusal(body)) return { kind: 'unreachable', store: unreachableStore }
  const store = (opts.browserStore ?? (() => new IndexedDbBoardStore()))()
  const marks = storage()
  const mark = marks ? readCopiedMark(marks) : null
  if (!mark) return { kind: 'browser', store }
  return { kind: 'browser', store, opening: (decode) => openMovedBoard(store, mark, decode) }
}
