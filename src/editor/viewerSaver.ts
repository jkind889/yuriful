import type { BoardState } from '../model/ops.ts'
import type { BoardDoc, SaveState } from '../model/types.ts'
import { Autosaver } from '../persistence/autosave.ts'
import type { AutosaverOptions } from '../persistence/autosave.ts'
import { BEING_EDITED } from '../persistence/boardStore.ts'
import type { RevisionToken } from '../persistence/boardStore.ts'
import type { ProposalAcceptance } from '../persistence/vaultApi.ts'

/** How long a decision's save waits before it asks again, when no answer came or a tab on the computer was in the middle of something. */
const AGAIN_MS = [700, 1800] as const

/**
 * The saver of a board that is only looked at (V7 of the phone view). It keeps which revision is on screen,
 * so live changes are taken as in the editor, and it never saves: marking the board changed, hiding the page
 * and retrying do nothing, whoever asks. The one way to write is `saveDecision`, for an accepted proposal.
 */
export class ViewerSaver extends Autosaver {
  private readonly options: AutosaverOptions
  private stored: { token: RevisionToken; board: BoardState } | null = null

  constructor(options: AutosaverOptions) {
    super(options)
    this.options = options
  }

  /** The revision the board on screen was made from. */
  get revision(): string | null {
    return this.stored?.token.kind === 'rev' ? this.stored.token.rev : null
  }

  override markLoaded(token: RevisionToken, board?: BoardState) {
    this.stored = board ? { token, board } : null
    super.markLoaded(token, board)
  }

  override markDirty() {}
  override hide() {}
  override async flush() {}
  override async retry() {}

  /** A rename elsewhere rewrote the file: its revision is taken, with nothing of this page's own to put back. */
  override async follow(read: () => Promise<RevisionToken | null> | undefined, change: (board: BoardState) => BoardState) {
    const token = await read()?.catch(() => null)
    if (token && this.stored) this.markLoaded(token, change(this.stored.board))
  }

  /**
   * Saves what `change` makes of the stored board and the one on screen, together with the decision `accept`, once, as the editor's own saver does
   * (sizes, codes, the entry in its history and the revision check), and says how it went: `saved` only when the folder has both. A save whose
   * answer is lost is sent again a few times, and answered as done when it had arrived. After that
   * nothing is left running: no later try can save what the person was told was not saved. A save refused because the
   * board is being edited is tried again as often, since a tab is also busy for a moment as it takes the save before.
   */
  async saveDecision(change: (stored: BoardState, shown: BoardDoc) => BoardDoc, accept: ProposalAcceptance): Promise<SaveState> {
    const from = this.stored
    const { store } = this.options
    if (!from) return { kind: 'error', message: 'The board has not opened yet.' }
    let landed: { doc: BoardDoc; token: RevisionToken } | null = null
    const once = new Autosaver({
      ...this.options,
      store: { save: (doc, expected, bytes, entry) => store.save(doc, expected, bytes, entry, accept) },
      getDoc: () => change(from.board, this.options.getDoc()),
      onStored: (doc, token) => {
        landed = { doc, token }
        this.options.onStored?.(doc, token)
      },
      onStatus: () => {},
      onConflict: () => {},
      setTimer: () => null, // no debounce and no retries of its own
    })
    once.markLoaded(from.token, from.board)
    once.markDirty()
    await once.flush()
    for (const wait of AGAIN_MS) {
      if (once.state.kind !== 'error' || !(once.state.unreachable || once.state.message === BEING_EDITED)) break
      await new Promise((done) => setTimeout(done, wait))
      await once.retry()
    }
    const state = once.state
    once.dispose()
    const now = landed as { doc: BoardDoc; token: RevisionToken } | null
    if (state.kind === 'saved' && now) this.markLoaded(now.token, now.doc)
    return state
  }
}
