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

  it('keeps what the screen leaves out where it was, with its wires, and the title and look as stored', () => {
    const wire = (id: string, fromFrameId: string, toFrameId: string) => ({ id, fromFrameId, fromEdge: 'right' as const, toFrameId, toEdge: 'left' as const })
    const stored: BoardState = { ...before, objects: [text('empty', 0), ...before.objects.toSpliced(2, 0, text('blank', 60))], wires: [wire('w1', 'a', 'blank'), wire('w2', 'a', 'b'), wire('w3', 'empty', 'loose')], appearance: { style: { background: '#fff' } } as never }
    const seen: BoardState = { ...before, wires: [wire('w2', 'a', 'b')] }
    const after = { ...seen, objects: [...seen.objects.filter((o) => o.id !== 'loose'), text('new', 600)], wires: [...seen.wires!, wire('w4', 'c', 'new')] }
    const saved = onlyDecided(stored, seen, after, { ...shownOf(after), title: 'Being typed' })
    expect(saved.objects.map((o) => o.id)).toEqual(['empty', 'a', 'b', 'blank', 'c', 'new'])
    expect(saved.wires?.map((w) => w.id)).toEqual(['w1', 'w2', 'w4']) // w3 went with its card
    expect(saved).toMatchObject({ title: 'Sleeves', appearance: stored.appearance })
  })

  it('takes a new order of an arranged frame’s cards, and leaves the rest where it was', () => {
    const stored = { ...before, objects: before.objects.toSpliced(1, 0, text('blank', 20)) }
    const [a, b, c, loose] = before.objects as [TextRecord, TextRecord, TextRecord, TextRecord]
    const after = { ...before, objects: [{ ...b, top: 0 }, { ...a, top: 40 }, c, loose] }
    expect(onlyDecided(stored, before, after, shownOf(after)).objects.map((o) => o.id)).toEqual(['blank', 'b', 'a', 'c', 'loose'])
  })

  it('closes up the frame a card was deleted from, and leaves the others', () => {
    const after = { ...before, objects: before.objects.filter((o) => o.id !== 'a') }
    expect(tops(onlyDecided(before, before, after, shownOf(after)))).toEqual({ b: 47, c: 0, loose: 500 })
  })
})
