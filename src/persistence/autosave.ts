import { diffBoards } from '../model/ops.ts'
import type { BoardState, Op } from '../model/ops.ts'
import { withItemCodes } from '../model/itemCodes.ts'
import { withSizes } from '../model/sizes.ts'
import type { SizeMeasure } from '../model/sizes.ts'
import { DEFAULT_TITLE, DOC_VERSION } from '../model/types.ts'
import type { BoardDoc, SaveState } from '../model/types.ts'
import { ABSENT, BoardConflictError, BoardDeletedError, NewerBoardError, VaultUnreachableError } from './boardStore.ts'
import type { AssetBytes, BoardStore, OpEntry, RevisionToken } from './boardStore.ts'

export interface AutosaverOptions {
  store: BoardStore
  /** Called at save time, so it must reflect the board that should be durable right now. */
  getDoc: () => BoardDoc
  /**
   * What the cards measure at the moment of a save, for the board `getDoc` gave (rules Z1 to Z7 of
   * the Slice 4 plan). Every board this saver hands to the store goes through `withSizes` with the
   * board as last saved; without a measurer nothing is measured and the sizes already saved are kept.
   */
  measure?: (next: BoardDoc) => SizeMeasure
  /**
   * Called with the board a save stored, once the store has it: the board `getDoc` gave with its
   * sizes and label codes (rule L3 of the Slice 6 plan), so the editor can keep the codes it was given.
   */
  onStored?: (doc: BoardDoc) => void
  /** Original bytes of every image this session has seen; the store re-stores any that are missing. */
  bytes: AssetBytes
  onStatus: (s: SaveState) => void
  /**
   * The stored board is no longer one this tab may write (another tab changed it, or a
   * newer build took the database over). Saving is off for good; `message` says why.
   */
  onConflict?: (message: string) => void
  debounceMs?: number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

export const NEWER_BUILD_MESSAGE =
  'This board is now being saved by a newer yuriful, so this tab stopped saving. Reload to continue; changes made here since its last save are not saved.'

export const CONFLICT_MESSAGE =
  'This board was changed in another tab, so this tab stopped saving. Reload to continue from the saved board; changes made here since its last save are not saved.'

/** Rules 34 and 35: a vault's board file changed by something other than Yuriful. */
export const OUTSIDE_CHANGE_MESSAGE =
  'This board was changed outside Yuriful, so this tab stopped saving. Reload to continue from the saved board; changes made here since its last save are not saved.'

/** Rule 29: how long to wait before trying again a save that could not reach Yuriful, by attempt; the last repeats. */
export const UNREACHABLE_RETRY_MS: readonly number[] = [2000, 4000, 8000, 16000, 30000]

/** Measures nothing: every card keeps the size it was saved with, or none (rule Z7). */
const UNMEASURED: SizeMeasure = { textHeight: () => null, imageSize: () => null }

/** A board and the revision that holds it: what the next save's entry starts from. */
interface Base {
  board: BoardState
  revision: RevisionToken
}

/**
 * Debounced saver with an honest status machine:
 * new/saved -> dirty -> saving -> saved | error. It holds the revision token of the
 * stored board: every save must match it, and a save that finds a different board
 * stored (another tab wrote) is never retried.
 */
export class Autosaver {
  private status: SaveState = { kind: 'loading' }
  private token: RevisionToken = ABSENT
  private timer: unknown = null
  private inFlight: Promise<void> | null = null
  /** Something changed after the in-flight save snapshot was taken. */
  private changedWhileSaving = false
  private disabled = false
  /**
   * Nothing may be written until the stored board has been hydrated. Until
   * markLoaded() arms the saver, every write path is inert, so an early edit can
   * never replace a stored board that has not been restored yet.
   */
  private armed = false
  /** Disposed for good: nothing is ever scheduled, saved or reported again (see `dispose`). */
  private disposed = false
  /**
   * What the next entry starts from: given by `markLoaded`, then the board and revision of each
   * save that succeeded with a list worked out. Null when a stored board was marked loaded
   * without the board itself: no entry is produced then, rather than a wrong one.
   */
  private base: Base | null = null
  /** Rule 29: saves in a row that could not reach Yuriful; the next try waits longer each time. */
  private unreachable = 0

  private readonly debounceMs: number
  private readonly now: () => number
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly clearTimer: (h: unknown) => void

  constructor(private readonly opts: AutosaverOptions) {
    this.debounceMs = opts.debounceMs ?? 500
    this.now = opts.now ?? (() => Date.now())
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>))
  }

  get state(): SaveState {
    return this.status
  }

  /** True while there are edits that are not safely stored. */
  get hasUnsavedChanges(): boolean {
    const k = this.status.kind
    return k === 'dirty' || k === 'saving' || k === 'error'
  }

  /**
   * Board finished loading from storage. `token` is what was found there (`ABSENT` for nothing);
   * `board` is what `token` holds: the loaded board, or nothing for `ABSENT`.
   */
  markLoaded(token: RevisionToken, board?: BoardState) {
    if (this.disabled || this.disposed) return
    this.armed = true
    this.token = token
    if (board) this.base = { board, revision: token }
    else this.base = token.kind === 'absent' ? { board: { title: DEFAULT_TITLE, frames: [], objects: [] }, revision: token } : null
    this.setStatus(token.kind === 'absent' ? { kind: 'new' } : { kind: 'saved', at: this.now() })
  }

  /** Saving is impossible; keeps the reason visible and never touches storage. */
  disable(message: string) {
    this.disabled = true
    this.armed = false
    this.clearScheduled()
    this.setStatus({ kind: 'unavailable', message })
  }

  markDirty() {
    if (this.disabled || !this.armed) return
    if (this.inFlight) this.changedWhileSaving = true
    this.setStatus({ kind: 'dirty' })
    this.clearScheduled()
    this.timer = this.setTimer(() => {
      this.timer = null
      void this.save()
    }, this.debounceMs)
  }

  /** Saves now (used by retry and page-hide). Resolves when the attempt ends. */
  async flush(): Promise<void> {
    if (this.disabled || !this.armed) return
    this.clearScheduled()
    if (this.inFlight) await this.inFlight
    // The in-flight save may have re-armed the debounce timer; we are saving now instead.
    this.clearScheduled()
    if (this.status.kind === 'dirty' || this.status.kind === 'error') await this.save()
  }

  retry(): Promise<void> {
    if (this.status.kind !== 'error') return Promise.resolve()
    return this.flush()
  }

  /**
   * The page is being hidden, perhaps for good (rule 36). A store that can sends the closing save at
   * once, from this handler, without waiting for a save already on its way; then the board is saved
   * as it always was on page hide. With the browser's own store this is `flush` and nothing more.
   */
  hide(): void {
    if (this.disabled || !this.armed || this.disposed) return
    const { store } = this.opts
    if (store.sendClosing && this.hasUnsavedChanges) {
      try {
        store.sendClosing(this.boardToSave(), this.token)
      } catch {
        /* the save below still runs */
      }
    }
    void this.flush()
  }

  /**
   * Disarms the saver for good (the editor is going away and its canvas will be cleared, so
   * `getDoc` would describe an empty board). No timer is scheduled again; marking dirty,
   * flushing, retrying and saving do nothing; and a save already in flight is left to finish
   * (its document was taken before now) but neither reschedules nor reports a status.
   */
  dispose() {
    this.disposed = true
    this.armed = false
    this.clearScheduled()
  }

  private clearScheduled() {
    if (this.timer !== null) this.clearTimer(this.timer)
    this.timer = null
  }

  private setStatus(s: SaveState) {
    this.status = s
    this.opts.onStatus(s)
  }

  private save(automatic = false): Promise<void> {
    if (!this.armed || this.disabled) return Promise.resolve()
    if (this.inFlight) return this.inFlight
    this.inFlight = this.run(automatic).finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  /**
   * The board a save hands to the store: the editor's board with the sizes of its cards (rules Z1 to
   * Z7 of the Slice 4 plan), worked out against the board as last saved (`base`, the one the next
   * entry starts from). Sizes never hold a save back: if working them out fails, the board goes
   * without new ones. A failure of `getDoc` itself is the caller's, as before.
   */
  private boardToSave(): BoardDoc {
    const next = this.opts.getDoc()
    const saved: BoardDoc | null = this.base ? { version: DOC_VERSION, ...this.base.board, viewport: next.viewport } : null
    let out = next
    try {
      out = withSizes(saved, next, this.opts.measure?.(next) ?? UNMEASURED)
    } catch {
      /* no new sizes */
    }
    try {
      // Rule L3 of the Slice 6 plan: label codes, against the same board as last saved.
      out = withItemCodes(saved, out)
    } catch {
      /* no new codes */
    }
    return out
  }

  /**
   * The operations from `base` to `doc`, or null when they cannot be worked out (rule 26: the
   * save then goes ahead without an entry). Never throws.
   */
  private listFor(base: Base | null, doc: BoardDoc): Op[] | null {
    if (!base) return null
    try {
      return diffBoards(base.board, doc)
    } catch {
      return null
    }
  }

  /** `automatic`: a try of rule 29 made by itself, which keeps "Can’t reach Yuriful" showing while it runs. */
  private async run(automatic = false): Promise<void> {
    this.changedWhileSaving = false
    if (!(automatic && this.status.kind === 'error')) this.setStatus({ kind: 'saving' })
    try {
      // One board is both compared and saved: a change made after this line belongs to the next save.
      const doc = this.boardToSave()
      const base = this.base
      const ops = this.listFor(base, doc)
      const entry: OpEntry | undefined = base && ops && ops.length > 0 ? { ops, author: { kind: 'person', device: '' }, at: this.now(), base: base.revision } : undefined
      const { store, bytes } = this.opts
      const token = entry ? await store.save(doc, this.token, bytes, entry) : await store.save(doc, this.token, bytes)
      this.token = token
      try {
        this.opts.onStored?.(doc)
      } catch {
        /* what the caller does with the stored board never fails the save */
      }
      // Only a save that succeeded with its list worked out moves what the next entry starts from.
      // A failure, a refusal or a list that could not be worked out leaves it, so the next entry covers this change too.
      if (ops) this.base = { board: doc, revision: token }
    } catch (e) {
      if (this.disabled || this.disposed) return // switched off while the save was in flight; its reason stays visible
      if (e instanceof BoardConflictError || e instanceof NewerBoardError || e instanceof BoardDeletedError) {
        // Never overwrite, never retry: what is stored now is the truth, and it is not ours.
        // B32: a board deleted into this computer's bin says so, and how to get it back.
        const message = e instanceof BoardDeletedError ? e.message : e instanceof NewerBoardError ? NEWER_BUILD_MESSAGE : e.outside ? OUTSIDE_CHANGE_MESSAGE : CONFLICT_MESSAGE
        this.disable(message)
        this.opts.onConflict?.(message)
        return
      }
      // Everything else (quota, missing image bytes, storage held by another tab) wrote
      // nothing and can be retried.
      const message = e instanceof Error && e.message ? e.message : 'Unknown storage error.'
      if (e instanceof VaultUnreachableError) {
        // Rule 29: tried again by itself, after 2 seconds and then at growing intervals up to 30.
        this.setStatus({ kind: 'error', message, unreachable: true })
        const wait = UNREACHABLE_RETRY_MS[Math.min(this.unreachable, UNREACHABLE_RETRY_MS.length - 1)]!
        this.unreachable++
        // An edit whose half second has not passed yet has its own save coming. Any other edit made
        // while this save was on its way (its timer has fired and found this save) is in the next try.
        if (this.timer !== null) return
        this.timer = this.setTimer(() => {
          this.timer = null
          void this.save(true)
        }, wait)
        return
      }
      this.unreachable = 0
      this.setStatus({ kind: 'error', message })
      return
    }
    this.unreachable = 0
    if (this.disabled || this.disposed) return // disposed: never reschedule (the next getDoc would be an emptied canvas)
    if (this.changedWhileSaving) {
      this.markDirty()
    } else {
      // A store that wrote nothing for an untouched new board (a vault, rule 18) leaves the board new.
      this.setStatus(this.token.kind === 'absent' ? { kind: 'new' } : { kind: 'saved', at: this.now() })
    }
  }
}
