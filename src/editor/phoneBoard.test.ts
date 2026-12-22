import { describe, expect, it } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { FrameDestination } from '../model/frameDestinations.ts'
import type { BoardDoc, Viewport } from '../model/types.ts'
import type { Point } from '../model/viewport.ts'
import { createPhoneBoard } from './phoneBoard.ts'
import type { DrawnItem } from './phoneBoard.ts'

const box = (left: number, top: number, width: number, height: number): Point[] => [
  { x: left, y: top }, { x: left + width, y: top }, { x: left + width, y: top + height }, { x: left, y: top + height },
]
const drawn: DrawnItem[] = [
  { id: 'water', frame: true, corners: box(0, 0, 400, 300) },
  { id: 'harbour', frame: false, corners: box(20, 20, 100, 80) },
  { id: 'words', frame: false, captionOf: 'harbour', corners: box(20, 108, 100, 20) },
  { id: 'under', frame: false, corners: box(200, 20, 100, 80) },
  { id: 'over', frame: false, corners: box(250, 60, 100, 80) },
  { id: 'loose', frame: false, corners: box(600, 0, 100, 100) },
  // A diamond: its upright box is far larger than it is.
  { id: 'turned', frame: false, corners: [{ x: 900, y: 0 }, { x: 1000, y: 100 }, { x: 900, y: 200 }, { x: 800, y: 100 }] },
]
const picture = (id: string, left: number, top: number, frameId?: string) => ({ type: 'image', id, assetId: `asset-${id}`, left, top, angle: 0, scaleX: 1, scaleY: 1, sourceWidth: 100, sourceHeight: 80, ...(frameId && { frameId }) })
const doc = {
  ...createEmptyDoc(),
  frames: [{ id: 'water', name: 'The water', left: 0, top: 0, width: 400, height: 300 }],
  objects: [
    picture('over', 250, 60, 'water'),
    picture('harbour', 20, 20, 'water'),
    { type: 'text', id: 'words', text: 'Harbour at six', captionOf: 'harbour', frameId: 'water', left: 20, top: 108, angle: 0, width: 100, fontSize: 12 },
    { type: 'text', id: 'loose', text: 'Loose words', left: 600, top: 0, angle: 0, width: 100, fontSize: 12 },
  ],
} as unknown as BoardDoc

function board(items = drawn, view: Viewport = { zoom: 1, panX: 0, panY: 0 }) {
  let now = view
  return createPhoneBoard({
    view: () => now,
    setView: (v) => (now = v),
    size: () => ({ width: 390, height: 844 }),
    drawn: () => items,
    frames: () => [{ id: 'water', name: 'The water', bounds: { left: 0, top: 0, right: 400, bottom: 300 } } as unknown as FrameDestination],
    doc: () => doc,
    assetFile: (id) => (id === 'asset-harbour' ? 'Harbour & light.jpg' : null),
  })
}

describe('what a tap is on', () => {
  it.each([
    ['a card in front of its frame', { x: 60, y: 60 }, { kind: 'card', id: 'harbour' }],
    ['a caption, which is its picture', { x: 60, y: 115 }, { kind: 'card', id: 'harbour' }],
    ['the front-most of two cards', { x: 280, y: 80 }, { kind: 'card', id: 'over' }],
    ['an empty part of a frame', { x: 60, y: 250 }, { kind: 'frame', id: 'water' }],
    ['just beside a loose card', { x: 592, y: 50 }, { kind: 'card', id: 'loose' }],
    ['a turned card', { x: 900, y: 100 }, { kind: 'card', id: 'turned' }],
    ['the empty corner beside a turned card', { x: 810, y: 10 }, null],
    ['nothing', { x: 500, y: 500 }, null],
  ])('%s', (_, at, hit) => expect(board().hitAt(at)).toEqual(hit))

  it('reaches the same distance on the screen at any zoom', () => {
    const small = board(drawn, { zoom: 0.1, panX: 0, panY: 0 })
    expect(small.hitAt({ x: 65, y: 18 })).toEqual({ kind: 'card', id: 'loose' })
    expect(small.hitAt({ x: 65, y: 26 })).toBeNull()
  })
})

describe('the cards with one', () => {
  it('are those of its frame in reading order, a caption with its picture', () => {
    const cards = board().cardsWith('over')
    expect(cards.map((c) => c.id)).toEqual(['harbour', 'over'])
    expect(cards[0]).toMatchObject({ kind: 'image', frameId: 'water', caption: 'Harbour at six', alt: 'Picture' })
  })
  it('are the loose ones for a loose card, and none for one that is gone', () => {
    expect(board().cardsWith('loose').map((c) => c.id)).toEqual(['loose'])
    expect(board().cardsWith('gone')).toEqual([])
  })
  it('have an address for a picture whose file is known', () => {
    const [harbour, over] = board().cardsWith('harbour')
    expect(harbour!.kind !== 'text' && board().pictureUrl(harbour!)).toBe('/api/assets/Harbour%20%26%20light.jpg')
    expect(over!.kind !== 'text' && board().pictureUrl(over!)).toBeNull()
  })
})

it('fits an empty board and a frame that is gone without failing', () => {
  const none = board([])
  expect(none.bounds()).toBeNull()
  expect(none.wholeView({ top: 60, right: 12, bottom: 12, left: 12 }).zoom).toBe(1)
  expect(none.frameView('gone', { top: 0, right: 0, bottom: 0, left: 0 })).toBeNull()
})
