/** The rules of fingers on the phone view's board (V2, V4, V5, C1), on the pure machine. */
import { describe, expect, it } from 'vitest'
import { DOUBLE_TAP_MS, Gestures, SLOP, SWIPE_MS, TAP_MS } from './gestures.ts'
import type { Finger, GestureAction } from './gestures.ts'

type Step = [type: Finger['type'], id: number, x: number, y: number, t: number]

function play(steps: Step[], g = new Gestures()): GestureAction[] {
  return steps.flatMap(([type, id, x, y, t]) => g.feed({ type, id, x, y, t }))
}
const kinds = (actions: GestureAction[]) => actions.map((a) => a.type)
const panned = (actions: GestureAction[]) =>
  actions.reduce((sum, a) => (a.type === 'pan' ? { x: sum.x + a.dx, y: sum.y + a.dy } : sum), { x: 0, y: 0 })
/** Where a point of the screen ends up after the actions. */
const carried = (actions: GestureAction[], p: { x: number; y: number }) =>
  actions.reduce((q, a) => {
    if (a.type === 'pan') return { x: q.x + a.dx, y: q.y + a.dy }
    if (a.type === 'pinch') return { x: a.to.x + (q.x - a.from.x) * a.factor, y: a.to.y + (q.y - a.from.y) * a.factor }
    return q
  }, p)

describe('one finger', () => {
  it('taps when it comes and goes in one place', () => {
    expect(play([['down', 1, 100, 200, 0], ['up', 1, 100, 200, 80]])).toEqual([
      { type: 'start' },
      { type: 'tap', at: { x: 100, y: 200 }, count: 1 },
      { type: 'end' },
    ])
  })

  it('still taps when it wanders inside the slop, and pans nothing', () => {
    expect(kinds(play([['down', 1, 100, 200, 0], ['move', 1, 100 + SLOP, 200, 30], ['up', 1, 100 + SLOP, 200, 80]]))).toEqual(['start', 'tap', 'end'])
  })

  it('does not tap when it rests', () => {
    expect(kinds(play([['down', 1, 100, 200, 0], ['up', 1, 100, 200, TAP_MS + 1]]))).toEqual(['start', 'end'])
  })

  it('pans from where it passed the slop, so the board does not jump', () => {
    const actions = play([['down', 1, 100, 100, 0], ['move', 1, 100, 120, 16], ['move', 1, 100, 150, 32], ['move', 1, 90, 170, 48]])
    expect(kinds(actions)).toEqual(['start', 'pan', 'pan'])
    expect(panned(actions)).toEqual({ x: -10, y: 50 })
  })

  it('ends a slow drag with no swipe', () => {
    const actions = play([['down', 1, 300, 100, 0], ['move', 1, 280, 100, 100], ['move', 1, 100, 100, SWIPE_MS], ['up', 1, 100, 100, SWIPE_MS + 1]])
    expect(kinds(actions)).toEqual(['start', 'pan', 'end'])
  })
})

describe('swipe', () => {
  const stroke = (dx: number, dy: number) => play([['down', 1, 200, 400, 0], ['move', 1, 200 + dx / 2, 400 + dy / 2, 60], ['move', 1, 200 + dx, 400 + dy, 120], ['up', 1, 200 + dx, 400 + dy, 130]])
  it('to the left is the next frame, to the right the previous one', () => {
    expect(stroke(-120, 10)).toContainEqual({ type: 'swipe', to: 'next' })
    expect(stroke(120, -10)).toContainEqual({ type: 'swipe', to: 'previous' })
  })
  it('is not a short stroke, a downward one or a slanting one', () => {
    for (const [dx, dy] of [[-30, 0], [0, 200], [-100, 100]] as const) expect(kinds(stroke(dx, dy))).not.toContain('swipe')
  })
  it('gives its panning as well, for a caller to whom it means nothing', () => {
    expect(panned(stroke(-120, 10)).x).toBe(-60)
  })
})

describe('double tap', () => {
  const twice = (gap: number, dx = 0) => play([['down', 1, 50, 50, 0], ['up', 1, 50, 50, 40], ['down', 1, 50 + dx, 50, gap], ['up', 1, 50 + dx, 50, gap + 40]])
  const counts = (actions: GestureAction[]) => actions.flatMap((a) => (a.type === 'tap' ? [a.count] : []))
  it('marks the second of two quick taps in one place', () => {
    expect(counts(twice(150))).toEqual([1, 2])
  })
  it('does not mark a later tap or one elsewhere', () => {
    expect(counts(twice(DOUBLE_TAP_MS + 41))).toEqual([1, 1])
    expect(counts(twice(150, 80))).toEqual([1, 1])
  })
  it('starts counting again after two', () => {
    const g = new Gestures()
    const taps = [0, 100, 200].flatMap((t) => play([['down', 1, 50, 50, t], ['up', 1, 50, 50, t + 20]], g))
    expect(counts(taps)).toEqual([1, 2, 1])
  })
})

describe('two fingers', () => {
  it('keep the points under both fingers under them, zooming and panning at once', () => {
    const actions = play([
      ['down', 1, 100, 300, 0],
      ['down', 2, 200, 300, 5],
      ['move', 1, 80, 320, 16],
      ['move', 2, 260, 320, 16],
      ['move', 1, 40, 340, 32],
      ['move', 2, 300, 340, 32],
    ])
    const a = carried(actions, { x: 100, y: 300 })
    const b = carried(actions, { x: 200, y: 300 })
    expect(a.x).toBeCloseTo(40, 0)
    expect(b.x).toBeCloseTo(300, 0)
    expect((a.y + b.y) / 2).toBeCloseTo(340, 0)
  })

  it('go on as a pan without a jump when one is lifted', () => {
    for (const [lifted, left, x] of [[1, 2, 260], [2, 1, 60]] as const) {
      const g = new Gestures()
      play([['down', 1, 100, 300, 0], ['down', 2, 200, 300, 5], ['move', 1, 60, 300, 16], ['move', 2, 260, 300, 16]], g)
      expect(g.feed({ type: 'up', id: lifted, x: 0, y: 0, t: 20 })).toEqual([])
      expect(g.feed({ type: 'move', id: left, x: x + 3, y: 302, t: 30 })).toEqual([{ type: 'pan', dx: 3, dy: 2 }])
    }
  })

  it('never tap or swipe, however quick', () => {
    const tap = play([['down', 1, 100, 300, 0], ['down', 2, 200, 300, 5], ['up', 2, 200, 300, 40], ['up', 1, 100, 300, 45]])
    expect(kinds(tap)).toEqual(['start', 'end'])
    const stroke = play([['down', 1, 300, 300, 0], ['down', 2, 310, 300, 5], ['up', 2, 310, 300, 10], ['move', 1, 100, 300, 60], ['up', 1, 100, 300, 70]])
    expect(kinds(stroke)).not.toContain('swipe')
  })

  it('take no notice of a third, and carry on from it when one of the two goes', () => {
    const g = new Gestures()
    play([['down', 1, 100, 300, 0], ['down', 2, 200, 300, 5], ['down', 3, 300, 500, 10]], g)
    expect(g.feed({ type: 'move', id: 3, x: 320, y: 520, t: 16 })).toEqual([])
    expect(g.feed({ type: 'up', id: 1, x: 100, y: 300, t: 20 })).toEqual([])
    const [next] = g.feed({ type: 'move', id: 2, x: 201, y: 300, t: 30 })
    expect(next).toMatchObject({ type: 'pinch', from: { x: 260, y: 410 } })
    expect((next as { factor: number }).factor).toBeCloseTo(1, 1)
  })

  it('stay finite when they meet', () => {
    const actions = play([['down', 1, 100, 300, 0], ['down', 2, 200, 300, 5], ['move', 2, 100, 300, 16], ['move', 2, 200, 300, 32]])
    for (const a of actions) if (a.type === 'pinch') expect(a.factor > 0 && Number.isFinite(a.factor)).toBe(true)
  })
})

describe('interruptions', () => {
  it('a finger the phone took back neither taps nor swipes, and the next touch starts afresh', () => {
    const g = new Gestures()
    expect(kinds(play([['down', 1, 100, 300, 0], ['cancel', 1, 100, 300, 30]], g))).toEqual(['start', 'end'])
    expect(kinds(play([['down', 1, 300, 300, 40], ['move', 1, 200, 300, 60], ['cancel', 1, 100, 300, 80]], g))).toEqual(['start', 'end'])
    expect(kinds(play([['down', 5, 100, 300, 100], ['up', 5, 100, 300, 130]], g))).toEqual(['start', 'tap', 'end'])
  })
  it('one of two taken back leaves the other panning', () => {
    const g = new Gestures()
    play([['down', 1, 100, 300, 0], ['down', 2, 200, 300, 5], ['cancel', 2, 200, 300, 10]], g)
    expect(g.feed({ type: 'move', id: 1, x: 104, y: 300, t: 20 })).toEqual([{ type: 'pan', dx: 4, dy: 0 }])
  })
  it('a finger never seen coming down is ignored', () => {
    expect(play([['move', 9, 1, 1, 0], ['up', 9, 1, 1, 5]])).toEqual([])
  })
  it('reset lets every finger go, once', () => {
    const g = new Gestures()
    play([['down', 1, 100, 300, 0], ['down', 2, 200, 300, 5]], g)
    expect(g.reset()).toEqual([{ type: 'end' }])
    expect(g.reset()).toEqual([])
    expect(g.feed({ type: 'up', id: 1, x: 100, y: 300, t: 9 })).toEqual([])
  })
})
