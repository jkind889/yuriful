import { boxOf } from '../sizes.ts'
import type { BoardDoc, FrameRecord, ObjectRecord } from '../types.ts'
import type { Rect } from '../viewport.ts'
import type { ReadingOrder } from './boardToMarkdown.ts'

/**
 * The order things are read in (agent canvas Slice 4, rules R1 to R7 under "The order things are
 * read in" in docs/agent-canvas-slice-4-plan.md, as the owner chose it on 8 December 2026): rows,
 * left to right, however wide the gap between them, with a note under a photo kept with the photo
 * and a text under a row of photos kept with the row.
 *
 * Pure. Where a thing sits comes from `boxOf` and nothing else; the order depends on nothing but
 * the board as saved, not on the order the ids are handed in (R6).
 */

/** R2: a note may sit as far below a photo as the photo is tall. */
const NOTE_REACH = 1
/** R2: at least this share of the note's width lies under the photo. */
const NOTE_SHARE_UNDER = 0.75
/** R2: the note is no wider than this many times the photo. */
const NOTE_WIDTH_LIMIT = 1.25
/** R3: a text may sit as far below a row of photos as the photo is tall. */
const ROW_TEXT_REACH = 1
/** R3: at least this share of the photo's width lies over the text. */
const ROW_SHARE_OVER = 0.5

/** A thing being ordered, as the rules see it. */
interface Card {
  id: string
  kind: 'frame' | 'image' | 'text'
  /** Its own upright box (R1); for an image, without its caption (point 3). */
  box: Rect
  /** Its place in the board's stored order: stacking order from the back (R6). */
  stored: number
}

/** What R2 and R3 put together, or a card on its own (R1). */
interface Block {
  ids: string[]
  /** The box that holds every part of it (point 3). */
  box: Rect
  /** A photo's block takes the photo's place; a row takes that of its image furthest back. */
  stored: number
}

const union = (a: Rect, b: Rect): Rect => ({
  left: Math.min(a.left, b.left),
  top: Math.min(a.top, b.top),
  right: Math.max(a.right, b.right),
  bottom: Math.max(a.bottom, b.bottom),
})

const widthOf = (r: Rect) => r.right - r.left
const heightOf = (r: Rect) => r.bottom - r.top
/** How much of their widths two boxes share. */
const sharedWidth = (a: Rect, b: Rect) => Math.min(a.right, b.right) - Math.max(a.left, b.left)
/** How far the top of `text` is below the bottom of `image`; negative when it starts above it. */
const gapUnder = (text: Card, image: Card) => text.box.top - image.box.bottom

/** The first of `list` by `distance`, then left edge, then stored order (point 5). */
function nearest(list: readonly Card[], distance: (c: Card) => number): Card {
  let best = list[0]!
  for (const c of list.slice(1)) {
    const d = distance(c) - distance(best) || c.box.left - best.box.left || c.stored - best.stored
    if (d < 0) best = c
  }
  return best
}

/**
 * R4 and R6: the block with the highest top edge starts a row (ties: left edge, then stored order);
 * every block whose middle is level with it, edges counted in, joins; the row is read from the left
 * (ties: top edge, then stored order); then the same again with what is left.
 */
function inRows(blocks: readonly Block[]): Block[] {
  const rest = [...blocks].sort((a, b) => a.box.top - b.box.top || a.box.left - b.box.left || a.stored - b.stored)
  const out: Block[] = []
  while (rest.length > 0) {
    const seed = rest[0]!
    const row: Block[] = []
    for (let i = rest.length - 1; i >= 0; i--) {
      const b = rest[i]!
      const middle = (b.box.top + b.box.bottom) / 2
      if (b === seed || (middle >= seed.box.top && middle <= seed.box.bottom)) {
        row.push(b)
        rest.splice(i, 1)
      }
    }
    row.sort((a, b) => a.box.left - b.box.left || a.box.top - b.box.top || a.stored - b.stored)
    out.push(...row)
  }
  return out
}

export function readingOrderOf(doc: BoardDoc): ReadingOrder {
  const records = new Map<string, { record: FrameRecord | ObjectRecord; stored: number }>()
  for (const [stored, record] of doc.frames.entries()) if (!records.has(record.id)) records.set(record.id, { record, stored })
  for (const [i, record] of doc.objects.entries()) if (!records.has(record.id)) records.set(record.id, { record, stored: doc.frames.length + i })

  // An image's caption is the first text that names it (R7), as `readingItems` decides.
  // A video is read like a picture: it takes a caption and is placed like one.
  const images = new Set(doc.objects.flatMap((o) => (o.type === 'image' || o.type === 'video' ? [o.id] : [])))
  const captionOf = new Map<string, ObjectRecord>()
  for (const o of doc.objects) {
    if (o.type === 'text' && o.captionOf !== undefined && images.has(o.captionOf) && !captionOf.has(o.captionOf)) captionOf.set(o.captionOf, o)
  }

  return (ids) => {
    const given = [...new Set(ids)]
    const cards: Card[] = []
    const unknown: string[] = []
    for (const id of given) {
      const found = records.get(id)
      if (!found) {
        unknown.push(id)
        continue
      }
      const { record, stored } = found
      const kind = 'type' in record ? (record.type === 'video' ? 'image' : record.type) : 'frame'
      cards.push({ id, kind, box: boxOf(record, doc), stored })
    }
    cards.sort((a, b) => a.stored - b.stored)

    // R1: every card is a block. An image's caption is not handed in (it is written straight after
    // the image), but its box is part of the image's block.
    const blocks = new Map<string, Block>()
    for (const c of cards) {
      const caption = c.kind === 'image' ? captionOf.get(c.id) : undefined
      blocks.set(c.id, { ids: [c.id], box: caption ? union(c.box, boxOf(caption, doc)) : c.box, stored: c.stored })
    }
    const photos = cards.filter((c) => c.kind === 'image')
    const texts = cards.filter((c) => c.kind === 'text')
    const blockOf = (c: Card) => blocks.get(c.id)!
    const takeInto = (block: Block, text: Card) => {
      block.ids.push(text.id)
      block.box = union(block.box, text.box)
      blocks.delete(text.id)
    }

    // R2: each text names the nearest photo it sits under; each photo takes the nearest text that names it.
    const named = new Map<Card, Card[]>()
    for (const t of texts) {
      const under = photos.filter((p) => {
        const gap = gapUnder(t, p)
        return gap >= 0 && gap <= NOTE_REACH * heightOf(p.box) && sharedWidth(t.box, p.box) >= NOTE_SHARE_UNDER * widthOf(t.box) && widthOf(t.box) <= NOTE_WIDTH_LIMIT * widthOf(p.box)
      })
      if (under.length === 0) continue
      const photo = nearest(under, (p) => gapUnder(t, p))
      named.set(photo, [...(named.get(photo) ?? []), t])
    }
    const taken = new Set<Card>()
    for (const [photo, namers] of named) {
      const note = nearest(namers, (t) => gapUnder(t, photo))
      takeInto(blockOf(photo), note)
      taken.add(note)
    }

    // R3: texts from the top down; each takes the row of photos it is under, a photo joining one row at most.
    const inARow = new Set<Card>()
    const free = texts.filter((t) => !taken.has(t)).sort((a, b) => a.box.top - b.box.top || a.box.left - b.box.left || a.stored - b.stored)
    for (const t of free) {
      const over = photos.filter((p) => {
        if (inARow.has(p)) return false
        const gap = gapUnder(t, p)
        return gap >= 0 && gap <= ROW_TEXT_REACH * heightOf(p.box) && sharedWidth(t.box, p.box) >= ROW_SHARE_OVER * widthOf(p.box)
      })
      if (over.length < 2) continue
      const first = nearest(over, (p) => gapUnder(t, p))
      const row = over.filter((p) => Math.min(p.box.bottom, first.box.bottom) - Math.max(p.box.top, first.box.top) > 0)
      if (row.length < 2) continue
      const members = inRows(row.map(blockOf))
      const block: Block = {
        ids: members.flatMap((b) => b.ids),
        box: members.map((b) => b.box).reduce(union),
        stored: Math.min(...row.map((p) => p.stored)),
      }
      for (const p of row) {
        blocks.delete(p.id)
        inARow.add(p)
      }
      takeInto(block, t)
      blocks.set(row[0]!.id, block)
    }

    // R4: rows. Ids the board does not hold come last, as they were handed in (point 2).
    return [...inRows([...blocks.values()]).flatMap((b) => b.ids), ...unknown]
  }
}
