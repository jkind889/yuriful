import type { BoardDoc, FrameRecord } from '../types.ts'
import { anchorId } from '../vaultNames.ts'
import { escapeWords } from './blocksToMarkdown.ts'
import type { BoardToMarkdownOptions, ReadingItem, ReadingOrder } from './boardToMarkdown.ts'
import { frameNameOf, itemLines, joinItems, readingItems, titleOf } from './boardToMarkdown.ts'

/**
 * The list of boards, a board's outline, one part of a board, and which board a name means
 * (agent canvas Slice 4, rules R21 to R23 and R25, and "Outline, part, find and the command" in
 * docs/agent-canvas-slice-4-plan.md). Pure: no disk, no browser, no clock.
 *
 * Everything here is built from the items of the reading form (`readingItems`), so a part is
 * exactly what `boardToMarkdown` writes for it and the counts follow the same captions and frames.
 */

export interface Counts {
  frames: number
  images: number
  videos?: number
  texts: number
}

export type BoardRow =
  | { file: string; changed: number; state: 'ok'; title: string; frames: number; images: number; videos?: number; texts: number }
  | { file: string; changed: number; state: 'newer' | 'unreadable' }

export type Found<T> = ({ found: true } & T) | { found: false; message: string }

const BOARD_EXT = '.board.jsonl'
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
/** Two names that are the same whatever the case (and however their accents are composed). */
const folded = (s: string) => s.normalize('NFC').toLowerCase()

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const cardsCounted = (c: { images: number; videos?: number; texts: number }) => `${counted(c.images, 'image', 'images')}${c.videos ? ', ' + counted(c.videos, 'video', 'videos') : ''}, ${counted(c.texts, 'text', 'texts')}`
const anchorOf = (id: string) => `^${anchorId(id)}`
/** A frame as a list line names it: its name, its label code when it has one, then its anchor (rule L4 of the Slice 6 plan). */
const frameRef = (f: FrameRecord) => `${f.code ? ` [${f.code}]` : ''} (${anchorOf(f.id)})`

/** How many images and texts are written under `frame` (null: in no frame). A caption goes with its image and is not a text. */
function cardsUnder(items: readonly ReadingItem[], frame: FrameRecord | null) {
  let images = 0
  let videos = 0
  let texts = 0
  for (const item of items) {
    if (item.frame !== frame) continue
    if (item.kind === 'image') images++
    else if (item.kind === 'video') videos++
    else if (item.kind === 'text') texts++
  }
  return { images, ...(videos && { videos }), texts }
}

/** Every frame, image and text of a board (R21, R22). A caption is counted with its image and is not a text. */
export function countsOf(doc: BoardDoc): Counts {
  let images = 0
  let videos = 0
  let texts = 0
  for (const item of readingItems(doc, (ids) => [...ids])) {
    if (item.kind === 'image') images++
    else if (item.kind === 'video') videos++
    else if (item.kind === 'text') texts++
  }
  return { frames: doc.frames.length, images, ...(videos && { videos }), texts }
}

/** A moment as UTC, the ISO way, to the second: `2026-12-06T21:14:05Z`. */
export const utc = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z')

/** The list of boards (R21): most recently changed first, the same moment by file name. */
export function boardsToMarkdown(rows: readonly BoardRow[]): string {
  const sorted = [...rows].sort((a, b) => b.changed - a.changed || byName(a.file, b.file))
  const lines = sorted.map((row) => {
    if (row.state !== 'ok') return row.state === 'unreadable' ? `- \`${row.file}\`: cannot be read.` : `- \`${row.file}\`: written by a newer Yuriful.`
    const counts = `${counted(row.frames, 'frame', 'frames')}, ${cardsCounted(row)}`
    return `- **${escapeWords(titleOf(row.title))}** (\`${row.file}\`): ${counts}. Changed ${utc(row.changed)}.`
  })
  return joinItems([['# Boards'], lines.length > 0 ? lines : ['*(no boards)*']])
}

/** A board's outline (R22): its title, each frame in reading order with what it holds, then the cards in no frame. */
export function outlineOf(doc: BoardDoc, { order }: { order: ReadingOrder }): string {
  const items = readingItems(doc, order)
  const title = [`# ${escapeWords(titleOf(doc.title))}`]
  if (items.some((item) => item.kind === 'empty')) return joinItems([title, ['*(empty board)*']])
  const frames = items.flatMap((item) => (item.kind === 'frame' ? [item.frame] : []))
  const frameLines = frames.map((f) => `- ${escapeWords(frameNameOf(f))}${frameRef(f)}: ${cardsCounted(cardsUnder(items, f))}`)
  const loose = [`Not in a frame: ${cardsCounted(cardsUnder(items, null))}`]
  return joinItems(frameLines.length > 0 ? [title, frameLines, loose] : [title, loose])
}

/** The id an item is found by, for the items that have one of their own. */
export function idOf(item: ReadingItem): string | null {
  switch (item.kind) {
    case 'frame':
      return item.frame.id
    case 'text':
      return item.text.id
    case 'image':
      return item.image.id
    case 'video':
      return item.video.id
    case 'caption':
      return item.caption.id
    default:
      return null
  }
}

/** The label code of an item that has one of its own (rule L4 of the Slice 6 plan). */
function codeOf(item: ReadingItem): string | undefined {
  switch (item.kind) {
    case 'frame':
      return item.frame.code
    case 'text':
      return item.text.code
    case 'image':
      return item.image.code
    case 'video':
      return item.video.code
    case 'caption':
      return item.caption.code
    default:
      return undefined
  }
}

/**
 * The items that make up the part of `item` (R23): a frame with everything under it, an image with its
 * caption. A card brings the wires that leave it for other cards (X3).
 */
function partItems(items: readonly ReadingItem[], item: ReadingItem): ReadingItem[] {
  if (item.kind === 'frame') return items.filter((i) => i.frame === item.frame)
  if (item.kind === 'image' || item.kind === 'video') {
    const picture = item.kind === 'image' ? item.image : item.video
    const caption = items.find((i): i is Extract<ReadingItem, { kind: 'caption' }> => i.kind === 'caption' && i.image === picture)
    return items.filter((i) => i === item || i === caption || (i.kind === 'card-wires' && (i.card === picture || i.card === caption?.caption)))
  }
  const card = item.kind === 'text' ? item.text : item.kind === 'caption' ? item.caption : null
  return card ? items.filter((i) => i === item || (i.kind === 'card-wires' && i.card === card)) : [item]
}

/**
 * The item of the reading form that `wanted` names, by the precedence `partOf` uses: its stored id, its
 * id as an anchor writes it, its label code whatever the case (not after a leading `^`), or for a frame
 * its name whatever the case. When no item is found, `named` holds every frame that name fits (two or
 * more when it fits several). Shared with the proposal model (agent canvas Slice 7), which names
 * targets exactly as `read_item` does.
 */
export function findReadingItem(items: readonly ReadingItem[], wanted: string): { found: true; item: ReadingItem } | { found: false; named: Array<Extract<ReadingItem, { kind: 'frame' }>> } {
  const id = wanted.startsWith('^') ? wanted.slice(1) : wanted
  const byStored = items.find((item) => idOf(item) === id)
  if (byStored) return { found: true, item: byStored }
  const byAnchor = id === '' ? undefined : items.find((item) => {
    const own = idOf(item)
    return own !== null && anchorId(own) === id
  })
  if (byAnchor) return { found: true, item: byAnchor }
  const byCode = wanted.startsWith('^') || id === '' ? undefined : items.find((item) => codeOf(item)?.toUpperCase() === id.toUpperCase())
  if (byCode) return { found: true, item: byCode }
  const frames = items.flatMap((item) => (item.kind === 'frame' ? [item] : []))
  const named = frames.filter((item) => folded(frameNameOf(item.frame)) === folded(id))
  if (named.length === 1) return { found: true, item: named[0]! }
  return { found: false, named }
}

/**
 * One frame or one card of a board (R23): exactly the part of the reading form that belongs to it,
 * found by its stored id, by its id as an anchor writes it, by its label code whatever the case (not
 * after a leading `^`, which means an id; rule L4 of the Slice 6 plan), or for a frame by its name
 * whatever the case, in that order.
 */
export function partOf(doc: BoardDoc, wanted: string, { imageFiles, order, noteContents, missingNotes, details }: BoardToMarkdownOptions): Found<{ markdown: string }> {
  const items = readingItems(doc, order)
  const write = (item: ReadingItem) => ({ found: true as const, markdown: joinItems(partItems(items, item).map((i) => itemLines(i, imageFiles, noteContents, missingNotes, details))) })
  const hit = findReadingItem(items, wanted)
  if (hit.found) return write(hit.item)
  const named = hit.named
  const frames = items.flatMap((item) => (item.kind === 'frame' ? [item] : []))

  const title = titleOf(doc.title)
  const list = frames.map((item) => `- ${frameNameOf(item.frame)}${frameRef(item.frame)}`)
  if (named.length > 1) return { found: false, message: [`${named.length} frames on “${title}” are named “${wanted}”. Name one by its id:`, ...list].join('\n') }
  if (frames.length === 0) return { found: false, message: `Nothing on “${title}” has the id “${wanted}”, and it has no frames.` }
  return { found: false, message: [`Nothing on “${title}” has the id or the frame name “${wanted}”. Its frames:`, ...list].join('\n') }
}

/**
 * Which board a name means (R25). Names are compared whatever the case and however their accents
 * are stored.
 *
 * 1. A board's whole file name, `.board.jsonl` included, names that file and nothing else. (Two
 *    files whose names differ only in case can exist on some disks: the one spelt exactly as asked
 *    is meant, and when neither is, nothing is picked.)
 * 2. Any other name is compared with every board's file name without its ending and with every
 *    board's title. Exactly one board fitting, either way, is that board; a board fitting both ways
 *    counts once.
 * 3. More than one board fitting picks none: the sentence lists their whole file names, in name order.
 *
 * A board that cannot be read has a null title and is found by its file only.
 */
export function whichBoard(rows: ReadonlyArray<{ file: string; title: string | null }>, wanted: string): Found<{ file: string }> {
  type Row = (typeof rows)[number]
  const stem = (file: string) => (file.endsWith(BOARD_EXT) ? file.slice(0, -BOARD_EXT.length) : file)
  const loose = folded(wanted)
  const pick = (fits: readonly Row[]): Found<{ file: string }> | null => {
    if (fits.length === 0) return null
    if (fits.length === 1) return { found: true, file: fits[0]!.file }
    const files = fits.map((row) => row.file).sort(byName)
    return { found: false, message: [`${fits.length} boards fit the name “${wanted}”. Name one by its whole file name:`, ...files.map((f) => `- \`${f}\``)].join('\n') }
  }

  const byWholeFile = rows.filter((row) => folded(row.file) === loose)
  const spelt = byWholeFile.filter((row) => row.file.normalize('NFC') === wanted.normalize('NFC'))
  const whole = pick(spelt.length === 1 ? spelt : byWholeFile)
  if (whole) return whole

  const fits = rows.filter((row) => folded(stem(row.file)) === loose || (row.title !== null && folded(row.title) === loose))
  return pick(fits) ?? { found: false, message: `No board here is named “${wanted}”.` }
}
