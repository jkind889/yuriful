import { DEFAULT_FRAME_NAME } from '../doc.ts'
import { pinOutsideCrop } from '../imagePins.ts'
import { isBlankTextDoc, plainTextOf } from '../textDoc.ts'
import type { BoardDoc, FrameRecord, ImageRecord, ObjectRecord, TextRecord, VideoRecord } from '../types.ts'
import { DEFAULT_TITLE } from '../types.ts'
import { anchorId, imageNameOfFile } from '../vaultNames.ts'
import { cardNameOf } from '../wires.ts'
import { blocksOfText, blocksToMarkdown, escapeWords } from './blocksToMarkdown.ts'

/**
 * A board as Markdown: its reading form (agent canvas Slice 4, rules R8 to R19 and "The Markdown
 * itself" in docs/agent-canvas-slice-4-plan.md). Pure: no disk, no browser, no clock; the board
 * is not changed.
 *
 * Where things sit is not read here. The order things are read in is handed in as `order`.
 */

/**
 * The order of a group of blocks: given their ids, the same ids in reading order, each once. A
 * block is a frame, a text or an image; an image's attached caption goes with it and is not
 * handed in.
 */
export type ReadingOrder = (ids: readonly string[]) => string[]

export interface ImageWords { owner: string; agent: string; source: string; colours: string[] }

export interface BoardToMarkdownOptions {
  details?: (file: string) => ImageWords
  /** The board file's name, as the first line names it. */
  file: string
  /** An image's asset id to its file name in `assets/`, or null when the folder does not hold it. */
  imageFiles: ReadonlyMap<string, string | null>
  /** Called once for the frames, once for each frame's blocks and once for the blocks in no frame. */
  order: ReadingOrder
  /**
   * Optional fresh note file contents keyed by `noteFile` (relative path under `notes/`).
   * When omitted (e.g. writing `boards/<name>.md`), note cards write T11's one-line reference
   * (`Note: notes/<noteFile>, "<first line>"`). When supplied (live read), note cards inline fresh
   * content (falling back to the card's last known text if the file is missing).
   */
  noteContents?: ReadonlyMap<string, string>
  /**
   * The `noteFile` of every note card whose file is missing (P12): its line names the file with
   * `MISSING_NOTE` after the path, and its words are the card's last known ones. Never given when
   * writing `boards/<name>.md`.
   */
  missingNotes?: ReadonlySet<string>
}

/** What follows a missing note's path wherever an agent reads it (P12). */
export const MISSING_NOTE = '(missing; last known words)'

/** A card's heading is written two levels deeper than it is stored (R14). */
const CARD_HEADING_SHIFT = 2

/** An item's anchor: `^<id>`, after its label code when it has one (`[K4] ^<id>`, rule L4 of the Slice 6 plan). */
const anchorLine = (rec: { id: string; code?: string }) => `${rec.code ? `[${rec.code}] ` : ''}^${anchorId(rec.id)}`

/** A frame's or card's anchor as a reference to it (a wire's target): `^<id>`, never its code. */
const anchorRef = (id: string) => `^${anchorId(id)}`

/** The ids `order` gives back, checked to be exactly the ids it was given, each once. */
function inOrder(ids: readonly string[], order: ReadingOrder): string[] {
  const given = new Set(ids)
  const result = order(Object.freeze([...ids]))
  if (!Array.isArray(result)) throw new Error('The reading order did not give back a list of ids.')
  const seen = new Set<string>()
  for (const id of result) {
    if (!given.has(id)) throw new Error(`The reading order gave back "${String(id)}", which it was not given.`)
    if (seen.has(id)) throw new Error(`The reading order gave back "${id}" twice.`)
    seen.add(id)
  }
  for (const id of ids) if (!seen.has(id)) throw new Error(`The reading order left out "${id}".`)
  return result
}

/** A text's lines and its anchor; one empty line before the anchor when the text ends in a list or a quote (R12, R16). */
function textItem(text: TextRecord, firstLines: readonly string[] = []): string[] {
  if (isBlankTextDoc(text)) return [...firstLines, '*(empty text)*', anchorLine(text)]
  const written = blocksToMarkdown(blocksOfText(text), { headingShift: CARD_HEADING_SHIFT })
  if (written.lines.length === 0) return [...firstLines, '*(empty text)*', anchorLine(text)]
  return [...firstLines, ...written.lines, ...(written.endsInListOrQuote ? [''] : []), anchorLine(text)]
}

/** A note card (T11): one-line reference in reading files, or header + fresh content on live reads. */
function noteItem(text: TextRecord, noteContents?: ReadonlyMap<string, string>, missingNotes?: ReadonlySet<string>): string[] {
  const path = `notes/${text.noteFile!}`
  // P12: a note whose file is missing is named so; its words are the card's last known ones.
  const head = noteContents?.has(text.noteFile!) !== true && missingNotes?.has(text.noteFile!) === true ? `Note: ${path} ${MISSING_NOTE}` : `Note: ${path}`
  if (noteContents === undefined) {
    const firstLine = plainTextOf(blocksOfText(text))
      .split(/\r\n|\r|\n/)
      .map((l) => l.trim())
      .find((l) => l !== '') ?? ''
    if (firstLine === '') return [head, anchorLine(text)]
    const escaped = firstLine.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    return [`${head}, "${escaped}"`, anchorLine(text)]
  }
  if (noteContents.has(text.noteFile!)) {
    const fresh = noteContents.get(text.noteFile!)!.replace(/\r\n|\r/g, '\n').replace(/\n+$/, '')
    if (fresh.trim() === '') return [`Note: ${path}`, anchorLine(text)]
    const body = fresh.split('\n')
    const endsListOrQuote = /^[ \t]*(?:[-*+]|\d+[.)]|>)/.test(body[body.length - 1] ?? '')
    return [`Note: ${path}`, '', ...body, ...(endsListOrQuote ? [''] : []), anchorLine(text)]
  }
  if (isBlankTextDoc(text)) return [head, anchorLine(text)]
  const written = blocksToMarkdown(blocksOfText(text), { headingShift: CARD_HEADING_SHIFT })
  if (written.lines.length === 0) return [head, anchorLine(text)]
  return [head, '', ...written.lines, ...(written.endsInListOrQuote ? [''] : []), anchorLine(text)]
}

/**
 * An image's pins (rules 71 and R1 of the agent canvas spec), one list item each in the order they were
 * made: the region of the original in source pixels, whether the crop shows none of it, then the words
 * on one line. Followed by one empty line, so the anchor is not read as part of the last item.
 */
function pinLines(image: ImageRecord): string[] {
  if (!image.pins || image.pins.length === 0) return []
  const lines = image.pins.map((pin) => {
    const { x, y, width, height } = pin.region
    const outside = pinOutsideCrop(image, pin.region) ? ', outside the crop' : ''
    return `- Annotation (region x ${x}, y ${y}, ${width} × ${height} px${outside}): ${escapeWords(pin.words)}`
  })
  return [...lines, '']
}

/** An image, its pins and its anchor (R17). The path is written between `<` and `>`, so spaces survive. */
function imageItem(image: ImageRecord, imageFiles: ReadonlyMap<string, string | null>, details?: BoardToMarkdownOptions['details']): string[] {
  const file = imageFiles.get(image.assetId) ?? null
  if (file === null) return ['*(image: file missing)*', ...pinLines(image), anchorLine(image)]
  const path = `../assets/${file}`.replace(/\r\n|\r|\n/g, ' ').replace(/[\\<>]/g, '\\$&')
  const info = details?.(file)
  const agent = info?.agent || image.agentDescription
  const lines = [`![${escapeWords(image.agentDescription || imageNameOfFile(file))}](<${path}>)`]
  if (info?.owner) lines.push('Description: ' + escapeWords(info.owner))
  if (info?.agent && info.agent !== image.agentDescription) lines.push('Agent description: ' + escapeWords(info.agent))
  if (info && !info.owner && !agent) lines.push('*(no description yet)*')
  if (info?.source) lines.push('Source: ' + escapeWords(info.source))
  if (info?.colours.length) lines.push('Colours: ' + info.colours.join(' '))
  return [...lines, ...pinLines(image), anchorLine(image)]
}

/** Keep the asset link stable when its companion description changes. */
function videoItem(video: VideoRecord, imageFiles: ReadonlyMap<string, string | null>, details?: BoardToMarkdownOptions['details']): string[] {
  const file = imageFiles.get(video.assetId)
  const link = (name: string, label: string) => {
    const path = `../assets/${name}`.replace(/\r\n|\r|\n/g, ' ').replace(/[\\<>]/g, '\\$&')
    return `[${escapeWords(label)}](<${path}>)`
  }
  const lines: string[] = []
  if (video.sourceWidth && video.sourceHeight) lines.push(`Dimensions: ${video.sourceWidth} × ${video.sourceHeight}`)
  if (file) {
    lines.push('Video: ' + link(file, imageNameOfFile(file)))
    if (video.durationSec !== undefined) lines.push(`Length: ${Math.round(video.durationSec * 10) / 10} s`)
    if (video.trimStartSec !== undefined || video.trimEndSec !== undefined) {
      const end = video.trimEndSec ?? video.durationSec
      lines.push(`Trim: ${(video.trimStartSec ?? 0).toFixed(1)} s – ${end === undefined ? 'end' : end.toFixed(1) + ' s'}`)
    }
  } else lines.push('*(video: file missing)*')
  const poster = video.posterAssetId && imageFiles.get(video.posterAssetId)
  if (poster) lines.push('Poster: ' + link(poster, 'poster'))
  const frames = video.keyframeAssetIds?.flatMap((id, i) => {
    const name = imageFiles.get(id)
    return name ? ['- ' + link(name, 'frame ' + (i + 1))] : []
  })
  if (frames?.length) lines.push('Keyframes:', ...frames)
  const description = (file && details?.(file).agent) || video.agentDescription
  if (description) lines.push('Description: ' + escapeWords(description))
  return [...lines, anchorLine(video)]
}

/** A board's title as the reading form names it: "Untitled board" stands in for one with no words. */
export const titleOf = (title: string): string => (title.trim() === '' ? DEFAULT_TITLE : title)

/** A card's name at the end of a wire (X3): a picture by its description or its file's name. */
function cardNameForReading(card: ObjectRecord, imageFiles: ReadonlyMap<string, string | null>): string {
  if (card.type === 'text' || card.agentDescription) return cardNameOf(card)
  const file = imageFiles.get(card.assetId) ?? null
  return cardNameOf(card, file === null ? undefined : imageNameOfFile(file))
}

/** A frame's name as the reading form names it: "Frame" stands in for one with no words. */
export const frameNameOf = (frame: FrameRecord): string => (frame.name.trim() === '' ? DEFAULT_FRAME_NAME : frame.name)

/**
 * One item of the reading form, in the order it is written, with the frame it is written under
 * (`frame`; null under "Not in a frame" and on a board with no frames). A frame's own heading is
 * written under itself. `boardToMarkdown` writes every item; one part, find and the outline take
 * these same items, so what they give cannot drift from the reading form.
 */
export type ReadingItem =
  | { kind: 'frame'; frame: FrameRecord }
  | { kind: 'wires'; frame: FrameRecord; targets: FrameRecord[] }
  /** The wires that leave a card for other cards (X3), written straight after the card; `frame` is the card's. */
  | { kind: 'card-wires'; card: ObjectRecord; frame: FrameRecord | null; targets: ObjectRecord[] }
  | { kind: 'text'; text: TextRecord; frame: FrameRecord | null }
  | { kind: 'image'; image: ImageRecord; frame: FrameRecord | null }
  | { kind: 'video'; video: VideoRecord; frame: FrameRecord | null }
  /** `image` is the picture the caption is attached to: an image or a video. */
  | { kind: 'caption'; caption: TextRecord; image: ImageRecord | VideoRecord; frame: FrameRecord | null }
  | { kind: 'not-in-frame'; frame: null }
  | { kind: 'empty'; frame: null }

/**
 * The items of a board's reading form, in order (R9 to R12, R17). Throws when `order` leaves an
 * id out, gives one back twice or gives back one it was not given; the error names the id.
 */
export function readingItems(doc: BoardDoc, order: ReadingOrder): ReadingItem[] {
  // A caption goes with the image it is attached to (R7, R17); the first caption of an image claims it.
  const images = new Set(doc.objects.flatMap((o) => (o.type === 'image' || o.type === 'video' ? [o.id] : [])))
  const captionOf = new Map<string, TextRecord>()
  for (const o of doc.objects) {
    if (o.type === 'text' && o.captionOf !== undefined && images.has(o.captionOf) && !captionOf.has(o.captionOf)) captionOf.set(o.captionOf, o)
  }
  const captions = new Set([...captionOf.values()].map((c) => c.id))

  // Blocks in stacking order, back to front, by the frame that owns them.
  const frameIds = new Set(doc.frames.map((f) => f.id))
  const byId = new Map<string, ObjectRecord>()
  const blocksOf = new Map<string | null, string[]>()
  for (const o of doc.objects) {
    byId.set(o.id, o)
    if (captions.has(o.id)) continue
    const owner = o.frameId !== undefined && frameIds.has(o.frameId) ? o.frameId : null
    const list = blocksOf.get(owner)
    if (list) list.push(o.id)
    else blocksOf.set(owner, [o.id])
  }

  const items: ReadingItem[] = []
  // X3: a wire between two cards is written under the card it leaves, naming the card it goes to.
  const outgoing = new Map<string, string[]>()
  for (const w of doc.wires ?? []) {
    const targets = outgoing.get(w.fromFrameId)
    if (targets) targets.push(w.toFrameId)
    else outgoing.set(w.fromFrameId, [w.toFrameId])
  }
  const ends = <T,>(source: string, records: Map<string, T>) =>
    (outgoing.get(source) ?? []).flatMap(id => records.has(id) ? [records.get(id)!] : [])
  const cardWires = (card: ObjectRecord, frame: FrameRecord | null) => {
    const targets = ends(card.id, byId)
    if (targets.length > 0) items.push({ kind: 'card-wires', card, frame, targets })
  }
  const writeBlocks = (frame: FrameRecord | null) => {
    const blocks = blocksOf.get(frame?.id ?? null) ?? []
    // Decision 6 of the Slice 8 plan: a Column, Rows or Grid frame is read in its own order (stacking
    // order, rule Y3); a masonry frame is read by position like a freeform one (M13).
    const stored = frame?.layout === 'column' || frame?.layout === 'rows' || frame?.layout === 'grid'
    for (const id of stored ? blocks : inOrder(blocks, order)) {
      const o = byId.get(id)!
      if (o.type === 'text') {
        items.push({ kind: 'text', text: o, frame })
        cardWires(o, frame)
        continue
      }
      items.push(o.type === 'video' ? { kind: 'video', video: o, frame } : { kind: 'image', image: o, frame })
      cardWires(o, frame)
      const caption = captionOf.get(o.id)
      if (caption) {
        items.push({ kind: 'caption', caption, image: o, frame })
        cardWires(caption, frame)
      }
    }
  }

  const frameById = new Map(doc.frames.map((f) => [f.id, f]))
  for (const id of inOrder(doc.frames.map((f) => f.id), order)) {
    const frame = frameById.get(id)!
    items.push({ kind: 'frame', frame })
    const targets = ends(frame.id, frameById)
    if (targets.length > 0) items.push({ kind: 'wires', frame, targets })
    writeBlocks(frame)
  }

  const loose = blocksOf.get(null) ?? []
  if (doc.frames.length > 0 && loose.length > 0) items.push({ kind: 'not-in-frame', frame: null })
  writeBlocks(null)
  if (doc.frames.length === 0 && byId.size === 0) items.push({ kind: 'empty', frame: null })
  return items
}

/** The lines of one item of the reading form, its anchor last where it has one. */
export function itemLines(item: ReadingItem, imageFiles: ReadonlyMap<string, string | null>, noteContents?: ReadonlyMap<string, string>, missingNotes?: ReadonlySet<string>, details?: BoardToMarkdownOptions['details']): string[] {
  switch (item.kind) {
    case 'frame':
      return [`## ${escapeWords(frameNameOf(item.frame))}`, anchorLine(item.frame)]
    case 'wires':
      return item.targets.map((target) => `Wire to “${escapeWords(frameNameOf(target))}” (${anchorRef(target.id)})`)
    case 'card-wires':
      return item.targets.map((target) => `Wire to “${escapeWords(cardNameForReading(target, imageFiles))}” (${anchorRef(target.id)})`)
    case 'text':
      return item.text.noteFile !== undefined ? noteItem(item.text, noteContents, missingNotes) : textItem(item.text)
    case 'image':
      return imageItem(item.image, imageFiles, details)
    case 'video':
      return videoItem(item.video, imageFiles, details)
    case 'caption':
      return textItem(item.caption, ['*Caption:*'])
    case 'not-in-frame':
      return ['## Not in a frame']
    case 'empty':
      return ['*(empty board)*']
  }
}

/** Items written out: each item's lines, one blank line between items, one line feed at the end. */
export const joinItems = (items: ReadonlyArray<readonly string[]>): string => items.map((lines) => lines.join('\n')).join('\n\n') + '\n'

/**
 * The reading form of a board. Throws when `order` leaves an id out, gives one back twice or
 * gives back one it was not given; the error names the id.
 */
export function boardToMarkdown(doc: BoardDoc, { file, imageFiles, order, noteContents, missingNotes, details }: BoardToMarkdownOptions): string {
  const head = [`<!-- Written by Yuriful from "${file}". Changes made to this file are not read. -->`, `# ${escapeWords(titleOf(doc.title))}`]
  return joinItems([...head.map((line) => [line]), ...readingItems(doc, order).map((item) => itemLines(item, imageFiles, noteContents, missingNotes, details))])
}
