import type { Box } from './frames.ts'
import { containsPoint } from './frames.ts'
import { plainTextOf } from './textDoc.ts'
import type { FrameEdge, FrameWireRecord, ObjectRecord } from './types.ts'
import type { Point } from './viewport.ts'

export const FRAME_EDGES: readonly FrameEdge[] = ['top', 'right', 'bottom', 'left']

/** Screen-pixel offset of a frame's edge connector dot outside its outline, clear of Fabric's resize handles. */
export const PORT_OFFSET = 18
/** Screen-pixel radius of the connector dot hit area. */
export const PORT_HIT_RADIUS = 9
/** Screen-pixel hit tolerance when clicking a wire curve. */
export const WIRE_HIT_TOLERANCE = 7

export interface WireCurve {
  p0: Point
  cp1: Point
  cp2: Point
  p3: Point
}

export function isFrameEdge(value: unknown): value is FrameEdge {
  return value === 'top' || value === 'right' || value === 'bottom' || value === 'left'
}

/** Midpoint of one edge of a rectangle. */
export function edgeAnchor(box: Box, edge: FrameEdge): Point {
  switch (edge) {
    case 'top':
      return { x: box.left + box.width / 2, y: box.top }
    case 'right':
      return { x: box.left + box.width, y: box.top + box.height / 2 }
    case 'bottom':
      return { x: box.left + box.width / 2, y: box.top + box.height }
    case 'left':
      return { x: box.left, y: box.top + box.height / 2 }
  }
}

/** Outward unit normal for a frame edge. */
export function edgeNormal(edge: FrameEdge): Point {
  switch (edge) {
    case 'top':
      return { x: 0, y: -1 }
    case 'right':
      return { x: 1, y: 0 }
    case 'bottom':
      return { x: 0, y: 1 }
    case 'left':
      return { x: -1, y: 0 }
  }
}

/** Edge whose midpoint is closest to `point` (ties break in FRAME_EDGES order). */
export function nearestEdge(box: Box, point: Point): FrameEdge {
  let best: FrameEdge = 'top'
  let bestDist = Infinity
  for (const edge of FRAME_EDGES) {
    const a = edgeAnchor(box, edge)
    const d = Math.hypot(point.x - a.x, point.y - a.y)
    if (d < bestDist) {
      bestDist = d
      best = edge
    }
  }
  return best
}

/** Screen-space centre of a frame edge's drag-out connector port. */
export function portPosition(outline: Box, edge: FrameEdge, offset = PORT_OFFSET): Point {
  const a = edgeAnchor(outline, edge)
  const n = edgeNormal(edge)
  return { x: a.x + n.x * offset, y: a.y + n.y * offset }
}

/**
 * Returns the edge whose connector port is under `point` (viewport pixels), or null.
 * A point inside the frame's `label` never hits a port so the label stays grabbable.
 */
export function hitFramePort(outline: Box, point: Point, label?: Box, hitRadius = PORT_HIT_RADIUS): FrameEdge | null {
  if (label && containsPoint(label, point)) return null
  let best: FrameEdge | null = null
  let bestDist = hitRadius
  for (const edge of FRAME_EDGES) {
    const p = portPosition(outline, edge)
    const d = Math.hypot(point.x - p.x, point.y - p.y)
    if (d <= bestDist) {
      bestDist = d
      best = edge
    }
  }
  return best
}

/**
 * Smooth cubic Bezier curve between two frame edges. Leaves `fromEdge` along its outward
 * normal and arrives at `toEdge` along its inward normal, producing clean S-curves for
 * branched fan-out and smooth arcs when looping around.
 */
export function wireCurve(fromBox: Box, fromEdge: FrameEdge, toBox: Box, toEdge: FrameEdge): WireCurve {
  const p0 = edgeAnchor(fromBox, fromEdge)
  const p3 = edgeAnchor(toBox, toEdge)
  const n1 = edgeNormal(fromEdge)
  const n2 = edgeNormal(toEdge)
  const dx = p3.x - p0.x
  const dy = p3.y - p0.y
  const dist = Math.hypot(dx, dy)
  const base = Math.min(Math.max(dist * 0.35, 24), 140)
  const proj1 = dx * n1.x + dy * n1.y
  const proj2 = -dx * n2.x - dy * n2.y
  const h1 = proj1 > 0 ? Math.min(base, Math.max(proj1 * 0.55, 24)) : base
  const h2 = proj2 > 0 ? Math.min(base, Math.max(proj2 * 0.55, 24)) : base
  return {
    p0,
    cp1: { x: p0.x + n1.x * h1, y: p0.y + n1.y * h1 },
    cp2: { x: p3.x + n2.x * h2, y: p3.y + n2.y * h2 },
    p3,
  }
}

/** Live preview curve while dragging a new wire from a frame edge. */
export function draftWireCurve(
  fromBox: Box,
  fromEdge: FrameEdge,
  pointer: Point,
  target?: { box: Box; edge: FrameEdge } | null,
): WireCurve {
  if (target) return wireCurve(fromBox, fromEdge, target.box, target.edge)
  const p0 = edgeAnchor(fromBox, fromEdge)
  const n1 = edgeNormal(fromEdge)
  const dx = pointer.x - p0.x
  const dy = pointer.y - p0.y
  const dist = Math.hypot(dx, dy)
  const h = Math.min(Math.max(dist * 0.35, 20), 120)
  return {
    p0,
    cp1: { x: p0.x + n1.x * h, y: p0.y + n1.y * h },
    cp2: { x: pointer.x - dx * 0.2, y: pointer.y - dy * 0.2 },
    p3: pointer,
  }
}

/** Evaluates a cubic Bezier at parameter `t` in [0, 1]. */
export function evalCubic(curve: WireCurve, t: number): Point {
  const u = 1 - t
  const u2 = u * u
  const t2 = t * t
  const a = u2 * u
  const b = 3 * u2 * t
  const c = 3 * u * t2
  const d = t2 * t
  return {
    x: a * curve.p0.x + b * curve.cp1.x + c * curve.cp2.x + d * curve.p3.x,
    y: a * curve.p0.y + b * curve.cp1.y + c * curve.cp2.y + d * curve.p3.y,
  }
}

function pointToSegmentDist(p: Point, a: Point, b: Point): number {
  const vx = b.x - a.x
  const vy = b.y - a.y
  const lenSq = vx * vx + vy * vy
  if (lenSq <= 1e-12) return Math.hypot(p.x - a.x, p.y - a.y)
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / lenSq))
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy))
}

/** Approximate shortest distance from `point` to the cubic Bezier `curve`. */
export function distanceToWire(curve: WireCurve, point: Point, samples = 32): number {
  let prev = curve.p0
  let best = Infinity
  for (let i = 1; i <= samples; i++) {
    const curr = evalCubic(curve, i / samples)
    const d = pointToSegmentDist(point, prev, curr)
    if (d < best) best = d
    prev = curr
  }
  return best
}

/** Returns the front-most (last) wire within `tolerance` of `point`, or null. */
export function hitWire(
  wires: ReadonlyArray<{ id: string; curve: WireCurve }>,
  point: Point,
  tolerance = WIRE_HIT_TOLERANCE,
): string | null {
  for (let i = wires.length - 1; i >= 0; i--) {
    const w = wires[i]!
    if (distanceToWire(w.curve, point) <= tolerance) return w.id
  }
  return null
}

/** Open V-chevron arrowhead wings at `curve.p3`, oriented along the curve's incoming tangent. */
export function wireArrowhead(curve: WireCurve, size = 9): { left: Point; tip: Point; right: Point } {
  let tx = curve.p3.x - curve.cp2.x
  let ty = curve.p3.y - curve.cp2.y
  if (Math.hypot(tx, ty) < 1e-4) {
    tx = curve.p3.x - curve.p0.x
    ty = curve.p3.y - curve.p0.y
  }
  const angle = Math.atan2(ty, tx)
  const spread = Math.PI / 6 // 30 degrees each side
  return {
    tip: curve.p3,
    left: { x: curve.p3.x - size * Math.cos(angle - spread), y: curve.p3.y - size * Math.sin(angle - spread) },
    right: { x: curve.p3.x - size * Math.cos(angle + spread), y: curve.p3.y - size * Math.sin(angle + spread) },
  }
}

export type WireEndpoints = Pick<FrameWireRecord, 'fromFrameId' | 'fromEdge' | 'toFrameId' | 'toEdge'>

/** True when two wires connect the exact same source edge to the exact same target edge. */
export function sameWireEndpoints(a: WireEndpoints, b: WireEndpoints): boolean {
  return a.fromFrameId === b.fromFrameId && a.fromEdge === b.fromEdge && a.toFrameId === b.toFrameId && a.toEdge === b.toEdge
}

const NO_IDS: ReadonlySet<string> = new Set()

/**
 * What a wire joins (agent canvas spec X3): two frames, two cards (pictures or texts, note cards
 * included), or nothing it may join. The stored ids `fromFrameId` and `toFrameId` name the two ends
 * whichever they are: both must be frames, or both cards. A frame and a card are never joined, and
 * nothing is joined to itself.
 */
export function wireJoins(w: WireEndpoints, frameIds: ReadonlySet<string>, cardIds: ReadonlySet<string> = NO_IDS): 'frames' | 'cards' | null {
  if (w.fromFrameId === w.toFrameId) return null
  if (frameIds.has(w.fromFrameId) && frameIds.has(w.toFrameId)) return 'frames'
  if (cardIds.has(w.fromFrameId) && cardIds.has(w.toFrameId)) return 'cards'
  return null
}

/**
 * Keeps only valid wires: both ends frames in `frameIds` or both cards in `cardIds` (X3), with no
 * self-wires or exact duplicates.
 */
export function pruneWires(wires: readonly FrameWireRecord[], frameIds: ReadonlySet<string>, cardIds: ReadonlySet<string> = NO_IDS): FrameWireRecord[] {
  const out: FrameWireRecord[] = []
  for (const w of wires) {
    if (wireJoins(w, frameIds, cardIds) === null) continue
    if (out.some((existing) => sameWireEndpoints(existing, w))) continue
    out.push(w)
  }
  return out
}

/** The wires that stay when the records `gone` leave the board: a wire goes with either of its ends (X3). */
export function wiresWithout(wires: readonly FrameWireRecord[], gone: ReadonlySet<string>): FrameWireRecord[] {
  return wires.filter((w) => !gone.has(w.fromFrameId) && !gone.has(w.toFrameId))
}

/** Longest card name a wire's end is given before it is shortened with an ellipsis. */
const CARD_NAME_CHARS = 48

/**
 * The name a card goes by at the end of a wire (X3): a note card by its note's name, a text by its first
 * line of words, a picture by `pictureName` (its caption or file, when the caller knows one), else
 * "Picture" ("Video" for a video). A blank text is "Text".
 */
export function cardNameOf(card: ObjectRecord, pictureName?: string): string {
  const shorten = (s: string) => (s.length > CARD_NAME_CHARS ? `${s.slice(0, CARD_NAME_CHARS - 1).trimEnd()}…` : s)
  if (card.type === 'image' || card.type === 'video') {
    const named = pictureName?.trim() || card.agentDescription?.trim()
    return named ? shorten(firstLineOf(named) || named) : card.type === 'video' ? 'Video' : 'Picture'
  }
  if (card.noteFile !== undefined) {
    const base = card.noteFile.split('/').pop() ?? card.noteFile
    const name = base.replace(/\.md$/i, '')
    if (name.trim() !== '') return shorten(name)
  }
  const line = firstLineOf(card.blocks ? plainTextOf(card.blocks) : card.text)
  return line === '' ? 'Text' : shorten(line)
}

/** The first line of `words` that has any, trimmed; '' when none has. */
export function firstLineOf(words: string): string {
  return words.split(/\r\n|\r|\n/).map((l) => l.trim()).find((l) => l !== '') ?? ''
}
