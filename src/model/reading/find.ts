import { noteDocToPlainText, readNoteMarkdown } from '../notes/index.ts'
import { plainTextOf } from '../textDoc.ts'
import type { BoardDoc, TextRecord } from '../types.ts'
import { anchorId, imageNameOfFile } from '../vaultNames.ts'
import { blocksOfText, escapeWords } from './blocksToMarkdown.ts'
import type { ReadingOrder } from './boardToMarkdown.ts'
import { MISSING_NOTE, frameNameOf, joinItems, readingItems, titleOf } from './boardToMarkdown.ts'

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
  /** The thing's label code, when it has one (rule L4 of the Slice 6 plan). Never on a board's title. */
  code?: string
  kind: HitKind
  /** Video cards use the existing image result category in the board list. */
  video?: true
  line: string
  /** P12: the `noteFile` of a note card whose file is missing; its hit line names it with `MISSING_NOTE`. */
  missingNote?: string
}

export interface FindBoard {
  details?: import('./boardToMarkdown.ts').BoardToMarkdownOptions['details']
  file: string
  /** The board's own id, which its file's first line holds. */
  id: string
  changed: number
  doc: BoardDoc
  imageFiles: ReadonlyMap<string, string | null>
  /** Optional fresh note contents keyed by `noteFile` so note cards are searched against disk. */
  noteContents?: ReadonlyMap<string, string>
  /** P12: the `noteFile` of every note card whose file is missing. */
  missingNotes?: ReadonlySet<string>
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
const linesOfText = (text: TextRecord, noteContents?: ReadonlyMap<string, string>): string[] => {
  if (text.noteFile !== undefined && noteContents?.has(text.noteFile)) {
    return noteDocToPlainText(readNoteMarkdown(noteContents.get(text.noteFile)!)).split(/\r\n|\r|\n/)
  }
  return plainTextOf(blocksOfText(text)).split(/\r\n|\r|\n/)
}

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

/**
 * Every place `term` (lower case, as `parseQuery` gives it) stands in `line`, whatever the case, as
 * `[start, end)` in the line's own units; places may overlap. The one comparing of finding: a thing is
 * found when each term has a place in it (`holds`, the same comparing without the places), and the
 * places are where the line is cut (`firstTerm`) and what is marked (`markedParts`).
 */
function placesOf(line: string, term: string): Array<[number, number]> {
  const lower = line.toLowerCase()
  const places: Array<[number, number]> = []
  if (term === '') return places
  for (let at = lower.indexOf(term); at >= 0; at = lower.indexOf(term, at + 1)) places.push([at, at + term.length])
  if (places.length === 0 || lower.length === line.length) return places
  // Lower case changed the length (a rare letter such as "İ"): the same places in the line itself.
  const start: number[] = []
  const end: number[] = []
  let i = 0
  for (const ch of line) {
    for (let k = 0; k < ch.toLowerCase().length; k++) {
      start.push(i)
      end.push(i + ch.length)
    }
    i += ch.length
  }
  return places.map(([a, b]): [number, number] => [start[a] ?? line.length, end[b - 1] ?? line.length])
}

/** Whether `line` holds `term`, whatever the case: the comparing of `placesOf`, without working out where. */
const holds = (line: string, term: string): boolean => line.toLowerCase().includes(term)

/** Where the first of `terms` stands in `line`, whatever the case, or null when none is in it. */
function firstTerm(line: string, terms: readonly string[]): { at: number; length: number } | null {
  let best: { at: number; length: number } | null = null
  for (const term of terms) {
    const first = placesOf(line, term)[0]
    if (first && (best === null || first[0] < best.at)) best = { at: first[0], length: first[1] - first[0] }
  }
  return best
}

/** A run of a line found, marked when one of the terms stands there (step 4e, point 7). */
export interface MarkedPart {
  text: string
  marked: boolean
}

/**
 * `line` as parts, each marked or not: every place a term stands, whatever its case, by the same
 * comparing `findIn` uses; places that overlap or touch are one mark. The parts joined are the line,
 * no part is empty and neighbours differ in `marked`; an empty line gives no parts.
 */
export function markedParts(line: string, terms: readonly string[]): MarkedPart[] {
  if (line === '') return []
  const places = terms.flatMap((term) => placesOf(line, term)).sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged: Array<[number, number]> = []
  for (const [a, b] of places) {
    const last = merged[merged.length - 1]
    if (last && a <= last[1]) last[1] = Math.max(last[1], b)
    else merged.push([a, b])
  }
  const parts: MarkedPart[] = []
  let at = 0
  for (const [a, b] of merged) {
    if (a > at) parts.push({ text: line.slice(at, a), marked: false })
    parts.push({ text: line.slice(a, b), marked: true })
    at = b
  }
  if (at < line.length) parts.push({ text: line.slice(at), marked: false })
  return parts
}

/** The hit for a thing of these lines, or null when its words do not hold every term. */
function match(lines: readonly string[], terms: readonly string[]): string | null {
  if (!terms.every((term) => lines.some((l) => holds(l, term)))) return null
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
    const things: Array<{ kind: HitKind; video?: true; id: string; code?: string; frame: string | null; lines: () => string[]; missingNote?: string }> = [
      { kind: 'board', id: board.id, frame: null, lines: () => [title] },
    ]
    for (const item of readingItems(board.doc, orderOf(board.doc))) {
      const frame = item.frame ? frameNameOf(item.frame) : null
      if (item.kind === 'frame') things.push({ kind: 'frame', id: item.frame.id, code: item.frame.code, frame, lines: () => [frame!] })
      else if (item.kind === 'text') {
        const note = item.text.noteFile
        const missingNote = note !== undefined && board.noteContents?.has(note) !== true && board.missingNotes?.has(note) === true ? note : undefined
        things.push({ kind: 'text', id: item.text.id, code: item.text.code, frame, lines: () => linesOfText(item.text, board.noteContents), ...(missingNote !== undefined && { missingNote }) })
      } else if (item.kind === 'caption') things.push({ kind: 'caption', id: item.caption.id, code: item.caption.code, frame, lines: () => linesOfText(item.caption) })
      else if (item.kind === 'video') {
        const { id, code, assetId, agentDescription } = item.video
        const file = board.imageFiles.get(assetId)
        things.push({ kind: 'image', video: true, id, code, frame, lines: () => [
          file && imageNameOfFile(file), file && board.details?.(file).agent, agentDescription,
        ].filter((line): line is string => !!line) })
      } else if (item.kind === 'image') {
        const file = board.imageFiles.get(item.image.assetId) ?? null
        if (file !== null) things.push({ kind: 'image', id: item.image.id, code: item.image.code, frame, lines: () => {
          const info = board.details?.(file)
          return [imageNameOfFile(file), info?.owner, info?.agent || item.image.agentDescription, info?.source, info?.colours.join(' ')]
            .filter((line): line is string => !!line)
        } })
      }
    }
    for (const thing of things) {
      const line = match(thing.lines(), terms)
      if (line === null) continue
      if (hits.length === limit) return { hits, more: true }
      hits.push({ file: board.file, title, frame: thing.frame, id: thing.id, ...(thing.code !== undefined && { code: thing.code }), kind: thing.kind, ...(thing.video && { video: true }), line, ...(thing.missingNote !== undefined && { missingNote: thing.missingNote }) })
    }
  }
  return { hits, more: false }
}

const LABEL: Readonly<Record<Exclude<HitKind, 'board' | 'frame'>, string>> = { text: 'Text', caption: 'Caption', image: 'Image' }

function hitLine(hit: Hit): string {
  if (hit.kind === 'board') return `- Title: ${hit.line}`
  const anchor = `^${anchorId(hit.id)}`
  const code = hit.code ? `[${hit.code}] ` : ''
  if (hit.kind === 'frame') return `- Frame ${code}(${anchor}): ${hit.line}`
  const where = hit.frame === null ? 'in no frame' : `in “${escapeWords(hit.frame)}”`
  const missing = hit.missingNote === undefined ? '' : `, notes/${hit.missingNote} ${MISSING_NOTE}`
  return `- ${hit.video ? 'Video' : LABEL[hit.kind]} ${where} ${code}(${anchor})${missing}: ${hit.line}`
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
