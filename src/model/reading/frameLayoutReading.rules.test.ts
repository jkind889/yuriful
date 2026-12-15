/**
 * Rule tests for Step 8b: reading order of layout frames (docs/agent-canvas-slice-8-plan.md,
 * rules Y3, Y33, M13 and decision 6). Written before the implementation.
 */
import { describe, expect, it } from 'vitest'
import type { FrameLayout } from '../frameLayout.ts'
import type { FrameRecord } from '../types.ts'
import { boardToMarkdown, readingItems } from './boardToMarkdown.ts'
import type { ReadingItem } from './boardToMarkdown.ts'
import { readingOrderOf } from './order.ts'
import {
  generateSeededBoard,
  makeCaption,
  makeDoc,
  makeFrame,
  makeImage,
  makeText,
  reverseGivenOrder,
} from './reading.testkit.ts'
import { partOf } from './readingViews.ts'

type LayoutFrameRec = FrameRecord & { layout?: FrameLayout; columns?: number }

const FILE = 'Layout.board.jsonl'
const IMAGES = new Map<string, string | null>([
  ['a1', 'cover-a1.png'],
  ['a2', 'back-a2.png'],
  ['a3', 'detail-a3.png'],
])

const layoutFrame = (id: string, patch: Partial<LayoutFrameRec> = {}): LayoutFrameRec =>
  makeFrame(id, patch as Partial<FrameRecord>) as LayoutFrameRec

/** Ids of every text, image and caption item under a given frame (null = loose). */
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

// ---- Pin today's behaviour: Freeform frames read by position (must pass now) ---------------

describe('Freeform reading order (pinned today, unchanged by Step 8b)', () => {
  it('Y33/Freeform: a freeform frame reads its cards by position, not stored order', () => {
    // Stored order is bottom-right, top-right, top-left; positional reading order is top-left, top-right, bottom-right.
    const doc = makeDoc({
      title: 'Freeform spread',
      frames: [makeFrame('f-free', { name: 'Freeform', left: 0, top: 0, width: 640, height: 480 })],
      objects: [
        makeText('bottom', 'Bottom note', { frameId: 'f-free', left: 40, top: 320, width: 200, drawnHeight: 40 }),
        makeText('top-right', 'Top right note', { frameId: 'f-free', left: 320, top: 20, width: 200, drawnHeight: 40 }),
        makeText('top-left', 'Top left note', { frameId: 'f-free', left: 20, top: 20, width: 200, drawnHeight: 40 }),
      ],
    })
    const order = readingOrderOf(doc)
    const items = readingItems(doc, order)
    expect(cardIdsUnder(items, 'f-free')).toEqual(['top-left', 'top-right', 'bottom'])

    const md = boardToMarkdown(doc, { file: FILE, imageFiles: IMAGES, order })
    expect(md).toBe([
      '<!-- Written by Yuriful from "Layout.board.jsonl". Changes made to this file are not read. -->',
      '',
      '# Freeform spread',
      '',
      '## Freeform',
      '^f-free',
      '',
      'Top left note',
      '^top-left',
      '',
      'Top right note',
      '^top-right',
      '',
      'Bottom note',
      '^bottom',
      '',
    ].join('\n'))
  })

  it('Y33/Freeform: 50 seeded boards with no layout frames call order for every frame exactly as today', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const { doc, file, imageFiles } = generateSeededBoard(seed)
      const order = readingOrderOf(doc)
      const items = readingItems(doc, order)
      for (const frame of doc.frames) {
        const captions = new Set(doc.objects.filter((o) => o.type === 'text' && o.captionOf).map((o) => o.id))
        const rawIds = doc.objects.filter((o) => o.frameId === frame.id && !captions.has(o.id)).map((o) => o.id)
        const expected = order(rawIds)
        const actualNonCaption = items.flatMap((it) =>
          it.frame?.id !== frame.id ? [] : it.kind === 'text' ? [it.text.id] : it.kind === 'image' ? [it.image.id] : [],
        )
        expect(actualNonCaption, `seed=${seed} frame=${frame.id}`).toEqual(expected)
      }
      expect(boardToMarkdown(doc, { file, imageFiles, order })).toContain(`# ${doc.title}`)
    }
  })
})

// ---- Y33 & Decision 6: Column (and Rows/Grid) read in stored order -------------------------

describe('Y33, decision 6: Column, Rows and Grid frames read in stored order', () => {
  it('Y33: readingItems and boardToMarkdown read a Column frame in stored order even when positions disagree', () => {
    // Stored order: [first, second, third], while their coordinates would sort as [third, second, first] by position.
    const doc = makeDoc({
      title: 'Column board',
      frames: [layoutFrame('f-col', { name: 'Stack', left: 0, top: 0, width: 400, height: 600, layout: 'column' })],
      objects: [
        makeText('first', 'Stored first', { frameId: 'f-col', left: 16, top: 400, width: 368, drawnHeight: 40 }),
        makeText('second', 'Stored second', { frameId: 'f-col', left: 16, top: 200, width: 368, drawnHeight: 40 }),
        makeText('third', 'Stored third', { frameId: 'f-col', left: 16, top: 20, width: 368, drawnHeight: 40 }),
      ],
    })
    const posOrder = readingOrderOf(doc)

    // With positional readingOrderOf: still stored order!
    expect(cardIdsUnder(readingItems(doc, posOrder), 'f-col')).toEqual(['first', 'second', 'third'])

    // Even with an adversarial reverse order function: still stored order!
    expect(cardIdsUnder(readingItems(doc, reverseGivenOrder), 'f-col')).toEqual(['first', 'second', 'third'])

    const md = boardToMarkdown(doc, { file: FILE, imageFiles: IMAGES, order: posOrder })
    expect(md.indexOf('^first')).toBeLessThan(md.indexOf('^second'))
    expect(md.indexOf('^second')).toBeLessThan(md.indexOf('^third'))

    const part = partOf(doc, 'f-col', { file: FILE, imageFiles: IMAGES, order: posOrder })
    expect(part.found).toBe(true)
    if (part.found) {
      expect(part.markdown.indexOf('^first')).toBeLessThan(part.markdown.indexOf('^second'))
      expect(part.markdown.indexOf('^second')).toBeLessThan(part.markdown.indexOf('^third'))
    }
  })

  it('Y33, Y3: in a Column frame an attached caption stays paired right after its image regardless of where it sits in objects', () => {
    // Caption is stored before its image in doc.objects; image is stored second after 'intro'.
    const doc = makeDoc({
      title: 'Captioned column',
      frames: [layoutFrame('f-col', { name: 'Sleeve', left: 0, top: 0, width: 400, height: 600, layout: 'column' })],
      objects: [
        makeCaption('cap-1', 'img-1', 'Front sleeve caption', { frameId: 'f-col', left: 16, top: 500, width: 368 }),
        makeText('intro', 'Intro note', { frameId: 'f-col', left: 16, top: 300, width: 368, drawnHeight: 40 }),
        makeImage('img-1', { assetId: 'a1', frameId: 'f-col', left: 16, top: 20, sourceWidth: 200, sourceHeight: 100 }),
        makeText('outro', 'Closing note', { frameId: 'f-col', left: 16, top: 150, width: 368, drawnHeight: 40 }),
      ],
    })
    const items = readingItems(doc, readingOrderOf(doc))
    expect(cardIdsUnder(items, 'f-col')).toEqual(['intro', 'img-1', 'cap-1', 'outro'])
  })

  it('Y33, M13: Rows and Grid frames also read in stored order', () => {
    for (const layout of ['rows', 'grid'] as const) {
      const doc = makeDoc({
        title: `${layout} board`,
        frames: [layoutFrame('f1', { name: 'Spread', left: 0, top: 0, width: 500, height: 400, layout })],
        objects: [
          makeText('c1', 'First', { frameId: 'f1', left: 300, top: 250, width: 120, drawnHeight: 40 }),
          makeText('c2', 'Second', { frameId: 'f1', left: 20, top: 20, width: 120, drawnHeight: 40 }),
          makeText('c3', 'Third', { frameId: 'f1', left: 160, top: 20, width: 120, drawnHeight: 40 }),
        ],
      })
      expect(cardIdsUnder(readingItems(doc, readingOrderOf(doc)), 'f1'), layout).toEqual(['c1', 'c2', 'c3'])
      expect(cardIdsUnder(readingItems(doc, reverseGivenOrder), 'f1'), `${layout} reverse`).toEqual(['c1', 'c2', 'c3'])
    }
  })
})

// ---- M13: Masonry frames read by position (replaces Y33 for masonry) -----------------------

describe('M13: Masonry frames read by position, like freeform frames', () => {
  it('M13: readingItems and boardToMarkdown read a Masonry frame by position, not stored order', () => {
    // Three columns: stored order is [col2-top, col0-bottom, col1-top, col0-top].
    // Visual position order (rows, left to right): [col0-top, col1-top, col2-top, col0-bottom].
    const doc = makeDoc({
      title: 'Masonry board',
      frames: [layoutFrame('f-mas', { name: 'Mood', left: 0, top: 0, width: 640, height: 500, layout: 'masonry', columns: 3 })],
      objects: [
        makeText('col2-top', 'Right top', { frameId: 'f-mas', left: 424, top: 16, width: 192, drawnHeight: 80 }),
        makeText('col0-bot', 'Left bottom', { frameId: 'f-mas', left: 16, top: 140, width: 192, drawnHeight: 80 }),
        makeText('col1-top', 'Mid top', { frameId: 'f-mas', left: 220, top: 16, width: 192, drawnHeight: 80 }),
        makeText('col0-top', 'Left top', { frameId: 'f-mas', left: 16, top: 16, width: 192, drawnHeight: 80 }),
      ],
    })
    const order = readingOrderOf(doc)
    expect(cardIdsUnder(readingItems(doc, order), 'f-mas')).toEqual(['col0-top', 'col1-top', 'col2-top', 'col0-bot'])

    const md = boardToMarkdown(doc, { file: FILE, imageFiles: IMAGES, order })
    expect(md.indexOf('^col0-top')).toBeLessThan(md.indexOf('^col1-top'))
    expect(md.indexOf('^col1-top')).toBeLessThan(md.indexOf('^col2-top'))
    expect(md.indexOf('^col2-top')).toBeLessThan(md.indexOf('^col0-bot'))
  })

  it('Y33, M13: mixed board with Freeform, Column, Masonry frames and loose cards uses the right order for each', () => {
    // Frames themselves sit right-to-left in doc.frames so readingOrderOf puts f-col first, then f-mas, then f-free.
    const doc = makeDoc({
      title: 'Mixed board',
      frames: [
        layoutFrame('f-free', { name: 'Free', left: 1200, top: 0, width: 400, height: 400 }),
        layoutFrame('f-mas', { name: 'Masonry', left: 600, top: 0, width: 500, height: 400, layout: 'masonry', columns: 2 }),
        layoutFrame('f-col', { name: 'Column', left: 0, top: 0, width: 400, height: 400, layout: 'column' }),
      ],
      objects: [
        // Column frame: stored order [col-1, col-2], geometric order [col-2, col-1]
        makeText('col-1', 'Col 1', { frameId: 'f-col', left: 16, top: 240, width: 368, drawnHeight: 40 }),
        makeText('col-2', 'Col 2', { frameId: 'f-col', left: 16, top: 20, width: 368, drawnHeight: 40 }),
        // Masonry frame: stored order [mas-right, mas-left], geometric order [mas-left, mas-right]
        makeText('mas-right', 'Mas R', { frameId: 'f-mas', left: 860, top: 20, width: 200, drawnHeight: 60 }),
        makeText('mas-left', 'Mas L', { frameId: 'f-mas', left: 620, top: 20, width: 200, drawnHeight: 60 }),
        // Freeform frame: stored order [free-bot, free-top], geometric order [free-top, free-bot]
        makeText('free-bot', 'Free B', { frameId: 'f-free', left: 1220, top: 220, width: 200, drawnHeight: 40 }),
        makeText('free-top', 'Free T', { frameId: 'f-free', left: 1220, top: 20, width: 200, drawnHeight: 40 }),
        // Loose cards: stored order [loose-right, loose-left], geometric order [loose-left, loose-right]
        makeText('loose-right', 'Loose R', { left: 400, top: 600, width: 180, drawnHeight: 40 }),
        makeText('loose-left', 'Loose L', { left: 40, top: 600, width: 180, drawnHeight: 40 }),
      ],
    })
    const order = readingOrderOf(doc)
    const items = readingItems(doc, order)

    // Frames ordered by position
    expect(items.filter((i) => i.kind === 'frame').map((i) => i.frame.id)).toEqual(['f-col', 'f-mas', 'f-free'])
    // Column frame: stored order
    expect(cardIdsUnder(items, 'f-col')).toEqual(['col-1', 'col-2'])
    // Masonry frame: positional order
    expect(cardIdsUnder(items, 'f-mas')).toEqual(['mas-left', 'mas-right'])
    // Freeform frame: positional order
    expect(cardIdsUnder(items, 'f-free')).toEqual(['free-top', 'free-bot'])
    // Loose cards: positional order
    expect(cardIdsUnder(items, null)).toEqual(['loose-left', 'loose-right'])
  })
})
