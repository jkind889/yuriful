import { arrange } from './frameLayout.ts'
import type { Drop, LayoutFrame, LayoutPiece, LayoutSettings, Placed } from './frameLayout.ts'

// What a drop does to a layout frame's order (docs/agent-canvas-slice-8-plan.md, rules Y23, Y26, L1
// and L2). Pure: the editor gives it the frame as it stood when the drag began and what `dropAt` said.

/**
 * The frame's order after a drop: the cards not dropped, in the order `drop.order` gives when it
 * gives one (rule L2), else as they were, with the dropped cards put in at `drop.index`, keeping
 * their own order (rule Y23).
 */
export function orderAfterDrop(others: readonly string[], dropped: readonly string[], drop: Drop): string[] {
  let rest = [...others]
  if (drop.order) {
    const listed = new Set(drop.order)
    rest = [...drop.order.filter((id) => others.includes(id)), ...others.filter((id) => !listed.has(id))]
  }
  const at = Math.min(rest.length, Math.max(0, Number.isFinite(drop.index) ? Math.floor(drop.index) : rest.length))
  return [...rest.slice(0, at), ...dropped, ...rest.slice(at)]
}

/** How far a place may be from where it stood and still count as the same place (board units). */
const SAME_PLACE = 0.05

/**
 * Rule Y26, last sentence: true when arranging `order`, each card remembering the column `columns`
 * gives it, puts every card of `standing` (the frame as it stood when the drag began, rule L1) where it
 * stood, remembering the column it remembered (`remembered`). Then the drop changes nothing: the stored
 * order is kept and no undo step is made. Each card keeps the size it had (`standing`); `pieces` must
 * mark a text card `flows`, as the editor's arrangement does (rule E5).
 */
export function dropMovesNothing(
  frame: LayoutFrame,
  settings: LayoutSettings,
  standing: readonly Placed[],
  order: readonly string[],
  pieces: ReadonlyMap<string, LayoutPiece>,
  columns: ReadonlyMap<string, number | undefined>,
  remembered: ReadonlyMap<string, number | undefined>,
): boolean {
  if (order.length !== standing.length) return false
  const stood = new Map(standing.map((p) => [p.id, p]))
  if (order.some((id) => !stood.has(id) || !pieces.has(id))) return false
  const placed = arrange(
    frame,
    settings,
    order.map((id) => {
      const piece = { ...pieces.get(id)! }
      const column = columns.get(id)
      if (column === undefined) delete piece.column
      else piece.column = column
      return piece
    }),
    // Each card is measured as it stood (rules Y21, E3, E5). Column and masonry read only the height; a
    // grid reads the whole box, so a picture narrower than its cell is centred in it as it was arranged.
    // In a grid a card's slot does not depend on the order, so its measure is the one it was given.
    (id) => {
      const s = stood.get(id)!
      return { width: s.width, height: s.height }
    },
  )
  return placed.every((p) => {
    const s = stood.get(p.id)!
    const near = (a: number, b: number) => Math.abs(a - b) <= SAME_PLACE
    const column = p.column ?? columns.get(p.id)
    return near(p.left, s.left) && near(p.top, s.top) && near(p.width, s.width) && column === remembered.get(p.id)
  })
}
