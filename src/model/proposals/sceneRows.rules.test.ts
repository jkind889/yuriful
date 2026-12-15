/**
 * Rule tests for Step 8d: the proposals Scene lays out the caption of a picture in a Rows frame at the
 * size it is drawn (docs/agent-canvas-slice-8-plan.md, rules R1, R4, R5 and Y49).
 */
import { describe, expect, it } from 'vitest'
import { captionGap } from '../captions.ts'
import type { BoardState } from '../ops.ts'
import type { TextRecord } from '../types.ts'
import { Scene } from './scene.ts'

const rowsBoard = (): BoardState => ({
  title: 'Rows caption',
  frames: [{ id: 'f', name: 'Rows', left: 0, top: 0, width: 600, height: 400, layout: 'rows' }],
  objects: [
    { type: 'image', id: 'photo', assetId: 'a1', left: 16, top: 16, angle: 0, scaleX: 1, scaleY: 1, sourceWidth: 150, sourceHeight: 150, frameId: 'f' },
    // Its own width 100 drawn 1.5 times larger: as wide as the photo.
    { type: 'text', id: 'cap', left: 16, top: 180, angle: 0, text: 'Words', fontSize: 14, width: 100, drawnHeight: 24, scale: 1.5, frameId: 'f', captionOf: 'photo' },
  ],
})

describe('R4, Y49: proposals Scene and a caption in a Rows frame', () => {
  it('R4: a caption reworded under a picture in a Rows frame keeps its scale and its own width, its gap drawn at the scale', () => {
    const scene = new Scene(rowsBoard())
    expect(scene.setWords('cap', 'Updated caption')).toBeNull()
    const cap = scene.object('cap') as TextRecord
    expect(cap.scale).toBe(1.5)
    expect(cap.width).toBe(100)
    expect(cap.left).toBe(16)
    expect(cap.top).toBe(16 + 150 + Math.round(captionGap(14) * 1.5 * 100) / 100)
  })
})
