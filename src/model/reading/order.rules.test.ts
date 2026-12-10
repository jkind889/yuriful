import { describe, expect, it } from 'vitest'
import { BUILTIN_APPEARANCES } from '../appearance.ts'
import { boxOf, oneLineHeight } from '../sizes.ts'
import { boardToMarkdown, readingItems } from './boardToMarkdown.ts'
import { readingOrderOf } from './order.ts'
import {
  assertExactBoxes, buildBoard, cardIdsFromReadingItems, createOrderRng,
  generateOrderSeededBoard, nonCaptionIds, orderGroup, seededShuffle,
} from './order.testkit.ts'
import type { CardSpec } from './order.testkit.ts'
import { anchorOf, deepFreeze, makeFrame, standaloneAnchors } from './reading.testkit.ts'

// ---- 1. The 25 worked frames from the plan (point 8) ---------------------------------------

interface WorkedFrame {
  label: string
  title: string
  pickedByOwner: boolean
  cards: readonly CardSpec[]
  /** Expected order of every card including captions (as in the plan's table). */
  read: readonly string[]
}

const WORKED_FRAMES: readonly WorkedFrame[] = [
  {
    label: 'First, 1',
    title: 'Three sleeve photos in a row, each with its caption attached',
    pickedByOwner: true,
    cards: [
      { id: 'A', kind: 'image', left: 20, top: 20, width: 200, height: 150 },
      { id: 'B', kind: 'image', left: 250, top: 20, width: 200, height: 150 },
      { id: 'C', kind: 'image', left: 480, top: 20, width: 200, height: 150 },
      { id: 'cap A', kind: 'caption', captionOf: 'A', left: 20, top: 176, width: 200, height: 34 },
      { id: 'cap B', kind: 'caption', captionOf: 'B', left: 250, top: 176, width: 200, height: 34 },
      { id: 'cap C', kind: 'caption', captionOf: 'C', left: 480, top: 176, width: 200, height: 34 },
    ],
    read: ['A', 'cap A', 'B', 'cap B', 'C', 'cap C'],
  },
  {
    label: 'First, 2',
    title: 'Three photos, a loose note under each, the three stacks set well apart',
    pickedByOwner: true,
    cards: [
      { id: 'A', kind: 'image', left: 20, top: 20, width: 200, height: 150 },
      { id: 'B', kind: 'image', left: 280, top: 20, width: 200, height: 150 },
      { id: 'C', kind: 'image', left: 540, top: 20, width: 200, height: 150 },
      { id: 'note a', kind: 'text', left: 20, top: 194, width: 200, height: 46 },
      { id: 'note b', kind: 'text', left: 280, top: 194, width: 200, height: 46 },
      { id: 'note c', kind: 'text', left: 540, top: 194, width: 200, height: 46 },
    ],
    read: ['A', 'note a', 'B', 'note b', 'C', 'note c'],
  },
  {
    label: 'First, 3',
    title: 'The same, but the photos packed tight and the notes set well below',
    pickedByOwner: true,
    cards: [
      { id: 'A', kind: 'image', left: 20, top: 20, width: 200, height: 150 },
      { id: 'B', kind: 'image', left: 230, top: 20, width: 200, height: 150 },
      { id: 'C', kind: 'image', left: 440, top: 20, width: 200, height: 150 },
      { id: 'note a', kind: 'text', left: 20, top: 210, width: 200, height: 46 },
      { id: 'note b', kind: 'text', left: 230, top: 210, width: 200, height: 46 },
      { id: 'note c', kind: 'text', left: 440, top: 210, width: 200, height: 46 },
    ],
    read: ['A', 'note a', 'B', 'note b', 'C', 'note c'],
  },
  {
    label: 'First, 4',
    title: 'A three-by-three grid of photos, evenly spaced',
    pickedByOwner: false,
    cards: [
      { id: '1', kind: 'image', left: 20, top: 20, width: 150, height: 110 },
      { id: '2', kind: 'image', left: 190, top: 20, width: 150, height: 110 },
      { id: '3', kind: 'image', left: 360, top: 20, width: 150, height: 110 },
      { id: '4', kind: 'image', left: 20, top: 150, width: 150, height: 110 },
      { id: '5', kind: 'image', left: 190, top: 150, width: 150, height: 110 },
      { id: '6', kind: 'image', left: 360, top: 150, width: 150, height: 110 },
      { id: '7', kind: 'image', left: 20, top: 280, width: 150, height: 110 },
      { id: '8', kind: 'image', left: 190, top: 280, width: 150, height: 110 },
      { id: '9', kind: 'image', left: 360, top: 280, width: 150, height: 110 },
    ],
    read: ['1', '2', '3', '4', '5', '6', '7', '8', '9'],
  },
  {
    label: 'First, 5',
    title: 'Two columns of notes of uneven heights',
    pickedByOwner: true,
    cards: [
      { id: 'L1', kind: 'text', left: 20, top: 20, width: 200, height: 100 },
      { id: 'L2', kind: 'text', left: 20, top: 136, width: 200, height: 144 },
      { id: 'L3', kind: 'text', left: 20, top: 296, width: 200, height: 84 },
      { id: 'R1', kind: 'text', left: 300, top: 20, width: 200, height: 180 },
      { id: 'R2', kind: 'text', left: 300, top: 216, width: 200, height: 164 },
    ],
    read: ['L1', 'R1', 'L2', 'L3', 'R2'],
  },
  {
    label: 'First, 6',
    title: 'Two columns of notes whose rows line up, with a wide gutter between them',
    pickedByOwner: true,
    cards: [
      { id: 'L1', kind: 'text', left: 20, top: 20, width: 180, height: 90 },
      { id: 'L2', kind: 'text', left: 20, top: 130, width: 180, height: 90 },
      { id: 'L3', kind: 'text', left: 20, top: 240, width: 180, height: 90 },
      { id: 'R1', kind: 'text', left: 320, top: 20, width: 180, height: 90 },
      { id: 'R2', kind: 'text', left: 320, top: 130, width: 180, height: 90 },
      { id: 'R3', kind: 'text', left: 320, top: 240, width: 180, height: 90 },
    ],
    read: ['L1', 'R1', 'L2', 'R2', 'L3', 'R3'],
  },
  {
    label: 'First, 7',
    title: 'A title across the top, a column of photos and a column of notes below',
    pickedByOwner: true,
    cards: [
      { id: 'title', kind: 'text', left: 20, top: 20, width: 480, height: 40 },
      { id: 'P1', kind: 'image', left: 20, top: 120, width: 200, height: 150 },
      { id: 'P2', kind: 'image', left: 20, top: 290, width: 200, height: 150 },
      { id: 'n1', kind: 'text', left: 280, top: 120, width: 220, height: 80 },
      { id: 'n2', kind: 'text', left: 280, top: 220, width: 220, height: 100 },
      { id: 'n3', kind: 'text', left: 280, top: 340, width: 220, height: 100 },
    ],
    read: ['title', 'P1', 'n1', 'n2', 'P2', 'n3'],
  },
  {
    label: 'First, 8',
    title: 'One large image with three small notes stacked beside it',
    pickedByOwner: false,
    cards: [
      { id: 'hero', kind: 'image', left: 20, top: 20, width: 400, height: 400 },
      { id: 'n1', kind: 'text', left: 460, top: 20, width: 200, height: 110 },
      { id: 'n2', kind: 'text', left: 460, top: 150, width: 200, height: 120 },
      { id: 'n3', kind: 'text', left: 460, top: 290, width: 200, height: 130 },
    ],
    read: ['hero', 'n1', 'n2', 'n3'],
  },
  {
    label: 'First, 9',
    title: 'A collage: photos overlapping, with a note laid on one of them',
    pickedByOwner: false,
    cards: [
      { id: 'A', kind: 'image', left: 20, top: 20, width: 200, height: 150 },
      { id: 'B', kind: 'image', left: 180, top: 50, width: 200, height: 150 },
      { id: 'C', kind: 'image', left: 350, top: 30, width: 190, height: 140 },
      { id: 'D', kind: 'image', left: 60, top: 140, width: 220, height: 160 },
      { id: 'E', kind: 'image', left: 320, top: 190, width: 200, height: 150 },
      { id: 'note', kind: 'text', left: 400, top: 80, width: 120, height: 60 },
    ],
    read: ['A', 'B', 'C', 'note', 'D', 'E'],
  },
  {
    label: 'First, 10',
    title: 'A heading, a row of photos, a paragraph under them, and a note far off to the right',
    pickedByOwner: true,
    cards: [
      { id: 'heading', kind: 'text', left: 20, top: 20, width: 300, height: 40 },
      { id: 'P1', kind: 'image', left: 20, top: 90, width: 180, height: 150 },
      { id: 'P2', kind: 'image', left: 220, top: 90, width: 180, height: 150 },
      { id: 'P3', kind: 'image', left: 420, top: 90, width: 180, height: 150 },
      { id: 'paragraph', kind: 'text', left: 20, top: 270, width: 580, height: 80 },
      { id: 'side note', kind: 'text', left: 690, top: 140, width: 150, height: 80 },
    ],
    read: ['heading', 'P1', 'P2', 'P3', 'paragraph', 'side note'],
  },
  {
    label: 'Second, 1',
    title: 'Frame 7 again, with the notes close beside the photos',
    pickedByOwner: true,
    cards: [
      { id: 'title', kind: 'text', left: 20, top: 20, width: 450, height: 40 },
      { id: 'P1', kind: 'image', left: 20, top: 120, width: 200, height: 150 },
      { id: 'P2', kind: 'image', left: 20, top: 290, width: 200, height: 150 },
      { id: 'n1', kind: 'text', left: 250, top: 120, width: 220, height: 80 },
      { id: 'n2', kind: 'text', left: 250, top: 220, width: 220, height: 100 },
      { id: 'n3', kind: 'text', left: 250, top: 340, width: 220, height: 100 },
    ],
    read: ['title', 'P1', 'n1', 'n2', 'P2', 'n3'],
  },
  {
    label: 'Second, 2',
    title: 'The same, with the notes twice as far away as in frame 7',
    pickedByOwner: true,
    cards: [
      { id: 'title', kind: 'text', left: 20, top: 20, width: 540, height: 40 },
      { id: 'P1', kind: 'image', left: 20, top: 120, width: 200, height: 150 },
      { id: 'P2', kind: 'image', left: 20, top: 290, width: 200, height: 150 },
      { id: 'n1', kind: 'text', left: 340, top: 120, width: 220, height: 80 },
      { id: 'n2', kind: 'text', left: 340, top: 220, width: 220, height: 100 },
      { id: 'n3', kind: 'text', left: 340, top: 340, width: 220, height: 100 },
    ],
    read: ['title', 'P1', 'n1', 'n2', 'P2', 'n3'],
  },
  {
    label: 'Second, 3',
    title: 'The same, with the notes far across the frame',
    pickedByOwner: true,
    cards: [
      { id: 'title', kind: 'text', left: 20, top: 20, width: 660, height: 40 },
      { id: 'P1', kind: 'image', left: 20, top: 120, width: 200, height: 150 },
      { id: 'P2', kind: 'image', left: 20, top: 290, width: 200, height: 150 },
      { id: 'n1', kind: 'text', left: 460, top: 120, width: 220, height: 80 },
      { id: 'n2', kind: 'text', left: 460, top: 220, width: 220, height: 100 },
      { id: 'n3', kind: 'text', left: 460, top: 340, width: 220, height: 100 },
    ],
    read: ['title', 'P1', 'n1', 'n2', 'P2', 'n3'],
  },
  {
    label: 'Second, 4',
    title: 'A column of photos and a column of notes, one note level with each photo, a wide gutter between',
    pickedByOwner: true,
    cards: [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 180, height: 90 },
      { id: 'P2', kind: 'image', left: 20, top: 130, width: 180, height: 90 },
      { id: 'P3', kind: 'image', left: 20, top: 240, width: 180, height: 90 },
      { id: 'n1', kind: 'text', left: 360, top: 20, width: 180, height: 90 },
      { id: 'n2', kind: 'text', left: 360, top: 130, width: 180, height: 90 },
      { id: 'n3', kind: 'text', left: 360, top: 240, width: 180, height: 90 },
    ],
    read: ['P1', 'n1', 'P2', 'n2', 'P3', 'n3'],
  },
  {
    label: 'Second, 5',
    title: 'Notes on the left, photos on the right',
    pickedByOwner: true,
    cards: [
      { id: 'n1', kind: 'text', left: 20, top: 20, width: 200, height: 90 },
      { id: 'n2', kind: 'text', left: 20, top: 190, width: 200, height: 110 },
      { id: 'P1', kind: 'image', left: 260, top: 20, width: 220, height: 150 },
      { id: 'P2', kind: 'image', left: 260, top: 190, width: 220, height: 150 },
    ],
    read: ['n1', 'P1', 'n2', 'P2'],
  },
  {
    label: 'Second, 6',
    title: 'A note between two photos, nearer the right one',
    pickedByOwner: false,
    cards: [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 150 },
      { id: 'note', kind: 'text', left: 290, top: 50, width: 150, height: 80 },
      { id: 'P2', kind: 'image', left: 480, top: 20, width: 200, height: 150 },
    ],
    read: ['P1', 'note', 'P2'],
  },
  {
    label: 'Second, 7',
    title: 'Two photos, each with a note beside it and a note under it',
    pickedByOwner: true,
    cards: [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 220, height: 150 },
      { id: 'beside 1', kind: 'text', left: 270, top: 20, width: 230, height: 90 },
      { id: 'under 1', kind: 'text', left: 20, top: 186, width: 220, height: 44 },
      { id: 'P2', kind: 'image', left: 20, top: 270, width: 220, height: 150 },
      { id: 'beside 2', kind: 'text', left: 270, top: 270, width: 230, height: 90 },
      { id: 'under 2', kind: 'text', left: 20, top: 436, width: 220, height: 44 },
    ],
    read: ['P1', 'under 1', 'beside 1', 'P2', 'under 2', 'beside 2'],
  },
  {
    label: 'Second, 8',
    title: 'A looser board: photos of different sizes, small labels by three of them, one long note on its own',
    pickedByOwner: false,
    cards: [
      { id: 'A', kind: 'image', left: 30, top: 30, width: 260, height: 190 },
      { id: 'label A', kind: 'text', left: 30, top: 232, width: 200, height: 36 },
      { id: 'B', kind: 'image', left: 340, top: 60, width: 170, height: 230 },
      { id: 'label B', kind: 'text', left: 524, top: 70, width: 130, height: 60 },
      { id: 'C', kind: 'image', left: 690, top: 30, width: 140, height: 140 },
      { id: 'D', kind: 'image', left: 60, top: 310, width: 200, height: 170 },
      { id: 'label D', kind: 'text', left: 274, top: 420, width: 150, height: 50 },
      { id: 'long note', kind: 'text', left: 520, top: 330, width: 300, height: 160 },
    ],
    read: ['A', 'label A', 'B', 'label B', 'C', 'D', 'label D', 'long note'],
  },
  {
    label: 'Fourth, 1',
    title: 'A column of photos with a column of notes on each side',
    pickedByOwner: true,
    cards: [
      { id: 'L1', kind: 'text', left: 20, top: 20, width: 180, height: 90 },
      { id: 'L2', kind: 'text', left: 20, top: 130, width: 180, height: 90 },
      { id: 'L3', kind: 'text', left: 20, top: 240, width: 180, height: 90 },
      { id: 'P1', kind: 'image', left: 290, top: 20, width: 180, height: 90 },
      { id: 'P2', kind: 'image', left: 290, top: 130, width: 180, height: 90 },
      { id: 'P3', kind: 'image', left: 290, top: 240, width: 180, height: 90 },
      { id: 'R1', kind: 'text', left: 560, top: 20, width: 180, height: 90 },
      { id: 'R2', kind: 'text', left: 560, top: 130, width: 180, height: 90 },
      { id: 'R3', kind: 'text', left: 560, top: 240, width: 180, height: 90 },
    ],
    read: ['L1', 'P1', 'R1', 'L2', 'P2', 'R2', 'L3', 'P3', 'R3'],
  },
  {
    label: 'Fourth, 2',
    title: 'Two columns of photos and a column of notes',
    pickedByOwner: true,
    cards: [
      { id: 'a1', kind: 'image', left: 20, top: 20, width: 180, height: 90 },
      { id: 'a2', kind: 'image', left: 20, top: 130, width: 180, height: 90 },
      { id: 'a3', kind: 'image', left: 20, top: 240, width: 180, height: 90 },
      { id: 'b1', kind: 'image', left: 290, top: 20, width: 180, height: 90 },
      { id: 'b2', kind: 'image', left: 290, top: 130, width: 180, height: 90 },
      { id: 'b3', kind: 'image', left: 290, top: 240, width: 180, height: 90 },
      { id: 'n1', kind: 'text', left: 560, top: 20, width: 180, height: 90 },
      { id: 'n2', kind: 'text', left: 560, top: 130, width: 180, height: 90 },
      { id: 'n3', kind: 'text', left: 560, top: 240, width: 180, height: 90 },
    ],
    read: ['a1', 'b1', 'n1', 'a2', 'b2', 'n2', 'a3', 'b3', 'n3'],
  },
  {
    label: 'Fourth, 3',
    title: 'Two columns of photos with a wide gutter between them',
    pickedByOwner: true,
    cards: [
      { id: 'L1', kind: 'image', left: 20, top: 20, width: 180, height: 90 },
      { id: 'L2', kind: 'image', left: 20, top: 130, width: 180, height: 90 },
      { id: 'L3', kind: 'image', left: 20, top: 240, width: 180, height: 90 },
      { id: 'R1', kind: 'image', left: 320, top: 20, width: 180, height: 90 },
      { id: 'R2', kind: 'image', left: 320, top: 130, width: 180, height: 90 },
      { id: 'R3', kind: 'image', left: 320, top: 240, width: 180, height: 90 },
    ],
    read: ['L1', 'R1', 'L2', 'R2', 'L3', 'R3'],
  },
  {
    label: 'Fourth, 4',
    title: 'A column of photos beside a column that holds two notes and a photo',
    pickedByOwner: true,
    cards: [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 180, height: 90 },
      { id: 'P2', kind: 'image', left: 20, top: 130, width: 180, height: 90 },
      { id: 'P3', kind: 'image', left: 20, top: 240, width: 180, height: 90 },
      { id: 'n1', kind: 'text', left: 360, top: 20, width: 180, height: 90 },
      { id: 'n2', kind: 'text', left: 360, top: 130, width: 180, height: 90 },
      { id: 'Q', kind: 'image', left: 360, top: 240, width: 180, height: 90 },
    ],
    read: ['P1', 'n1', 'P2', 'n2', 'P3', 'Q'],
  },
  {
    label: 'Fourth, 5',
    title: 'Photos packed tight, a note under each, half a photo’s height below',
    pickedByOwner: true,
    cards: [
      { id: 'A', kind: 'image', left: 20, top: 20, width: 200, height: 150 },
      { id: 'B', kind: 'image', left: 230, top: 20, width: 200, height: 150 },
      { id: 'C', kind: 'image', left: 440, top: 20, width: 200, height: 150 },
      { id: 'note a', kind: 'text', left: 20, top: 245, width: 200, height: 46 },
      { id: 'note b', kind: 'text', left: 230, top: 245, width: 200, height: 46 },
      { id: 'note c', kind: 'text', left: 440, top: 245, width: 200, height: 46 },
    ],
    read: ['A', 'note a', 'B', 'note b', 'C', 'note c'],
  },
  {
    label: 'Fourth, 6',
    title: 'The same, with the notes a whole photo’s height below',
    pickedByOwner: true,
    cards: [
      { id: 'A', kind: 'image', left: 20, top: 20, width: 200, height: 150 },
      { id: 'B', kind: 'image', left: 230, top: 20, width: 200, height: 150 },
      { id: 'C', kind: 'image', left: 440, top: 20, width: 200, height: 150 },
      { id: 'note a', kind: 'text', left: 20, top: 320, width: 200, height: 46 },
      { id: 'note b', kind: 'text', left: 230, top: 320, width: 200, height: 46 },
      { id: 'note c', kind: 'text', left: 440, top: 320, width: 200, height: 46 },
    ],
    read: ['A', 'note a', 'B', 'note b', 'C', 'note c'],
  },
  {
    label: 'Fifth, 1',
    title: 'A heading, a row of photos, a paragraph under them, and a side note close to the photos',
    pickedByOwner: true,
    cards: [
      { id: 'heading', kind: 'text', left: 20, top: 20, width: 300, height: 40 },
      { id: 'P1', kind: 'image', left: 20, top: 90, width: 180, height: 150 },
      { id: 'P2', kind: 'image', left: 220, top: 90, width: 180, height: 150 },
      { id: 'P3', kind: 'image', left: 420, top: 90, width: 180, height: 150 },
      { id: 'paragraph', kind: 'text', left: 20, top: 270, width: 580, height: 80 },
      { id: 'side note', kind: 'text', left: 630, top: 140, width: 150, height: 80 },
    ],
    read: ['heading', 'P1', 'P2', 'P3', 'paragraph', 'side note'],
  },
]

describe('worked examples: the 25 frames of the plan (point 8)', () => {
  for (const frame of WORKED_FRAMES) {
    const provenance = frame.pickedByOwner ? 'picked by the owner' : 'what the rules give'
    const hasCaptions = frame.cards.some((c) => c.kind === 'caption')
    const captionIds = new Set(frame.cards.filter((c) => c.kind === 'caption').map((c) => c.id))
    const expectedOrderIds = frame.read.filter((id) => !captionIds.has(id))

    it(`${frame.label} (${provenance}): ${frame.title}`, () => {
      for (const mode of ['in-frame', 'no-frame'] as const) {
        const doc = buildBoard(frame.cards, {
          title: `${frame.label} (${mode})`,
          inFrame: mode === 'in-frame' ? 'spread' : null,
        })
        assertExactBoxes(doc, frame.cards, `${frame.label} [${mode}]`)

        const ids = nonCaptionIds(frame.cards)
        expect(orderGroup(doc, ids), `${frame.label} [${mode}] stored ids`).toEqual(expectedOrderIds)
        expect(orderGroup(doc, [...ids].reverse()), `${frame.label} [${mode}] reversed ids`).toEqual(expectedOrderIds)

        if (hasCaptions) {
          expect(cardIdsFromReadingItems(doc), `${frame.label} [${mode}] readingItems with captions`).toEqual(frame.read)
          const md = boardToMarkdown(doc, {
            file: 'Worked.board.jsonl',
            imageFiles: new Map<string, string | null>(),
            order: readingOrderOf(doc),
          })
          const expectedAnchors = [
            ...(mode === 'in-frame' ? ['^spread'] : []),
            ...frame.read.map(anchorOf),
          ]
          expect(standaloneAnchors(md), `${frame.label} [${mode}] Markdown anchor order`).toEqual(expectedAnchors)
        }
      }
    })
  }
})

// ---- 2. R1 & points 1, 2, 3: upright boxes from boxOf, captions and composite block boxes --

describe('R1: upright boxes from boxOf, captions and block bounds', () => {
  it('R1: a tilted photo uses its upright bounding box from boxOf for R2 and R4', () => {
    // Source 200x100 rotated 90 degrees clockwise about (220, 20) occupies x=[120, 220], y=[20, 220] (width 100, height 200).
    const doc = buildBoard([
      { id: 'P1', kind: 'image', left: 220, top: 20, width: 200, height: 100, angle: 90 },
      { id: 'P2', kind: 'image', left: 300, top: 20, width: 100, height: 100 },
      { id: 'note', kind: 'text', left: 120, top: 240, width: 100, height: 40 },
    ])
    const p1Box = boxOf(doc.objects[0]!, doc)
    expect(p1Box.left).toBeCloseTo(120, 6)
    expect(p1Box.top).toBeCloseTo(20, 6)
    expect(p1Box.right).toBeCloseTo(220, 6)
    expect(p1Box.bottom).toBeCloseTo(220, 6)

    // Under the rotated upright box: gap = 240 - 220 = 20 <= 200, overlap = 100 >= 75, width 100 <= 125.
    // Under an unrotated box (x=[220, 420], y=[20, 120]): gap would be 120 > 100 and overlap 0.
    expect(orderGroup(doc, ['P1', 'P2', 'note'])).toEqual(['P1', 'note', 'P2'])
  })

  it('R1 (point 1): images use their scaled and cropped boxes from boxOf, not raw original pixels', () => {
    const scaled = buildBoard([
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 100, sourceWidth: 400, sourceHeight: 200, scaleX: 0.5, scaleY: 0.5 },
      { id: 'P2', kind: 'image', left: 260, top: 20, width: 200, height: 100 },
      // Gap from scaled bottom (120) is 101 > scaled height (100), though well inside unscaled 200.
      { id: 'tooFar', kind: 'text', left: 20, top: 221, width: 200, height: 40 },
    ])
    expect(boxOf(scaled.objects[0]!, scaled)).toEqual({ left: 20, top: 20, right: 220, bottom: 120 })
    expect(orderGroup(scaled, ['P1', 'P2', 'tooFar'])).toEqual(['P1', 'P2', 'tooFar'])

    const cropped = buildBoard([
      {
        id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 100,
        sourceWidth: 800, sourceHeight: 600, crop: { x: 100, y: 50, width: 200, height: 100 },
      },
      { id: 'P2', kind: 'image', left: 260, top: 20, width: 200, height: 100 },
      // Gap from cropped bottom (120) is 20 <= 100; uncropped bottom would be 620 so gap would be negative.
      { id: 'note', kind: 'text', left: 20, top: 140, width: 200, height: 40 },
    ])
    expect(boxOf(cropped.objects[0]!, cropped)).toEqual({ left: 20, top: 20, right: 220, bottom: 120 })
    expect(orderGroup(cropped, ['P1', 'P2', 'note'])).toEqual(['P1', 'note', 'P2'])
  })

  it('R1 (point 1): cards without stored sizes use boxOf stand-ins, and fixed-height texts use their fixed height', () => {
    // An image without sourceWidth/sourceHeight defaults via boxOf to 400x300 (Z11).
    const doc = buildBoard([
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 400, height: 300, omitSize: true },
      { id: 'P2', kind: 'image', left: 460, top: 20, width: 200, height: 150 },
      // Sits 20 units under P1's 400x300 stand-in box (bottom = 320); its own height uses oneLineHeight.
      { id: 'note', kind: 'text', left: 20, top: 340, width: 300, height: 24, omitSize: true },
    ])
    expect(boxOf(doc.objects[0]!, doc)).toEqual({ left: 20, top: 20, right: 420, bottom: 320 })
    const expectedLineH = oneLineHeight({ fontSize: 16 })
    expect(boxOf(doc.objects[2]!, doc)).toEqual({ left: 20, top: 340, right: 320, bottom: 340 + expectedLineH })
    expect(orderGroup(doc, ['P1', 'P2', 'note'])).toEqual(['P1', 'note', 'P2'])

    // A text with a fixed height of 200 extends its row seed to bottom=220, pulling in a left card at mid=180.
    const fixedDoc = buildBoard([
      { id: 'tallFixed', kind: 'text', left: 300, top: 20, width: 160, height: 200, fixedHeight: 200 },
      { id: 'leftLow', kind: 'text', left: 20, top: 160, width: 160, height: 40 },
    ])
    expect(boxOf(fixedDoc.objects[0]!, fixedDoc)).toEqual({ left: 300, top: 20, right: 460, bottom: 220 })
    expect(orderGroup(fixedDoc, ['tallFixed', 'leftLow'])).toEqual(['leftLow', 'tallFixed'])
  })

  it('R1 (points 2 & 3): an image’s caption expands its block box in R4 without being handed into readingOrderOf', () => {
    // Image alone is y=[20, 120]; with its caption y=[126, 220], the block spans y=[20, 220].
    // leftNote has mid=170, below image's own bottom (120) but inside the image+caption block (220).
    const cards: CardSpec[] = [
      { id: 'img', kind: 'image', left: 300, top: 20, width: 200, height: 100 },
      { id: 'cap', kind: 'caption', captionOf: 'img', left: 300, top: 126, width: 200, height: 94 },
      { id: 'leftNote', kind: 'text', left: 20, top: 140, width: 200, height: 60 },
    ]
    const doc = buildBoard(cards)
    assertExactBoxes(doc, cards)

    expect(orderGroup(doc, ['img', 'leftNote'])).toEqual(['leftNote', 'img'])
    expect(cardIdsFromReadingItems(doc)).toEqual(['leftNote', 'img', 'cap'])
  })

  it('R1 (point 3): a block formed by R2 uses the combined box of image and note for R4 rows', () => {
    // Image is y=[20, 120]; R2 note is y=[140, 220], so the block spans y=[20, 220].
    // leftCard has mid=170, below image's own bottom (120) but inside the combined [img, note] block (220).
    const cards: CardSpec[] = [
      { id: 'img', kind: 'image', left: 300, top: 20, width: 200, height: 100 },
      { id: 'note', kind: 'text', left: 300, top: 140, width: 200, height: 80 },
      { id: 'leftCard', kind: 'text', left: 20, top: 140, width: 200, height: 60 },
    ]
    const doc = buildBoard(cards)
    assertExactBoxes(doc, cards)

    expect(orderGroup(doc, ['img', 'note', 'leftCard'])).toEqual(['leftCard', 'img', 'note'])
  })
})

// ---- 3. R2 & points 3, 4, 5, 6: a note under a photo ---------------------------------------

describe('R2: a note under a photo stays with it', () => {
  it('R2 (point 4): a note touching the photo’s bottom edge (gap 0) goes with it; one unit above (gap -1) does not', () => {
    const touchingCards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 100 },
      { id: 'P2', kind: 'image', left: 260, top: 20, width: 200, height: 100 },
      { id: 'note', kind: 'text', left: 20, top: 120, width: 200, height: 40 },
    ]
    const touching = buildBoard(touchingCards)
    assertExactBoxes(touching, touchingCards)
    expect(orderGroup(touching, ['P1', 'P2', 'note'])).toEqual(['P1', 'note', 'P2'])

    const overlappingCards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 100 },
      { id: 'P2', kind: 'image', left: 260, top: 20, width: 200, height: 100 },
      // top = 119 < P1.bottom (120); mid = 139 > P1.bottom (120), so it falls to row 2 if not taken by R2.
      { id: 'note', kind: 'text', left: 20, top: 119, width: 200, height: 40 },
    ]
    const overlapping = buildBoard(overlappingCards)
    assertExactBoxes(overlapping, overlappingCards)
    expect(orderGroup(overlapping, ['P1', 'P2', 'note'])).toEqual(['P1', 'P2', 'note'])
  })

  it('R2 (point 4): a text exactly as far below as the image is tall goes with it; one unit further does not', () => {
    // Image bottom = 120, height = 100 -> max gap = 100 (top = 220).
    const atEdgeCards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 100 },
      { id: 'P2', kind: 'image', left: 260, top: 20, width: 200, height: 100 },
      { id: 'note', kind: 'text', left: 20, top: 220, width: 200, height: 40 },
    ]
    const atEdge = buildBoard(atEdgeCards)
    assertExactBoxes(atEdge, atEdgeCards)
    expect(orderGroup(atEdge, ['P1', 'P2', 'note'])).toEqual(['P1', 'note', 'P2'])

    const pastEdgeCards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 100 },
      { id: 'P2', kind: 'image', left: 260, top: 20, width: 200, height: 100 },
      { id: 'note', kind: 'text', left: 20, top: 221, width: 200, height: 40 },
    ]
    const pastEdge = buildBoard(pastEdgeCards)
    assertExactBoxes(pastEdge, pastEdgeCards)
    expect(orderGroup(pastEdge, ['P1', 'P2', 'note'])).toEqual(['P1', 'P2', 'note'])
  })

  it('R2 (point 4): a text with exactly three quarters of its width under the image goes with it; a little less does not', () => {
    // P1 is x=[20, 220]; note width = 200 -> 3/4 is 150.
    // At left=70 (x=[70, 270]), overlap = 220 - 70 = 150 (exact 0.75). At left=71, overlap = 149 (< 0.75).
    const atEdgeCards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 100 },
      { id: 'P2', kind: 'image', left: 400, top: 20, width: 200, height: 100 },
      { id: 'note', kind: 'text', left: 70, top: 140, width: 200, height: 40 },
    ]
    const atEdge = buildBoard(atEdgeCards)
    assertExactBoxes(atEdge, atEdgeCards)
    expect(orderGroup(atEdge, ['P1', 'P2', 'note'])).toEqual(['P1', 'note', 'P2'])

    const lessCards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 100 },
      { id: 'P2', kind: 'image', left: 400, top: 20, width: 200, height: 100 },
      { id: 'note', kind: 'text', left: 71, top: 140, width: 200, height: 40 },
    ]
    const less = buildBoard(lessCards)
    assertExactBoxes(less, lessCards)
    expect(orderGroup(less, ['P1', 'P2', 'note'])).toEqual(['P1', 'P2', 'note'])
  })

  it('R2 (point 4): a text exactly one and a quarter times the image’s width goes with it; wider does not', () => {
    // P1 is x=[20, 220] (width 200 -> 1.25x is 250). P2 starts at 320 so note never overlaps P2.
    // Width 250: overlap = 200 >= 0.75 * 250 (187.5) -> sits under P1.
    // Width 251: overlap = 200 >= 0.75 * 251 (188.25) so overlap still passes, only the 1.25x width limit fails.
    const atEdgeCards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 100 },
      { id: 'P2', kind: 'image', left: 320, top: 20, width: 200, height: 100 },
      { id: 'note', kind: 'text', left: 20, top: 140, width: 250, height: 40 },
    ]
    const atEdge = buildBoard(atEdgeCards)
    assertExactBoxes(atEdge, atEdgeCards)
    expect(orderGroup(atEdge, ['P1', 'P2', 'note'])).toEqual(['P1', 'note', 'P2'])

    const widerCards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 100 },
      { id: 'P2', kind: 'image', left: 320, top: 20, width: 200, height: 100 },
      { id: 'note', kind: 'text', left: 20, top: 140, width: 251, height: 40 },
    ]
    const wider = buildBoard(widerCards)
    assertExactBoxes(wider, widerCards)
    expect(orderGroup(wider, ['P1', 'P2', 'note'])).toEqual(['P1', 'P2', 'note'])
  })

  it('R2: a note under two stacked photos goes with the nearer', () => {
    // P1 reaches y=220+200=420; P2 reaches y=340+100=440. note at y=360 sits under both, nearer P2 (gap 20 vs 140).
    const cards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 200 },
      { id: 'S1', kind: 'text', left: 260, top: 20, width: 180, height: 100 },
      { id: 'P2', kind: 'image', left: 20, top: 240, width: 200, height: 100 },
      { id: 'S2', kind: 'text', left: 260, top: 240, width: 180, height: 100 },
      { id: 'note', kind: 'text', left: 20, top: 360, width: 200, height: 40 },
    ]
    const doc = buildBoard(cards)
    assertExactBoxes(doc, cards)
    expect(orderGroup(doc, ['P1', 'S1', 'P2', 'S2', 'note'])).toEqual(['P1', 'S1', 'P2', 'note', 'S2'])
  })

  it('R2 (point 6): two notes under one photo — the nearer goes with it, the other stays on its own', () => {
    // farNote is stored before nearNote so stored order cannot pick nearNote by accident.
    const cards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 150 },
      { id: 'P2', kind: 'image', left: 260, top: 20, width: 200, height: 150 },
      { id: 'farNote', kind: 'text', left: 20, top: 250, width: 200, height: 40 },
      { id: 'nearNote', kind: 'text', left: 20, top: 190, width: 200, height: 40 },
    ]
    const doc = buildBoard(cards)
    assertExactBoxes(doc, cards)
    expect(orderGroup(doc, ['P1', 'P2', 'farNote', 'nearNote'])).toEqual(['P1', 'nearNote', 'P2', 'farNote'])
  })

  it('R2 (point 5): equal distances between two notes under one photo are settled by left edge, then stored order', () => {
    // By left edge: rightNote is stored first, but leftNote has smaller left (30 < 120).
    const byLeftCards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 100 },
      { id: 'P2', kind: 'image', left: 260, top: 20, width: 200, height: 100 },
      { id: 'rightNote', kind: 'text', left: 120, top: 150, width: 80, height: 40 },
      { id: 'leftNote', kind: 'text', left: 30, top: 150, width: 80, height: 40 },
    ]
    const byLeft = buildBoard(byLeftCards)
    assertExactBoxes(byLeft, byLeftCards)
    expect(orderGroup(byLeft, ['P1', 'P2', 'rightNote', 'leftNote'])).toEqual(['P1', 'leftNote', 'rightNote', 'P2'])

    // By stored order: identical distance and left edge; noteFirst is stored earlier, even when handed in second.
    const byStoredCards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 100 },
      { id: 'P2', kind: 'image', left: 260, top: 20, width: 200, height: 100 },
      { id: 'noteFirst', kind: 'text', left: 20, top: 150, width: 180, height: 40 },
      { id: 'noteSecond', kind: 'text', left: 20, top: 150, width: 180, height: 40 },
    ]
    const byStored = buildBoard(byStoredCards)
    assertExactBoxes(byStored, byStoredCards)
    expect(orderGroup(byStored, ['noteSecond', 'P2', 'noteFirst', 'P1'])).toEqual(['P1', 'noteFirst', 'noteSecond', 'P2'])
  })

  it('R2 (point 5): equal distances between two photos above one note are settled by left edge, then stored order', () => {
    // By left edge: P_right is stored first, but P_left has smaller left (20 < 60); note lies 100% under both at gap 30.
    const byLeftCards: CardSpec[] = [
      { id: 'P_right', kind: 'image', left: 60, top: 20, width: 200, height: 100 },
      { id: 'P_left', kind: 'image', left: 20, top: 20, width: 200, height: 100 },
      { id: 'note', kind: 'text', left: 70, top: 150, width: 140, height: 40 },
    ]
    const byLeft = buildBoard(byLeftCards)
    assertExactBoxes(byLeft, byLeftCards)
    expect(orderGroup(byLeft, ['P_right', 'P_left', 'note'])).toEqual(['P_left', 'note', 'P_right'])

    // By stored order: identical boxes for P_first and P_second; handed in reversed.
    const byStoredCards: CardSpec[] = [
      { id: 'P_first', kind: 'image', left: 20, top: 20, width: 200, height: 100 },
      { id: 'P_second', kind: 'image', left: 20, top: 20, width: 200, height: 100 },
      { id: 'note', kind: 'text', left: 20, top: 150, width: 180, height: 40 },
    ]
    const byStored = buildBoard(byStoredCards)
    assertExactBoxes(byStored, byStoredCards)
    expect(orderGroup(byStored, ['note', 'P_second', 'P_first'])).toEqual(['P_first', 'note', 'P_second'])
  })

  it('R2 & R1 (points 3 & 6): an image with a caption and a note reads image, caption, note, and R2 measures from the image’s own box', () => {
    // Image is y=[20, 120] (height 100 -> reaches y=220). Caption is y=[126, 186].
    // At top=220, gap from image bottom is 100 === image height -> attaches (image, caption, note).
    const insideCards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 100 },
      { id: 'cap1', kind: 'caption', captionOf: 'P1', left: 20, top: 126, width: 200, height: 60 },
      { id: 'note1', kind: 'text', left: 20, top: 220, width: 200, height: 40 },
      { id: 'P2', kind: 'image', left: 260, top: 20, width: 200, height: 100 },
    ]
    const inside = buildBoard(insideCards)
    assertExactBoxes(inside, insideCards)

    expect(orderGroup(inside, ['P1', 'note1', 'P2'])).toEqual(['P1', 'note1', 'P2'])
    expect(cardIdsFromReadingItems(inside)).toEqual(['P1', 'cap1', 'note1', 'P2'])
    const md = boardToMarkdown(inside, {
      file: 'CapNote.board.jsonl',
      imageFiles: new Map<string, string | null>(),
      order: readingOrderOf(inside),
    })
    expect(standaloneAnchors(md)).toEqual(['^P1', '^cap1', '^note1', '^P2'])

    // At top=221, gap from caption bottom (186) is only 35, but gap from image's own bottom (120) is 101 > 100 -> does not attach.
    const outsideCards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 100 },
      { id: 'cap1', kind: 'caption', captionOf: 'P1', left: 20, top: 126, width: 200, height: 60 },
      { id: 'note1', kind: 'text', left: 20, top: 221, width: 200, height: 40 },
      { id: 'P2', kind: 'image', left: 260, top: 20, width: 200, height: 100 },
    ]
    const outside = buildBoard(outsideCards)
    assertExactBoxes(outside, outsideCards)
    expect(orderGroup(outside, ['P1', 'note1', 'P2'])).toEqual(['P1', 'P2', 'note1'])
    expect(cardIdsFromReadingItems(outside)).toEqual(['P1', 'cap1', 'P2', 'note1'])
  })
})

// ---- 4. R3 & points 3, 4, 5, 7: a text under a row of photos -------------------------------

describe('R3: a text under a row of photos stays with the row', () => {
  it('R3: a text under two level images goes with them and is read after the second', () => {
    const cards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 180, height: 120 },
      { id: 'P2', kind: 'image', left: 220, top: 20, width: 180, height: 120 },
      { id: 'para', kind: 'text', left: 20, top: 160, width: 380, height: 50 },
      { id: 'side', kind: 'text', left: 450, top: 50, width: 140, height: 60 },
    ]
    const doc = buildBoard(cards)
    assertExactBoxes(doc, cards)
    expect(orderGroup(doc, ['P1', 'P2', 'para', 'side'])).toEqual(['P1', 'P2', 'para', 'side'])
  })

  it('R3: a text under one image only does not make a row (it is R2’s or nobody’s)', () => {
    // wideNote (width 200) is wider than 1.25 * P1.width (125), so R2 does not take it; only one image lies above it.
    const cards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 100, height: 100 },
      { id: 'side', kind: 'text', left: 260, top: 20, width: 120, height: 100 },
      { id: 'wideNote', kind: 'text', left: 20, top: 140, width: 200, height: 40 },
    ]
    const doc = buildBoard(cards)
    assertExactBoxes(doc, cards)
    expect(orderGroup(doc, ['P1', 'side', 'wideNote'])).toEqual(['P1', 'side', 'wideNote'])
  })

  it('R3 (point 4): exactly half of an image’s width over the text counts; less does not', () => {
    // P1: x=[20, 200] (w=180), P2: x=[220, 400] (w=180, half=90).
    // para width=290 (> 1.25*180=225 so R2 skips it): right=310 -> overlap with P2 is 310 - 220 = 90 (exact half).
    const halfCards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 180, height: 100 },
      { id: 'P2', kind: 'image', left: 220, top: 20, width: 180, height: 100 },
      { id: 'para', kind: 'text', left: 20, top: 140, width: 290, height: 40 },
      { id: 'side', kind: 'text', left: 440, top: 40, width: 120, height: 60 },
    ]
    const half = buildBoard(halfCards)
    assertExactBoxes(half, halfCards)
    expect(orderGroup(half, ['P1', 'P2', 'para', 'side'])).toEqual(['P1', 'P2', 'para', 'side'])

    // para width=289: right=309 -> overlap with P2 is 89 (< 90), so only P1 lies over para -> R3 does not fire.
    const lessCards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 180, height: 100 },
      { id: 'P2', kind: 'image', left: 220, top: 20, width: 180, height: 100 },
      { id: 'para', kind: 'text', left: 20, top: 140, width: 289, height: 40 },
      { id: 'side', kind: 'text', left: 440, top: 40, width: 120, height: 60 },
    ]
    const less = buildBoard(lessCards)
    assertExactBoxes(less, lessCards)
    expect(orderGroup(less, ['P1', 'P2', 'para', 'side'])).toEqual(['P1', 'P2', 'side', 'para'])
  })

  it('R3 (point 4): a text exactly as far below the photos as they are tall joins the row; one unit further or above bottom edge does not', () => {
    // Photos y=[20, 120] (height 100 -> max gap 100 at top=220).
    const atEdge = buildBoard([
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 180, height: 100 },
      { id: 'P2', kind: 'image', left: 220, top: 20, width: 180, height: 100 },
      { id: 'para', kind: 'text', left: 20, top: 220, width: 380, height: 40 },
      { id: 'side', kind: 'text', left: 440, top: 40, width: 120, height: 60 },
    ])
    expect(orderGroup(atEdge, ['P1', 'P2', 'para', 'side'])).toEqual(['P1', 'P2', 'para', 'side'])

    const pastEdge = buildBoard([
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 180, height: 100 },
      { id: 'P2', kind: 'image', left: 220, top: 20, width: 180, height: 100 },
      { id: 'para', kind: 'text', left: 20, top: 221, width: 380, height: 40 },
      { id: 'side', kind: 'text', left: 440, top: 40, width: 120, height: 60 },
    ])
    expect(orderGroup(pastEdge, ['P1', 'P2', 'para', 'side'])).toEqual(['P1', 'P2', 'side', 'para'])

    const overlappingBottom = buildBoard([
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 180, height: 100 },
      { id: 'P2', kind: 'image', left: 220, top: 20, width: 180, height: 100 },
      // top = 119 < bottom (120); mid = 139 > 120 -> row 2 when R3 does not fire.
      { id: 'para', kind: 'text', left: 20, top: 119, width: 380, height: 40 },
      { id: 'side', kind: 'text', left: 440, top: 40, width: 120, height: 60 },
    ])
    expect(orderGroup(overlappingBottom, ['P1', 'P2', 'para', 'side'])).toEqual(['P1', 'P2', 'side', 'para'])
  })

  it('R3 (point 4): two images are level when their top-to-bottom extents overlap by more than nothing; touching edges are not level', () => {
    // P1 is y=[20, 140] (height 120 -> reaches 260). P2 at y=[139, 239] overlaps P1 by 1 unit (> 0).
    const overlapping = buildBoard([
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 180, height: 120 },
      { id: 'P2', kind: 'image', left: 220, top: 139, width: 180, height: 100 },
      { id: 'para', kind: 'text', left: 20, top: 240, width: 380, height: 40 },
      { id: 'side', kind: 'text', left: 440, top: 60, width: 120, height: 40 },
    ])
    expect(orderGroup(overlapping, ['P1', 'P2', 'para', 'side'])).toEqual(['P1', 'P2', 'para', 'side'])

    // Move P2 down 1 unit to y=[140, 240]: overlap with P1 is 0 (touching only), so P1 is not level with nearest P2.
    const touchingOnly = buildBoard([
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 180, height: 120 },
      { id: 'P2', kind: 'image', left: 220, top: 140, width: 180, height: 100 },
      { id: 'para', kind: 'text', left: 20, top: 240, width: 380, height: 40 },
      { id: 'side', kind: 'text', left: 440, top: 60, width: 120, height: 40 },
    ])
    expect(orderGroup(touchingOnly, ['P1', 'P2', 'para', 'side'])).toEqual(['P1', 'side', 'P2', 'para'])
  })

  it('R3: a text under two rows of photos goes with the nearer row only', () => {
    // Row A: y=[20, 240] (height 220 -> reaches 460). Row B: y=[260, 360] (height 100 -> reaches 460).
    // para at y=380 is under all four images; nearest is Row B (gap 20 vs 140).
    const cards: CardSpec[] = [
      { id: 'A1', kind: 'image', left: 20, top: 20, width: 180, height: 220 },
      { id: 'A2', kind: 'image', left: 220, top: 20, width: 180, height: 220 },
      { id: 'sideA', kind: 'text', left: 440, top: 80, width: 120, height: 60 },
      { id: 'B1', kind: 'image', left: 20, top: 260, width: 180, height: 100 },
      { id: 'B2', kind: 'image', left: 220, top: 260, width: 180, height: 100 },
      { id: 'sideB', kind: 'text', left: 440, top: 280, width: 120, height: 60 },
      { id: 'para', kind: 'text', left: 20, top: 380, width: 380, height: 40 },
    ]
    const doc = buildBoard(cards)
    assertExactBoxes(doc, cards)
    expect(orderGroup(doc, ['A1', 'A2', 'sideA', 'B1', 'B2', 'sideB', 'para'])).toEqual([
      'A1', 'A2', 'sideA', 'B1', 'B2', 'para', 'sideB',
    ])
  })

  it('R3 (point 7): a text R2 has taken is not used by R3', () => {
    // P1: x=[20, 220] (w=200), P2: x=[220, 300] (w=80, half=40).
    // note: x=[20, 270] (w=250). For R2 on P1: 250 <= 1.25*200 and overlap 200 >= 0.75*250 (187.5) -> R2 takes note for P1!
    // If R3 wrongly also used note, overlap with P2 is 50 >= 40 so R3 would group [P1, P2, note] instead of [P1, note], [P2].
    const cards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 100 },
      { id: 'P2', kind: 'image', left: 220, top: 20, width: 80, height: 100 },
      { id: 'note', kind: 'text', left: 20, top: 140, width: 250, height: 40 },
    ]
    const doc = buildBoard(cards)
    assertExactBoxes(doc, cards)
    expect(orderGroup(doc, ['P1', 'P2', 'note'])).toEqual(['P1', 'note', 'P2'])
  })

  it('R3 (point 7): a row whose images each have a note (and caption) of their own reads each image with its own, then the text', () => {
    const cards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 180, height: 150 },
      { id: 'cap1', kind: 'caption', captionOf: 'P1', left: 20, top: 174, width: 180, height: 24 },
      { id: 'n1', kind: 'text', left: 20, top: 204, width: 180, height: 34 },
      { id: 'P2', kind: 'image', left: 220, top: 20, width: 180, height: 150 },
      { id: 'n2', kind: 'text', left: 220, top: 204, width: 180, height: 34 },
      // Gap from P1/P2 own bottom (170) is 90 <= 150; width 380 > 1.25*180 so R2 leaves para for R3.
      { id: 'para', kind: 'text', left: 20, top: 260, width: 380, height: 60 },
      { id: 'side', kind: 'text', left: 440, top: 80, width: 120, height: 60 },
    ]
    const doc = buildBoard(cards)
    assertExactBoxes(doc, cards)

    expect(orderGroup(doc, ['P1', 'n1', 'P2', 'n2', 'para', 'side'])).toEqual(['P1', 'n1', 'P2', 'n2', 'para', 'side'])
    expect(cardIdsFromReadingItems(doc)).toEqual(['P1', 'cap1', 'n1', 'P2', 'n2', 'para', 'side'])
  })

  it('R3: an image belongs to one row at most — two texts under the same row, the upper takes it', () => {
    // lowerPara is stored before upperPara so stored order cannot pick upperPara by accident.
    const cards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 180, height: 150 },
      { id: 'P2', kind: 'image', left: 220, top: 20, width: 180, height: 150 },
      { id: 'side', kind: 'text', left: 440, top: 20, width: 120, height: 150 },
      { id: 'lowerPara', kind: 'text', left: 20, top: 250, width: 380, height: 40 },
      { id: 'upperPara', kind: 'text', left: 20, top: 190, width: 380, height: 40 },
    ]
    const doc = buildBoard(cards)
    assertExactBoxes(doc, cards)
    expect(orderGroup(doc, ['P1', 'P2', 'side', 'lowerPara', 'upperPara'])).toEqual([
      'P1', 'P2', 'upperPara', 'side', 'lowerPara',
    ])
  })

  it('R3 & R4: something beside a row with a text under it is read after the text', () => {
    // Both a card level with the photos (sideTop) and a card level with the paragraph (sideLow) sit beside the combined block.
    const cards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 180, height: 140 },
      { id: 'P2', kind: 'image', left: 220, top: 20, width: 180, height: 140 },
      { id: 'para', kind: 'text', left: 20, top: 180, width: 380, height: 70 },
      { id: 'sideTop', kind: 'text', left: 440, top: 40, width: 140, height: 60 },
      { id: 'sideLow', kind: 'text', left: 440, top: 190, width: 140, height: 60 },
    ]
    const doc = buildBoard(cards)
    assertExactBoxes(doc, cards)
    expect(orderGroup(doc, ['P1', 'P2', 'para', 'sideTop', 'sideLow'])).toEqual([
      'P1', 'P2', 'para', 'sideTop', 'sideLow',
    ])
  })
})

// ---- 5. R4 & point 4: blocks read in rows, left to right -----------------------------------

describe('R4: blocks are read in rows, left to right', () => {
  it('R4 (point 4): a block whose middle is exactly on the starting block’s bottom edge is in the row; just below is not', () => {
    // seed (right) is y=[20, 220]. leftCard has height 80:
    // At top=180, mid = 220 === seed.bottom -> joins seed's row, read before seed because left 20 < 300.
    // At top=181, mid = 221 > seed.bottom -> falls into row 2, read after seed.
    const onEdge = buildBoard([
      { id: 'seed', kind: 'text', left: 300, top: 20, width: 120, height: 200 },
      { id: 'leftCard', kind: 'text', left: 20, top: 180, width: 120, height: 80 },
    ])
    expect(orderGroup(onEdge, ['seed', 'leftCard'])).toEqual(['leftCard', 'seed'])

    const belowEdge = buildBoard([
      { id: 'seed', kind: 'text', left: 300, top: 20, width: 120, height: 200 },
      { id: 'leftCard', kind: 'text', left: 20, top: 181, width: 120, height: 80 },
    ])
    expect(orderGroup(belowEdge, ['seed', 'leftCard'])).toEqual(['seed', 'leftCard'])
  })

  it('R4: row membership is tested against the starting block’s span, not a taller block that joins the row', () => {
    // seed is y=[20, 120]; tall is y=[40, 200] (mid=120 -> joins row 1);
    // low is y=[140, 200] (mid=170 -> inside tall's span, but outside seed's [20, 120] -> row 2).
    const cards: CardSpec[] = [
      { id: 'seed', kind: 'text', left: 150, top: 20, width: 100, height: 100 },
      { id: 'tall', kind: 'text', left: 300, top: 40, width: 100, height: 160 },
      { id: 'low', kind: 'text', left: 20, top: 140, width: 100, height: 60 },
    ]
    const doc = buildBoard(cards)
    assertExactBoxes(doc, cards)
    expect(orderGroup(doc, ['seed', 'tall', 'low'])).toEqual(['seed', 'tall', 'low'])
  })

  it('R4: columns side by side read across however wide the gap', () => {
    const cards: CardSpec[] = [
      { id: 'L1', kind: 'text', left: 20, top: 20, width: 160, height: 80 },
      { id: 'L2', kind: 'text', left: 20, top: 140, width: 160, height: 80 },
      { id: 'L3', kind: 'text', left: 20, top: 260, width: 160, height: 80 },
      { id: 'R1', kind: 'text', left: 10000, top: 20, width: 160, height: 80 },
      { id: 'R2', kind: 'text', left: 10000, top: 140, width: 160, height: 80 },
      { id: 'R3', kind: 'text', left: 10000, top: 260, width: 160, height: 80 },
    ]
    const doc = buildBoard(cards)
    assertExactBoxes(doc, cards)
    expect(orderGroup(doc, ['L1', 'L2', 'L3', 'R1', 'R2', 'R3'])).toEqual(['L1', 'R1', 'L2', 'R2', 'L3', 'R3'])
  })

  it('R4: a row is read from the left regardless of which block has the highest top edge', () => {
    // middle starts the row (top=20, bottom=140); left (mid=100) and right (mid=80) join it.
    const cards: CardSpec[] = [
      { id: 'right', kind: 'text', left: 500, top: 40, width: 120, height: 80 },
      { id: 'middle', kind: 'text', left: 260, top: 20, width: 120, height: 120 },
      { id: 'left', kind: 'text', left: 20, top: 60, width: 120, height: 80 },
    ]
    const doc = buildBoard(cards)
    assertExactBoxes(doc, cards)
    expect(orderGroup(doc, ['right', 'middle', 'left'])).toEqual(['left', 'middle', 'right'])
  })
})

// ---- 6. R5 & point 2: frames and group isolation -------------------------------------------

describe('R5: frames are ordered by R4 alone, and R2/R3 stay inside the handed-in group', () => {
  it('R5: frames are ordered by R4 alone — a small frame under a larger one is not kept with it by R2', () => {
    const doc = buildBoard([], {
      frames: [
        makeFrame('fA', { name: 'Photo-shaped', left: 20, top: 20, width: 200, height: 150 }),
        makeFrame('fB', { name: 'Beside', left: 260, top: 20, width: 200, height: 150 }),
        makeFrame('fUnder', { name: 'Note-shaped', left: 20, top: 190, width: 200, height: 46 }),
      ],
    })
    expect(orderGroup(doc, ['fA', 'fB', 'fUnder'])).toEqual(['fA', 'fB', 'fUnder'])
  })

  it('R5: frames are ordered by R4 alone — a wide frame under two level frames is not kept with them by R3', () => {
    const doc = buildBoard([], {
      frames: [
        makeFrame('f1', { name: 'One', left: 20, top: 20, width: 180, height: 150 }),
        makeFrame('f2', { name: 'Two', left: 220, top: 20, width: 180, height: 150 }),
        makeFrame('fSide', { name: 'Side', left: 440, top: 60, width: 150, height: 80 }),
        makeFrame('fWide', { name: 'Wide', left: 20, top: 190, width: 380, height: 60 }),
      ],
    })
    expect(orderGroup(doc, ['f1', 'f2', 'fSide', 'fWide'])).toEqual(['f1', 'f2', 'fSide', 'fWide'])
  })

  it('R5 (point 2): a photo in one frame never takes a note in another frame or in no frame, and outside cards never steal a match', () => {
    const cards: CardSpec[] = [
      // Frame f1 has P1, P2, and farNoteInF1 (gap 80 under P1).
      { id: 'P1', kind: 'image', frameId: 'f1', left: 20, top: 20, width: 200, height: 150 },
      { id: 'P2', kind: 'image', frameId: 'f1', left: 260, top: 20, width: 200, height: 150 },
      { id: 'farNoteInF1', kind: 'text', frameId: 'f1', left: 20, top: 250, width: 200, height: 40 },
      // Frame f2 has a nearer note sitting right under P1 (gap 20), plus another card beside P1.
      { id: 'nearNoteInF2', kind: 'text', frameId: 'f2', left: 20, top: 190, width: 200, height: 40 },
      { id: 'otherInF2', kind: 'text', frameId: 'f2', left: 260, top: 20, width: 200, height: 150 },
      // Loose cards also include a note sitting right under P1 (gap 20).
      { id: 'looseNote', kind: 'text', left: 20, top: 190, width: 200, height: 40 },
      { id: 'otherLoose', kind: 'text', left: 260, top: 20, width: 200, height: 150 },
    ]
    const doc = buildBoard(cards, {
      frames: [
        makeFrame('f1', { name: 'First', left: 0, top: 0, width: 500, height: 320 }),
        makeFrame('f2', { name: 'Second', left: 540, top: 0, width: 500, height: 320 }),
      ],
    })
    assertExactBoxes(doc, cards)

    // In f1, nearNoteInF2 and looseNote are not in the handed-in group, so P1 takes farNoteInF1.
    expect(orderGroup(doc, ['P1', 'P2', 'farNoteInF1'])).toEqual(['P1', 'farNoteInF1', 'P2'])
    // In f2 and loose, P1 is not in the handed-in group, so neither note attaches to anything.
    expect(orderGroup(doc, ['nearNoteInF2', 'otherInF2'])).toEqual(['otherInF2', 'nearNoteInF2'])
    expect(orderGroup(doc, ['looseNote', 'otherLoose'])).toEqual(['otherLoose', 'looseNote'])
    expect(cardIdsFromReadingItems(doc)).toEqual([
      'P1', 'farNoteInF1', 'P2',
      'otherInF2', 'nearNoteInF2',
      'otherLoose', 'looseNote',
    ])
  })
})

// ---- 7. R6 & point 2: ties, input-order independence, state independence, unknown ids ------

describe('R6 & point 2: tie-breaking, determinism, state independence and unknown ids', () => {
  it('R6: ties within a row are broken by left edge, then top edge, then stacking order from the back', () => {
    // Same left (200) in seed's row [20, 140]: upper (top=40) beats lower (top=90), even when lower is stored first.
    const byTopCards: CardSpec[] = [
      { id: 'seed', kind: 'text', left: 20, top: 20, width: 120, height: 120 },
      { id: 'lower', kind: 'text', left: 200, top: 90, width: 120, height: 60 },
      { id: 'upper', kind: 'text', left: 200, top: 40, width: 120, height: 60 },
    ]
    const byTop = buildBoard(byTopCards)
    assertExactBoxes(byTop, byTopCards)
    expect(orderGroup(byTop, ['seed', 'lower', 'upper'])).toEqual(['seed', 'upper', 'lower'])

    // Same left and same top: stacking order from the back (doc.objects order), regardless of input id order.
    const byStackCards: CardSpec[] = [
      { id: 'back', kind: 'text', left: 20, top: 20, width: 180, height: 100 },
      { id: 'mid', kind: 'text', left: 20, top: 20, width: 180, height: 100 },
      { id: 'front', kind: 'text', left: 20, top: 20, width: 180, height: 100 },
    ]
    const byStack = buildBoard(byStackCards)
    assertExactBoxes(byStack, byStackCards)
    expect(orderGroup(byStack, ['front', 'back', 'mid'])).toEqual(['back', 'mid', 'front'])

    // Same for frames: stacking order in doc.frames breaks exact top/left ties.
    const frameTie = buildBoard([], {
      frames: [
        makeFrame('f-back', { name: 'Back', left: 20, top: 20, width: 200, height: 120 }),
        makeFrame('f-front', { name: 'Front', left: 20, top: 20, width: 200, height: 120 }),
      ],
    })
    expect(orderGroup(frameTie, ['f-front', 'f-back'])).toEqual(['f-back', 'f-front'])
  })

  it('R6: a tie on highest top edge when starting a row is broken by left edge', () => {
    // rightTall (stored first, left=260, y=[20, 260]) and leftShort (left=100, y=[20, 120]) share top=20.
    // leftShort starts row 1 (left 100 < 260), leaving rightTall (mid=140) and below (left=20, mid=190) for row 2.
    // If rightTall had started row 1 instead, all three would join row 1 and read [below, leftShort, rightTall].
    const cards: CardSpec[] = [
      { id: 'rightTall', kind: 'text', left: 260, top: 20, width: 120, height: 240 },
      { id: 'leftShort', kind: 'text', left: 100, top: 20, width: 120, height: 100 },
      { id: 'below', kind: 'text', left: 20, top: 160, width: 60, height: 60 },
    ]
    const doc = buildBoard(cards)
    assertExactBoxes(doc, cards)
    expect(orderGroup(doc, ['rightTall', 'leftShort', 'below'])).toEqual(['leftShort', 'below', 'rightTall'])
  })

  it('R6: the same order is returned whatever order the ids are handed in', () => {
    const cards: CardSpec[] = [
      { id: 'heading', kind: 'text', left: 20, top: 20, width: 300, height: 40 },
      { id: 'P1', kind: 'image', left: 20, top: 90, width: 180, height: 150 },
      { id: 'n1', kind: 'text', left: 20, top: 256, width: 180, height: 34 },
      { id: 'P2', kind: 'image', left: 220, top: 90, width: 180, height: 150 },
      { id: 'para', kind: 'text', left: 20, top: 310, width: 380, height: 60 },
      { id: 'side', kind: 'text', left: 450, top: 120, width: 150, height: 80 },
      { id: 'tieBack', kind: 'text', left: 20, top: 430, width: 150, height: 60 },
      { id: 'tieFront', kind: 'text', left: 20, top: 430, width: 150, height: 60 },
    ]
    const doc = buildBoard(cards)
    assertExactBoxes(doc, cards)
    const ids = nonCaptionIds(cards)
    const expected = ['heading', 'P1', 'n1', 'P2', 'para', 'side', 'tieBack', 'tieFront']

    const order = readingOrderOf(doc)
    expect(order(ids)).toEqual(expected)
    expect(order([...ids].reverse())).toEqual(expected)

    const rng = createOrderRng(42)
    for (let i = 0; i < 15; i++) {
      expect(order(seededShuffle(ids, rng)), `shuffle ${i}`).toEqual(expected)
    }
  })

  it('R6: the order ignores viewport, appearance and locks, and does not mutate the board or input list', () => {
    const baseCards: CardSpec[] = [
      { id: 'P1', kind: 'image', left: 20, top: 20, width: 200, height: 150 },
      { id: 'note', kind: 'text', left: 20, top: 190, width: 200, height: 46 },
      { id: 'P2', kind: 'image', left: 260, top: 20, width: 200, height: 150 },
    ]
    const docA = buildBoard(baseCards, { viewport: { zoom: 1, panX: 0, panY: 0 } })
    const docB = buildBoard(
      baseCards.map((c) => ({ ...c, locked: true as const })),
      {
        viewport: { zoom: 3.25, panX: -1400, panY: 920 },
        appearance: { style: { ...BUILTIN_APPEARANCES[1]!.style } },
      },
    )

    const snapshot = structuredClone(docA)
    deepFreeze(docA)
    const input = Object.freeze(['P2', 'note', 'P1'])

    const resultA = readingOrderOf(docA)(input)
    const resultB = readingOrderOf(docB)(input)
    expect(resultA).toEqual(['P1', 'note', 'P2'])
    expect(resultB).toEqual(resultA)
    expect(docA).toEqual(snapshot)
  })

  it('Point 2: ids the board does not hold come last, in the order they were handed in', () => {
    const doc = buildBoard([
      { id: 'low', kind: 'text', left: 20, top: 200, width: 160, height: 60 },
      { id: 'high', kind: 'text', left: 20, top: 20, width: 160, height: 60 },
    ])
    const order = readingOrderOf(doc)

    expect(order(['ghost-b', 'low', 'ghost-a', 'high', 'ghost-c'])).toEqual(['high', 'low', 'ghost-b', 'ghost-a', 'ghost-c'])
    expect(order(['only-2', 'only-1', 'only-3'])).toEqual(['only-2', 'only-1', 'only-3'])
    expect(order([])).toEqual([])
  })
})

// ---- 8. R7: stored ownership before visual overlap -----------------------------------------

describe('R7: stored frame ownership and caption attachment override visual position', () => {
  it('R7: a card belongs to the frame its frameId names, not the frame it visually sits inside', () => {
    const cards: CardSpec[] = [
      // Owned by f1, visually sitting right under f2's photo inside f2.
      { id: 'inF1-overF2', kind: 'text', frameId: 'f1', left: 520, top: 190, width: 200, height: 46 },
      { id: 'inF1-top', kind: 'text', frameId: 'f1', left: 20, top: 20, width: 200, height: 60 },
      // Owned by f2, visually sitting inside f2 (and beside P_f2).
      { id: 'P_f2', kind: 'image', frameId: 'f2', left: 520, top: 20, width: 200, height: 150 },
      { id: 'inF2-beside', kind: 'text', frameId: 'f2', left: 760, top: 20, width: 160, height: 150 },
      // Owned by f2, visually sitting inside f1's rectangle.
      { id: 'inF2-overF1', kind: 'text', frameId: 'f2', left: 20, top: 200, width: 200, height: 46 },
    ]
    const doc = buildBoard(cards, {
      frames: [
        makeFrame('f1', { name: 'Left frame', left: 0, top: 0, width: 460, height: 320 }),
        makeFrame('f2', { name: 'Right frame', left: 500, top: 0, width: 460, height: 320 }),
      ],
    })
    assertExactBoxes(doc, cards)

    // Each frame's stored group orders only its own members; inF1-overF2 never attaches to P_f2.
    expect(orderGroup(doc, ['inF1-overF2', 'inF1-top'])).toEqual(['inF1-top', 'inF1-overF2'])
    expect(orderGroup(doc, ['P_f2', 'inF2-beside', 'inF2-overF1'])).toEqual(['P_f2', 'inF2-beside', 'inF2-overF1'])

    // Through readingItems, each card appears under its stored owner frame in that order.
    const items = readingItems(doc, readingOrderOf(doc))
    const byFrame = new Map<string, string[]>()
    for (const item of items) {
      if (item.kind === 'text') byFrame.set(item.frame!.id, [...(byFrame.get(item.frame!.id) ?? []), item.text.id])
      if (item.kind === 'image') byFrame.set(item.frame!.id, [...(byFrame.get(item.frame!.id) ?? []), item.image.id])
    }
    expect(byFrame.get('f1')).toEqual(['inF1-top', 'inF1-overF2'])
    expect(byFrame.get('f2')).toEqual(['P_f2', 'inF2-beside', 'inF2-overF1'])
  })

  it('R7: a caption belongs to the image its captionOf names, even when positioned directly under another image', () => {
    const cards: CardSpec[] = [
      { id: 'imgA', kind: 'image', left: 20, top: 20, width: 200, height: 150 },
      { id: 'imgB', kind: 'image', left: 260, top: 20, width: 200, height: 150 },
      // Attached to imgA by captionOf, even though visually placed right under imgB.
      { id: 'capA', kind: 'caption', captionOf: 'imgA', left: 260, top: 180, width: 200, height: 34 },
    ]
    const doc = buildBoard(cards)
    assertExactBoxes(doc, cards)

    expect(orderGroup(doc, ['imgB', 'imgA'])).toEqual(['imgA', 'imgB'])
    expect(cardIdsFromReadingItems(doc)).toEqual(['imgA', 'capA', 'imgB'])
  })
})

// ---- 9. 200 seeded random boards -----------------------------------------------------------

describe('seeded property check: 200 random boards', () => {
  it('R1–R7: across 200 seeded boards, every group returns exactly its handed-in ids once, deterministically and regardless of input order', () => {
    const shuffleRng = createOrderRng(20261208)

    for (let seed = 1; seed <= 200; seed++) {
      const doc = generateOrderSeededBoard(seed)
      const order = readingOrderOf(doc)

      const imageIds = new Set(doc.objects.flatMap((o) => (o.type === 'image' ? [o.id] : [])))
      const captionIds = new Set<string>()
      const claimedImages = new Set<string>()
      for (const o of doc.objects) {
        if (o.type === 'text' && o.captionOf !== undefined && imageIds.has(o.captionOf) && !claimedImages.has(o.captionOf)) {
          claimedImages.add(o.captionOf)
          captionIds.add(o.id)
        }
      }

      const frameIds = doc.frames.map((f) => f.id)
      const frameSet = new Set(frameIds)
      const groups: Array<{ name: string; ids: string[] }> = [{ name: 'frames', ids: frameIds }]
      for (const fid of frameIds) {
        groups.push({
          name: `frame:${fid}`,
          ids: doc.objects.filter((o) => !captionIds.has(o.id) && o.frameId === fid).map((o) => o.id),
        })
      }
      groups.push({
        name: 'loose',
        ids: doc.objects
          .filter((o) => !captionIds.has(o.id) && (o.frameId === undefined || !frameSet.has(o.frameId)))
          .map((o) => o.id),
      })

      for (const group of groups) {
        const ctx = `seed=${seed} group=${group.name}`
        const first = order(group.ids)
        const second = order(group.ids)
        const shuffled = order(seededShuffle(group.ids, shuffleRng))

        expect(first, `${ctx}: length`).toHaveLength(group.ids.length)
        expect(new Set(first).size, `${ctx}: no duplicates`).toBe(group.ids.length)
        expect([...first].sort(), `${ctx}: exact same ids`).toEqual([...group.ids].sort())
        expect(second, `${ctx}: deterministic`).toEqual(first)
        expect(shuffled, `${ctx}: independent of input order`).toEqual(first)
      }

      // Full board walk through readingItems must also succeed without throwing.
      expect(() => readingItems(doc, order), `seed=${seed}: readingItems`).not.toThrow()
    }
  })
})
