import type { FrameEdge, TextRecord } from '../types.ts'
import type { Point, Rect, Size } from '../viewport.ts'

/**
 * Where a proposed item goes (agent canvas Slice 7, rules A11 to A15, P3 to P8, T9, T10): a port of the
 * prototype the owner chose from (`docs/agent-canvas-placement-questions/make.cjs`: `near`, `clear`,
 * `slide`, `firstInReadingOrder`). Pure: no DOM, Fabric, Node or server.
 *
 * The prototype steps one unit at a time. Here the same answer is found by jumping straight to the
 * steps where something stops being in the way: the smallest whole number of steps that is clear is
 * either none, or the first step past the end of some rectangle's reach. Every candidate is checked
 * with the prototype's own `near`, so the result is exactly the stepping one.
 */

/** Minimum gap between placed rectangles in board units (rule A13). The styling pass may tune it. */
export const PLACE_GAP = 24

/** The prototype's `near`: the two rectangles come within `PLACE_GAP` of each other. */
function near(a: Rect, b: Rect): boolean {
  return a.left < b.right + PLACE_GAP - 0.01 && b.left < a.right + PLACE_GAP - 0.01 && a.top < b.bottom + PLACE_GAP - 0.01 && b.top < a.bottom + PLACE_GAP - 0.01
}

const clear = (rect: Rect, others: readonly Rect[]): boolean => others.every((o) => !near(rect, o))

const at = (x: number, y: number, size: Size): Rect => ({ left: x, top: y, right: x + size.width, bottom: y + size.height })

/**
 * The whole numbers of steps, from none upward, at which a rectangle starting at `start` and `length`
 * long along one axis may stop being near one of `others` on that axis: none, and the first step past
 * each one's reach (and its neighbours, against rounding).
 */
function candidateSteps(start: number, others: readonly Rect[], axis: 'x' | 'y'): number[] {
  const steps = new Set<number>([0])
  for (const o of others) {
    const reach = (axis === 'x' ? o.right : o.bottom) + PLACE_GAP - 0.01 - start
    const past = Math.ceil(reach)
    for (const k of [past - 1, past, past + 1]) if (k > 0) steps.add(k)
  }
  return [...steps].sort((a, b) => a - b)
}

/** The prototype's `slide`: `rect` moved one unit at a time along (`dx`, `dy`) until it is clear of `others`. */
function slide(rect: Rect, others: readonly Rect[], dx: 0 | 1, dy: 0 | 1): Rect {
  const axis = dx === 1 ? 'x' : 'y'
  const size = { width: rect.right - rect.left, height: rect.bottom - rect.top }
  for (const k of candidateSteps(axis === 'x' ? rect.left : rect.top, others, axis)) {
    const moved = at(rect.left + k * dx, rect.top + k * dy, size)
    if (clear(moved, others)) return moved
  }
  // Unreachable: past every rectangle's reach nothing is near. Kept so the function always answers.
  const far = Math.max(0, ...others.map((o) => Math.ceil((axis === 'x' ? o.right : o.bottom) + PLACE_GAP - (axis === 'x' ? rect.left : rect.top))))
  return at(rect.left + far * dx, rect.top + far * dy, size)
}

/** The prototype's `firstInReadingOrder`: the first clear place in `b`, row by row from the top, left to right. */
function firstInReadingOrder(size: Size, others: readonly Rect[], b: { x0: number; y0: number; x1: number; y1: number }): Rect | null {
  for (const ky of candidateSteps(b.y0, others, 'y')) {
    const y = b.y0 + ky
    if (y + size.height > b.y1) break
    const row = at(b.x0, y, size)
    // Only what is near this row can be in the way across it.
    const across = others.filter((o) => row.top < o.bottom + PLACE_GAP - 0.01 && o.top < row.bottom + PLACE_GAP - 0.01)
    for (const kx of candidateSteps(b.x0, across, 'x')) {
      const x = b.x0 + kx
      if (x + size.width > b.x1) break
      const candidate = at(x, y, size)
      if (clear(candidate, others)) return candidate
    }
  }
  return null
}

/** Places a rectangle of `size` below `target`, sliding downward until clear of `others` (rules A11, A13, P3, P4). */
export function placeBelow(target: Rect, size: Size, others: readonly Rect[]): Point {
  const landed = slide(at(target.left, target.bottom + PLACE_GAP, size), others, 0, 1)
  return { x: landed.left, y: landed.top }
}

/** Places a rectangle of `size` to the right of `target`, sliding rightward until clear of `others` (rules A11, A13, P5). */
export function placeBeside(target: Rect, size: Size, others: readonly Rect[]): Point {
  const landed = slide(at(target.right + PLACE_GAP, target.top, size), others, 1, 0)
  return { x: landed.left, y: landed.top }
}

/**
 * Places a rectangle of `size` at the first clear gap in reading order inside `frame` (its inside edge
 * one `PLACE_GAP` in, T10); a full frame keeps its height and the item runs past the bottom edge
 * (rules A11, A13, P6). Something wider than the inside goes down the inside's left edge.
 */
export function placeInFrame(frame: Rect, size: Size, others: readonly Rect[]): Point {
  const x0 = frame.left + PLACE_GAP
  const y0 = frame.top + PLACE_GAP
  const x1 = frame.right - PLACE_GAP
  const y1 = frame.bottom - PLACE_GAP
  if (size.width > x1 - x0) {
    const landed = slide(at(x0, y0, size), others, 0, 1)
    return { x: landed.left, y: landed.top }
  }
  const inside = firstInReadingOrder(size, others, { x0, y0, x1, y1 })
  if (inside) return { x: inside.left, y: inside.top }
  const lowest = others.reduce((m, o) => Math.max(m, o.bottom), frame.bottom)
  const overflow = firstInReadingOrder(size, others, { x0, y0, x1, y1: lowest + PLACE_GAP + size.height + 1 })
  if (overflow) return { x: overflow.left, y: overflow.top }
  const landed = slide(at(x0, y0, size), others, 0, 1)
  return { x: landed.left, y: landed.top }
}

/**
 * Places a rectangle of `size` one `PLACE_GAP` right of every rectangle in `others`, level with the
 * highest top (rules A11, A13, P7, T10); at `0, 0` when there is nothing.
 */
export function placeAnywhere(size: Size, others: readonly Rect[]): Point {
  void size
  if (others.length === 0) return { x: 0, y: 0 }
  return { x: Math.max(...others.map((o) => o.right)) + PLACE_GAP, y: Math.min(...others.map((o) => o.top)) }
}

/**
 * Chooses the facing frame edges for a proposed wire from `from` to `to` (rule A15): from the right edge
 * to the left edge when the frames' centres are further apart across than down, else from the bottom to
 * the top (also on a tie, T10), turned round when `to` is to the left or above.
 */
export function wireEdges(from: Rect, to: Rect): { fromEdge: FrameEdge; toEdge: FrameEdge } {
  const dx = (to.left + to.right) / 2 - (from.left + from.right) / 2
  const dy = (to.top + to.bottom) / 2 - (from.top + from.bottom) / 2
  if (Math.abs(dx) > Math.abs(dy)) return dx >= 0 ? { fromEdge: 'right', toEdge: 'left' } : { fromEdge: 'left', toEdge: 'right' }
  return dy >= 0 ? { fromEdge: 'bottom', toEdge: 'top' } : { fromEdge: 'top', toEdge: 'bottom' }
}

/** Callback for measuring a draft text card's drawn height at its wrap width (rule A12): the tab's `DomScene.measureRecord`. */
export interface Sizer {
  /** inLayout is a measurement hint only. Long words wrap at the slot edge (L5). */
  textHeight(draft: TextRecord & { inLayout?: boolean }): number
  /** Outside a layout the tab can widen a click-created note to its longest word. */
  looseWidth?(draft: TextRecord): number
}

export { resolveItems } from './resolve.ts'
