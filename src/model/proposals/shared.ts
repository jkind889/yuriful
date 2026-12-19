import { valuesEqual } from '../doc.ts'
import type { MediaRecord } from '../doc.ts'
import type { BoardState } from '../ops.ts'
import { blocksOfText, blocksToMarkdown } from '../reading/blocksToMarkdown.ts'
import { frameNameOf } from '../reading/boardToMarkdown.ts'
import { captionPlacement } from '../captions.ts'
import { noteDocToBlocks, readNoteMarkdown } from '../notes/index.ts'
import { paperPad } from '../paper.ts'
import { lcsStringMatches } from '../notes/noteMerge.ts'
import { STAND_IN_IMAGE } from '../sizes.ts'
import { plainTextOf, withBlocks } from '../textDoc.ts'
import type { BlockNode, FontId, FrameRecord, ObjectRecord, TextRecord } from '../types.ts'
import { anchorId } from '../vaultNames.ts'
import type { Rect } from '../viewport.ts'
import type { AddFrameItem, AddImageItem, AddTextItem, AddVideoItem, Place, PositionSaw, Proposal, ProposalItem } from './types.ts'
import { carryLooks } from './carry.ts'

/**
 * What the proposal model's parts share (agent canvas Slice 7, rules A6, A10, T1, T2). Pure: no DOM,
 * Fabric, Node or server.
 */

export type Addition = AddTextItem | AddImageItem | AddVideoItem | AddFrameItem

export const isAddition = (item: ProposalItem): item is Addition => item.kind === 'add-text' || item.kind === 'add-image' || item.kind === 'add-video' || item.kind === 'add-frame'

/** A frame or a card of the board by its stored id. */
export function findRecord(board: Pick<BoardState, 'frames' | 'objects'>, id: string): FrameRecord | ObjectRecord | undefined {
  return board.frames.find((f) => f.id === id) ?? board.objects.find((o) => o.id === id)
}

export const isFrameRecord = (rec: FrameRecord | ObjectRecord): rec is FrameRecord => !('type' in rec)

/** The caption attached to an image: the first text that names it, as the loader and the reading form take it. */
export function captionOfImage(board: Pick<BoardState, 'objects'>, imageId: string): TextRecord | undefined {
  return board.objects.find((o): o is TextRecord => o.type === 'text' && o.captionOf === imageId)
}

/** A text's words as Markdown, as the reading tools write them with no heading shift (A5, A7). */
export function markdownOfText(rec: Pick<TextRecord, 'text' | 'spans' | 'headings' | 'blocks' | 'font'>): string {
  return blocksToMarkdown(blocksOfText(rec), { headingShift: 0 }).lines.join('\n')
}

/** The Position group (A6) of a frame, an image or a text, as `saw` stores it. */
export function positionSawOf(rec: FrameRecord | ObjectRecord): PositionSaw {
  if (isFrameRecord(rec)) return { kind: 'frame', left: rec.left, top: rec.top, width: rec.width, height: rec.height }
  if (rec.type !== 'text') {
    return {
      kind: 'image',
      left: rec.left,
      top: rec.top,
      angle: rec.angle,
      scaleX: rec.scaleX,
      scaleY: rec.scaleY,
      ...(rec.type === 'image' && rec.crop && { crop: { ...rec.crop } }),
    }
  }
  return {
    kind: 'text',
    left: rec.left,
    top: rec.top,
    angle: rec.angle,
    width: rec.width,
    ...(rec.height !== undefined && { height: rec.height }),
    ...(rec.minHeight !== undefined && { minHeight: rec.minHeight }),
    fontSize: rec.fontSize,
  }
}

/**
 * How a record's Position group differs from `saw`, the first that applies of size, angle and position
 * (A7; a crop counts as size, T8), or null when it does not.
 */
export function positionChange(saw: PositionSaw, rec: FrameRecord | ObjectRecord): 'resized' | 'turned' | 'moved' | null {
  const now = positionSawOf(rec) as unknown as Record<string, unknown>
  const was = saw as unknown as Record<string, unknown>
  const differs = (keys: readonly string[]) => keys.some((k) => !valuesEqual(was[k], now[k]))
  if (was.kind !== now.kind) return 'resized'
  const size = saw.kind === 'frame' ? ['width', 'height'] : saw.kind === 'image' ? ['scaleX', 'scaleY', 'crop'] : ['width', 'height', 'minHeight', 'fontSize']
  if (differs(size)) return 'resized'
  if (saw.kind !== 'frame' && differs(['angle'])) return 'turned'
  if (differs(['left', 'top'])) return 'moved'
  return null
}

/** The first line of words of a text, trimmed, or '' when it has none. */
function firstLineOf(text: string): string {
  return text.split(/\r\n|\r|\n/).map((l) => l.trim()).find((l) => l !== '') ?? ''
}

/** A line cut at 30 characters (whole characters, never half of one), without a space left at the end. */
const cut = (line: string): string => Array.from(line).slice(0, 30).join('').trimEnd()

/**
 * How a frame, a text or an image is named in a sentence (A10, T2): a frame by its name in quotes; a text
 * by its first line, cut at 30 characters, in quotes; an image by its caption's first line, else its file
 * name (`imageFiles`, the reading tools' map from asset to file, when given and holding it; else the
 * asset id), with the label code after it when the item has one.
 */
export function nameOf(record: FrameRecord | ObjectRecord, board: Pick<BoardState, 'objects'>, imageFiles?: ReadonlyMap<string, string | null>): string {
  const code = record.code ? ` (${record.code})` : ''
  if (isFrameRecord(record)) return `“${frameNameOf(record)}”${code}`
  if (record.type === 'text') {
    const line = firstLineOf(record.text)
    return `${line === '' ? 'an empty text' : `“${cut(line)}”`}${code}`
  }
  const caption = captionOfImage(board, record.id)
  const line = caption ? firstLineOf(caption.text) : ''
  if (line !== '') return `“${cut(line)}”${code}`
  return `${imageFiles?.get(record.assetId) ?? record.assetId}${code}`
}

/** The first line of some Markdown words, read by the note reader as plain words (for naming an addition before it exists). */
function firstLineOfMarkdown(words: string): string {
  return firstLineOf(plainTextOf(noteDocToBlocks(readNoteMarkdown(words))))
}

/** How an addition of a proposal is named before it is on the board (A9, A26): as the record it would make. */
export function additionName(item: Addition): string {
  if (item.kind === 'add-video') return 'the video'
  if (item.kind === 'add-frame') return `“${item.title.trim() === '' ? 'Frame' : item.title}”`
  if (item.kind === 'add-image') {
    const line = item.caption !== undefined ? firstLineOfMarkdown(item.caption) : ''
    return line !== '' ? `“${cut(line)}”` : item.asset
  }
  if (item.note !== undefined) return item.note
  const line = firstLineOfMarkdown(item.words)
  return line === '' ? 'an empty text' : `“${cut(line)}”`
}

/** The addition of `proposal` that `#name` refers to, if any. */
export function additionNamed(proposal: Pick<Proposal, 'items'>, ref: string): Addition | undefined {
  if (!ref.startsWith('#')) return undefined
  const name = ref.slice(1)
  return proposal.items.find((it): it is Addition => isAddition(it) && it.name === name)
}

/** The reference a place makes: its frame, or the item it goes below or beside. */
export function placeTarget(place: Place): { how: 'in' | 'below' | 'beside'; ref: string; after?: string } {
  if ('in' in place) return { how: 'in', ref: place.in, ...(place.after !== undefined && { after: place.after }) }
  if ('below' in place) return { how: 'below', ref: place.below }
  return { how: 'beside', ref: place.beside }
}

/** Every reference an item makes, in order: targets, place references and wire ends. */
export function referencesOf(item: ProposalItem): string[] {
  const out: string[] = []
  const place = (p: Place | undefined) => {
    if (!p) return
    const t = placeTarget(p)
    out.push(t.ref)
    if (t.after !== undefined) out.push(t.after)
  }
  switch (item.kind) {
    case 'add-text':
    case 'add-image':
    case 'add-video':
    case 'add-frame':
      place(item.place)
      break
    case 'add-wire':
      out.push(item.from, item.to)
      break
    case 'move':
      out.push(...item.items)
      place(item.place)
      break
    case 'style':
    case 'resize':
    case 'words':
    case 'delete':
      out.push(item.item)
      break
    case 'caption':
      out.push(item.image)
      break
  }
  return out
}

/** The label T1 keeps for `id` on `item`, if any. */
export function labelOf(item: ProposalItem, id: string): string | undefined {
  const labels = item.labels
  return labels && Object.prototype.hasOwnProperty.call(labels, id) ? labels[id] : undefined
}

/** The width a picture is shown at: its crop or source width (the stand-in when unknown) times its scale. */
export const shownWidthOf = (rec: MediaRecord): number => ((rec.type === 'image' ? rec.crop?.width : undefined) ?? rec.sourceWidth ?? STAND_IN_IMAGE.width) * Math.abs(rec.scaleX)

/** The font size of a new text and a new caption at 100% zoom (`Editor.newTextFontSize`). */
export const NEW_TEXT_FONT_SIZE = 24

/** Draft validation and placement use the same minimum wrap width, including any paper. */
export function newTextSize(item: Pick<AddTextItem, 'fontSize' | 'surface' | 'background'>) {
  const fontSize = item.fontSize ?? NEW_TEXT_FONT_SIZE
  const surface = item.surface === 'bare' || item.background === 'transparent' ? undefined : 'card' as const
  const padding = 2 * paperPad({ fontSize, surface }).x
  return { fontSize, surface, padding, minWidth: fontSize + padding }
}

/** A new caption below a picture or video, at its width, with no paper. `words` are Markdown (A5). */
export function newCaption(id: string, image: MediaRecord, imageBounds: Rect, words: string, frames: readonly Pick<FrameRecord, 'id'>[]): TextRecord {
  const placement = captionPlacement(imageBounds, undefined, { fontSize: NEW_TEXT_FONT_SIZE, width: 0, height: 0 })
  const base: TextRecord = {
    id,
    type: 'text',
    text: '',
    angle: 0,
    fontSize: NEW_TEXT_FONT_SIZE,
    minHeight: 0,
    ...placement,
    captionOf: image.id,
    ...(image.frameId !== undefined && { frameId: image.frameId }),
  }
  return withBlocks(base, cardBlocks(words, undefined, frames))
}

/**
 * A board card's Markdown words as blocks (A5, F3): what the note reader gives, where a `[words](#^anchor)`
 * link, as the reading Markdown writes a link to a frame, is a link to that frame of `frames`. An anchor
 * that names no frame is pushed to `missed` (the reader then keeps that block as it was written).
 */
export function cardBlocks(words: string, font: FontId | undefined, frames: readonly Pick<FrameRecord, 'id'>[], missed?: string[]): BlockNode[] {
  const frameLink = (anchor: string) => {
    const id = frames.find((f) => anchorId(f.id) === anchor)?.id
    if (id === undefined) missed?.push(anchor)
    return id
  }
  return noteDocToBlocks(readNoteMarkdown(words, { frameLink }), font)
}

/**
 * The blocks Markdown `words` make on `card` (A5, T17). A note card reads them as its file is read, so a
 * `[words](#^id)` link stays Obsidian's link to a block, kept as written; any other card reads such a link
 * as a link to a frame of `frames` (`cardBlocks`), and an anchor that names none is pushed to `missed`.
 */
export function wordsBlocks(words: string, card: Pick<TextRecord, 'font' | 'noteFile'>, frames: readonly Pick<FrameRecord, 'id'>[], missed?: string[]): BlockNode[] {
  return card.noteFile !== undefined ? noteDocToBlocks(readNoteMarkdown(words), card.font) : cardBlocks(words, card.font, frames, missed)
}

/**
 * A5, T11 and T16: the blocks a text gets when its words become the Markdown `words`. Each block's Markdown is
 * compared with the text's current blocks (`lcsStringMatches`): a block left as it was keeps its blocks
 * exactly. The changed or new blocks between two kept ones are what the note reader gives, with underline
 * and fonts carried word by word from the blocks they stand in for (`carryLooks`).
 *
 * T16: an agent never sees blank lines (empty paragraphs), so they are set aside before comparing and each
 * goes back directly above the paragraph that followed it, changed or not. Where a run of old blocks is
 * replaced by a run of new ones, they are paired in order, first to first: a new block takes the blank lines
 * of the old block it is paired with; new blocks beyond the old ones get none; old blocks beyond the new ones
 * are removed with their blank lines. Blank lines at the very end stay at the end.
 */
export function mergedBlocks(rec: TextRecord, words: string, frames: readonly Pick<FrameRecord, 'id'>[]): BlockNode[] {
  const current: BlockNode[] = []
  const blanksAbove: BlockNode[][] = []
  let blanks: BlockNode[] = []
  for (const block of blocksOfText(rec)) {
    if (isBlankParagraph(block)) blanks.push(block)
    else {
      current.push(block)
      blanksAbove.push(blanks)
      blanks = []
    }
  }
  const proposed = wordsBlocks(words, rec, frames)
  const key = (b: BlockNode) => blocksToMarkdown([b], { headingShift: 0 }).lines.join('\n')
  const matches = lcsStringMatches(current.map(key), proposed.map(key))
  const out: BlockNode[] = []
  const bounds: Array<[number, number]> = [[-1, -1], ...matches, [current.length, proposed.length]]
  for (let k = 1; k < bounds.length; k++) {
    const [c0, p0] = bounds[k - 1]!
    const [c1, p1] = bounds[k]!
    const was = current.slice(c0 + 1, c1)
    const now = proposed.slice(p0 + 1, p1)
    if (now.length > 0) {
      carryLooks(was, now).forEach((block, i) => {
        if (i < was.length) out.push(...blanksAbove[c0 + 1 + i]!)
        out.push(block)
      })
    }
    if (k < bounds.length - 1) out.push(...blanksAbove[c1]!, current[c1]!)
  }
  out.push(...blanks)
  return out
}

/** `rec` with the Markdown `words` merged in by A5. */
export const withWords = (rec: TextRecord, words: string, frames: readonly Pick<FrameRecord, 'id'>[]): TextRecord => withBlocks(rec, mergedBlocks(rec, words, frames))

/** A paragraph with no words: an empty line the person left between paragraphs. */
const isBlankParagraph = (b: BlockNode) => b.type === 'paragraph' && (b.content ?? []).length === 0

/** A deep copy of a JSON value, every object a plain one, with keys defined rather than assigned (so `__proto__` stays a key). */
export function copyJson<T>(value: T): T {
  if (Array.isArray(value)) return value.map(copyJson) as T
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(value)) {
      const v = (value as Record<string, unknown>)[k]
      if (v !== undefined) Object.defineProperty(out, k, { value: copyJson(v), enumerable: true, writable: true, configurable: true })
    }
    return out as T
  }
  return value
}
