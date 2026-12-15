/**
 * The words and addresses of search on the board list (agent canvas Slice 4, step 4e: rules R42 and
 * R43, "Settled before the tests of 4e were written" points 4 to 8 and "Settled while the tests of
 * 4e were written" points 3 and 4, in docs/agent-canvas-slice-4-plan.md). Pure: no browser.
 */
import { addressOf } from './boardAddress.ts'
import { parseQuery } from './reading/find.ts'
import type { Hit } from './reading/find.ts'

/** Point 8 and point 4 of the second section: the list's address for the field's words as typed; an empty field (no term) is `/boards`. */
export const searchAddress = (words: string): string => (parseQuery(words).length === 0 ? '/boards' : `/boards?q=${encodeURIComponent(words)}`)

/** Point 8: the words a list page opened at `search` (`?q=…`) starts with. */
export const wordsOf = (search: string): string => new URLSearchParams(search).get('q') ?? ''

/** Point 5 and point 4 of the second section: where a hit goes. The board's title goes to the board alone. */
export const hitAddress = (hit: Pick<Hit, 'file' | 'kind' | 'id'>): string =>
  hit.kind === 'board' ? addressOf(hit.file) : `${addressOf(hit.file)}#${encodeURIComponent(hit.id)}`

/** Point 10 (R43): the id an address's `#…` names, or null when it names none (no `#`, nothing after it, or not readable as an address writes it). */
export function idOfHash(hash: string): string | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  if (raw === '') return null
  try {
    return decodeURIComponent(raw)
  } catch {
    return null
  }
}

/** Point 4: where a hit is, said quietly before its line. */
export function whereOf(hit: Pick<Hit, 'kind' | 'frame'>): string {
  switch (hit.kind) {
    case 'board':
      return 'The board’s title'
    case 'frame':
      return 'Frame'
    case 'text':
      return hit.frame ?? 'In no frame'
    case 'caption':
    case 'image':
      return `${hit.frame ?? 'In no frame'} · ${hit.kind}`
  }
}

/** One board among the hits: its title, whether its file is shown beside it, and its hits in order. */
export interface FoundBoard {
  file: string
  title: string
  /** Point 4: another board that was found has exactly this title. */
  showsFile: boolean
  hits: Hit[]
}

/** Point 4: the hits board by board, in the answer's order. */
export function boardsOf(hits: readonly Hit[]): FoundBoard[] {
  const boards: FoundBoard[] = []
  for (const hit of hits) {
    const last = boards[boards.length - 1]
    if (last && last.file === hit.file) last.hits.push(hit)
    else boards.push({ file: hit.file, title: hit.title, showsFile: false, hits: [hit] })
  }
  const count = new Map<string, number>()
  for (const b of boards) count.set(b.title, (count.get(b.title) ?? 0) + 1)
  for (const b of boards) b.showsFile = count.get(b.title)! > 1
  return boards
}

/** Point 6: nothing found, the words as typed. */
export const nothingFound = (words: string): string => `Nothing found for “${words}”.`

/** Point 6: more found than shown. */
export const SHOWING_FIRST = 'Showing the first 50. Add a word to narrow it down.'

/** Point 6: the boards that could not be searched, last. */
export const notSearched = (files: readonly string[]): string =>
  files.length === 1 ? `Not searched, because it can’t be read: ${files[0]!}.` : `Not searched, because they can’t be read: ${files.join(', ')}.`
