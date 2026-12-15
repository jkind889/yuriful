/**
 * Rule tests for Step 8c-2: proposals Scene treats a Grid frame as a layout frame
 * (docs/agent-canvas-slice-8-plan.md, rules E1, Y13, Y27, Y49 and decision 2).
 * Written before the implementation; mirrors src/model/proposals/sceneLayout.rules.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { captionGap } from '../captions.ts'
import type { BoardState } from '../ops.ts'
import type { ImageRecord, TextRecord } from '../types.ts'
import { Scene } from './scene.ts'

const text = (id: string, left: number, top: number, drawnHeight: number, extra: Partial<TextRecord> = {}): TextRecord => ({
  type: 'text',
  id,
  left,
  top,
  angle: 0,
  text: 'Words',
  fontSize: 20,
  width: 150,
  drawnHeight,
  ...extra,
})

const image = (id: string, left: number, top: number, extra: Partial<ImageRecord> = {}): ImageRecord => ({
  type: 'image',
  id,
  assetId: 'a1',
  left,
  top,
  angle: 0,
  scaleX: 1,
  scaleY: 1,
  sourceWidth: 150,
  sourceHeight: 150,
  ...extra,
})

// A 3-column grid frame 506 wide and 100 high: r0 fills row 0 (top 16..166), r1 is below the frame's
// stored bottom (top 178..238, centre y = 208) inside its reach (to y = 254).
const gridBoard = (): BoardState => ({
  title: 'Grid agent board',
  frames: [{ id: 'f', name: 'Grid', left: 0, top: 0, width: 506, height: 100, layout: 'grid', columns: 3 }],
  objects: [
    text('r0', 16, 16, 150, { frameId: 'f' }),
    text('r1', 16, 178, 60, { frameId: 'f' }),
    text('loose', 700, 30, 30),
  ],
})

describe('E1: proposals Scene treats a Grid frame as a layout frame', () => {
  it('E1/decision 2: a resized card below the bottom of a Grid frame stays in it', () => {
    const scene = new Scene(gridBoard())
    expect(scene.resize('r1', { fontSize: 24 })).toBeNull()
    expect(scene.object('r1')?.frameId).toBe('f')
  })

  it('E1/Y27: a Grid frame made shorter lets go of nothing', () => {
    const scene = new Scene(gridBoard())
    expect(scene.resize('f', { height: 40 })).toBeNull()
    expect(scene.object('r0')?.frameId).toBe('f')
    expect(scene.object('r1')?.frameId).toBe('f')
  })

  it('E1/Y13: a card moved into the part of the reach below a Grid frame joins it', () => {
    const scene = new Scene(gridBoard())
    expect(scene.moveOne('loose', 30, 200, undefined)).toBeNull()
    expect(scene.object('loose')?.frameId).toBe('f')
  })

  it('E1/Y49: a snapped caption laid out in a Grid frame sits square to its picture while keeping captionPosition', () => {
    const board: BoardState = {
      title: 'Grid caption',
      frames: [{ id: 'f', name: 'Grid', left: 0, top: 0, width: 506, height: 400, layout: 'grid', columns: 3 }],
      objects: [
        image('photo', 16, 16, { frameId: 'f' }),
        text('cap', 120, 172, 24, {
          frameId: 'f',
          captionOf: 'photo',
          captionPosition: 0.9,
          width: 80,
          fontSize: 14,
        }),
      ],
    }
    const scene = new Scene(board)
    expect(scene.setWords('cap', 'Updated caption')).toBeNull()
    const cap = scene.object('cap') as TextRecord
    // Square under photo: left === photo.left (16), width === photo width (150), top === 16 + 150 + gap.
    expect(cap.left).toBe(16)
    expect(cap.width).toBe(150)
    expect(cap.top).toBe(16 + 150 + captionGap(14))
    expect(cap.captionPosition).toBe(0.9)
  })
})
