import { describe, expect, it } from 'vitest'
import type { BoardState } from '../ops.ts'
import type { FrameRecord, TextRecord } from '../types.ts'
import { Scene } from './scene.ts'

/**
 * An agent's proposal judges a layout frame as the editor does (Slice 8, review fixes of Step 8b, point 2):
 * by its reach over the cards it holds (rule Y13), keeping a card a resize leaves below the frame's bottom
 * (decision 2), and letting go of nothing when the frame itself is resized (Y27). A freeform frame keeps
 * its rule.
 */

const text = (id: string, top: number, drawnHeight: number, extra: Partial<TextRecord> = {}): TextRecord => ({
  type: 'text',
  id,
  left: 16,
  top,
  angle: 0,
  text: 'Words',
  fontSize: 20,
  width: 268,
  drawnHeight,
  ...extra,
})

// A column 300 wide and 100 high: t1 fills it, t2 runs below its bottom (centre at y 178), inside its reach (to y 224).
const board = (layout?: FrameRecord['layout']): BoardState => ({
  title: 'Agent board',
  frames: [{ id: 'f', name: 'Mood', left: 0, top: 0, width: 300, height: 100, ...(layout && { layout }) }],
  objects: [text('t1', 16, 120, { frameId: 'f' }), text('t2', 148, 60, { frameId: 'f' }), text('loose', 600, 30)],
})

describe('proposals and a layout frame', () => {
  it('a resized card below the bottom of a Column frame stays in it', () => {
    const scene = new Scene(board('column'))
    expect(scene.resize('t2', { fontSize: 24 })).toBeNull()
    expect(scene.object('t2')?.frameId).toBe('f')
  })

  it('a Masonry frame made shorter lets go of nothing', () => {
    const scene = new Scene(board('masonry'))
    expect(scene.resize('f', { height: 40 })).toBeNull()
    expect(scene.object('t1')?.frameId).toBe('f')
    expect(scene.object('t2')?.frameId).toBe('f')
  })

  it('a card moved into the part of the reach below the frame joins it', () => {
    const scene = new Scene(board('column'))
    expect(scene.moveOne('loose', 30, 200, undefined)).toBeNull()
    expect(scene.object('loose')?.frameId).toBe('f')
  })

  it('a freeform frame keeps its rule: a resized card whose middle is outside lets go, and a shorter frame releases it', () => {
    const resized = new Scene(board())
    resized.resize('t2', { fontSize: 24 })
    expect(resized.object('t2')?.frameId).toBeUndefined()
    const shorter = new Scene(board())
    shorter.resize('f', { height: 40 })
    expect(shorter.object('t2')?.frameId).toBeUndefined()
    const moved = new Scene(board())
    moved.moveOne('loose', 30, 200, undefined)
    expect(moved.object('loose')?.frameId).toBeUndefined()
  })
})
