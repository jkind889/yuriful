import { boardList } from '../persistence/chooseStore.ts'
import type { BoardRow } from '../persistence/vaultApi.ts'

/**
 * T63, A40: how many proposals wait on each board of the folder, as the Boards list the tab last had
 * gives them (`pending` by file). Asked when the board has loaded, when the live link says another
 * board's proposals changed, and when the Boards menu opens (which hands over the list it asked for).
 * Never polled; when answers arrive out of order the last asked wins, and an ask that fails keeps what
 * the tab had.
 */
export interface BoardsWaiting {
  subscribe(listener: () => void): () => void
  /** Proposals waiting by board file: the same map until it changes. */
  get(): ReadonlyMap<string, number>
  /** Asks Yuriful for the Boards list. */
  ask(): void
  /** The Boards list, asked for by someone else (the Boards menu as it opens). */
  took(boards: readonly BoardRow[]): void
}

const EMPTY: ReadonlyMap<string, number> = new Map()

export function createBoardsWaiting(vault: string | undefined, fetchFn: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, init)): BoardsWaiting {
  let pending = EMPTY
  let asked = 0
  const listeners = new Set<() => void>()
  const set = (boards: readonly BoardRow[]) => {
    const next = new Map(boards.filter((b) => b.pending > 0).map((b) => [b.file, b.pending]))
    if (next.size === pending.size && [...next].every(([file, n]) => pending.get(file) === n)) return
    pending = next
    for (const l of listeners) l()
  }
  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    get: () => pending,
    ask() {
      const ask = ++asked
      void boardList(fetchFn, vault).then((list) => {
        if (list && ask === asked) set(list.boards)
      })
    },
    took(boards) {
      asked++
      set(boards)
    },
  }
}

/** T63: the words for a board's count, read out by assistive technology. */
export const waitingLabel = (n: number): string => (n === 1 ? '1 proposal waiting' : `${n} proposals waiting`)
