import { DEFAULT_FRAME_NAME } from '../doc.ts'
import { isBlankTextDoc } from '../textDoc.ts'
import type { BoardDoc, FrameRecord, ImageRecord, ObjectRecord, TextRecord } from '../types.ts'
import { DEFAULT_TITLE } from '../types.ts'
import { anchorId, imageNameOfFile } from '../vaultNames.ts'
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

export interface BoardToMarkdownOptions {
  /** The board file's name, as the first line names it. */
  file: string
  /** An image's asset id to its file name in `assets/`, or null when the folder does not hold it. */
  imageFiles: ReadonlyMap<string, string | null>
  /** Called once for the frames, once for each frame's blocks and once for the blocks in no frame. */
  order: ReadingOrder
}

/** A card's heading is written two levels deeper than it is stored (R14). */
const CARD_HEADING_SHIFT = 2

const anchorLine = (id: string) => `^${anchorId(id)}`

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
  if (isBlankTextDoc(text)) return [...firstLines, '*(empty text)*', anchorLine(text.id)]
  const written = blocksToMarkdown(blocksOfText(text), { headingShift: CARD_HEADING_SHIFT })
  if (written.lines.length === 0) return [...firstLines, '*(empty text)*', anchorLine(text.id)]
  return [...firstLines, ...written.lines, ...(written.endsInListOrQuote ? [''] : []), anchorLine(text.id)]
}

/** An image and its anchor (R17). The path is written between `<` and `>`, so spaces survive. */
function imageItem(image: ImageRecord, imageFiles: ReadonlyMap<string, string | null>): string[] {
  const file = imageFiles.get(image.assetId) ?? null
  if (file === null) return ['*(image: file missing)*', anchorLine(image.id)]
  const path = `../assets/${file}`.replace(/\r\n|\r|\n/g, ' ').replace(/[\\<>]/g, '\\$&')
  return [`![${escapeWords(imageNameOfFile(file))}](<${path}>)`, anchorLine(image.id)]
}

/**
 * The reading form of a board. Throws when `order` leaves an id out, gives one back twice or
 * gives back one it was not given; the error names the id.
 */
export function boardToMarkdown(doc: BoardDoc, { file, imageFiles, order }: BoardToMarkdownOptions): string {
  // A caption goes with the image it is attached to (R7, R17); the first caption of an image claims it.
  const images = new Set(doc.objects.flatMap((o) => (o.type === 'image' ? [o.id] : [])))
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
    if (captions.has(o.id)) continue
    byId.set(o.id, o)
    const owner = o.frameId !== undefined && frameIds.has(o.frameId) ? o.frameId : null
    const list = blocksOf.get(owner)
    if (list) list.push(o.id)
    else blocksOf.set(owner, [o.id])
  }

  const items: string[][] = []
  const writeBlocks = (owner: string | null) => {
    for (const id of inOrder(blocksOf.get(owner) ?? [], order)) {
      const o = byId.get(id)!
      if (o.type === 'text') {
        items.push(textItem(o))
        continue
      }
      items.push(imageItem(o, imageFiles))
      const caption = captionOf.get(o.id)
      if (caption) items.push(textItem(caption, ['*Caption:*']))
    }
  }

  const nameOf = (frame: FrameRecord) => escapeWords(frame.name.trim() === '' ? DEFAULT_FRAME_NAME : frame.name)
  const frameById = new Map(doc.frames.map((f) => [f.id, f]))
  for (const id of inOrder(doc.frames.map((f) => f.id), order)) {
    const frame = frameById.get(id)!
    items.push([`## ${nameOf(frame)}`, anchorLine(frame.id)])
    const wires = (doc.wires ?? []).flatMap((w) => {
      const target = w.fromFrameId === frame.id ? frameById.get(w.toFrameId) : undefined
      return target ? [`Wire to “${nameOf(target)}” (${anchorLine(target.id)})`] : []
    })
    if (wires.length > 0) items.push(wires)
    writeBlocks(frame.id)
  }

  const loose = blocksOf.get(null) ?? []
  if (doc.frames.length > 0 && loose.length > 0) items.push(['## Not in a frame'])
  writeBlocks(null)
  if (doc.frames.length === 0 && byId.size === 0) items.push(['*(empty board)*'])

  const title = escapeWords(doc.title.trim() === '' ? DEFAULT_TITLE : doc.title)
  const head = [`<!-- Written by Yuriful from "${file}". Changes made to this file are not read. -->`, `# ${title}`]
  return [...head, ...items.map((lines) => lines.join('\n'))].join('\n\n') + '\n'
}
