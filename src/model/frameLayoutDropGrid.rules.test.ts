/**
 * Pure rule tests for Step 8c-2, rule E5 (docs/agent-canvas-slice-8-plan.md, "Grid in the editor"
 * and "Grid, made exact" note on `dropMovesNothing`): putting a card back where it was in a Grid
 * frame changes nothing, including a portrait picture narrower than its cell.
 */
import { describe, expect, it } from 'vitest'
import { arrange } from './frameLayout.ts'
import type { LayoutFrame, LayoutPiece, LayoutSettings } from './frameLayout.ts'
import { dropMovesNothing } from './frameLayoutDrop.ts'
import { makeGridFit } from './frameLayoutGrid.testkit.ts'

const frame: LayoutFrame = { left: 40, top: 20, width: 506, height: 600 } // 3 cols of 150
const grid3: LayoutSettings = { layout: 'grid', columns: 3, rowHeight: 180 }

describe('E5: dropMovesNothing in a Grid frame', () => {
  it('E5: returns true when every card stays in its place — including a portrait narrower than its cell, a note, a captioned picture and a span: 2 picture', () => {
    const pieces: LayoutPiece[] = [
      { id: 'note', aspect: 1, flows: true },
      { id: 'square', aspect: 1 },
      { id: 'portrait', aspect: 0.5 }, // 75 x 150, narrower than its 150-wide cell!
      { id: 'captioned', aspect: 0.6 }, // 90 x 150 + 28 caption = 90 x 178
      { id: 'wide', aspect: 2.5, span: 2 }, // 312 x 124.8 across cols 1-2
    ]
    const standing = arrange(
      frame,
      grid3,
      pieces,
      makeGridFit(pieces, { textHeights: { note: 48 }, captions: { captioned: 28 } }),
    )
    // Confirm the portrait really is narrower than its 150-wide cell and centred inside it.
    const portrait = standing.find((p) => p.id === 'portrait')!
    expect(portrait.width).toBeCloseTo(75, 6)

    const order = pieces.map((p) => p.id)
    const pieceMap = new Map(pieces.map((p) => [p.id, p]))
    const noColumns = new Map<string, number | undefined>(pieces.map((p) => [p.id, undefined]))

    expect(dropMovesNothing(frame, grid3, standing, order, pieceMap, noColumns, noColumns)).toBe(true)
  })

  it('E5: returns true even when cards still carry remembered masonry columns that Grid ignores (M3, E2)', () => {
    const pieces: LayoutPiece[] = [
      { id: 'portrait', aspect: 0.5 },
      { id: 'note', aspect: 1, flows: true },
    ]
    const standing = arrange(frame, grid3, pieces, makeGridFit(pieces, { textHeights: { note: 60 } }))
    const order = pieces.map((p) => p.id)
    const pieceMap = new Map(pieces.map((p) => [p.id, p]))
    const remembered = new Map<string, number | undefined>([
      ['portrait', 2],
      ['note', 0],
    ])

    expect(dropMovesNothing(frame, grid3, standing, order, pieceMap, remembered, remembered)).toBe(true)
  })

  it('E5: returns false when a reorder actually moves cards in the grid', () => {
    const pieces: LayoutPiece[] = [
      { id: 'note', aspect: 1, flows: true },
      { id: 'portrait', aspect: 0.5 },
      { id: 'square', aspect: 1 },
    ]
    const standing = arrange(frame, grid3, pieces, makeGridFit(pieces, { textHeights: { note: 48 } }))
    const pieceMap = new Map(pieces.map((p) => [p.id, p]))
    const noColumns = new Map<string, number | undefined>(pieces.map((p) => [p.id, undefined]))

    expect(dropMovesNothing(frame, grid3, standing, ['square', 'note', 'portrait'], pieceMap, noColumns, noColumns)).toBe(false)
  })
})
