/** What fingers and buttons do to the phone's view of a board (V1 to V6, V8, V10). */
import { describe, expect, it } from 'vitest'
import type { Viewport } from '../model/types.ts'
import type { Point, Rect } from '../model/viewport.ts'
import type { GestureAction } from './gestures.ts'
import { BoardMover } from './mover.ts'
import type { MoverHost } from './mover.ts'
import { fitInto } from './view.ts'

const FRAMES: Record<string, Rect> = {
  one: { left: 0, top: 0, right: 1000, bottom: 700 },
  two: { left: 1200, top: 0, right: 2200, bottom: 700 },
  three: { left: 0, top: 900, right: 1000, bottom: 1600 },
}
const BOARD: Rect = { left: 0, top: 0, right: 2200, bottom: 1600 }
const insets = { top: 80, right: 12, bottom: 20, left: 12 }

function setup(opts: { reduced?: boolean; onTap?: (m: BoardMover, at: Point) => void } = {}) {
  let view: Viewport = { zoom: 1, panX: 0, panY: 0 }
  let size = { width: 390, height: 844 }
  let clock = 0
  let next: (() => void) | null = null
  const frames = { ...FRAMES }
  const drawn: Viewport[] = []
  const taps: Point[] = []
  const host: MoverHost = {
    view: () => view,
    setView: (v) => void drawn.push((view = v)),
    size: () => size,
    bounds: () => BOARD,
    wholeView: (i) => fitInto(BOARD, size, i),
    frameView: (id, i) => (frames[id] ? fitInto(frames[id], size, i) : null),
    frameBounds: (id) => frames[id] ?? null,
    frameOrder: () => Object.keys(frames),
    insets: () => insets,
    reduced: () => opts.reduced ?? false,
    tapped: (at) => (taps.push(at), opts.onTap?.(mover, at)),
    changed: () => {},
    now: () => clock,
    nextFrame: (then) => ((next = then), 1),
    cancelFrame: () => void (next = null),
  }
  const mover = new BoardMover(host)
  /** Draws a frame `ms` later. */
  const frame = (ms = 16) => {
    clock += ms
    const then = next
    next = null
    then?.()
  }
  const rest = () => {
    for (let i = 0; next && i < 50; i++) frame()
  }
  mover.showWhole(true)
  const pan = (dx: number, dy: number, end: GestureAction[] = []) => mover.feed([{ type: 'start' }, { type: 'pan', dx, dy }, ...end, { type: 'end' }])
  const swipe = (to: 'next' | 'previous') => pan(to === 'next' ? -90 : 90, 4, [{ type: 'swipe', to }])
  const turn = () => {
    const was = size
    size = { width: 844, height: 390 }
    mover.resized(was)
  }
  const at = (id: string) => fitInto(frames[id]!, size, insets)
  return { mover, drawn, taps, frame, rest, pan, swipe, turn, at, frames, view: () => view, whole: () => fitInto(BOARD, size, insets) }
}

describe('opening and Fit', () => {
  it('opens on the whole board at once, and Fit comes back to it and leaves the frame', () => {
    const t = setup()
    expect(t.view()).toEqual(t.whole())
    expect([t.mover.whole, t.mover.frame]).toEqual([true, null])
    t.mover.showFrame('two')
    t.rest()
    expect(t.view()).toEqual(t.at('two'))
    expect([t.mover.whole, t.mover.frame]).toEqual([false, 'two'])
    t.mover.showWhole()
    t.rest()
    expect(t.view()).toEqual(t.whole())
    expect(t.mover.frame).toBeNull()
  })

  it('moves in about 200 ms, and at once for less motion', () => {
    const t = setup()
    t.mover.showFrame('two')
    t.frame(100)
    expect(t.view().zoom).toBeGreaterThan(t.whole().zoom)
    expect(t.view().zoom).toBeLessThan(t.at('two').zoom)
    t.frame(100)
    expect(t.view()).toEqual(t.at('two'))
    const still = setup({ reduced: true })
    still.mover.showFrame('two')
    expect(still.view()).toEqual(still.at('two'))
  })
})

describe('frames', () => {
  const open = (id: string) => {
    const t = setup()
    t.mover.showFrame(id)
    t.rest()
    return t
  }
  it('swipes on in order, back again, and stops at the ends', () => {
    const t = open('one')
    const seen = (['next', 'next', 'next', 'previous', 'previous', 'previous'] as const).map((to) => {
      t.swipe(to)
      t.rest()
      expect(t.view()).toEqual(t.at(t.mover.frame!))
      return t.mover.frame
    })
    expect(seen).toEqual(['two', 'three', 'three', 'two', 'one', 'one'])
  })
  it('takes a second swipe before the first has finished moving', () => {
    const t = open('one')
    t.swipe('next')
    t.frame(60)
    t.swipe('next')
    t.rest()
    expect(t.mover.frame).toBe('three')
  })
  it('only pans once the person has zoomed in or panned away, and keeps the frame open', () => {
    const t = open('one')
    t.mover.feed([{ type: 'start' }, { type: 'pinch', from: { x: 195, y: 400 }, to: { x: 195, y: 400 }, factor: 2 }, { type: 'end' }])
    t.rest()
    const zoomed = t.view()
    t.swipe('next')
    t.rest()
    expect(t.mover.frame).toBe('one')
    expect(t.view()).toMatchObject({ zoom: zoomed.zoom, panX: zoomed.panX - 90 })
    const u = open('one')
    u.pan(0, 120)
    u.rest()
    u.swipe('next')
    u.rest()
    expect(u.mover.frame).toBe('one')
  })
  it('goes back when a finger only slipped, and still swipes', () => {
    const t = open('one')
    t.pan(12, -9)
    t.rest()
    expect(t.view()).toEqual(t.at('one'))
    t.swipe('next')
    expect(t.mover.frame).toBe('two')
  })
  it('steps from a frame that was panned away from', () => {
    const t = open('one')
    t.pan(0, 200)
    t.mover.step(1)
    t.rest()
    expect(t.view()).toEqual(t.at('two'))
  })
  it('names the frame a drag or pinch from a frame at rest leaves in the middle, and goes on from there', () => {
    // 'three' lies 900 below 'one'.
    const drag = (t: ReturnType<typeof setup>) => t.pan(0, -900 * t.at('one').zoom)
    const pinch = (t: ReturnType<typeof setup>) =>
      t.mover.feed([{ type: 'start' }, { type: 'pinch', from: { x: 195, y: 452 }, to: { x: 195, y: 452 - 900 * t.at('one').zoom }, factor: 1.2 }, { type: 'end' }])
    for (const move of [drag, pinch]) {
      const t = open('one')
      move(t)
      t.rest()
      const left = t.view()
      expect([t.mover.frame, t.mover.whole]).toEqual(['three', false])
      t.swipe('previous') // the view is no fitted frame, so a finger only pans
      t.rest()
      expect(t.view()).toMatchObject({ zoom: left.zoom, panX: left.panX + 90 })
      expect(t.mover.frame).toBe('three')
      t.mover.step(-1)
      t.rest()
      expect([t.mover.frame, t.view()]).toEqual(['two', t.at('two')])
    }
  })
  it('names the frame in the middle after a second drag too, and however small it shows', () => {
    const t = open('one')
    t.pan(0, 200)
    t.pan(0, -200 - 900 * t.at('one').zoom)
    expect(t.mover.frame).toBe('three')
    const u = open('one')
    u.frames.three = { left: 450, top: 1200, right: 550, bottom: 1270 }
    u.pan(0, -885 * u.at('one').zoom)
    expect(u.mover.frame).toBe('three')
  })
  it('keeps the open frame named where there is none, or while it is in the middle itself', () => {
    const t = open('one')
    t.pan(0, -450 * t.at('one').zoom)
    t.rest()
    expect([t.mover.frame, t.mover.whole]).toEqual(['one', false])
    t.mover.step(1)
    t.rest()
    expect(t.view()).toEqual(t.at('two'))
    const u = open('one')
    u.frames.three = { left: 0, top: 300, right: 1000, bottom: 1000 }
    u.pan(0, -60)
    expect(u.mover.frame).toBe('one')
  })
  it('a swipe or a pinch over the whole board opens nothing', () => {
    const t = setup()
    t.swipe('next')
    t.rest()
    expect(t.mover.frame).toBeNull()
    t.mover.feed([{ type: 'start' }, { type: 'pinch', from: { x: 100, y: 400 }, to: { x: 195, y: 452 }, factor: 3 }, { type: 'end' }])
    expect(t.mover.frame).toBeNull()
  })
})

describe('fingers', () => {
  it('moves the board once a drawn frame, however many moves came', () => {
    const t = setup()
    const before = t.drawn.length
    t.mover.feed([{ type: 'start' }])
    const started = t.drawn.length
    for (let i = 0; i < 20; i++) t.mover.feed([{ type: 'pan', dx: 3, dy: 0 }])
    expect(t.drawn.length).toBe(started)
    t.frame()
    expect(t.drawn.length).toBe(started + 1)
    expect(t.view().panX).toBeCloseTo(t.whole().panX + 60)
    expect(started - before).toBeLessThanOrEqual(1)
  })
  it('stops a move under a finger, and finishes it when the finger did nothing', () => {
    const t = setup()
    t.mover.showFrame('two')
    t.frame(80)
    t.mover.feed([{ type: 'start' }])
    const held = t.view()
    t.frame(80)
    expect(t.view()).toEqual(held)
    t.mover.feed([{ type: 'end' }])
    t.rest()
    expect(t.view()).toEqual(t.at('two'))
  })
  it.each([
    { ms: 16, left: 'on the frame it came from', frame: 'one' },
    { ms: 41, left: 'between the two', frame: null },
    { ms: 110, left: 'on the frame it was going to', frame: 'two' },
  ])('takes over from a move after $ms ms, and names what it leaves the view on: $left', ({ ms, frame }) => {
    for (const [dx, dy, factor] of [[0, 60, 1], [40, 60, 1.2]] as const) {
      const t = setup()
      t.mover.showFrame('one')
      t.rest()
      t.mover.step(1)
      t.frame(ms)
      const from = t.view()
      expect(from).not.toEqual(t.at('two'))
      const mid = { x: 195, y: 452 }
      t.mover.feed([{ type: 'start' }, factor === 1 ? { type: 'pan', dx, dy } : { type: 'pinch', from: mid, to: mid, factor }, { type: 'end' }])
      t.rest()
      expect(t.view().zoom).toBeCloseTo(from.zoom * factor)
      if (factor === 1) expect(t.view()).toEqual({ ...from, panY: from.panY + dy })
      expect([t.mover.frame, t.mover.whole]).toEqual([frame, false])
    }
  })
  it('names no frame when a move that had just left the whole board is stopped', () => {
    const t = setup()
    t.mover.showFrame('one')
    t.frame(4)
    t.pan(0, 60)
    t.rest()
    expect([t.mover.frame, t.mover.whole]).toEqual([null, false])
  })
  it('zooms out no further than the whole board, and is then the whole board', () => {
    const t = setup()
    t.mover.showFrame('two')
    t.rest()
    const mid = { x: 195, y: 400 }
    t.mover.feed([{ type: 'start' }, { type: 'pinch', from: mid, to: mid, factor: 0.1 }])
    t.frame()
    expect(t.view().zoom).toBeCloseTo(t.whole().zoom)
    t.mover.feed([{ type: 'end' }])
    t.rest()
    expect(t.view()).toEqual(t.whole())
    expect([t.mover.whole, t.mover.frame]).toEqual([true, null])
  })
  it('gives a tap once, not the second of a double tap, and a tap can move the view', () => {
    const t = setup({ onTap: (m) => m.showFrame('three') })
    t.mover.feed([{ type: 'start' }, { type: 'tap', at: { x: 5, y: 6 }, count: 1 }, { type: 'end' }])
    t.mover.feed([{ type: 'start' }, { type: 'tap', at: { x: 5, y: 6 }, count: 2 }, { type: 'end' }])
    t.rest()
    expect(t.taps).toEqual([{ x: 5, y: 6 }])
    expect(t.view()).toEqual(t.at('three'))
  })
})

describe('changes and turning', () => {
  it('keeps the view when the board changes, and closes a frame that went', () => {
    const t = setup()
    t.mover.showFrame('two')
    t.rest()
    const view = t.view()
    t.mover.boardChanged()
    expect(t.mover.frame).toBe('two')
    delete t.frames.two
    t.mover.boardChanged()
    t.rest()
    expect(t.view()).toEqual(view)
    expect([t.mover.frame, t.mover.whole]).toEqual([null, false])
  })
  it('fits the whole board or the open frame again, and keeps the centre of any other view', () => {
    const whole = setup()
    whole.turn()
    expect(whole.view()).toEqual(whole.whole())
    const framed = setup()
    framed.mover.showFrame('two')
    framed.turn()
    expect(framed.view()).toEqual(framed.at('two'))
    const free = setup()
    free.pan(100, 60)
    free.frame()
    const was = free.view()
    free.turn()
    expect(free.view()).toEqual({ zoom: was.zoom, panX: was.panX + 227, panY: was.panY - 227 })
  })
})

describe('while a sheet is open', () => {
  it('opens nothing on the board, and comes back to the view that was there', () => {
    const t = setup()
    t.mover.showFrame('one')
    t.rest()
    const view = t.view()
    t.mover.look({ zoom: 0.9, panX: 5, panY: 5 })
    t.rest()
    t.mover.feed([{ type: 'start' }, { type: 'tap', at: { x: 5, y: 6 }, count: 1 }, { type: 'end' }])
    t.swipe('next')
    t.pan(0, 70)
    t.rest()
    expect(t.taps).toEqual([])
    expect(t.view()).not.toEqual(view)
    t.mover.release()
    t.rest()
    expect(t.view()).toEqual(view)
    expect(t.mover.frame).toBe('one')
    t.swipe('next')
    expect(t.mover.frame).toBe('two')
  })
  it('fits again when the phone was turned meanwhile', () => {
    const t = setup()
    t.mover.look({ zoom: 0.9, panX: 5, panY: 5 })
    t.turn()
    t.mover.release()
    t.rest()
    expect(t.view()).toEqual(t.whole())
  })
})
