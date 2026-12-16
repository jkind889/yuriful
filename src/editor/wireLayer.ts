import type { Box } from '../model/frames.ts'
import type { FrameEdge } from '../model/types.ts'
import type { Point } from '../model/viewport.ts'
import { FRAME_EDGES, edgeAnchor, portPosition, wireArrowhead } from '../model/wires.ts'
import type { WireCurve } from '../model/wires.ts'
import { ACCENT } from './objects.ts'

export interface DrawnWire {
  id: string
  curve: WireCurve
  arrow: boolean
  selected: boolean
  hovered: boolean
}

export interface DrawnPortFrame {
  frameId: string
  outline: Box
  label?: Box
  hoveredEdge: FrameEdge | null
  /** Edges whose connector dots should be shown. Omit for all four edges. */
  edges?: readonly FrameEdge[]
}

export interface DrawnDraftWire {
  curve: WireCurve
  snapped: boolean
  sourceAnchor: Point
  targetAnchor: Point | null
}

/** The colours wires and ports are drawn in; the studio theme supplies its own. */
export interface WirePalette {
  readonly accent: string
  readonly wire: string
  readonly wireHover: string
  readonly halo: string
  readonly portStroke: string
}

export const DEFAULT_WIRE_PALETTE: WirePalette = Object.freeze({
  accent: ACCENT,
  wire: '#5c667a',
  wireHover: '#3d475c',
  halo: 'rgba(108, 123, 242, 0.18)',
  portStroke: '#9aa3b5',
})

const PORT_RADIUS = 5

function traceCurve(ctx: CanvasRenderingContext2D, curve: WireCurve) {
  ctx.beginPath()
  ctx.moveTo(curve.p0.x, curve.p0.y)
  ctx.bezierCurveTo(curve.cp1.x, curve.cp1.y, curve.cp2.x, curve.cp2.y, curve.p3.x, curve.p3.y)
}

function drawArrowhead(ctx: CanvasRenderingContext2D, curve: WireCurve, size = 9) {
  const { left, tip, right } = wireArrowhead(curve, size)
  ctx.beginPath()
  ctx.moveTo(left.x, left.y)
  ctx.lineTo(tip.x, tip.y)
  ctx.lineTo(right.x, right.y)
  ctx.stroke()
}

function drawDot(ctx: CanvasRenderingContext2D, p: Point, radius: number, fill: string, stroke?: string, lineWidth = 1.5) {
  ctx.beginPath()
  ctx.arc(p.x, p.y, radius, 0, Math.PI * 2)
  ctx.fillStyle = fill
  ctx.fill()
  if (stroke) {
    ctx.strokeStyle = stroke
    ctx.lineWidth = lineWidth
    ctx.stroke()
  }
}

/**
 * Draws all visual frame wires in viewport (CSS) pixels. Called before `drawFrameOverlays`
 * so frame outlines and labels remain crisp over wire endpoints.
 */
export function drawFrameWires(ctx: CanvasRenderingContext2D, wires: readonly DrawnWire[], palette: WirePalette = DEFAULT_WIRE_PALETTE) {
  if (wires.length === 0) return
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.setLineDash([])

  for (const wire of wires) {
    if (wire.selected) {
      traceCurve(ctx, wire.curve)
      ctx.strokeStyle = palette.halo
      ctx.lineWidth = 7
      ctx.stroke()
    }
    traceCurve(ctx, wire.curve)
    ctx.strokeStyle = wire.selected ? palette.accent : wire.hovered ? palette.wireHover : palette.wire
    ctx.lineWidth = wire.selected ? 2 : wire.hovered ? 1.85 : 1.5
    ctx.stroke()

    if (wire.arrow) drawArrowhead(ctx, wire.curve, wire.selected ? 10 : 9)

    if (wire.selected) {
      drawDot(ctx, wire.curve.p0, 3.5, '#ffffff', palette.accent, 1.75)
      if (!wire.arrow) drawDot(ctx, wire.curve.p3, 3.5, '#ffffff', palette.accent, 1.75)
    }
  }
  ctx.restore()
}

/**
 * Draws interactive edge connector ports and any in-progress wire drag preview above frame outlines.
 */
export function drawWireControls(
  ctx: CanvasRenderingContext2D,
  portFrames: readonly DrawnPortFrame[],
  draft: DrawnDraftWire | null,
  palette: WirePalette = DEFAULT_WIRE_PALETTE,
) {
  if (portFrames.length === 0 && !draft) return
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  for (const frame of portFrames) {
    for (const edge of frame.edges ?? FRAME_EDGES) {
      const p = portPosition(frame.outline, edge)
      // Skip a port that would visually collide with the frame's label pill.
      const l = frame.label
      if (l && p.x >= l.left - 4 && p.x <= l.left + l.width + 4 && p.y >= l.top - 4 && p.y <= l.top + l.height + 4) continue
      const active = frame.hoveredEdge === edge
      const anchor = edgeAnchor(frame.outline, edge)
      if (active) {
        ctx.beginPath()
        ctx.moveTo(anchor.x, anchor.y)
        ctx.lineTo(p.x, p.y)
        ctx.strokeStyle = palette.accent
        ctx.lineWidth = 1.25
        ctx.setLineDash([])
        ctx.stroke()
      }
      drawDot(ctx, p, active ? PORT_RADIUS + 1 : PORT_RADIUS, active ? palette.accent : '#ffffff', active ? palette.accent : palette.portStroke, 1.5)
    }
  }

  if (draft) {
    traceCurve(ctx, draft.curve)
    ctx.strokeStyle = palette.accent
    ctx.lineWidth = draft.snapped ? 2 : 1.5
    ctx.setLineDash(draft.snapped ? [] : [5, 4])
    ctx.stroke()
    ctx.setLineDash([])
    drawDot(ctx, draft.sourceAnchor, 4, palette.accent)
    if (draft.targetAnchor) {
      drawDot(ctx, draft.targetAnchor, 6.5, palette.halo)
      drawDot(ctx, draft.targetAnchor, 4, palette.accent)
    }
  }
  ctx.restore()
}
