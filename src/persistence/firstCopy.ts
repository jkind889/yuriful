/**
 * The first copy (agent canvas, Slice 2 plan, rules 30 to 33a, and "The first copy (2d), fixed here
 * so tests can be written from this document").
 *
 * When a vault with no board is opened in a browser that holds a board at this address, that board
 * and its images are copied into the vault before the canvas becomes editable. The browser's storage
 * is only read (rule 31): it is looked at through `hydrateBoard`, exactly as the editor would open
 * it, and through a view that cannot save or prune. A board that would open read-only today is not
 * copied (rule 32). A browser whose copy was acknowledged keeps a mark beside its settings, and the
 * app started without a vault then opens that browser's board read-only (rule 33a).
 *
 * Nothing here knows about the page: the stores, the storage for the mark and the decoder are given.
 */
import { fontFormat, referencedFontIds, type FontLibrary } from '../model/fontLibrary.ts'
import { diffBoards } from '../model/ops.ts'
import type { BoardState } from '../model/ops.ts'
import type { RichField } from '../model/textDoc.ts'
import { DEFAULT_TITLE } from '../model/types.ts'
import type { BoardDoc, StoredAsset } from '../model/types.ts'
import { ABSENT, BoardConflictError, NewerBoardError, StorageBusyError, VaultElsewhereError, VaultUnreachableError } from './boardStore.ts'
import type { BoardStore, LoadedBoard, OpEntry } from './boardStore.ts'
import { reasonInCannotWriteMessage } from './cannotWrite.ts'
import { hydrateBoard } from './hydrate.ts'
import type { HydrationOutcome } from './hydrate.ts'
import { textRevision } from './sha256.ts'

/** Where the mark of rule 33a is kept, in the browser's local storage beside its settings. */
export const COPIED_MARK_KEY = 'yuriful.copied.v1'

/** Rule 33a: this browser's board was copied into the vault folder named `folder`, at `at` (milliseconds). */
export interface CopiedMark {
  folder: string
  at: number
}

/** The mark this browser holds, or null for anything unreadable: absent, not JSON, no folder name, no time, or storage that cannot be read. */
export function readCopiedMark(storage: Pick<Storage, 'getItem'>): CopiedMark | null {
  try {
    const raw = storage.getItem(COPIED_MARK_KEY)
    if (raw === null) return null
    const v: unknown = JSON.parse(raw)
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
    const { folder, at } = v as Record<string, unknown>
    if (typeof folder !== 'string' || folder === '') return null
    if (typeof at !== 'number' || !Number.isFinite(at)) return null
    return { folder, at }
  } catch {
    return null
  }
}

/** Words on screen: the notice after a copy. */
export const copiedNotice = (folder: string): string => `Your board was copied to ${folder}. The copy in this browser is unchanged.`

/** Words on screen: the read-only sentence when the copy could not be saved. `reason` has no full stop of its own. */
export const copyFailedMessage = (folder: string, reason: string): string =>
  `Your board could not be copied to ${folder}: ${reason}. Nothing was changed. Reload to try again.`

/** Words on screen (2f, rule O6): the copy asked for by the button could not be saved. `reason` has no full stop of its own. */
export const copyOfferFailedMessage = (folder: string, reason: string): string => `Your board could not be copied to ${folder}: ${reason}.`

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/**
 * Words on screen (2f, rule O3): the sentence of the strip. The day is the mark's, in this
 * computer's time, as `3 December`, or `3 December 2026` when `now` is in another year.
 */
export function copyOfferMessage(mark: CopiedMark, now: number): string {
  const at = new Date(mark.at)
  const year = at.getFullYear() === new Date(now).getFullYear() ? '' : ` ${at.getFullYear()}`
  return `This browser’s board was copied to ${mark.folder} on ${at.getDate()} ${MONTHS[at.getMonth()]}${year}.`
}

/** Words on screen: the read-only sentence of rule 33a. */
export const movedToVaultMessage = (folder: string): string =>
  `This board now lives in your vault ${folder}. Start Yuriful on that folder to work on it.`

/**
 * Why a copy could not be saved, as it stands inside `copyFailedMessage`: one clause, without a
 * full stop of its own, and without advice the copy-failed sentence does not follow (there is no
 * Retry, and nothing is saved later by itself).
 */
export function copyFailureReason(e: unknown): string {
  if (e instanceof VaultElsewhereError) return `Yuriful is running on ${e.folder} now`
  if (e instanceof VaultUnreachableError) return 'Can’t reach Yuriful'
  const message = e instanceof Error ? e.message.trim() : ''
  if (e instanceof StorageBusyError) {
    const held = /^(.+) is open in another program\./.exec(message)
    if (held) return `${held[1]} is open in another program`
    // Rule W6: a folder Yuriful cannot write to, or a full disk, gives the reason the header would.
    const cannotWrite = reasonInCannotWriteMessage(message)
    if (cannotWrite) return cannotWrite
  }
  const bare = message.replace(/[\s.]+$/, '')
  return bare === '' ? 'unknown error' : bare
}

/**
 * What the strip of 2f offers (rule O3): its sentence, and the copy of rules 30 to 32, made when the
 * button is pressed. Called again while it runs, it gives the same copy; after it ends, it tries again.
 */
export interface CopyOffer {
  message: string
  copy(): Promise<FirstCopyOutcome>
}

/**
 * How the editor opens its board: loaded from its store as always (with a notice once it is open, or
 * with the copy offered), or decided already and read-only.
 */
export type BoardOpening = { kind: 'load'; notice?: string; offer?: CopyOffer } | Extract<HydrationOutcome, { kind: 'blocked' }>

export type FirstCopyOutcome =
  /** The browser holds no board: the vault opens as a new board. Nothing was written. */
  | { kind: 'new' }
  /** The browser's board is in the vault now, and this browser holds the mark: open the vault's board and show `notice` once. */
  | { kind: 'copied'; notice: string }
  /** The vault had a board by the time the copy arrived (another tab copied first): open the vault's board, without a notice. */
  | { kind: 'refused' }
  /** The browser's board, read-only: today's sentence for a board that is not copied (rule 32), or the copy-failed sentence (point 6). */
  | { kind: 'blocked'; message: string; partial: BoardDoc | null }

export interface FirstCopyOptions {
  /** The vault folder's own name. */
  folder: string
  /** The vault's store, the one the editor will use. Its save keeps the browser's view for this browser (rule 27). */
  vault: BoardStore
  /** The browser's own store, asked for only here; null when the browser holds no Yuriful storage (it is then not opened, so not created). */
  browser: () => Promise<BoardStore | null>
  /** Proves an image can be shown, as when the editor opens a board (the editor's own image cache, so nothing is decoded twice). */
  decode: (asset: StoredAsset) => Promise<unknown>
  /** Where the mark is written once the copy is acknowledged. */
  marks: Pick<Storage, 'setItem'> | null
  now?: () => number
  editable?: ReadonlySet<RichField>
  /** The sentence for a copy that could not be saved: the first copy's own unless given (point 6; rule O6 gives its own). */
  failedMessage?: (folder: string, reason: string) => string
}

const EMPTY_BOARD: BoardState = { title: DEFAULT_TITLE, frames: [], objects: [] }

/**
 * A view of the browser's store that only loads (rule 31): a save or a clean-up through it is
 * refused, so nothing can be written, promoted or pruned by looking. `seen` receives what was loaded.
 */
function lookOnly(store: BoardStore, seen: (loaded: LoadedBoard | null) => void): BoardStore {
  return {
    load: async () => {
      const loaded = await store.load()
      seen(loaded)
      return loaded
    },
    save: () => Promise.reject(new Error('The browser’s board is only read by the first copy.')),
    pruneAssets: async () => {},
  }
}

/** Upload only the fonts the copy will use. No board or mark is written if one is missing. */
async function copyFonts(doc: BoardDoc, source?: FontLibrary, target?: FontLibrary) {
  const ids = referencedFontIds(doc.objects)
  if (!ids.size) return
  const missing = new Error('A saved font is missing or unreadable.')
  if (!source || !target) throw missing
  const names = new Map((await source.list()).map(({ id, name }) => [id, name]))
  for (const id of ids) {
    const name = names.get(id)
    if (!name) throw missing
    const bytes = await source.read(id)
    const copied = await target.importFont(`${name}.${fontFormat(bytes)}`, bytes)
    if (copied.id !== id) throw missing
  }
}

/**
 * Rules 30 to 32 for a vault that answered it has no board. Never throws: whatever goes wrong while
 * looking is today's read-only sentence for the browser's board, and whatever goes wrong while
 * saving is the copy-failed sentence.
 */
export async function firstCopy(opts: FirstCopyOptions): Promise<FirstCopyOutcome> {
  const now = opts.now ?? (() => Date.now())
  const looked = await lookAtBrowser(opts, opts.decode)
  if (looked.kind === 'none') return { kind: 'new' }
  if (looked.kind === 'blocked') return { kind: 'blocked', message: looked.message, partial: looked.partial }

  const { doc, ops, assets } = looked
  const entry: OpEntry | undefined = ops ? { ops, author: { kind: 'yuriful', why: 'import' }, at: now(), base: ABSENT } : undefined
  // Point 7 and rule O7 with many boards: tabs copying the same browser board give it the same id, so
  // the copy that lands second is a save to the first one's file (B4a), and is refused.
  opts.vault.setNewBoardId?.(`copy-${textRevision(JSON.stringify([doc.title, doc.frames, doc.objects])).slice(0, 32)}`)
  let token
  try {
    await copyFonts(doc, looked.fonts, opts.vault.fonts)
    token = await opts.vault.save(doc, ABSENT, (id) => assets?.get(id), entry)
  } catch (e) {
    // The vault has a board now (another tab's copy landed first, or a newer build's): rule 33.
    if (e instanceof BoardConflictError || e instanceof NewerBoardError) return { kind: 'refused' }
    return { kind: 'blocked', message: (opts.failedMessage ?? copyFailedMessage)(opts.folder, copyFailureReason(e)), partial: doc }
  }
  if (token.kind === 'absent') return { kind: 'new' } // the vault wrote nothing: nothing was copied

  // Only now, after the vault acknowledged the save (point 8).
  try {
    opts.marks?.setItem(COPIED_MARK_KEY, JSON.stringify({ folder: opts.folder, at: now() } satisfies CopiedMark))
  } catch {
    // Storage that cannot be written: the old way of starting will open this board as today.
  }
  return { kind: 'copied', notice: copiedNotice(opts.folder) }
}

type Looked =
  /** The browser holds no board (rule 30): no storage, no board in it, or an untitled board with nothing on it. */
  | { kind: 'none' }
  /** A board that opens read-only today (rule 32), with today's sentence for it. */
  | { kind: 'blocked'; message: string; partial: BoardDoc | null }
  /** A complete board, with the history's list from the empty board (null when it cannot be worked out). */
  | { kind: 'board'; doc: BoardDoc; ops: ReturnType<typeof diffBoards> | null; assets: Map<string, StoredAsset> | undefined; fonts?: FontLibrary }

/**
 * Looks at the browser's board the way the editor would open it, and only reads (rule 31). Never
 * throws: storage the page cannot reach holds no board this tab could copy.
 */
async function lookAtBrowser(opts: Pick<FirstCopyOptions, 'browser' | 'editable'>, decode: FirstCopyOptions['decode']): Promise<Looked> {
  let browser: BoardStore | null
  try {
    browser = await opts.browser()
  } catch {
    browser = null
  }
  if (!browser) return { kind: 'none' }

  let loaded: LoadedBoard | null = null
  // Today's way of opening the browser's board, with today's sentences (no vault folder named).
  const outcome = await hydrateBoard(lookOnly(browser, (l) => (loaded = l)), decode, opts.editable)
  if (outcome.kind === 'empty') return { kind: 'none' }
  if (outcome.kind === 'blocked') return { kind: 'blocked', message: outcome.message, partial: outcome.partial }

  const doc = outcome.doc
  let ops
  try {
    ops = diffBoards(EMPTY_BOARD, doc)
  } catch {
    ops = null // a board holding an id twice, which the app never stores: copied whole, without a list
  }
  // An untitled board with nothing on it is no board to copy: the vault opens new, as in a new browser.
  if (ops !== null && ops.length === 0) return { kind: 'none' }
  return { kind: 'board', doc, ops, assets: (loaded as LoadedBoard | null)?.assets, fonts: browser.fonts }
}

/**
 * 2f, rules O2 and O3: a vault with no board, opened in a browser that holds `mark`. Nothing is
 * copied by itself and the mark stays as it is. When the browser also holds a board (rule 30's
 * meaning, where one that would open read-only counts) the copy is offered: `firstCopy` with these
 * options, made only when asked, its failed save in the words of rule O6. Nothing is asked of the
 * vault's store here.
 */
export async function offerCopy(mark: CopiedMark, opts: FirstCopyOptions): Promise<BoardOpening> {
  // Whether a board is held does not depend on its images decoding, so none is decoded for the strip.
  const looked = await lookAtBrowser(opts, async () => {})
  if (looked.kind === 'none') return { kind: 'load' }
  const now = opts.now ?? (() => Date.now())
  let running: Promise<FirstCopyOutcome> | null = null
  const offer: CopyOffer = {
    message: copyOfferMessage(mark, now()),
    copy: () =>
      (running ??= firstCopy({ ...opts, failedMessage: copyOfferFailedMessage }).finally(() => {
        running = null
      })),
  }
  return { kind: 'load', offer }
}

/** What the editor does for each outcome of the first copy. */
export function openingOf(outcome: FirstCopyOutcome): BoardOpening {
  switch (outcome.kind) {
    case 'copied':
      return { kind: 'load', notice: outcome.notice }
    case 'blocked':
      return { kind: 'blocked', message: outcome.message, partial: outcome.partial }
    default:
      return { kind: 'load' }
  }
}

/**
 * Rule 33a: the app started without a vault, in a browser that holds `mark`. The browser's board
 * opens read-only with the sentence of rule 33a, and nothing is saved or pruned. A board that today
 * opens read-only keeps today's sentence, which says why it cannot be shown in full. With no board
 * the app opens as today.
 */
export async function openMovedBoard(
  store: BoardStore,
  mark: CopiedMark,
  decode: (asset: StoredAsset) => Promise<unknown>,
  editable?: ReadonlySet<RichField>,
): Promise<BoardOpening> {
  const outcome = await hydrateBoard(store, decode, editable)
  if (outcome.kind === 'restored') return { kind: 'blocked', message: movedToVaultMessage(mark.folder), partial: outcome.doc }
  if (outcome.kind === 'blocked') return outcome
  return { kind: 'load' }
}
