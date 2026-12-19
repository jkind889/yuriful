/**
 * Where each browser keeps its own zoom and pan for a vault's board (agent canvas, Slice 2 plan,
 * rules 8, 26 and 27): in the browser's own storage, one entry for each board id, never in the board
 * file. A board with no entry here opens at the default view. With the browser's own store the view
 * stays inside the board, as it always has; this is used only with a vault.
 */
import { DEFAULT_VIEWPORT } from '../model/doc.ts'
import type { Viewport } from '../model/types.ts'

// Opening an agent board clears its unread mark for this browser without editing the board.
const OPENED_KEY_PREFIX = 'yuriful.opened.v1.'
const openedKey = (id: string) => OPENED_KEY_PREFIX + id

export function isInboxReadStorageKey(key: string | null): boolean {
  return key === null || key === ANSWERS_KEY || key.startsWith(OPENED_KEY_PREFIX)
}

export function markAgentBoardOpened(id: string): void {
  try {
    localStorage.setItem(openedKey(id), '1')
  } catch {
    // Browser storage can be disabled.
  }
}

export function agentBoardUnread(id: string): boolean {
  try {
    return localStorage.getItem(openedKey(id)) !== '1'
  } catch {
    return false
  }
}

export function markAllAgentBoardsOpened(ids: readonly string[]): void {
  for (const id of ids) markAgentBoardOpened(id)
}

const ANSWERS_KEY = 'yuriful.seen-answers.v1'
const MAX_SEEN_ANSWERS = 4096

/** Read one snapshot for the whole feed. A later answer to the same request is new. */
export function seenAnswers(): ReadonlyMap<string, number> {
  try {
    const data = JSON.parse(localStorage.getItem(ANSWERS_KEY) ?? '{}') as Record<string, number>
    return new Map(Object.entries(data).filter(([, at]) => Number.isFinite(at)))
  } catch {
    return new Map()
  }
}

export function isAnswerSeen(requestId: string, answerAt: number, seen = seenAnswers()): boolean {
  return (seen.get(requestId) ?? -Infinity) >= answerAt
}

export function markAnswerSeen(requestId: string, answerAt: number): void {
  markAllAnswersSeen([{ requestId, at: answerAt }])
}

export function markAllAnswersSeen(items: ReadonlyArray<{ requestId: string; at: number }>): void {
  if (!items.length) return
  const seen = new Map(seenAnswers())
  for (const { requestId, at } of items) {
    if (!isAnswerSeen(requestId, at, seen)) seen.set(requestId, at)
  }
  const entries = seen.size > MAX_SEEN_ANSWERS
    ? [...seen].sort((a, b) => b[1] - a[1]).slice(0, MAX_SEEN_ANSWERS)
    : seen
  try {
    localStorage.setItem(ANSWERS_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {
    // A full or disabled store only means the browser won't remember these answers.
  }
}

const KEY_PREFIX = 'yuriful.view.v1.'

export interface ViewStore {
  /** The view this browser last had for the board, or null when it has none. */
  get(boardId: string): Viewport | null
  set(boardId: string, view: Viewport): void
}

export const viewKey = (boardId: string): string => `${KEY_PREFIX}${boardId}`

const isView = (v: unknown): v is Viewport => {
  if (typeof v !== 'object' || v === null) return false
  const { zoom, panX, panY } = v as Record<string, unknown>
  return typeof zoom === 'number' && zoom > 0 && Number.isFinite(zoom) && typeof panX === 'number' && Number.isFinite(panX) && typeof panY === 'number' && Number.isFinite(panY)
}

/** Kept in `storage` (the page's local storage by default). Storage that cannot be read or written only means the view is not remembered. */
export function createViewStore(storage: () => Storage | undefined = () => globalThis.localStorage): ViewStore {
  return {
    get(boardId) {
      try {
        const v: unknown = JSON.parse(storage()?.getItem(viewKey(boardId)) ?? 'null')
        return isView(v) ? { zoom: v.zoom, panX: v.panX, panY: v.panY } : null
      } catch {
        return null
      }
    },
    set(boardId, view) {
      if (!isView(view)) return
      try {
        const key = viewKey(boardId)
        const text = JSON.stringify({ zoom: view.zoom, panX: view.panX, panY: view.panY })
        const s = storage()
        if (s && s.getItem(key) !== text) s.setItem(key, text)
      } catch {
        // Private windows and full storage: the view is simply not remembered.
      }
    },
  }
}

/** The view to open a board at: this browser's own, or the default (rule 27). */
export const viewFor = (views: ViewStore, boardId: string | null): Viewport => (boardId !== null ? views.get(boardId) : null) ?? { ...DEFAULT_VIEWPORT }
