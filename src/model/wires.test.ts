import { describe, expect, it } from 'vitest'
import { createEmptyDoc, isLoadableDoc, parseDoc, sceneEqual, serializeDoc } from './doc.ts'
import type { BoardDoc, FrameRecord, FrameWireRecord } from './types.ts'
import {
  distanceToWire,
  draftWireCurve,
  edgeAnchor,
  edgeNormal,
  evalCubic,
  hitFramePort,
  hitWire,
  nearestEdge,
  portPosition,
  pruneWires,
  sameWireEndpoints,
  wireArrowhead,
  wireCurve,
} from './wires.ts'

const box = { left: 100, top: 200, width: 200, height: 100 }
const F = (id: string, left: number, top: number): FrameRecord => ({ id, name: id, left, top, width: 200, height: 120 })
const W = (id: string, fromFrameId: string, toFrameId: string, patch: Partial<FrameWireRecord> = {}): FrameWireRecord => ({
  id,
  fromFrameId,
  fromEdge: 'bottom',
  toFrameId,
  toEdge: 'top',
  ...patch,
})

describe('wire geometry', () => {
  it('computes edge anchors and outward normals for all four edges', () => {
    expect(edgeAnchor(box, 'top')).toEqual({ x: 200, y: 200 })
    expect(edgeAnchor(box, 'right')).toEqual({ x: 300, y: 250 })
    expect(edgeAnchor(box, 'bottom')).toEqual({ x: 200, y: 300 })
    expect(edgeAnchor(box, 'left')).toEqual({ x: 100, y: 250 })

    expect(edgeNormal('top')).toEqual({ x: 0, y: -1 })
    expect(edgeNormal('right')).toEqual({ x: 1, y: 0 })
    expect(edgeNormal('bottom')).toEqual({ x: 0, y: 1 })
    expect(edgeNormal('left')).toEqual({ x: -1, y: 0 })
  })

  it('picks the nearest edge to a point', () => {
    expect(nearestEdge(box, { x: 200, y: 180 })).toBe('top')
    expect(nearestEdge(box, { x: 340, y: 250 })).toBe('right')
    expect(nearestEdge(box, { x: 205, y: 330 })).toBe('bottom')
    expect(nearestEdge(box, { x: 60, y: 250 })).toBe('left')
  })

  it('hits frame ports outside the outline and yields to the frame label', () => {
    const bottomPort = portPosition(box, 'bottom')
    expect(hitFramePort(box, bottomPort)).toBe('bottom')
    expect(hitFramePort(box, { x: bottomPort.x + 5, y: bottomPort.y })).toBe('bottom')
    expect(hitFramePort(box, { x: 200, y: 250 })).toBeNull()

    const topPort = portPosition(box, 'top')
    const overlappingLabel = { left: topPort.x - 10, top: topPort.y - 10, width: 60, height: 20 }
    expect(hitFramePort(box, topPort, overlappingLabel)).toBeNull()
  })

  it('builds smooth cubic curves between edges and detects hits accurately', () => {
    const topFrame = { left: 200, top: 40, width: 300, height: 100 }
    const childFrame = { left: 400, top: 240, width: 160, height: 200 }
    const curve = wireCurve(topFrame, 'bottom', childFrame, 'top')
    expect(curve.p0).toEqual({ x: 350, y: 140 })
    expect(curve.p3).toEqual({ x: 480, y: 240 })
    // Exits downward from top frame and arrives downward into child frame
    expect(curve.cp1.x).toBe(350)
    expect(curve.cp1.y).toBeGreaterThan(140)
    expect(curve.cp2.x).toBe(480)
    expect(curve.cp2.y).toBeLessThan(240)

    const mid = evalCubic(curve, 0.5)
    expect(distanceToWire(curve, mid)).toBeLessThan(0.5)
    expect(hitWire([{ id: 'w1', curve }], mid)).toBe('w1')
    expect(hitWire([{ id: 'w1', curve }], { x: 0, y: 0 })).toBeNull()
  })

  it('snaps draft curve to target edge when provided and curves to pointer otherwise', () => {
    const a = { left: 0, top: 0, width: 100, height: 100 }
    const b = { left: 200, top: 0, width: 100, height: 100 }
    expect(draftWireCurve(a, 'right', { x: 210, y: 50 }, { box: b, edge: 'left' })).toEqual(wireCurve(a, 'right', b, 'left'))
    const free = draftWireCurve(a, 'right', { x: 180, y: 120 }, null)
    expect(free.p0).toEqual({ x: 100, y: 50 })
    expect(free.p3).toEqual({ x: 180, y: 120 })
  })

  it('computes open chevron arrowhead oriented along the incoming tangent', () => {
    const curve = wireCurve({ left: 0, top: 0, width: 100, height: 100 }, 'bottom', { left: 0, top: 200, width: 100, height: 100 }, 'top')
    const head = wireArrowhead(curve, 10)
    expect(head.tip).toEqual({ x: 50, y: 200 })
    // Arriving straight down: both wings sit above tip, symmetrically left and right
    expect(head.left.y).toBeLessThan(200)
    expect(head.right.y).toBeLessThan(200)
    expect(head.left.y).toBeCloseTo(head.right.y, 6)
    expect(head.left.x + head.right.x).toBeCloseTo(100, 6)
  })

  it('prunes dangling, self, and duplicate wires while keeping fan-out and reverse wires', () => {
    const ids = new Set(['f1', 'f2', 'f3'])
    const wires = [
      W('w1', 'f1', 'f2'),
      W('w2', 'f1', 'f3'), // one-to-many fan-out
      W('w3', 'f1', 'f2'), // exact duplicate -> dropped
      W('w4', 'f2', 'f1', { fromEdge: 'top', toEdge: 'bottom' }), // reverse -> kept
      W('w5', 'f1', 'f1'), // self-wire -> dropped
      W('w6', 'f1', 'missing'), // dangling -> dropped
    ]
    expect(pruneWires(wires, ids).map((w) => w.id)).toEqual(['w1', 'w2', 'w4'])
    expect(sameWireEndpoints(wires[0]!, wires[2]!)).toBe(true)
    expect(sameWireEndpoints(wires[0]!, wires[1]!)).toBe(false)
  })
})

describe('wire persistence and scene equality', () => {
  it('omits wires on v1 and unwired v2 boards, and round-trips wired v2/v3 boards', () => {
    const empty = createEmptyDoc()
    expect(serializeDoc(empty)).not.toHaveProperty('wires')

    const unwired: BoardDoc = { ...empty, frames: [F('f1', 0, 0), F('f2', 300, 0)] }
    const unwiredStored = serializeDoc(unwired)
    expect(unwiredStored.version).toBe(2)
    expect(unwiredStored).not.toHaveProperty('wires')

    const wired: BoardDoc = {
      ...unwired,
      wires: [W('w1', 'f1', 'f2'), W('w2', 'f1', 'f2', { fromEdge: 'right', toEdge: 'left', arrow: true })],
    }
    const stored = serializeDoc(wired)
    expect(stored.version).toBe(2)
    expect(isLoadableDoc(stored)).toBe(true)
    const loaded = parseDoc(stored)
    expect(loaded?.wires).toEqual(wired.wires)
  })

  it('drops dangling/self/duplicate wires leniently on load, and rejects malformed wire arrays or colliding ids', () => {
    const raw = {
      version: 2,
      title: 'Test',
      frames: [F('f1', 0, 0), F('f2', 300, 0)],
      objects: [],
      wires: [
        W('w1', 'f1', 'f2', { arrow: true }),
        W('w2', 'f1', 'gone'),
        W('w3', 'f1', 'f1'),
        W('w4', 'f1', 'f2'), // duplicate endpoints
      ],
      viewport: { zoom: 1, panX: 0, panY: 0 },
    }
    const loaded = parseDoc(raw)
    expect(loaded?.wires).toEqual([W('w1', 'f1', 'f2', { arrow: true })])

    expect(parseDoc({ ...raw, wires: 'not-an-array' })).toBeNull()
    expect(parseDoc({ ...raw, wires: [{ id: 'w1', fromFrameId: 'f1', fromEdge: 'diagonal', toFrameId: 'f2', toEdge: 'top' }] })).toBeNull()
    expect(parseDoc({ ...raw, wires: [W('f1', 'f1', 'f2')] })).toBeNull() // id collides with frame f1
  })

  it('treats missing and empty wires as equal in sceneEqual, and detects wire changes', () => {
    const base = { frames: [F('f1', 0, 0), F('f2', 300, 0)], objects: [] }
    expect(sceneEqual(base, { ...base, wires: [] })).toBe(true)
    expect(sceneEqual(base, { ...base, wires: [W('w1', 'f1', 'f2')] })).toBe(false)
    expect(sceneEqual({ ...base, wires: [W('w1', 'f1', 'f2')] }, { ...base, wires: [W('w1', 'f1', 'f2', { arrow: true })] })).toBe(false)
  })
})
