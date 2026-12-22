import type { Point } from '../model/viewport.ts'

/**
 * What fingers on the board mean (V2, V4, V5, C1 of the phone view). Pure: it is fed where each finger
 * is and when, and gives back what to do. It knows nothing of the board, the view or the page.
 *
 * - One finger that moves pans, from where it passed `SLOP`, so the board never jumps under it.
 * - Two fingers zoom around the point between them and pan as it moves. A third changes nothing. When the
 *   fingers that are down change, what is measured starts again from them, so nothing jumps.
 * - A finger that comes and goes in one place taps. `count` is 2 for the second of two quick taps in one place.
 * - One quick, mostly sideways stroke is a swipe. Its panning is given too: only the caller knows whether a
 *   swipe means anything now.
 * - A gesture that ever held two fingers, or that the phone took back (`cancel`), is never a tap or a swipe.
 */
export interface Finger {
  type: 'down' | 'move' | 'up' | 'cancel'
  id: number
  x: number
  y: number
  /** Milliseconds, on any clock. */
  t: number
}

export type GestureAction =
  /** The first finger came down: whatever is moving stops under it. */
  | { type: 'start' }
  | { type: 'pan'; dx: number; dy: number }
  /** Zoom by `factor` around `from`, which is then at `to`. */
  | { type: 'pinch'; from: Point; to: Point; factor: number }
  | { type: 'tap'; at: Point; count: 1 | 2 }
  | { type: 'swipe'; to: 'next' | 'previous' }
  /** The last finger went. */
  | { type: 'end' }

/** A finger may wander this far, in CSS pixels, and still be a tap. */
export const SLOP = 9
export const TAP_MS = 500
export const DOUBLE_TAP_MS = 320
const DOUBLE_TAP_REACH = 32
export const SWIPE_MS = 600
export const SWIPE_DISTANCE = 44
/** A swipe goes at least this many times further across than down. */
const SWIPE_ACROSS = 1.5
/** Fingers closer than this are measured as this far apart, so a pinch never divides by nothing. */
const LEAST_SPAN = 16

const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const span = (a: Point, b: Point) => Math.max(LEAST_SPAN, Math.hypot(a.x - b.x, a.y - b.y))

export class Gestures {
  /** The fingers down, in the order they came. */
  private readonly fingers = new Map<number, Point>()
  private first: { at: Point; t: number } | null = null
  /** One finger has passed `SLOP`, or two have been down. */
  private moving = false
  /** Neither a tap nor a swipe any more. */
  private spoiled = false
  private lastTap: { at: Point; t: number } | null = null

  feed(f: Finger): GestureAction[] {
    if (f.type === 'down') return this.down(f)
    const was = this.fingers.get(f.id)
    if (!was) return []
    return f.type === 'move' ? this.move(f, was) : this.gone(f)
  }

  /** Every finger is let go of at once: the page was hidden, or something was laid over the board. */
  reset(): GestureAction[] {
    if (this.fingers.size === 0) return []
    this.fingers.clear()
    this.lastTap = null
    return [{ type: 'end' }]
  }

  private down(f: Finger): GestureAction[] {
    const starts = this.fingers.size === 0
    this.fingers.set(f.id, { x: f.x, y: f.y })
    if (!starts) {
      this.moving = true
      this.spoiled = true
      return []
    }
    this.first = { at: { x: f.x, y: f.y }, t: f.t }
    this.moving = false
    this.spoiled = false
    return [{ type: 'start' }]
  }

  private move(f: Finger, was: Point): GestureAction[] {
    const now = { x: f.x, y: f.y }
    if (this.fingers.size === 1) {
      const first = this.first!.at
      if (!this.moving && Math.hypot(now.x - first.x, now.y - first.y) <= SLOP) return []
      this.fingers.set(f.id, now)
      if (!this.moving) {
        this.moving = true
        return []
      }
      return [{ type: 'pan', dx: now.x - was.x, dy: now.y - was.y }]
    }
    const [a, b] = [...this.fingers.keys()] as [number, number]
    const [a0, b0] = [this.fingers.get(a)!, this.fingers.get(b)!]
    this.fingers.set(f.id, now)
    if (f.id !== a && f.id !== b) return []
    const [a1, b1] = [this.fingers.get(a)!, this.fingers.get(b)!]
    return [{ type: 'pinch', from: middle(a0, b0), to: middle(a1, b1), factor: span(a1, b1) / span(a0, b0) }]
  }

  private gone(f: Finger): GestureAction[] {
    this.fingers.delete(f.id)
    if (f.type === 'cancel') this.spoiled = true
    if (this.fingers.size > 0) return []
    const out: GestureAction[] = []
    const { at, t } = this.first!
    const took = f.t - t
    if (this.spoiled) this.lastTap = null
    else if (!this.moving) {
      if (took <= TAP_MS) out.push(this.tap(at, f.t))
    } else {
      this.lastTap = null
      const dx = f.x - at.x
      const dy = f.y - at.y
      if (took <= SWIPE_MS && Math.abs(dx) >= SWIPE_DISTANCE && Math.abs(dx) >= SWIPE_ACROSS * Math.abs(dy)) out.push({ type: 'swipe', to: dx < 0 ? 'next' : 'previous' })
    }
    out.push({ type: 'end' })
    return out
  }

  private tap(at: Point, t: number): GestureAction {
    const last = this.lastTap
    const second = last !== null && t - last.t <= DOUBLE_TAP_MS && Math.hypot(at.x - last.at.x, at.y - last.at.y) <= DOUBLE_TAP_REACH
    this.lastTap = second ? null : { at, t }
    return { type: 'tap', at, count: second ? 2 : 1 }
  }
}
