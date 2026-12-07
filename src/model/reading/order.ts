import type { BoardDoc } from '../types.ts'
import type { ReadingOrder } from './boardToMarkdown.ts'

/**
 * The order the command reads a board in until step 4a-2 lands (agent canvas Slice 4, "The order
 * the command uses until step 4a-2 lands"): top edge, then left edge, as stored; then the order the
 * board stores, so that it is the same every time. A stand-in, not a decision: step 4a-2 replaces
 * this function whole, and nothing may depend on how it orders.
 */
export function readingOrderOf(doc: BoardDoc): ReadingOrder {
  const place = new Map<string, { top: number; left: number; stored: number }>()
  ;[...doc.frames, ...doc.objects].forEach((r, stored) => {
    if (!place.has(r.id)) place.set(r.id, { top: r.top, left: r.left, stored })
  })
  const far = { top: Infinity, left: Infinity, stored: Infinity }
  return (ids) =>
    [...ids].sort((a, b) => {
      const p = place.get(a) ?? far
      const q = place.get(b) ?? far
      return p.top - q.top || p.left - q.left || p.stored - q.stored
    })
}
