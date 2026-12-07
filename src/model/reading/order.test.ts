import { describe, expect, it } from 'vitest'
import { makeDoc, makeFrame, makeText } from './reading.testkit.ts'
import { readingOrderOf } from './order.ts'

// The stand-in order of step 4b, replaced whole (with this file) by step 4a-2.
describe('readingOrderOf: the stand-in order until step 4a-2', () => {
  it('orders by top edge, then left edge, as stored, then by the order the board stores', () => {
    const doc = makeDoc({
      frames: [makeFrame('f-low', { top: 500, left: 0 }), makeFrame('f-high', { top: 0, left: 300 })],
      objects: [
        makeText('t-right', 'b', { top: 100, left: 200 }),
        makeText('t-left', 'a', { top: 100, left: 20 }),
        makeText('t-tie-1', 'c', { top: 300, left: 20 }),
        makeText('t-tie-2', 'd', { top: 300, left: 20 }),
        makeText('t-top', 'e', { top: -40, left: 900 }),
      ],
    })
    const order = readingOrderOf(doc)
    expect(order(['f-low', 'f-high'])).toEqual(['f-high', 'f-low'])
    expect(order(['t-tie-2', 't-right', 't-tie-1', 't-left', 't-top'])).toEqual(['t-top', 't-left', 't-right', 't-tie-1', 't-tie-2'])
  })
})
