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
import type { TextRecord } from '../model/types.ts'
import type { Rect } from '../model/viewport.ts'
import { wireCurve } from '../model/wires.ts'
import { framesAfter, PendingLayer, rowBox } from './pendingLayer.ts'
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

describe('pending additions', () => {
  it('keeps the play badge on the proposed poster as it loads and removes it with the caption', () => {
    const resolved: ResolvedItem = {
      n: 1, kind: 'add-video', box: SLEEVES,
      record: { type: 'video', id: 'v', assetId: 'clip', posterAssetId: 'cover', left: 40, top: 60, angle: 0, scaleX: 1, scaleY: 1 },
      caption: { type: 'text', id: 'c', captionOf: 'v', text: 'After rain', left: 40, top: 390, width: 420, fontSize: 18, angle: 0 },
    }
    const proposals = [proposalOf([{ n: 1, item: { kind: 'add-video' }, resolved }])]
    draw(proposals)
    expect(host.querySelector('.pending-picture-gone')).toBeTruthy()
    layer.render(true, { proposals, boxOf: () => null, imageSrc: id => 'blob:' + id, vpt: [2, 0, 0, 2, 5, 10] })
    const poster = host.querySelector<HTMLElement>('img.pending-picture')!
    expect(poster.getAttribute('src')).toBe('blob:cover')
    expect(host.querySelector('.pending-picture-gone')).toBeNull()
    const badge = host.querySelector<HTMLElement>('.pending-video-badge')!
    expect(badge.getAttribute('aria-hidden')).toBe('true')
    expect(badge.style.transform).toBe(poster.style.transform)
    expect(badge.style.width).toBe('840px')
    const caption = host.querySelector<HTMLElement>('.pending-card')!
    expect(caption.textContent).toBe('After rain')
    expect(caption.style.transform).toBe('translate(85px, 790px)')
    draw([])
    expect(host.querySelector('.pending-picture, .pending-video-badge, .pending-card')).toBeNull()
  })

  it('tints the frame behind its label and clears the tint when the same row changes', () => {
    const frame = (fill?: string) => {
      const record = { id: 'f', name: 'After rain', left: 40, top: 60, width: 420, height: 320, fill }
      draw([proposalOf([{ n: 1, item: { kind: 'add-frame' }, resolved: { n: 1, kind: 'add-frame', record, box: SLEEVES } }])])
      return host.querySelector<HTMLElement>('.pending-ghost.pending-frame')!
    }
    const el = frame('#102030')
    expect(el.textContent).toBe('After rain')
    expect(el.querySelector('span')!.style.backgroundColor).toBe('var(--surface)')
    expect(el.style.backgroundColor).toMatch(/^rgba\(16, 32, 48, 0\.\d+\)$/)
    expect(frame('transparent')).toBe(el)
    expect(el.style.backgroundColor).toBe('transparent')
    expect(frame().style.backgroundColor).toBe('')
  })

  it('draws resolved type at the row scale and zoom, then resets the reused card to paper or bare text', () => {
    const card = (style: Partial<TextRecord>) => {
      const record: TextRecord = { id: 't', type: 'text', text: 'After rain', width: 300, angle: 0, left: 10, top: 20, fontSize: 18, ...style }
      const resolved = { n: 1, kind: 'add-text' as const, record, box: rect(10, 20, 300, 110) }
      draw([proposalOf([{ n: 1, item: { kind: 'add-text' }, resolved }])], [2, 0, 0, 2, 0, 0])
      return host.querySelector<HTMLElement>('.pending-ghost.pending-card')!
    }
    const font = `font-${'a'.repeat(64)}` as const
    const el = card({ font, fontSize: 32, scale: 0.75, color: '#fedcba', align: 'right', captionBackground: '#102030' })
    expect(el.style.fontFamily).toContain(font)
    expect(el.style.fontSize).toBe('48px')
    expect(el.style.color).toBe('rgb(254, 220, 186)')
    expect(el.style.textAlign).toBe('right')
    expect(el.style.backgroundColor).toBe('rgb(16, 32, 48)')
    expect(el.style.padding).toBe('0px')
    expect(card({ surface: 'card', color: '#ffffff', font: 'serif' })).toBe(el)
    expect(el.style.fontFamily).toContain('Georgia')
    expect(el.style.backgroundColor).toContain('--paper-fill-dark')
    expect(el.style.padding).toBe('')
    expect(card({ surface: 'card' }).style.backgroundColor).toBe('var(--paper-fill)')
    expect(card({})).toBe(el)
    expect(el.style.backgroundColor).toBe('transparent')
    expect(el.style.fontFamily).toContain('system-ui')
    expect(el.style.fontSize).toBe('36px')
    expect(el.style.color).toBe('rgb(29, 34, 48)')
    expect(el.style.textAlign).toBe('left')
  })
})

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

  it('W2: perpendicular edges (right to top) at zoom 2 with pan place the mark at the middle of the screen curve, not the board-unit curve taken to the screen', () => {
    const vpt = [2, 0, 0, 2, 40, -30] as const
    draw([proposalOf([wireTo('f-far', 'right', 'top')])], vpt, { 'f-a': A, 'f-far': FAR })

    const midOf = (curve: ReturnType<typeof wireCurve>) => ({
      x: (curve.p0.x + 3 * curve.cp1.x + 3 * curve.cp2.x + curve.p3.x) / 8,
      y: (curve.p0.y + 3 * curve.cp1.y + 3 * curve.cp2.y + curve.p3.y) / 8,
    })
    const boardBox = (r: Rect) => ({ left: r.left, top: r.top, width: r.right - r.left, height: r.bottom - r.top })

    const screenCurve = wireCurve(screenBox(A, vpt), 'right', screenBox(FAR, vpt), 'top')
    const screenMid = midOf(screenCurve)

    // The old calculation: compute wireCurve in board units, take its midpoint, then transform to screen.
    // For perpendicular edges at zoom 2, the 140 px handle cap breaks handle cancellation so the two points diverge.
    const boardMid = midOf(wireCurve(boardBox(A), 'right', boardBox(FAR), 'top'))
    const boardMidOnScreen = { x: boardMid.x * vpt[0] + vpt[4], y: boardMid.y * vpt[3] + vpt[5] }

    expect(Math.hypot(screenMid.x - boardMidOnScreen.x, screenMid.y - boardMidOnScreen.y)).toBeGreaterThan(1)

    const mark = host.querySelector<HTMLElement>('.pending-mark[data-n="9"]')!
    expect(mark.style.transform).toBe(`translate(${Math.round(screenMid.x)}px, ${Math.round(screenMid.y)}px)`)
    expect(mark.style.transform).not.toBe(`translate(${Math.round(boardMidOnScreen.x)}px, ${Math.round(boardMidOnScreen.y)}px)`)
  })
})

describe('T57: the box a row brings into view, and its highlighted mark', () => {
  const card = rect(70, 440, 220, 40)
  const boxes: Record<string, Rect> = { ...CANVAS, 'tx-loose': card }
  const scene = { boxOf: (id: string) => boxes[id] ?? null, vpt: [1, 0, 0, 1, 0, 0] }
  const boxOfRow = (p: PendingProposal, i = 0) => rowBox(p.proposal.items[i]!, p.rows[i]!, scene, framesAfter(p))

  it('T57: an addition or a resize is its place; a change of words, a caption or a removal is its item on the canvas', () => {
    const added = rect(600, 120, 220, 60)
    const addText = proposalOf([{ n: 1, resolved: { n: 1, kind: 'add-text', record: {} as never, box: added } as ResolvedItem, item: { kind: 'add-text' } }])
    expect(boxOfRow(addText)).toEqual(added)
    const resized = rect(70, 440, 320, 40)
    expect(boxOfRow(proposalOf([{ n: 1, resolved: { n: 1, kind: 'resize', id: 'tx-loose', patch: { width: 320 }, box: resized } as ResolvedItem, item: { kind: 'resize', item: 'tx-loose' } }]))).toEqual(resized)
    expect(boxOfRow(proposalOf([{ n: 1, resolved: { n: 1, kind: 'words', id: 'tx-loose', words: 'New' } as ResolvedItem, item: { kind: 'words', item: 'tx-loose' } }]))).toEqual(card)
    expect(boxOfRow(proposalOf([{ n: 1, resolved: { n: 1, kind: 'delete', id: 'tx-loose' } as ResolvedItem, item: { kind: 'delete', item: 'tx-loose' } }]))).toEqual(card)
    expect(boxOfRow(proposalOf([{ n: 1, resolved: { n: 1, kind: 'caption', imageId: 'f-notes', words: 'x' } as ResolvedItem, item: { kind: 'caption', image: 'f-notes' } }]))).toEqual(NOTES)
  })

  it('T57: a move covers where its items are and where they would go', () => {
    const to = rect(560, 500, 220, 40)
    const move = proposalOf([{ n: 1, resolved: { n: 1, kind: 'move', moves: [{ id: 'tx-loose', left: 560, top: 500, box: to }] } as ResolvedItem, item: { kind: 'move', items: ['tx-loose'] } }])
    expect(boxOfRow(move)).toEqual({ left: 70, top: 440, right: 780, bottom: 540 })
  })

  /** The box of the curve as drawn, in scene units, found by walking it closely on the screen. */
  const walkedBox = (from: Rect, fromEdge: 'bottom' | 'right', to: Rect, toEdge: 'top' | 'left', vpt: readonly number[]) => {
    const c = wireCurve(screenBox(from, vpt), fromEdge, screenBox(to, vpt), toEdge)
    const xs: number[] = []
    const ys: number[] = []
    for (let i = 0; i <= 4000; i++) {
      const t = i / 4000
      const [a, b, cc, d] = [(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t ** 2, t ** 3]
      xs.push((a * c.p0.x + b * c.cp1.x + cc * c.cp2.x + d * c.p3.x - vpt[4]!) / vpt[0]!)
      ys.push((a * c.p0.y + b * c.cp1.y + cc * c.cp2.y + d * c.p3.y - vpt[5]!) / vpt[3]!)
    }
    return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) }
  }
  const expectBox = (got: Rect | null, want: Rect) => {
    expect(got).not.toBeNull()
    for (const k of ['left', 'top', 'right', 'bottom'] as const) expect(got![k], k).toBeCloseTo(want[k], 1)
  }

  it('T57: a wire is the dashed curve as drawn: the box round its two ends and its bulge, not its two frames', () => {
    // Notes' bottom to Sleeves' top: the curve bulges below Notes and above Sleeves.
    const got = boxOfRow(proposalOf([wireRow]))
    expectBox(got, walkedBox(NOTES, 'bottom', SLEEVES, 'top', [1, 0, 0, 1, 0, 0]))
    expect(got!.left).toBeGreaterThan(SLEEVES.left)
    expect(got!.right).toBeLessThan(NOTES.right)
    expect(got!.bottom).toBeGreaterThan(NOTES.bottom)
  })

  it('T57: two frames side by side: the curve’s box lies between their facing edges, at the present view', () => {
    const west = rect(-600, 520, 1000, 150)
    const east = rect(560, 520, 1000, 150)
    const wide = { 'f-west': west, 'f-east': east }
    const p = proposalOf([{ n: 1, resolved: { n: 1, kind: 'add-wire', record: { id: 'w', fromFrameId: 'f-west', fromEdge: 'right', toFrameId: 'f-east', toEdge: 'left' } } as ResolvedItem, item: { kind: 'add-wire', from: 'f-west', to: 'f-east' } }])
    for (const vpt of [[1, 0, 0, 1, 0, 0], [0.5, 0, 0, 0.5, 300, -20], [2.5, 0, 0, 2.5, -900, -1200]]) {
      const got = rowBox(p.proposal.items[0]!, p.rows[0]!, { boxOf: (id) => wide[id as keyof typeof wide] ?? null, vpt }, framesAfter(p))
      expectBox(got, walkedBox(west, 'right', east, 'left', vpt))
      expect(got!.left).toBeCloseTo(400, 6)
      expect(got!.right).toBeCloseTo(560, 6)
    }
  })

  it('T57, T40: an out-of-date row is the first thing it would change that is still there; a row with no mark has no box', () => {
    const stale: ItemStatus = { state: 'out-of-date', why: 'It was moved since.' }
    const move = proposalOf([{ n: 1, status: stale, item: { kind: 'move', items: ['tx-gone', 'tx-loose'] } }])
    expect(boxOfRow(move)).toEqual(card)
    expect(boxOfRow(proposalOf([{ n: 1, status: stale, item: { kind: 'words', item: 'tx-gone' } }]))).toBeNull()
    const wireToNothing = { ...wireRow, resolved: { ...WIRE, record: { ...(WIRE as Extract<ResolvedItem, { kind: 'add-wire' }>).record, toFrameId: 'f-gone' } } as ResolvedItem }
    expect(boxOfRow(proposalOf([wireToNothing]))).toBeNull()
    // The layer draws no mark for either.
    draw([proposalOf([{ n: 1, status: stale, item: { kind: 'words', item: 'tx-gone' } }]), proposalOf([wireToNothing])], undefined, boxes)
    expect(host.querySelectorAll('.pending-mark')).toHaveLength(0)
  })

  it('T57: the mark is put on the top-left corner of the box, at the present view', () => {
    const p = proposalOf([{ n: 1, resolved: { n: 1, kind: 'words', id: 'tx-loose', words: 'New' } as ResolvedItem, item: { kind: 'words', item: 'tx-loose' } }])
    draw([p], [2, 0, 0, 2, -30, 15], boxes)
    const mark = host.querySelector<HTMLElement>('.pending-mark')!
    expect(mark.style.transform).toBe(`translate(${2 * 70 - 30}px, ${2 * 440 + 15}px)`)
  })

  it('T57: one mark carries data-highlight, the row last pressed; none once cleared', () => {
    const rows = [1, 2].map((n) => ({ n, resolved: { n, kind: 'words', id: 'tx-loose', words: 'New' } as ResolvedItem, item: { kind: 'words' as const, item: 'tx-loose' } }))
    const p = proposalOf(rows)
    const highlighted = () => [...host.querySelectorAll<HTMLElement>('.pending-mark[data-highlight]')].map((el) => el.dataset.n)
    draw([p], undefined, boxes)
    expect(highlighted()).toEqual([])
    layer.highlight({ id: p.proposal.id, n: 2 })
    draw([p], undefined, boxes)
    expect(highlighted()).toEqual(['2'])
    layer.highlight({ id: p.proposal.id, n: 1 })
    draw([p], undefined, boxes)
    expect(highlighted()).toEqual(['1'])
    layer.highlight({ id: 'p-other', n: 1 })
    draw([p], undefined, boxes)
    expect(highlighted()).toEqual([])
    layer.highlight({ id: p.proposal.id, n: 1 })
    layer.highlight(null)
    draw([p], undefined, boxes)
    expect(highlighted()).toEqual([])
  })
})
