/**
 * Rule tests for Step 8c-2, rule E7 (docs/agent-canvas-slice-8-plan.md, rules E7, Y3 and M13):
 * a Grid frame is read in its stored order across readingItems, boardToMarkdown and partOf,
 * keeping attached captions paired right after their pictures.
 */
import { describe, expect, it } from 'vitest'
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

const FILE = 'Grid.board.jsonl'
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

describe('E7: a Grid frame is read in its stored order', () => {
  it('E7: readingItems, boardToMarkdown and partOf read a Grid frame in stored order even when positions disagree', () => {
    const doc = makeDoc({
      title: 'Grid board',
      frames: [makeFrame('f-grid', { name: 'Contact sheet', left: 0, top: 0, width: 506, height: 500, layout: 'grid', columns: 3 })],
      objects: [
        makeText('first', 'Stored first', { frameId: 'f-grid', left: 340, top: 340, width: 150, drawnHeight: 40 }),
        makeImage('second', { assetId: 'a1', frameId: 'f-grid', left: 16, top: 16, sourceWidth: 150, sourceHeight: 150, span: 2 }),
        makeText('third', 'Stored third', { frameId: 'f-grid', left: 178, top: 16, width: 150, drawnHeight: 40 }),
      ],
    })
    const posOrder = readingOrderOf(doc)

    expect(cardIdsUnder(readingItems(doc, posOrder), 'f-grid')).toEqual(['first', 'second', 'third'])
    expect(cardIdsUnder(readingItems(doc, reverseGivenOrder), 'f-grid')).toEqual(['first', 'second', 'third'])

    const md = boardToMarkdown(doc, { file: FILE, imageFiles: IMAGES, order: posOrder })
    expect(md.indexOf('^first')).toBeLessThan(md.indexOf('^second'))
    expect(md.indexOf('^second')).toBeLessThan(md.indexOf('^third'))

    const part = partOf(doc, 'f-grid', { file: FILE, imageFiles: IMAGES, order: posOrder })
    expect(part.found).toBe(true)
    if (part.found) {
      expect(part.markdown.indexOf('^first')).toBeLessThan(part.markdown.indexOf('^second'))
      expect(part.markdown.indexOf('^second')).toBeLessThan(part.markdown.indexOf('^third'))
    }
  })

  it('E7, Y3: in a Grid frame an attached caption stays paired right after its image regardless of where it sits in objects', () => {
    const doc = makeDoc({
      title: 'Captioned grid',
      frames: [makeFrame('f-grid', { name: 'Sheet', left: 0, top: 0, width: 506, height: 500, layout: 'grid', columns: 3 })],
      objects: [
        makeCaption('cap-1', 'img-1', 'Front cover caption', { frameId: 'f-grid', left: 16, top: 400, width: 150 }),
        makeText('intro', 'Row 0 col 0', { frameId: 'f-grid', left: 16, top: 16, width: 150, drawnHeight: 40 }),
        makeImage('img-1', { assetId: 'a1', frameId: 'f-grid', left: 178, top: 16, sourceWidth: 150, sourceHeight: 150 }),
        makeImage('img-2', { assetId: 'a2', frameId: 'f-grid', left: 340, top: 16, sourceWidth: 150, sourceHeight: 100 }),
      ],
    })
    const items = readingItems(doc, readingOrderOf(doc))
    expect(cardIdsUnder(items, 'f-grid')).toEqual(['intro', 'img-1', 'cap-1', 'img-2'])
  })
})
