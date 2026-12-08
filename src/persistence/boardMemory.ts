/**
 * What this browser remembers about the boards of a folder (Slice 3 plan, B3 and "Settled before
 * the tests of 3c were written", point 4): the board it opened last, by id, in local storage; and
 * this tab's own board, by id and file, in session storage. A browser that refuses either store
 * works without it: `/` then opens the list, and a reload does not follow a renamed board.
 */
import type { TabBoard } from '../model/boardAddress.ts'

export const lastBoardKey = (vault: string) => `yuriful.last.v1.${vault}`
export const tabBoardKey = (vault: string) => `yuriful.tab.v1.${vault}`

export interface BoardMemory {
  /** The id of the board this browser opened last in this folder. */
  last(): string | null
  /** The board this tab holds, as it was last opened or saved. */
  tab(): TabBoard | null
  /** A board has opened, or its save named its file: remembered as last and as this tab's. */
  opened(board: TabBoard): void
}

const attempt = <T>(fn: () => T, fallback: T): T => {
  try {
    return fn()
  } catch {
    return fallback
  }
}

export function browserMemory(vault: string): BoardMemory {
  return {
    last: () => attempt(() => globalThis.localStorage.getItem(lastBoardKey(vault)) || null, null),
    tab: () =>
      attempt(() => {
        const v = JSON.parse(globalThis.sessionStorage.getItem(tabBoardKey(vault)) ?? 'null') as Partial<TabBoard> | null
        return typeof v?.id === 'string' && typeof v.file === 'string' ? { id: v.id, file: v.file } : null
      }, null),
    opened: (board) => {
      attempt(() => globalThis.localStorage.setItem(lastBoardKey(vault), board.id), undefined)
      attempt(() => globalThis.sessionStorage.setItem(tabBoardKey(vault), JSON.stringify({ id: board.id, file: board.file })), undefined)
    },
  }
}
