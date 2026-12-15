/**
 * Rule tests for Step 8d reading (docs/agent-canvas-slice-8-plan.md, rules R1, R5, Y3, M13):
 * a Rows frame is read in its stored order across readingItems, boardToMarkdown and partOf,
 * keeping attached captions paired right after their pictures, and the reading form is unchanged
 * by any `scale` on its text cards or captions.
 */
import { describe, expect, it } from 'vitest'
import type { FrameRecord, TextRecord } from '../types.ts'
import { boardToMarkdown, readingItems } from './boardToMarkdown.ts'
import type { ReadingItem } from './boardToMarkdown.ts'
import { readingOrderOf } from './order.ts'
import {
  makeCaption,
  makeDoc,
  makeFrame,
  makeImage,
  makeText,
  reverseGivenOrder,
} from './reading.testkit.ts'
import { partOf } from './readingViews.ts'

// Local type extensions until Step 8d adds `rowSize` to FrameRecord and `scale` to TextRecord.
type RowsFrameRec = FrameRecord & { rowSize?: 'small' | 'large' }
type ScaledTextRec = TextRecord & { scale?: number }

const withScale = (rec: TextRecord, scale: number): ScaledTextRec => ({ ...rec, scale })
const withRowSize = (rec: FrameRecord, rowSize: 'small' | 'large'): RowsFrameRec => ({ ...rec, rowSize })

const FILE = 'Rows.board.jsonl'
const IMAGES = new Map<string, string | null>([
  ['a1', 'sleeve-a1.png'],
  ['a2', 'back-a2.png'],
])

function cardIdsUnder(items: readonly ReadingItem[], frameId: string | null): string[] {
  const out: string[] = []
  for (const item of items) {
    if ((item.frame?.id ?? null) !== frameId) continue
    if (item.kind === 'text') out.push(item.text.id)
    else if (item.kind === 'image') out.push(item.image.id)
    else if (item.kind === 'caption') out.push(item.caption.id)
  }
  return out
}

describe('R1, R5, M13: a Rows frame is read in stored order and is unchanged by text scale', () => {
  it('R1, M13: readingItems, boardToMarkdown and partOf read a Rows frame in stored order even when positions disagree', () => {
    const doc = makeDoc({
      title: 'Rows board',
      frames: [withRowSize(makeFrame('f-rows', { name: 'Photo wall', left: 0, top: 0, width: 600, height: 500, layout: 'rows' }), 'large')],
      objects: [
        withScale(makeText('first', 'Stored first', { frameId: 'f-rows', left: 420, top: 340, width: 180, drawnHeight: 60 }), 1.5),
        makeImage('second', { assetId: 'a1', frameId: 'f-rows', left: 16, top: 16, sourceWidth: 200, sourceHeight: 120 }),
        withScale(makeText('third', 'Stored third', { frameId: 'f-rows', left: 220, top: 16, width: 180, drawnHeight: 60 }), 0.6),
      ],
    })
    const posOrder = readingOrderOf(doc)

    expect(cardIdsUnder(readingItems(doc, posOrder), 'f-rows')).toEqual(['first', 'second', 'third'])
    expect(cardIdsUnder(readingItems(doc, reverseGivenOrder), 'f-rows')).toEqual(['first', 'second', 'third'])

    const md = boardToMarkdown(doc, { file: FILE, imageFiles: IMAGES, order: posOrder })
    expect(md.indexOf('^first')).toBeLessThan(md.indexOf('^second'))
    expect(md.indexOf('^second')).toBeLessThan(md.indexOf('^third'))

    const part = partOf(doc, 'f-rows', { file: FILE, imageFiles: IMAGES, order: posOrder })
    expect(part.found).toBe(true)
    if (part.found) {
      expect(part.markdown.indexOf('^first')).toBeLessThan(part.markdown.indexOf('^second'))
      expect(part.markdown.indexOf('^second')).toBeLessThan(part.markdown.indexOf('^third'))
    }
  })

  it('R5: boardToMarkdown and partOf are byte-for-byte unchanged by any scale on text cards or captions', () => {
    const frame = makeFrame('f-rows', { name: 'Wall', left: 0, top: 0, width: 600, height: 500, layout: 'rows' })
    const unscaledObjects = [
      makeText('t1', 'First tile note\nSecond line', { frameId: 'f-rows', left: 16, top: 16, width: 200, fontSize: 16, drawnHeight: 50 }),
      makeImage('p1', { assetId: 'a1', frameId: 'f-rows', left: 228, top: 16, sourceWidth: 200, sourceHeight: 150 }),
      makeCaption('c1', 'p1', 'Under the sleeve', { frameId: 'f-rows', left: 228, top: 172, width: 200, fontSize: 14, drawnHeight: 24 }),
      makeText('t2', 'Last row solo note', { frameId: 'f-rows', left: 16, top: 220, width: 180, fontSize: 18, drawnHeight: 40 }),
    ]
    const scaledObjects = [
      withScale(unscaledObjects[0] as TextRecord, 0.55),
      unscaledObjects[1]!,
      withScale(unscaledObjects[2] as TextRecord, 1.35),
      withScale(unscaledObjects[3] as TextRecord, 3.15),
    ]

    const docUnscaled = makeDoc({ title: 'Scale check', frames: [frame], objects: unscaledObjects })
    const docScaled = makeDoc({ title: 'Scale check', frames: [frame], objects: scaledObjects })

    const opts = (d: typeof docUnscaled) => ({ file: FILE, imageFiles: IMAGES, order: readingOrderOf(d) })
    expect(boardToMarkdown(docScaled, opts(docScaled))).toBe(boardToMarkdown(docUnscaled, opts(docUnscaled)))

    const partUnscaled = partOf(docUnscaled, 'f-rows', opts(docUnscaled))
    const partScaled = partOf(docScaled, 'f-rows', opts(docScaled))
    expect(partScaled).toEqual(partUnscaled)
  })

  it('R1, Y3: in a Rows frame an attached caption stays paired right after its picture regardless of where it sits in objects', () => {
    const doc = makeDoc({
      title: 'Captioned rows',
      frames: [makeFrame('f-rows', { name: 'Wall', left: 0, top: 0, width: 600, height: 500, layout: 'rows' })],
      objects: [
        withScale(makeCaption('cap-1', 'img-1', 'Front cover caption', { frameId: 'f-rows', left: 16, top: 400, width: 180 }), 1.2),
        withScale(makeText('intro', 'Opening note', { frameId: 'f-rows', left: 16, top: 16, width: 180, drawnHeight: 40 }), 1.6),
        makeImage('img-1', { assetId: 'a1', frameId: 'f-rows', left: 220, top: 16, sourceWidth: 160, sourceHeight: 160 }),
        makeImage('img-2', { assetId: 'a2', frameId: 'f-rows', left: 400, top: 16, sourceWidth: 200, sourceHeight: 100 }),
      ],
    })
    const items = readingItems(doc, readingOrderOf(doc))
    expect(cardIdsUnder(items, 'f-rows')).toEqual(['intro', 'img-1', 'cap-1', 'img-2'])
  })
})
