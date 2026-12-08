/**
 * Board addresses and the words of the board list (agent canvas, Slice 3 plan, B1 to B9 and
 * "Settled before the tests of 3c were written", points 1 to 5). Pure: no browser, no storage.
 */
import type { BoardRow } from '../persistence/vaultApi.ts'

const ENDING = '.board.jsonl'

/** Where an address points (point 1). */
export type Place = { kind: 'root' } | { kind: 'list' } | { kind: 'new' } | { kind: 'board'; file: string } | { kind: 'unknown' }

/** The board this tab holds, as it remembers it across reloads (point 4). */
export interface TabBoard {
  id: string
  file: string
}

/** B1: `/b/` and the file's name without its ending, written so that an address can carry it. */
export const addressOf = (file: string): string => `/b/${encodeURIComponent(file.endsWith(ENDING) ? file.slice(0, -ENDING.length) : file)}`

/** The name an address gave, as typed: the file's name without its ending (B5's sentence). */
export const nameOf = (file: string): string => (file.endsWith(ENDING) ? file.slice(0, -ENDING.length) : file)

export function placeOf(pathname: string): Place {
  if (pathname === '/') return { kind: 'root' }
  if (pathname === '/boards') return { kind: 'list' }
  if (pathname === '/new') return { kind: 'new' }
  const m = /^\/b\/([^/]+)$/.exec(pathname)
  if (!m) return { kind: 'unknown' }
  try {
    return { kind: 'board', file: `${decodeURIComponent(m[1]!)}${ENDING}` }
  } catch {
    return { kind: 'unknown' }
  }
}

/** B2: the board this browser opened last when it is still listed; a new board in a folder with none; otherwise the list. */
export function landing(rows: readonly BoardRow[], lastId: string | null): { kind: 'board'; file: string } | { kind: 'new' } | { kind: 'list' } {
  const last = lastId ? rows.find((r) => r.id === lastId) : undefined
  if (last) return { kind: 'board', file: last.file }
  return rows.length === 0 ? { kind: 'new' } : { kind: 'list' }
}

/**
 * What the page opens for a place (point 3), and the address it replaces the typed one with, if any.
 * `missing` is the name of an address with no board behind it (B5).
 */
export type Route =
  | { kind: 'board'; file: string; address?: string }
  | { kind: 'new'; address?: string }
  | { kind: 'list'; address?: string; missing?: string }

export function routeOf(place: Place, rows: readonly BoardRow[], lastId: string | null, tab: TabBoard | null): Route {
  switch (place.kind) {
    case 'root': {
      const to = landing(rows, lastId)
      return { ...to, address: to.kind === 'board' ? addressOf(to.file) : to.kind === 'new' ? '/new' : '/boards' }
    }
    case 'new':
      return { kind: 'new' }
    case 'list':
      return { kind: 'list' }
    case 'unknown':
      return { kind: 'list', address: '/boards' }
    case 'board': {
      // Point 2: the name must be exactly a listed file's, capitals included.
      if (rows.some((r) => r.file === place.file)) return { kind: 'board', file: place.file }
      // Point 5: a reload of this tab's own board, renamed since, follows it by its id.
      const followed = tab && tab.file === place.file ? rows.find((r) => r.id === tab.id) : undefined
      if (followed) return { kind: 'board', file: followed.file, address: addressOf(followed.file) }
      return { kind: 'list', missing: nameOf(place.file) }
    }
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const
const two = (n: number) => String(n).padStart(2, '0')

/** The day words of B8, in the browser's own time zone: `today`, `3 Dec`, or `3 Dec 2025` for another year. */
export function dayOf(at: number, now: number): string {
  const d = new Date(at)
  const n = new Date(now)
  if (d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()) return 'today'
  const day = `${d.getDate()} ${MONTHS[d.getMonth()]!}`
  return d.getFullYear() === n.getFullYear() ? day : `${day} ${d.getFullYear()}`
}

/** B8: when a board changed, `today 14:02` on the same day and the day words otherwise. */
export function whenChanged(changed: number, now: number): string {
  const day = dayOf(changed, now)
  if (day !== 'today') return day
  const d = new Date(changed)
  return `today ${two(d.getHours())}:${two(d.getMinutes())}`
}

/** B9: the files of the rows whose title, exactly as written, is also another row's. */
export function showsFile(rows: readonly BoardRow[]): Set<string> {
  const count = new Map<string, number>()
  for (const r of rows) if (r.title !== null) count.set(r.title, (count.get(r.title) ?? 0) + 1)
  return new Set(rows.filter((r) => r.title !== null && count.get(r.title)! > 1).map((r) => r.file))
}

/** An action a row of the list offers (B11). */
export type RowAction = 'rename' | 'duplicate' | 'delete'

/**
 * B10, step 3c-2 point 1: what a row offers, in this order. A held board (`busy`) has no Rename: the list
 * could not read its title, and a field holding its file name would rename it by accident.
 */
export function rowActions(state: BoardRow['state']): RowAction[] {
  switch (state) {
    case 'ok':
      return ['rename', 'duplicate', 'delete']
    case 'busy':
      return ['duplicate', 'delete']
    case 'unreadable':
      return ['delete']
    case 'newer':
      return []
  }
}
