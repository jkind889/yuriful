import { plainTextOf } from '../textDoc.ts'
import type { BoardDoc, TextRecord } from '../types.ts'
import { anchorId, imageNameOfFile } from '../vaultNames.ts'
import { blocksOfText, escapeWords } from './blocksToMarkdown.ts'
import type { ReadingOrder } from './boardToMarkdown.ts'
import { frameNameOf, joinItems, readingItems, titleOf } from './boardToMarkdown.ts'

/**
 * Finding words across boards (agent canvas Slice 4, rule R24, and "Find (R24)" and "The hits as
 * text" in docs/agent-canvas-slice-4-plan.md). Pure: no disk, no browser. Nothing is indexed or
 * kept: every call reads the boards it is handed.
 *
 * The things searched are walked from the items of the reading form (`readingItems`), so hits come
 * in the order the reading form writes them and under the frame it writes them under.
 */

export type HitKind = 'board' | 'frame' | 'text' | 'caption' | 'image'

export interface Hit {
  file: string
  title: string
  frame: string | null
  id: string
  kind: HitKind
  line: string
}

export interface FindBoard {
  file: string
  /** The board's own id, which its file's first line holds. */
  id: string
  changed: number
  doc: BoardDoc
  imageFiles: ReadonlyMap<string, string | null>
}

export interface FindOptions {
  orderOf: (doc: BoardDoc) => ReadingOrder
  limit?: number
}

export interface FoundHits {
  hits: Hit[]
  more: boolean
}

export const FIND_LIMIT = 200
/** A line longer than this is cut around the first term in it. */
const LINE_LIMIT = 160
const QUOTES = new Set(['"', '“', '”'])
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/**
 * The terms of a query, lower case: words between spaces, and each stretch between two double
 * quotes (straight or curly) as one term with its spaces. A quote left open runs to the end; a pair
 * of quotes with nothing between them is no term.
 */
export function parseQuery(q: string): string[] {
  const terms: string[] = []
  let word = ''
  let quoted: string | null = null
  const push = (term: string) => {
    if (term.trim() !== '') terms.push(term.toLowerCase())
  }
  for (const ch of q) {
    if (quoted !== null) {
      if (QUOTES.has(ch)) {
        push(quoted)
        quoted = null
      } else quoted += ch
    } else if (QUOTES.has(ch)) {
      push(word)
      word = ''
      quoted = ''
    } else if (/\s/.test(ch)) {
      push(word)
      word = ''
    } else word += ch
  }
  push(quoted ?? word)
  return terms
}

/** A text's lines as words, with no Markdown in them: its paragraphs, headings, list items and the lines of its code. */
const linesOfText = (text: TextRecord): string[] => plainTextOf(blocksOfText(text)).split(/\r\n|\r|\n/)

/** `line` whole when it is short enough, else cut to `LINE_LIMIT` characters around `at`, with `…` at each cut end. */
function cutAround(line: string, at: number, length: number): string {
  const chars = Array.from(line)
  if (chars.length <= LINE_LIMIT) return line
  // `at` and `length` count UTF-16 units; the cut counts characters, so a pair is never split.
  const before = Array.from(line.slice(0, at)).length
  const span = Array.from(line.slice(at, at + length)).length
  let start = Math.max(0, before - Math.floor((LINE_LIMIT - span) / 2))
  start = Math.min(start, chars.length - LINE_LIMIT)
  const end = start + LINE_LIMIT
  return `${start > 0 ? '…' : ''}${chars.slice(start, end).join('')}${end < chars.length ? '…' : ''}`
}

/** Where the first of `terms` stands in `line`, whatever the case, or null when none is in it. */
function firstTerm(line: string, terms: readonly string[]): { at: number; length: number } | null {
  const lower = line.toLowerCase()
  let best: { at: number; length: number } | null = null
  for (const term of terms) {
    const at = lower.indexOf(term)
    if (at >= 0 && (best === null || at < best.at)) best = { at, length: term.length }
  }
  if (best === null || lower.length === line.length) return best
  // Lower case changed the length (a rare letter such as "İ"): find the same place in the line itself.
  let from = 0
  while (from < line.length && line.slice(0, from).toLowerCase().length < best.at) from++
  return { at: from, length: best.length }
}

/** The hit for a thing of these lines, or null when its words do not hold every term. */
function match(lines: readonly string[], terms: readonly string[]): string | null {
  const lower = lines.map((l) => l.toLowerCase())
  if (!terms.every((term) => lower.some((l) => l.includes(term)))) return null
  for (const line of lines) {
    const first = firstTerm(line, terms)
    if (first) return cutAround(line, first.at, first.length)
  }
  return null
}

/**
 * Every board title, frame name, text, caption and image name that holds all the terms of `q`
 * (R24). Boards most recently changed first, the same moment by file name; in a board the title
 * first, then the rest in the order of the reading form. At most `limit` hits; `more` says that
 * more were found.
 */
export function findIn(boards: readonly FindBoard[], q: string, { orderOf, limit = FIND_LIMIT }: FindOptions): FoundHits {
  const terms = parseQuery(q)
  const hits: Hit[] = []
  if (terms.length === 0) return { hits, more: false }
  const sorted = [...boards].sort((a, b) => b.changed - a.changed || byName(a.file, b.file))
  for (const board of sorted) {
    const title = titleOf(board.doc.title)
    const things: Array<{ kind: HitKind; id: string; frame: string | null; lines: () => string[] }> = [
      { kind: 'board', id: board.id, frame: null, lines: () => [title] },
    ]
    for (const item of readingItems(board.doc, orderOf(board.doc))) {
      const frame = item.frame ? frameNameOf(item.frame) : null
      if (item.kind === 'frame') things.push({ kind: 'frame', id: item.frame.id, frame, lines: () => [frame!] })
      else if (item.kind === 'text') things.push({ kind: 'text', id: item.text.id, frame, lines: () => linesOfText(item.text) })
      else if (item.kind === 'caption') things.push({ kind: 'caption', id: item.caption.id, frame, lines: () => linesOfText(item.caption) })
      else if (item.kind === 'image') {
        const file = board.imageFiles.get(item.image.assetId) ?? null
        if (file !== null) things.push({ kind: 'image', id: item.image.id, frame, lines: () => [imageNameOfFile(file)] })
      }
    }
    for (const thing of things) {
      const line = match(thing.lines(), terms)
      if (line === null) continue
      if (hits.length === limit) return { hits, more: true }
      hits.push({ file: board.file, title, frame: thing.frame, id: thing.id, kind: thing.kind, line })
    }
  }
  return { hits, more: false }
}

const LABEL: Readonly<Record<Exclude<HitKind, 'board' | 'frame'>, string>> = { text: 'Text', caption: 'Caption', image: 'Image' }

function hitLine(hit: Hit): string {
  if (hit.kind === 'board') return `- Title: ${hit.line}`
  const anchor = `^${anchorId(hit.id)}`
  if (hit.kind === 'frame') return `- Frame (${anchor}): ${hit.line}`
  const where = hit.frame === null ? 'in no frame' : `in “${escapeWords(hit.frame)}”`
  return `- ${LABEL[hit.kind]} ${where} (${anchor}): ${hit.line}`
}

/**
 * The hits as Markdown: `# Find: <q>`, then the hits of each board under its title. Each line found
 * is written as it is (R26). `more` names the limit that was used, which is how many hits there are.
 */
export function hitsToMarkdown(q: string, found: FoundHits, notSearched: readonly string[]): string {
  const parts: string[][] = [[`# Find: ${q}`]]
  if (found.hits.length === 0) parts.push(['*(nothing found)*'])
  let file: string | null = null
  for (const hit of found.hits) {
    if (hit.file !== file) {
      file = hit.file
      parts.push([`## ${escapeWords(hit.title)} (\`${hit.file}\`)`], [])
    }
    parts[parts.length - 1]!.push(hitLine(hit))
  }
  if (found.more) parts.push([`More than ${found.hits.length} found. Add a word to narrow it.`])
  if (notSearched.length > 0) {
    const files = [...notSearched].sort(byName).map((f) => `\`${f}\``)
    parts.push([`Not searched, because they cannot be read: ${files.join(', ')}.`])
  }
  return joinItems(parts)
}
