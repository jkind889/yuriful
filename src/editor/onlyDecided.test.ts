import { describe, expect, it } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { BoardState } from '../model/ops.ts'
import type { BoardDoc, FrameRecord, TextRecord } from '../model/types.ts'
import { onlyDecided } from './onlyDecided.ts'

const frame = (id: string, layout?: boolean): FrameRecord => ({ id, name: id, left: 0, top: 0, width: 400, height: 300, ...(layout && { layout: { mode: 'column', gap: 12, padding: 12 } }) }) as FrameRecord
const text = (id: string, top: number, frameId?: string): TextRecord => ({ type: 'text', id, text: id, left: 0, top, angle: 0, width: 200, fontSize: 20, ...(frameId && { frameId }) })
const board = (frames: FrameRecord[], objects: TextRecord[]): BoardState => ({ title: 'Sleeves', frames, objects })
/** The board as a phone draws it: every card a little lower, because its fonts are taller. */
const shownOf = (b: BoardState): BoardDoc => ({ ...createEmptyDoc(), ...b, objects: b.objects.map((o) => ({ ...o, top: o.top + 7 })) })
const tops = (doc: BoardDoc) => Object.fromEntries(doc.objects.map((o) => [o.id, o.top]))

describe('onlyDecided', () => {
  const before = board([frame('row', true), frame('other', true)], [text('a', 0, 'row'), text('b', 40, 'row'), text('c', 0, 'other'), text('loose', 500)])

  it('takes a new loose card from the screen and nothing else', () => {
    const after = { ...before, objects: [...before.objects, text('new', 600)] }
    expect(tops(onlyDecided(before, before, after, shownOf(after)))).toEqual({ a: 0, b: 40, c: 0, loose: 500, new: 607 })
  })

  it('takes the cards arranged together with a new one', () => {
    const after = { ...before, objects: [...before.objects, text('new', 80, 'row')] }
    expect(tops(onlyDecided(before, before, after, shownOf(after)))).toEqual({ a: 7, b: 47, c: 0, loose: 500, new: 87 })
  })

  it('closes up the frame a card was deleted from, and leaves the others', () => {
    const after = { ...before, objects: before.objects.filter((o) => o.id !== 'a') }
    expect(tops(onlyDecided(before, before, after, shownOf(after)))).toEqual({ b: 47, c: 0, loose: 500 })
  })
})
