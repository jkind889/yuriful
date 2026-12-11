// @vitest-environment jsdom
/**
 * Fix round of Step 7c, rule W1 (T18, A37): an end of a proposed wire is drawn on the box its frame would
 * have once the shown rows of the same proposal were accepted together. A frame the proposal adds, moves or
 * resizes takes the resolved box; any other frame takes its box on the canvas as now (so it follows a drag
 * of that frame, T47). The wire's mark stays at the middle of the curve as drawn. A row that is hidden,
 * decided or not resolved does not move the end.
 *
 * Rule W2: the dashed curve of a proposed wire is the curve the canvas would draw for the same two boxes at
 * the present view: each end's box is taken to the screen first, and `wireCurve` is applied to the screen
 * boxes, as `renderWires` does. The mark is at the middle of that screen curve.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ItemStatus, Proposal, ProposalItem, ResolvedItem } from '../model/proposals/index.ts'
import type { Rect } from '../model/viewport.ts'
import { wireCurve } from '../model/wires.ts'
import { PendingLayer } from './pendingLayer.ts'
import type { PendingScene } from './pendingLayer.ts'
import type { PendingProposal } from './pendingProposals.ts'

const rect = (left: number, top: number, width: number, height: number): Rect => ({ left, top, right: left + width, bottom: top + height })

/** Frames on the canvas now. */
const NOTES = rect(520, 60, 380, 320)
const SLEEVES = rect(40, 60, 420, 320)
const CANVAS: Record<string, Rect> = { 'f-notes': NOTES, 'f-sleeves': SLEEVES }

const PENDING: ItemStatus = { state: 'pending' }
const WIRE: ResolvedItem = {
  n: 9,
  kind: 'add-wire',
  record: { id: 'w-new', fromFrameId: 'f-notes', fromEdge: 'bottom', toFrameId: 'f-sleeves', toEdge: 'top' },
}

let host: HTMLElement
let layer: PendingLayer

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  layer = new PendingLayer(host)
})

afterEach(() => {
  layer.dispose()
  host.remove()
})

/** A proposal whose items are just what the layer reads (`n`, `kind`, and a move's or resize's targets). */
function proposalOf(rows: Array<{ n: number; status?: ItemStatus; resolved?: ResolvedItem; item: Partial<ProposalItem> }>): PendingProposal {
  const proposal = {
    v: 1,
    id: 'p-wire',
    board: 'board-studio',
    author: { kind: 'agent', name: 'Codex' },
    run: 'run-1',
    at: 1,
    reason: 'Wire the moved frame',
    base: 'rev-1',
    items: rows.map((r) => ({ n: r.n, ...r.item }) as ProposalItem),
  } as Proposal
  return { proposal, rows: rows.map((r) => ({ n: r.n, status: r.status ?? PENDING, ...(r.resolved && { resolved: r.resolved }) })) }
}

function draw(proposals: PendingProposal[], vpt: readonly number[] = [1, 0, 0, 1, 0, 0], boxes: Record<string, Rect> = CANVAS) {
  const scene: PendingScene = { proposals, boxOf: (id) => boxes[id] ?? null, imageSrc: () => null, vpt }
  layer.render(true, scene)
}

/** The drawn wire's two ends, in screen units: its path is `M p0 C cp1 cp2 p3`. */
function wireEnds(): { from: { x: number; y: number }; to: { x: number; y: number } } {
  const path = host.querySelector('.pending-wire')
  if (!path) throw new Error('no wire drawn')
  const n = (path.getAttribute('d') ?? '').match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g)!.map(Number)
  return { from: { x: n[0]!, y: n[1]! }, to: { x: n[6]!, y: n[7]! } }
}

const wireRow = { n: 9, resolved: WIRE, item: { kind: 'add-wire' as const, from: 'f-notes', to: 'f-sleeves' } }

describe('W1: an end of a proposed wire follows its own proposal', () => {
  it('W1: a frame the same proposal moves is wired at its moved box, also when the move comes after the wire', () => {
    const moved = rect(560, 500, 420, 320)
    const move = { n: 1, resolved: { n: 1, kind: 'move', moves: [{ id: 'f-sleeves', left: 560, top: 500, box: moved }] } as ResolvedItem, item: { kind: 'move' as const, items: ['f-sleeves'] } }
    draw([proposalOf([move, wireRow])])
    expect(wireEnds().to).toEqual({ x: 560 + 210, y: 500 })
    expect(wireEnds().from).toEqual({ x: 520 + 190, y: 380 })

    // Accepting together gives the final place, whatever the order of the rows.
    draw([proposalOf([wireRow, { ...move, n: 10, resolved: { ...move.resolved, n: 10 } as ResolvedItem }])])
    expect(wireEnds().to).toEqual({ x: 560 + 210, y: 500 })
  })

  it('W1: a frame the same proposal resizes is wired at its resized box', () => {
    const resized = rect(40, 60, 840, 640)
    const resize = { n: 1, resolved: { n: 1, kind: 'resize', id: 'f-notes', patch: { width: 840, height: 640 }, box: resized } as ResolvedItem, item: { kind: 'resize' as const, item: 'f-notes' } }
    draw([proposalOf([resize, wireRow])])
    expect(wireEnds().from).toEqual({ x: 40 + 420, y: 700 })
  })

  it('W1: a frame the same proposal adds is wired at its resolved box', () => {
    const added = rect(1000, 60, 300, 200)
    const addFrame = { n: 1, resolved: { n: 1, kind: 'add-frame', record: { id: 'f-added', name: 'Tour', left: 1000, top: 60, width: 300, height: 200 }, box: added } as ResolvedItem, item: { kind: 'add-frame' as const } }
    const wire = { ...wireRow, resolved: { ...WIRE, record: { ...(WIRE as Extract<ResolvedItem, { kind: 'add-wire' }>).record, toFrameId: 'f-added' } } as ResolvedItem }
    draw([proposalOf([addFrame, wire])])
    expect(wireEnds().to).toEqual({ x: 1000 + 150, y: 60 })
  })

  it('W1, T47: a frame no row of the proposal changes is wired at its box on the canvas, and follows a drag of it', () => {
    draw([proposalOf([wireRow])])
    expect(wireEnds().from).toEqual({ x: 520 + 190, y: 380 })
    expect(wireEnds().to).toEqual({ x: 40 + 210, y: 60 })
    draw([proposalOf([wireRow])], undefined, { ...CANVAS, 'f-sleeves': rect(100, 120, 420, 320) })
    expect(wireEnds().to).toEqual({ x: 100 + 210, y: 120 })
  })

  it('W1: another proposal moving the frame does not move the end', () => {
    const moved = rect(560, 500, 420, 320)
    const other = proposalOf([{ n: 1, resolved: { n: 1, kind: 'move', moves: [{ id: 'f-sleeves', left: 560, top: 500, box: moved }] } as ResolvedItem, item: { kind: 'move', items: ['f-sleeves'] } }])
    other.proposal = { ...other.proposal, id: 'p-other' }
    draw([other, proposalOf([wireRow])])
    expect(wireEnds().to).toEqual({ x: 40 + 210, y: 60 })
  })

  it('W1: a row out of date, decided, or not resolved does not move the end', () => {
    const moved = rect(560, 500, 420, 320)
    const resolvedMove = { n: 1, kind: 'move', moves: [{ id: 'f-sleeves', left: 560, top: 500, box: moved }] } as ResolvedItem
    const item = { kind: 'move' as const, items: ['f-sleeves'] }
    for (const status of [{ state: 'out-of-date', why: 'It was moved since.' }, { state: 'rejected' }, { state: 'accepted' }] as ItemStatus[]) {
      draw([proposalOf([{ n: 1, status, resolved: resolvedMove, item }, wireRow])])
      expect(wireEnds().to, status.state).toEqual({ x: 40 + 210, y: 60 })
    }
    draw([proposalOf([{ n: 1, item }, wireRow])])
    expect(wireEnds().to).toEqual({ x: 40 + 210, y: 60 })
  })

  it('W1, W2: the wire mark sits at the middle of the curve as drawn, through the viewport', () => {
    const moved = rect(560, 500, 420, 320)
    const move = { n: 1, resolved: { n: 1, kind: 'move', moves: [{ id: 'f-sleeves', left: 560, top: 500, box: moved }] } as ResolvedItem, item: { kind: 'move' as const, items: ['f-sleeves'] } }
    const vpt = [2, 0, 0, 2, 30, -40]
    draw([proposalOf([move, wireRow])], vpt)
    // W2: the curve of the two boxes on the screen, as the canvas draws a wire.
    const c = wireCurve(screenBox(NOTES, vpt), 'bottom', screenBox(moved, vpt), 'top')
    const mid = { x: (c.p0.x + 3 * c.cp1.x + 3 * c.cp2.x + c.p3.x) / 8, y: (c.p0.y + 3 * c.cp1.y + 3 * c.cp2.y + c.p3.y) / 8 }
    const mark = host.querySelector<HTMLElement>('.pending-mark[data-n="9"]')!
    expect(mark.style.transform).toBe(`translate(${Math.round(mid.x)}px, ${Math.round(mid.y)}px)`)
    expect(wireEnds().to).toEqual({ x: 2 * (560 + 210) + 30, y: 2 * 500 - 40 })
  })
})

/** A scene box on the screen, as `frameOverlay` takes a frame there (scale, then pan). */
function screenBox(r: Rect, vpt: readonly number[]) {
  return { left: r.left * vpt[0]! + vpt[4]!, top: r.top * vpt[3]! + vpt[5]!, width: (r.right - r.left) * vpt[0]!, height: (r.bottom - r.top) * vpt[3]! }
}

/** The drawn wire's four points, in screen units. */
function wirePoints(): number[] {
  const path = host.querySelector('.pending-wire')
  if (!path) throw new Error('no wire drawn')
  return (path.getAttribute('d') ?? '').match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g)!.map(Number)
}

describe('W2: the dashed curve is the curve the canvas would draw at the present view', () => {
  // Far apart, so the 140 px limit on the handles bites; close, so the 24 px floor does.
  const A = rect(0, 0, 200, 100)
  const FAR = rect(1000, 800, 200, 100)
  const NEAR = rect(220, 0, 200, 100)
  const wireTo = (toFrameId: string, fromEdge: 'right' | 'bottom', toEdge: 'left' | 'top') => ({
    n: 9,
    resolved: { n: 9, kind: 'add-wire', record: { id: 'w-new', fromFrameId: 'f-a', fromEdge, toFrameId, toEdge } } as ResolvedItem,
    item: { kind: 'add-wire' as const, from: 'f-a', to: toFrameId },
  })
  const cases = [
    { name: 'long, zoom 1.25', to: 'f-far', box: FAR, fromEdge: 'bottom', toEdge: 'top', vpt: [1.25, 0, 0, 1.25, 40, -30] },
    { name: 'long, zoom 3', to: 'f-far', box: FAR, fromEdge: 'bottom', toEdge: 'top', vpt: [3, 0, 0, 3, -700, -500] },
    { name: 'short, zoom 1.25', to: 'f-near', box: NEAR, fromEdge: 'right', toEdge: 'left', vpt: [1.25, 0, 0, 1.25, 40, -30] },
    { name: 'short, zoom 3', to: 'f-near', box: NEAR, fromEdge: 'right', toEdge: 'left', vpt: [3, 0, 0, 3, -120, 60] },
    { name: 'long, zoom 1', to: 'f-far', box: FAR, fromEdge: 'bottom', toEdge: 'top', vpt: [1, 0, 0, 1, 0, 0] },
  ] as const

  for (const c of cases) {
    it(`W2: ${c.name}: the path's four points are wireCurve of the two screen boxes, and the mark is at its middle`, () => {
      draw([proposalOf([wireTo(c.to, c.fromEdge, c.toEdge)])], c.vpt, { 'f-a': A, [c.to]: c.box })
      const want = wireCurve(screenBox(A, c.vpt), c.fromEdge, screenBox(c.box, c.vpt), c.toEdge)
      const got = wirePoints()
      const expected = [want.p0, want.cp1, want.cp2, want.p3].flatMap((p) => [p.x, p.y])
      expect(got).toHaveLength(8)
      got.forEach((v, i) => expect(v, `coordinate ${i}`).toBeCloseTo(expected[i]!, 6))
      const mid = { x: (want.p0.x + 3 * want.cp1.x + 3 * want.cp2.x + want.p3.x) / 8, y: (want.p0.y + 3 * want.cp1.y + 3 * want.cp2.y + want.p3.y) / 8 }
      const mark = host.querySelector<HTMLElement>('.pending-mark[data-n="9"]')!
      expect(mark.style.transform).toBe(`translate(${Math.round(mid.x)}px, ${Math.round(mid.y)}px)`)
    })
  }
})
