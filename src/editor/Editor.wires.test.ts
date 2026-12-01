import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { BoardDoc, FrameRecord, FrameWireRecord, ObjectRecord, TextRecord } from '../model/types.ts'
import { portPosition } from '../model/wires.ts'
import { Editor } from './Editor.ts'
import { idOf } from './objects.ts'
import { canvasOf, dragBy, press, release, scaleBy, tick } from './testing/drive.ts'
import { ActiveSelection } from './testing/fakeFabric.ts'
import type { FakeObject } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, stubTextLayout } from './testing/fakes.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

const F = (id: string, left: number, top: number, width = 200, height = 120): FrameRecord => ({ id, name: id, left, top, width, height })
const txt = (id: string, left: number, top: number, patch: Partial<TextRecord> = {}): TextRecord => ({
  type: 'text',
  id,
  left,
  top,
  angle: 0,
  text: id,
  fontSize: 24,
  width: 160,
  ...patch,
})
const key = (k: string, init: KeyboardEventInit = {}) => new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })

let host: HTMLDivElement
const editors: Editor[] = []
const flush = () => vi.advanceTimersByTimeAsync(10_000)

async function open(frames: FrameRecord[], objects: ObjectRecord[] = [], wires?: FrameWireRecord[]) {
  const doc: BoardDoc = { ...createEmptyDoc(), title: 'Wires', frames, objects, ...(wires?.length ? { wires } : {}) }
  const store = new SpyStore({ doc, assets: new Map() })
  store.holdLoad = false
  const editor = new Editor(host, store, new FakeAssets(), undefined, { measurer: new FakeCardMeasurer() })
  editors.push(editor)
  await editor.init()
  const canvas = canvasOf(editor)
  const obj = (id: string): FakeObject => {
    const found = canvas.objects.find((o) => idOf(o as never) === id)
    if (!found) throw new Error(`no object ${id}`)
    return found
  }
  const select = (...ids: string[]) => {
    const objs = ids.map(obj)
    canvas.setActiveObject(objs.length === 1 ? objs[0]! : new ActiveSelection(objs))
    return canvas.getActiveObject()!
  }
  const doc_ = () => (editor as unknown as { getDoc: () => BoardDoc }).getDoc()
  return { editor, store, canvas, obj, select, doc: doc_ }
}

let restoreLayout = () => {}
beforeEach(() => {
  restoreLayout = stubTextLayout()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  host = document.createElement('div')
  host.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800, x: 0, y: 0, toJSON: () => ({}) })
  document.body.appendChild(host)
})

afterEach(() => {
  for (const e of editors.splice(0)) e.dispose()
  host.remove()
  restoreLayout()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('visual frame wires', () => {
  it('supports one-to-many fan-out, arrowhead toggle, flip, delete, undo and redo', async () => {
    const { editor, doc, store } = await open([F('top', 200, 40, 400, 100), F('c1', 40, 260), F('c2', 280, 260), F('c3', 520, 260)])

    const w1 = editor.addWire('top', 'bottom', 'c1', 'top')
    const w2 = editor.addWire('top', 'bottom', 'c2', 'top')
    const w3 = editor.addWire('top', 'bottom', 'c3', 'top')
    expect(w1 && w2 && w3).toBeTruthy()
    expect(doc().wires).toHaveLength(3)
    // Duplicate and self-wire are refused
    expect(editor.addWire('top', 'bottom', 'c1', 'top')).toBeNull()
    expect(editor.addWire('top', 'bottom', 'top', 'top')).toBeNull()

    editor.selectWire(w2!)
    expect(editor.getState().selection?.kind).toBe('wire')
    expect(editor.getState().selection?.wire).toMatchObject({ id: w2, fromFrameId: 'top', toFrameId: 'c2', arrow: false })

    editor.setWireArrow(w2!, true)
    expect(doc().wires?.find((w) => w.id === w2)?.arrow).toBe(true)

    editor.flipWire(w2!)
    expect(doc().wires?.find((w) => w.id === w2)).toMatchObject({ fromFrameId: 'c2', fromEdge: 'top', toFrameId: 'top', toEdge: 'bottom', arrow: true })

    editor.undo() // undo flip
    expect(doc().wires?.find((w) => w.id === w2)).toMatchObject({ fromFrameId: 'top', toFrameId: 'c2', arrow: true })
    editor.undo() // undo arrow
    expect(doc().wires?.find((w) => w.id === w2)?.arrow).toBeUndefined()
    editor.redo()
    expect(doc().wires?.find((w) => w.id === w2)?.arrow).toBe(true)

    // Delete via keyboard Delete on selected wire
    editor.handleKeyDown(key('Delete'))
    expect(doc().wires).toHaveLength(2)
    expect(editor.getState().selection).toBeNull()

    editor.undo()
    expect(doc().wires).toHaveLength(3)

    await flush()
    expect(store.saves.at(-1)?.doc.wires).toHaveLength(3)
  })

  it('moves wired frames independently and keeps wires attached across drag and resize', async () => {
    const { editor, canvas, select, doc } = await open(
      [F('a', 40, 40), F('b', 400, 40)],
      [txt('t1', 60, 60, { frameId: 'a' })],
      [{ id: 'w1', fromFrameId: 'a', fromEdge: 'right', toFrameId: 'b', toEdge: 'left' }],
    )
    const t = press(canvas, select('a'))
    dragBy(canvas, t, 80, 50)
    release(canvas, t)
    await tick()

    expect(doc().frames.find((f) => f.id === 'a')).toMatchObject({ left: 120, top: 90 })
    expect(doc().frames.find((f) => f.id === 'b')).toMatchObject({ left: 400, top: 40 }) // untouched!
    expect(doc().objects.find((o) => o.id === 't1')).toMatchObject({ left: 140, top: 110 }) // owned child still follows
    expect(doc().wires).toEqual([{ id: 'w1', fromFrameId: 'a', fromEdge: 'right', toFrameId: 'b', toEdge: 'left' }])

    // Resize frame a
    const rs = press(canvas, select('a'), { action: 'scale', corner: 'br' })
    scaleBy(canvas, rs, 1.5, 1.25)
    release(canvas, rs)
    await tick()
    expect(doc().frames.find((f) => f.id === 'a')).toMatchObject({ width: 300, height: 150 })
    expect(doc().wires).toEqual([{ id: 'w1', fromFrameId: 'a', fromEdge: 'right', toFrameId: 'b', toEdge: 'left' }])
    expect(editor.getState().selection?.frameWires).toEqual([{ id: 'w1', direction: 'out', otherFrameId: 'b', otherFrameName: 'b', arrow: false }])
  })

  it('removes attached wires when a frame is deleted, and restores both together on undo', async () => {
    const { editor, select, doc } = await open(
      [F('a', 40, 40), F('b', 340, 40), F('c', 640, 40)],
      [],
      [
        { id: 'w1', fromFrameId: 'a', fromEdge: 'right', toFrameId: 'b', toEdge: 'left' },
        { id: 'w2', fromFrameId: 'b', fromEdge: 'right', toFrameId: 'c', toEdge: 'left' },
      ],
    )
    select('b')
    editor.deleteSelection()
    expect(doc().frames.map((f) => f.id)).toEqual(['a', 'c'])
    expect(doc().wires).toBeUndefined()

    editor.undo()
    expect(doc().frames.map((f) => f.id)).toEqual(['a', 'b', 'c'])
    expect(doc().wires?.map((w) => w.id)).toEqual(['w1', 'w2'])
  })

  it('keeps visual wires independent of inline text-to-frame links', async () => {
    const { editor, select, doc } = await open(
      [F('a', 40, 40), F('b', 340, 40)],
      [txt('note', 60, 60, { text: 'Go to B', spans: [{ start: 0, end: 7, link: 'b' }], frameId: 'a' })],
      [{ id: 'w1', fromFrameId: 'a', fromEdge: 'right', toFrameId: 'b', toEdge: 'left' }],
    )
    // Deleting the wire leaves the text link intact
    editor.deleteWire('w1')
    expect(doc().wires).toBeUndefined()
    expect((doc().objects[0] as TextRecord).spans).toEqual([{ start: 0, end: 7, link: 'b' }])

    // Undo restores wire, then removing the text link leaves the wire intact
    editor.undo()
    expect(doc().wires).toHaveLength(1)
    select('note')
    editor.removeTextLink()
    expect((doc().objects[0] as TextRecord).spans).toBeUndefined()
    expect(doc().wires).toHaveLength(1)
  })

  it('duplicates wires only between co-duplicated frames, and not on single-frame or empty duplicate', async () => {
    const { editor, select, doc } = await open(
      [F('a', 40, 40), F('b', 340, 40)],
      [],
      [{ id: 'w1', fromFrameId: 'a', fromEdge: 'right', toFrameId: 'b', toEdge: 'left', arrow: true }],
    )
    // Single frame duplicate: no new wire
    select('a')
    editor.duplicateSelection()
    expect(doc().frames).toHaveLength(3)
    expect(doc().wires).toHaveLength(1)

    // Duplicate empty: no new wire
    select('a')
    editor.duplicateFrameEmpty()
    expect(doc().frames).toHaveLength(4)
    expect(doc().wires).toHaveLength(1)

    // Multi-frame duplicate of both a and b: copies the wire between the new copies
    select('a', 'b')
    editor.duplicateSelection()
    expect(doc().frames).toHaveLength(6)
    expect(doc().wires).toHaveLength(2)
    const copiedWire = doc().wires![1]!
    expect(copiedWire.arrow).toBe(true)
    expect(copiedWire.fromFrameId).not.toBe('a')
    expect(copiedWire.toFrameId).not.toBe('b')
  })

  it('handles wire drag gestures via edge port and Wire tool, including Esc cancel and save isolation', async () => {
    const { editor, select, doc } = await open([F('a', 40, 40, 200, 120), F('b', 360, 40, 200, 120)])

    // 1. Drag from selected frame's right port to frame b
    select('a')
    const port = portPosition({ left: 40, top: 40, width: 200, height: 120 }, 'right')
    host.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: port.x, clientY: port.y, bubbles: true, cancelable: true }))
    window.dispatchEvent(new MouseEvent('mousemove', { button: 0, buttons: 1, clientX: 370, clientY: 100 }))
    // Mid-gesture: getDoc() must still see base (no half-finished wire)
    expect(doc().wires).toBeUndefined()
    // Non-primary release is ignored
    window.dispatchEvent(new MouseEvent('mouseup', { button: 2, buttons: 1, clientX: 370, clientY: 100 }))
    expect(doc().wires).toBeUndefined()
    // Primary release settles in microtask
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: 0, clientX: 370, clientY: 100 }))
    await tick()
    expect(doc().wires).toHaveLength(1)
    expect(doc().wires![0]).toMatchObject({ fromFrameId: 'a', fromEdge: 'right', toFrameId: 'b', toEdge: 'left' })

    // 2. Wire tool (`W`) drag cancelled with Esc leaves board unchanged
    editor.handleKeyDown(key('w'))
    expect(editor.getState().tool).toBe('wire')
    host.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: 140, clientY: 155, bubbles: true, cancelable: true }))
    window.dispatchEvent(new MouseEvent('mousemove', { button: 0, buttons: 1, clientX: 460, clientY: 155 }))
    editor.handleKeyDown(key('Escape'))
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: 0, clientX: 460, clientY: 155 }))
    await tick()
    expect(doc().wires).toHaveLength(1)
  })

  it('yields Select-mode connector dots to unlocked content beneath them while keeping W mode as deliberate fallback', async () => {
    // Frame a right port sits at (40 + 200 + 18, 40 + 60) = (258, 100); place an unlocked text card right over it
    const { editor, select, doc } = await open(
      [F('a', 40, 40, 200, 120), F('b', 420, 40, 200, 120)],
      [txt('blocker', 220, 85, { width: 120 })],
    )
    select('a')
    const rightPort = portPosition({ left: 40, top: 40, width: 200, height: 120 }, 'right')
    const down = new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: rightPort.x, clientY: rightPort.y, bubbles: true, cancelable: true })
    host.dispatchEvent(down)
    // Select mode must NOT claim the press over the text card
    expect(down.defaultPrevented).toBe(false)
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: 0, clientX: 460, clientY: 100 }))
    await tick()
    expect(doc().wires).toBeUndefined()

    // W mode remains a deliberate fallback even when content sits over the edge port
    editor.setTool('wire')
    const wireDown = new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: rightPort.x, clientY: rightPort.y, bubbles: true, cancelable: true })
    host.dispatchEvent(wireDown)
    expect(wireDown.defaultPrevented).toBe(true)
    window.dispatchEvent(new MouseEvent('mousemove', { button: 0, buttons: 1, clientX: 460, clientY: 100 }))
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: 0, clientX: 460, clientY: 100 }))
    await tick()
    expect(doc().wires).toHaveLength(1)
  })

  it('requires a real screen-space drag threshold so bare clicks and jitter over overlapping frames create no wire', async () => {
    // Frame a's right port at (258, 100) sits inside overlapping frame b's interior (220..460, 20..220)
    const { editor, select, doc } = await open([F('a', 40, 40, 200, 120), F('b', 220, 20, 240, 200)])
    select('a')
    const rightPort = portPosition({ left: 40, top: 40, width: 200, height: 120 }, 'right')

    // Bare click on connector dot inside b's interior -> no wire
    host.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: rightPort.x, clientY: rightPort.y, bubbles: true, cancelable: true }))
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: 0, clientX: rightPort.x, clientY: rightPort.y }))
    await tick()
    expect(doc().wires).toBeUndefined()

    // Small 3px jitter on connector dot -> still no wire
    host.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: rightPort.x, clientY: rightPort.y, bubbles: true, cancelable: true }))
    window.dispatchEvent(new MouseEvent('mousemove', { button: 0, buttons: 1, clientX: rightPort.x + 3, clientY: rightPort.y + 2 }))
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: 0, clientX: rightPort.x + 3, clientY: rightPort.y + 2 }))
    await tick()
    expect(doc().wires).toBeUndefined()

    // Bare click in W mode inside overlap (230, 100) -> no wire
    editor.setTool('wire')
    host.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: 230, clientY: 100, bubbles: true, cancelable: true }))
    window.dispatchEvent(new MouseEvent('mousemove', { button: 0, buttons: 1, clientX: 232, clientY: 101 }))
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: 0, clientX: 232, clientY: 101 }))
    await tick()
    expect(doc().wires).toBeUndefined()

    // Deliberate short drag (12 screen px) from a into b -> creates wire
    host.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: 230, clientY: 100, bubbles: true, cancelable: true }))
    window.dispatchEvent(new MouseEvent('mousemove', { button: 0, buttons: 1, clientX: 242, clientY: 100 }))
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: 0, clientX: 242, clientY: 100 }))
    await tick()
    expect(doc().wires).toHaveLength(1)
  })
})
