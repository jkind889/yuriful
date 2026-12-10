/**
 * One board that the reading order of R1 to R6 (docs/agent-canvas-slice-4-plan.md) and the stand-in
 * it replaced (top edge, then left edge) read differently, in three ways, and that the order the
 * board stores its records in reads differently again. Used by the tests that hold that the command
 * (`read`, `outline`, `find`) and the file written beside a board at a save follow the order, not
 * only `order.rules.test.ts`.
 *
 * Every box is exact (stored sizes, no rotation, scale 1), as `ORDER_BOARD_CARDS` lists them.
 *
 *   Frames (R5, rows on their own boxes):
 *     “Sleeves” fr-left    0,40   600 × 400      “Scans” fr-right  700,0  400 × 400   (a little higher)
 *     “Notes”   fr-below   0,600  400 × 300
 *     rows:          Sleeves, Scans, Notes
 *     top then left: Scans, Sleeves, Notes
 *     as stored:     Notes, Scans, Sleeves
 *
 *   In “Sleeves” (R2, a note under a photo stays with it; R4, the second photo is level):
 *     im-a 20,60 200 × 150      im-b 300,60 200 × 150
 *     tx-a 20,220 180 × 40 (under im-a)
 *     rows:          im-a, tx-a, im-b
 *     top then left: im-a, im-b, tx-a
 *     as stored:     im-b, tx-a, im-a
 *
 *   In no frame, the same arrangement lower down:
 *     im-c 0,1000 200 × 150     im-d 300,1000 200 × 150
 *     tx-c 0,1160 180 × 40 (under im-c)
 *     rows:          im-c, tx-c, im-d
 *     top then left: im-c, im-d, tx-c
 *     as stored:     im-d, tx-c, im-c
 *
 * Every image's name and every text holds the word “grain”, so `find grain` hits every card.
 */
import type { BoardDoc } from '../types.ts'
import type { CardSpec } from './order.testkit.ts'
import { makeDoc, makeFrame, makeImage, makeText } from './reading.testkit.ts'

export const ORDER_BOARD_TITLE = 'Grain study'
export const ORDER_BOARD_FILE = 'Grain study.board.jsonl'

/** The images' originals, as the vault stores them: id, the name each came in with, and type. */
export const ORDER_BOARD_ASSETS = [
  { id: 'aaaa0001aaaa0001aaaa0001aaaa0001', name: 'grain-sleeve-front.png', type: 'image/png' },
  { id: 'bbbb0002bbbb0002bbbb0002bbbb0002', name: 'grain-back-print.png', type: 'image/png' },
  { id: 'cccc0003cccc0003cccc0003cccc0003', name: 'grain-poster.png', type: 'image/png' },
  { id: 'dddd0004dddd0004dddd0004dddd0004', name: 'grain-ticket.png', type: 'image/png' },
] as const

const [A, B, C, D] = ORDER_BOARD_ASSETS

/** The boxes every card is drawn in, for `assertExactBoxes`. */
export const ORDER_BOARD_CARDS: readonly CardSpec[] = [
  { id: 'im-a', kind: 'image', left: 20, top: 60, width: 200, height: 150, frameId: 'fr-left' },
  { id: 'tx-a', kind: 'text', left: 20, top: 220, width: 180, height: 40, frameId: 'fr-left' },
  { id: 'im-b', kind: 'image', left: 300, top: 60, width: 200, height: 150, frameId: 'fr-left' },
  { id: 'tx-right', kind: 'text', left: 720, top: 20, width: 240, height: 40, frameId: 'fr-right' },
  { id: 'tx-below', kind: 'text', left: 20, top: 620, width: 240, height: 40, frameId: 'fr-below' },
  { id: 'im-c', kind: 'image', left: 0, top: 1000, width: 200, height: 150 },
  { id: 'tx-c', kind: 'text', left: 0, top: 1160, width: 180, height: 40 },
  { id: 'im-d', kind: 'image', left: 300, top: 1000, width: 200, height: 150 },
]

/** The board, its frames and cards stored in an order that is neither the reading order nor top-then-left. */
export function orderBoardDoc(): BoardDoc {
  const photo = (id: string, assetId: string, left: number, top: number, frameId?: string) =>
    makeImage(id, { assetId, left, top, sourceWidth: 200, sourceHeight: 150, ...(frameId !== undefined && { frameId }) })
  const note = (id: string, text: string, left: number, top: number, width: number, frameId?: string) =>
    makeText(id, text, { left, top, width, drawnHeight: 40, ...(frameId !== undefined && { frameId }) })
  return makeDoc({
    title: ORDER_BOARD_TITLE,
    frames: [
      makeFrame('fr-below', { name: 'Notes', left: 0, top: 600, width: 400, height: 300 }),
      makeFrame('fr-right', { name: 'Scans', left: 700, top: 0, width: 400, height: 400 }),
      makeFrame('fr-left', { name: 'Sleeves', left: 0, top: 40, width: 600, height: 400 }),
    ],
    objects: [
      note('tx-below', 'Matte grain, no gloss', 20, 620, 240, 'fr-below'),
      photo('im-d', D.id, 300, 1000),
      note('tx-c', 'Poster grain, coarser than the sleeve', 0, 1160, 180),
      photo('im-c', C.id, 0, 1000),
      note('tx-right', 'Grain left visible in the scan', 720, 20, 240, 'fr-right'),
      photo('im-b', B.id, 300, 60, 'fr-left'),
      note('tx-a', 'Grain on the front, warm under the lamp', 20, 220, 180, 'fr-left'),
      photo('im-a', A.id, 20, 60, 'fr-left'),
    ],
  })
}
