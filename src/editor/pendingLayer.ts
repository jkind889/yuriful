/**
 * The pending layer (agent canvas Slice 7, Step 7c: A36, A37, T38, T40, T41, T45): the rows of the
 * board's proposals drawn over the canvas, never on it. A layer of its own that no pointer reaches
 * (`pointer-events: none`) and that assistive technology does not see (the list of Step 7d is its
 * accessible form): it never takes a press, a selection, a history step or a save, and nothing that
 * walks the canvas meets it. The editor hands it what to draw whenever that changes and at each render
 * of the canvas, so it follows pan and zoom in the same frame.
 *
 * Each row with something to show has one numbered mark, `[data-proposal][data-n][data-kind][data-state]`,
 * whose text is its number and nothing else (T41). Beside it, what the row would do (A37; its look is for
 * the styling pass): an addition drawn faded at its place (a proposed picture as an `<img>`, T45), a move
 * as an outline at the destination with a line from the item, a resize as an outline of the new box, a
 * removal as a cross on the item, a wire as a dashed curve. A change of words or of a caption is the mark
 * alone, on the item. A row out of date is marked, greyed, on the thing it would have changed while that is
 * still on the board, with nothing else (T40).
 */
import { textScaleOf } from '../model/doc.ts'
import { DEFAULT_FONT, DEFAULT_TEXT_COLOR } from '../model/richText.ts'
import type { FrameRecord, TextRecord } from '../model/types.ts'
import type { ProposalItem, ResolvedItem } from '../model/proposals/index.ts'
import type { Rect } from '../model/viewport.ts'
import { wireCurve } from '../model/wires.ts'
import type { WireCurve } from '../model/wires.ts'
import { fontStack } from './fonts.ts'
import type { PendingProposal, PendingRow } from './pendingProposals.ts'

const SVG_NS = 'http://www.w3.org/2000/svg'

function captionBox(cap: TextRecord): Rect {
  const scale = textScaleOf(cap)
  const height = cap.height ?? cap.drawnHeight ?? cap.fontSize * 1.25
  return { left: cap.left, top: cap.top, right: cap.left + cap.width * scale, bottom: cap.top + height * scale }
}

/** What the layer draws from, at one moment. */
export interface PendingScene {
  proposals: readonly PendingProposal[]
  /** An item's upright box on the canvas now, in scene units, or null when it is not on the board. */
  boxOf(id: string): Rect | null
  /** Where a decoded image can be drawn from, or null when the tab does not have it. */
  imageSrc(assetId: string): string | null
  /** The canvas's viewport transform. */
  vpt: readonly number[]
}

type Pt = { x: number; y: number }

const center = (r: Rect): Pt => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 })

/** A scene point on the screen, through the viewport transform `m`. */
const toScreenAt = (m: readonly number[], p: Pt): Pt => ({ x: m[0]! * p.x + m[2]! * p.y + m[4]!, y: m[1]! * p.x + m[3]! * p.y + m[5]! })

/** A screen point in the scene, through the inverse of `m`. */
function fromScreenAt(m: readonly number[], p: Pt): Pt {
  const [a, b, c, d, e, f] = m as [number, number, number, number, number, number]
  const det = a * d - b * c
  const x = p.x - e
  const y = p.y - f
  return { x: (d * x - c * y) / det, y: (a * y - b * x) / det }
}

/** A scene rectangle on the screen, as `frameOverlay` takes a frame's box there for the canvas's wires. */
function screenBoxAt(m: readonly number[], r: Rect) {
  const a = toScreenAt(m, { x: r.left, y: r.top })
  const b = toScreenAt(m, { x: r.right, y: r.bottom })
  return { left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) }
}

/** How far a cubic curve reaches along one axis: its two ends and each point where it turns back. */
function cubicReach(a: number, b: number, c: number, d: number): [number, number] {
  // The derivative over 3 is qa t² + qb t + qc.
  const [u, v, w] = [b - a, c - b, d - c]
  const qa = u - 2 * v + w
  const qb = 2 * (v - u)
  const qc = u
  const ts: number[] = []
  if (Math.abs(qa) < 1e-12) {
    if (Math.abs(qb) > 1e-12) ts.push(-qc / qb)
  } else {
    const disc = qb * qb - 4 * qa * qc
    if (disc >= 0) ts.push((-qb + Math.sqrt(disc)) / (2 * qa), (-qb - Math.sqrt(disc)) / (2 * qa))
  }
  const at = (t: number) => (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t ** 2 * c + t ** 3 * d
  const values = [a, d, ...ts.filter((t) => t > 0 && t < 1).map(at)]
  return [Math.min(...values), Math.max(...values)]
}

/** The box of a cubic curve as drawn: its two ends and its bulge. */
function curveBox(c: WireCurve): Rect {
  const [left, right] = cubicReach(c.p0.x, c.cp1.x, c.cp2.x, c.p3.x)
  const [top, bottom] = cubicReach(c.p0.y, c.cp1.y, c.cp2.y, c.p3.y)
  return { left, top, right, bottom }
}

/** The ids of the things a row would change, in order (T40). Additions and wires change nothing that is there. */
function targetsOf(item: ProposalItem): string[] {
  switch (item.kind) {
    case 'move':
      return item.items
    case 'style':
    case 'resize':
    case 'words':
    case 'delete':
      return [item.item]
    case 'caption':
      return [item.image]
    default:
      return []
  }
}

/**
 * W1: the box each frame (and item) would have once the shown rows of `p` were accepted together: what its
 * pending, resolved rows add, move or resize, the last of them winning, as rows are resolved in order (T12).
 * A row out of date, decided or not resolved changes nothing here.
 */
export function framesAfter(p: PendingProposal): Map<string, Rect> {
  const boxes = new Map<string, Rect>()
  for (const row of p.rows) {
    const r = row.status.state === 'pending' ? row.resolved : undefined
    if (r?.kind === 'add-frame') boxes.set(r.record.id, r.box)
    else if (r?.kind === 'move') for (const m of r.moves) boxes.set(m.id, m.box)
    else if (r?.kind === 'resize') boxes.set(r.id, r.box)
  }
  return boxes
}

const union = (a: Rect, b: Rect): Rect => ({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) })

/**
 * T57: the box, in scene units, of what a row would change, as the layer draws it: the box its mark is
 * put on (an addition or a resize at its place, a move across where its items are and would go, a change of words, a caption or a removal on its
 * item, a wire as its dashed curve is drawn at the present view (its two ends and its bulge), an out-of-date
 * row on the first thing it would change that is still there). Null when the row has no mark (T38), so
 * pressing it brings nothing into view.
 * `frames`: `framesAfter` of the row's proposal.
 */
export function rowBox(item: ProposalItem, row: PendingRow, scene: Pick<PendingScene, 'boxOf' | 'vpt'>, frames: ReadonlyMap<string, Rect>): Rect | null {
  const r = row.status.state === 'pending' ? row.resolved : undefined
  if (!r) return targetsOf(item).map((t) => scene.boxOf(t)).find((b): b is Rect => b !== null) ?? null
  switch (r.kind) {
    case 'add-text':
    case 'add-frame':
    case 'style':
    case 'resize':
      return r.box
    case 'add-image':
    case 'add-video': {
      const cap = r.caption
      return cap ? union(r.box, captionBox(cap)) : r.box
    }
    case 'add-wire': {
      const from = frames.get(r.record.fromFrameId) ?? scene.boxOf(r.record.fromFrameId)
      const to = frames.get(r.record.toFrameId) ?? scene.boxOf(r.record.toFrameId)
      if (!from || !to) return null
      // The curve the layer draws (W2): taken on the screen, its box given back in the scene.
      const s = curveBox(wireCurve(screenBoxAt(scene.vpt, from), r.record.fromEdge, screenBoxAt(scene.vpt, to), r.record.toEdge))
      const a = fromScreenAt(scene.vpt, { x: s.left, y: s.top })
      const b = fromScreenAt(scene.vpt, { x: s.right, y: s.bottom })
      return { left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), right: Math.max(a.x, b.x), bottom: Math.max(a.y, b.y) }
    }
    case 'move':
      // Where each item would go and, when it is on the board, where it is now: the dashed lines between.
      return r.moves.length === 0 ? null : r.moves.flatMap((m) => [m.box, scene.boxOf(m.id) ?? m.box]).reduce(union)
    case 'words':
      return scene.boxOf(r.id) ?? r.box ?? null
    case 'caption':
      return scene.boxOf(r.imageId)
    case 'delete':
      return scene.boxOf(r.id)
  }
}

/** One element of the layer, kept by key from one drawing to the next so a picture is not loaded again. */
interface Part {
  el: HTMLElement | SVGElement
  used: boolean
}

export class PendingLayer {
  private readonly el: HTMLDivElement
  private readonly svg: SVGSVGElement
  private readonly parts = new Map<string, Part>()
  private readonly markPositions = new Set<string>()
  private vpt: readonly number[] = [1, 0, 0, 1, 0, 0]
  /** T57: the row whose mark carries `data-highlight`, as `<proposal id>\u0000<n>`, or null. */
  private highlighted: string | null = null

  constructor(host: HTMLElement) {
    this.el = document.createElement('div')
    this.el.className = 'pending-layer'
    this.el.setAttribute('aria-hidden', 'true')
    this.el.style.pointerEvents = 'none'
    this.svg = document.createElementNS(SVG_NS, 'svg')
    this.svg.setAttribute('class', 'pending-lines')
    this.el.append(this.svg)
    host.append(this.el)
  }

  /** Draws `scene`, or nothing when `shown` is false (A39's switch; T38: hiding removes the marks and nothing else). */
  render(shown: boolean, scene: PendingScene) {
    this.markPositions.clear()
    for (const part of this.parts.values()) part.used = false
    if (shown) {
      this.vpt = scene.vpt
      for (const p of scene.proposals) {
        const frames = framesAfter(p)
        for (const row of p.rows) {
          const item = p.proposal.items.find((i) => i.n === row.n)
          if (item) this.drawRow(p.proposal.id, item, row, scene, frames)
        }
      }
    }
    for (const [key, part] of this.parts) {
      if (part.used) continue
      part.el.remove()
      this.parts.delete(key)
    }
  }

  /** T57: which row's mark is highlighted (null for none); shown at the next `render`. */
  highlight(row: { id: string; n: number } | null) {
    this.highlighted = row ? `${row.id}\u0000${row.n}` : null
  }

  dispose() {
    this.parts.clear()
    this.el.remove()
  }

  // ---- one row ------------------------------------------------------------------------------------

  private drawRow(id: string, item: ProposalItem, row: PendingRow, scene: PendingScene, frames: ReadonlyMap<string, Rect>) {
    const key = `${id}\u0000${row.n}`
    const stale = row.status.state !== 'pending'
    const r = stale ? undefined : row.resolved
    if (!r) {
      // T40: out of date (or nothing to draw): greyed, on the first thing it would change that is still there.
      const box = targetsOf(item).map((t) => scene.boxOf(t)).find((b): b is Rect => b !== null)
      if (box) this.mark(key, id, item, stale, { x: box.left, y: box.top })
      return
    }
    const at = this.drawResolved(key, r, scene, frames)
    if (at) this.mark(key, id, item, false, at)
  }

  /**
   * What a pending row would do, drawn beside its mark (T41); gives where its mark goes, or null for none.
   * `frames`: the boxes the frames its proposal adds, moves or resizes would have (`framesAfter`).
   */
  private drawResolved(key: string, r: ResolvedItem, scene: PendingScene, frames: ReadonlyMap<string, Rect>): Pt | null {
    switch (r.kind) {
      case 'add-text':
        this.ghostText(`${key}:card`, r.box, r.record)
        return { x: r.box.left, y: r.box.top }
      case 'add-image': {
        // `box` is the picture's own box (`captionImageBounds`); its caption is drawn below it.
        this.ghostImage(`${key}:img`, r.box, scene.imageSrc(r.record.assetId))
        if (r.caption) this.ghostText(`${key}:cap`, captionBox(r.caption), r.caption)
        return { x: r.box.left, y: r.box.top }
      }
      case 'add-video': {
        this.ghostImage(`${key}:img`, r.box, r.record.posterAssetId ? scene.imageSrc(r.record.posterAssetId) : null)
        const badge = this.part(`${key}:play`, () => {
          const span = document.createElement('span')
          span.className = 'pending-video-badge'
          span.setAttribute('aria-hidden', 'true')
          return span
        })
        this.place(badge, r.box)
        if (r.caption) this.ghostText(`${key}:cap`, captionBox(r.caption), r.caption)
        return { x: r.box.left, y: r.box.top }
      }
      case 'add-frame':
        this.ghostFrame(`${key}:frame`, r.box, r.record)
        return { x: r.box.left, y: r.box.top }
      case 'add-wire': {
        // W1 (T18, A37): an end is drawn where accepting the shown rows of this proposal together puts its
        // frame; a frame they leave alone is drawn where it is on the canvas now (T47).
        const from = frames.get(r.record.fromFrameId) ?? scene.boxOf(r.record.fromFrameId)
        const to = frames.get(r.record.toFrameId) ?? scene.boxOf(r.record.toFrameId)
        if (!from || !to) return null
        // W2: the curve the canvas would draw for these two boxes now. Like `renderWires`, the boxes are taken
        // to the screen first and `wireCurve` is applied there, so its limits on the handles are screen pixels.
        const c = wireCurve(this.screenBox(from), r.record.fromEdge, this.screenBox(to), r.record.toEdge)
        this.path(`${key}:wire`, `M${c.p0.x} ${c.p0.y} C${c.cp1.x} ${c.cp1.y} ${c.cp2.x} ${c.cp2.y} ${c.p3.x} ${c.p3.y}`, 'pending-wire')
        // The middle of the cubic curve as drawn, on the screen, given back in the scene for the mark.
        return this.fromScreen({ x: (c.p0.x + 3 * c.cp1.x + 3 * c.cp2.x + c.p3.x) / 8, y: (c.p0.y + 3 * c.cp1.y + 3 * c.cp2.y + c.p3.y) / 8 })
      }
      case 'move': {
        r.moves.forEach((m, i) => {
          this.outline(`${key}:to${i}`, m.box, 'pending-ghost pending-outline')
          const from = scene.boxOf(m.id)
          if (from) this.line(`${key}:line${i}`, center(from), center(m.box))
        })
        const first = r.moves[0]
        return first ? { x: first.box.left, y: first.box.top } : null
      }
      case 'style':
      case 'resize':
        this.outline(`${key}:box`, r.box, 'pending-ghost pending-outline')
        return { x: r.box.left, y: r.box.top }
      case 'words': {
        const box = scene.boxOf(r.id) ?? r.box
        return box ? { x: box.left, y: box.top } : null
      }
      case 'caption': {
        const box = scene.boxOf(r.imageId)
        return box ? { x: box.left, y: box.top } : null
      }
      case 'delete': {
        const box = scene.boxOf(r.id)
        if (!box) return null
        const [a, b, c, d] = [
          { x: box.left, y: box.top },
          { x: box.right, y: box.bottom },
          { x: box.right, y: box.top },
          { x: box.left, y: box.bottom },
        ].map((p) => this.toScreen(p))
        this.path(`${key}:cross`, `M${a!.x} ${a!.y} L${b!.x} ${b!.y} M${c!.x} ${c!.y} L${d!.x} ${d!.y}`, 'pending-cross')
        return { x: box.left, y: box.top }
      }
    }
  }

  // ---- elements -----------------------------------------------------------------------------------

  private part<T extends HTMLElement | SVGElement>(key: string, make: () => T, parent: Element = this.el): T {
    let part = this.parts.get(key)
    if (!part) {
      part = { el: make(), used: true }
      this.parts.set(key, part)
      parent.append(part.el)
    }
    part.used = true
    return part.el as T
  }

  private toScreen(p: Pt): Pt {
    return toScreenAt(this.vpt, p)
  }

  private fromScreen(p: Pt): Pt {
    return fromScreenAt(this.vpt, p)
  }

  private screenBox(r: Rect) {
    return screenBoxAt(this.vpt, r)
  }

  /** Places `el` over the scene rectangle `r`. */
  private place(el: HTMLElement, r: Rect) {
    const a = this.toScreen({ x: r.left, y: r.top })
    const b = this.toScreen({ x: r.right, y: r.bottom })
    el.style.transform = `translate(${Math.round(a.x)}px, ${Math.round(a.y)}px)`
    el.style.width = `${Math.max(0, Math.round(b.x - a.x))}px`
    el.style.height = `${Math.max(0, Math.round(b.y - a.y))}px`
  }

  private mark(key: string, id: string, item: ProposalItem, stale: boolean, at: Pt) {
    const el = this.part(`${key}:mark`, () => document.createElement('span'))
    el.className = 'pending-mark'
    el.dataset.proposal = id
    el.dataset.n = String(item.n)
    el.dataset.kind = item.kind
    el.dataset.state = stale ? 'out-of-date' : 'pending'
    if (key === this.highlighted) el.dataset.highlight = ''
    else delete el.dataset.highlight
    const text = String(item.n)
    if (el.textContent !== text) el.textContent = text
    // A new card can take the exact slot of a card whose words also change. Keep both numbers visible.
    const p = this.toScreen(at)
    let x = Math.round(p.x)
    const y = Math.round(p.y)
    while (this.markPositions.has(`${x},${y}`)) x += 32
    this.markPositions.add(`${x},${y}`)
    el.style.transform = `translate(${x}px, ${y}px)`
  }

  private ghostFrame(key: string, box: Rect, frame: FrameRecord) {
    const el = this.outline(key, box, 'pending-ghost pending-frame')
    // Tint only the fill. Give the name its own ground even on a transparent frame.
    const { fill, name } = frame
    el.style.backgroundColor = fill && fill !== 'transparent' ? `${fill}99` : fill ?? ''
    const label = this.part(`${key}:label`, () => {
      const span = document.createElement('span')
      span.style.backgroundColor = 'var(--surface)'
      span.style.padding = '0 3px'
      return span
    }, el)
    if (label.textContent !== name) label.textContent = name
  }

  private ghostText(key: string, box: Rect, rec: TextRecord) {
    const el = this.part(key, () => document.createElement('div'))
    el.className = 'pending-ghost pending-card'
    if (el.textContent !== rec.text) el.textContent = rec.text
    const fontSize = rec.fontSize * textScaleOf(rec)
    el.style.fontFamily = fontStack(rec.font ?? DEFAULT_FONT)
    el.style.fontSize = `${Math.max(1, fontSize * Math.hypot(this.vpt[0]!, this.vpt[1]!))}px`
    el.style.color = rec.color ?? DEFAULT_TEXT_COLOR
    el.style.textAlign = rec.align ?? 'left'
    const paper = rec.color === '#ffffff' ? 'var(--paper-fill-dark)' : 'var(--paper-fill)'
    el.style.backgroundColor = rec.captionBackground ?? (rec.surface === 'card' ? paper : 'transparent')
    el.style.padding = rec.surface === 'card' ? '' : '0'
    this.place(el, box)
  }

  private ghostImage(key: string, box: Rect, src: string | null) {
    if (src === null) {
      this.parts.get(`${key}:pic`)?.el.remove()
      this.parts.delete(`${key}:pic`)
      this.outline(`${key}:empty`, box, 'pending-ghost pending-outline pending-picture-gone')
      return
    }
    const el = this.part(`${key}:pic`, () => {
      const img = document.createElement('img')
      img.alt = ''
      img.draggable = false
      return img
    })
    el.className = 'pending-ghost pending-picture'
    if (el.getAttribute('src') !== src) el.setAttribute('src', src)
    this.place(el, box)
  }

  private outline(key: string, box: Rect, className: string) {
    const el = this.part(key, () => document.createElement('div'))
    el.className = className
    this.place(el, box)
    return el
  }

  private line(key: string, from: Pt, to: Pt) {
    const a = this.toScreen(from)
    const b = this.toScreen(to)
    this.path(key, `M${a.x} ${a.y} L${b.x} ${b.y}`, 'pending-line')
  }

  private path(key: string, d: string, className: string) {
    const el = this.part(key, () => document.createElementNS(SVG_NS, 'path'), this.svg)
    el.setAttribute('class', className)
    el.setAttribute('d', d)
  }
}
