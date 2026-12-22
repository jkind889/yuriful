/**
 * Opens what the phone's address names, and follows it (V7, V8). It asks the same `chooseStore` as the
 * editor's page, and never runs its `opening`, which copies a browser's own board into an empty folder.
 */
import { Editor } from '../editor/Editor.ts'
import { ViewerAssets } from '../editor/viewerAssets.ts'
import { addressOf, byChange, placeOf } from '../model/boardAddress.ts'
import { browserMemory } from '../persistence/boardMemory.ts'
import { boardList, chooseStore } from '../persistence/chooseStore.ts'
import { startLiveLink } from '../persistence/liveClient.ts'
import type { BoardRow } from '../persistence/vaultApi.ts'
import { phoneHref, phonePath } from './address.ts'

export interface OpenBoard {
  editor: Editor
  file: string
  id: string
  vault?: string
}

export type PhonePage =
  | { kind: 'opening' }
  | { kind: 'list'; boards: readonly BoardRow[] | null; missing?: string }
  | { kind: 'board'; board: OpenBoard }
  /** The board can't be shown, or no longer. `again`: trying again may help. */
  | { kind: 'stopped'; why: string; again: boolean }

/** How the open board stands with the folder. */
export interface FolderStatus {
  reached: boolean
  /** An answer given here has not been taken yet. */
  unsent: boolean
  /** Counts the times this board's requests changed, or may have. */
  requests: number
}

/**
 * How often the folder is looked at while the board is on the screen, for what the live link doesn't tell: a file
 * changed or deleted outside Yuriful, a missed message, a computer that has gone. It is the longest the link itself
 * waits before it tries again (`RETRY_MS.most`), so a phone that lost the computer finds out either way in that time.
 */
export const LOOK_MS = 15_000
/** The same while an answer given here has not arrived, or the computer can’t be reached: the page says so until a look finds otherwise. */
export const UNSETTLED_LOOK_MS = 5000
/** The live link's name for a phone. No board file can have it, so an agent is never told that the board is open in a tab. */
const LISTENER = { file: 'phone', id: 'phone' }

export const UNREADABLE = 'This board can’t be opened.'
export const DELETED = 'This board was deleted.'

export function openPhone(el: HTMLElement, show: (page: PhonePage) => void, tell: (status: FolderStatus) => void): { look(): void; close(): void } {
  let gone = false
  let editor: Editor | null = null
  let board: OpenBoard | null = null
  let link: { close(): void } | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let looking = false
  let status: FolderStatus = { reached: true, unsent: false, requests: 0 }
  /** When the folder's list says the board on screen was last changed. */
  let changed: number | null = null
  let unreadable = 0
  const fetchFn: typeof fetch = (input, init) => globalThis.fetch(input, init)

  const update = (patch: Partial<FolderStatus>) => {
    const next = { ...status, ...patch }
    if (gone || (next.reached === status.reached && next.unsent === status.unsent && next.requests === status.requests)) return
    status = next
    tell(status)
  }
  const listed = (rows: readonly BoardRow[] | undefined, missing?: string) =>
    show({ kind: 'list', boards: rows ? [...rows].sort(byChange) : null, ...(missing !== undefined && { missing }) })
  const stop = (why: string, again: boolean) => {
    if (gone) return
    close()
    show({ kind: 'stopped', why, again })
  }

  /** Looks at the folder once, and takes the newest board when it is not the one on screen. */
  const look = async () => {
    const open = board
    if (!open || looking || gone) return
    looking = true
    if (timer) clearTimeout(timer)
    timer = null
    try {
      const list = await boardList(fetchFn, open.vault)
      if (gone) return
      update({ reached: list !== null })
      if (list) {
        const row = list.boards.find((r) => r.id === open.id) ?? list.boards.find((r) => r.file === open.file)
        if (!row) return stop(DELETED, false)
        // A file being written or synced can fail to read for a moment.
        unreadable = row.state === 'unreadable' || row.state === 'newer' ? unreadable + 1 : 0
        if (unreadable > 1) return stop(UNREADABLE, true)
        if (row.state === 'ok' && row.changed !== changed && (await open.editor.catchUp())) changed = row.changed
        if (open.editor.decisionsUnsent()) open.editor.proposalsChanged(open.file)
      }
      update({ unsent: open.editor.decisionsUnsent() })
    } finally {
      looking = false
      if (!gone && document.visibilityState === 'visible') timer = setTimeout(() => void look(), status.unsent || !status.reached ? UNSETTLED_LOOK_MS : LOOK_MS)
    }
  }
  /** After a time in which nothing was heard: the phone slept, or the link broke. */
  const cameBack = () => {
    if (!board || document.visibilityState !== 'visible') return
    board.editor.proposalsChanged(board.file)
    void board.editor.rereadNotes()
    update({ requests: status.requests + 1 })
    void look()
  }
  document.addEventListener('visibilitychange', cameBack)
  window.addEventListener('online', cameBack)

  const open = async () => {
    let named: { file: string; id: string } | null = null
    const choice = await chooseStore({
      place: placeOf(phonePath(window.location)),
      memory: browserMemory,
      onBoard: ({ file, id }) => {
        named = { file, id }
        if (gone) return
        window.history.replaceState(window.history.state, '', phoneHref(addressOf(file)))
        if (!board || board.file === file) return
        board = { ...board, file, id }
        show({ kind: 'board', board })
      },
    })
    if (gone) return
    if (choice.kind === 'list') return listed(choice.rows, choice.missing)
    if (choice.kind !== 'vault') return listed(undefined)
    if (choice.isNew || choice.opening) {
      // An address that makes a board, or a folder without one: a phone makes none.
      const list = await boardList(fetchFn, choice.vault)
      return void (gone || listed(list?.boards))
    }
    const vault = choice.vault === undefined ? {} : { vault: choice.vault }
    const ed = (editor = new Editor(el, choice.store, new ViewerAssets(), undefined, { place: choice.folder, viewer: true }))
    await ed.init()
    if (gone) return
    if (ed.getState().readOnly !== null || !named) {
      const list = await boardList(fetchFn, choice.vault)
      if (gone) return
      close()
      return list ? show({ kind: 'stopped', why: UNREADABLE, again: true }) : listed(undefined)
    }
    board = { editor: ed, ...(named as { file: string; id: string }), ...vault }
    const ours = (file: string) => file === board?.file || file === LISTENER.file
    link = startLiveLink({
      ...vault,
      tab: {
        board: () => LISTENER,
        view: () => null,
        subscribe: () => () => {},
        render: () => Promise.reject(new Error('Open the board on the computer to draw a picture.')),
        onNote: (message) => ed.noteEvent(message),
        onBoard: (message) => ed.externalBoardChanged(message),
        onProposals: (file) => {
          if (file === LISTENER.file) cameBack() // the link is back after a break
          else if (ours(file)) ed.proposalsChanged(file)
        },
        onRequests: (file) => {
          if (ours(file)) update({ requests: status.requests + 1 })
        },
      },
    })
    show({ kind: 'board', board })
    timer = setTimeout(() => void look(), LOOK_MS)
  }
  void open().catch(() => stop(UNREADABLE, true))

  function close() {
    gone = true
    if (timer) clearTimeout(timer)
    document.removeEventListener('visibilitychange', cameBack)
    window.removeEventListener('online', cameBack)
    link?.close()
    editor?.dispose()
    editor = null
  }
  return { look: () => void look(), close }
}
