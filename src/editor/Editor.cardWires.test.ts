import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { BoardDoc, FrameRecord, FrameWireRecord, ObjectRecord, TextRecord } from '../model/types.ts'
import { portPosition } from '../model/wires.ts'
import { Editor } from './Editor.ts'
import { idOf } from './objects.ts'
import { canvasOf, dragBy, press, release, tick } from './testing/drive.ts'
import { ActiveSelection } from './testing/fakeFabric.ts'
import type { FakeObject } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, stubTextLayout } from './testing/fakes.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

/**
 * Agent canvas spec X3, in the editor: the wire tool, gestures and edge ports join two cards as they join
 * two frames. The rules tested here:
 *
 * E1. With the Wire tool, a drag from one card to another makes one wire from the first to the second, at
 *     the edges nearest where the drag began and ended; one undo step; Undo and Redo; saved.
 * E2. A drag from a card ends only on another card, and a drag from a frame only on another frame: a frame
 *     and a card are never joined. A card inside a frame is wired as the card; a press on a frame's port
 *     still wires the frame, even over a card inside another frame.
 * E3. With the Select tool, one selected unlocked card shows ports; a drag from a port to another card makes
 *     a wire. A locked card, or a card being typed into, shows none.
 * E4. A wire goes with either card when it is deleted, in the same undo step; Duplicate copies a wire only
 *     when both its cards are copied.
 * E5. Moving a card leaves its wire joined; the cards' words are unchanged by a wire.
 * E6. A selected wire between cards names them; a board read back keeps its card wires and drops one joining
 *     a frame to a card.
 */

const F = (id: string, left: number, top: number, width = 200, height = 120): FrameRecord => ({ id, name: id, left, top, width, height })
/** A text card with a fixed box: `left`..`left + 160` by `top`..`top + 80`. */
const card = (id: string, left: number, top: number, patch: Partial<TextRecord> = {}): TextRecord => ({
  type: 'text',
  id,
  left,
  top,
  angle: 0,
  text: id,
  fontSize: 24,
  width: 160,
  height: 80,
  ...patch,
})
const boxOf = (left: number, top: number) => ({ left, top, width: 160, height: 80 })

let host: HTMLDivElement
const editors: Editor[] = []
const flush = () => vi.advanceTimersByTimeAsync(10_000)

async function open(frames: FrameRecord[], objects: ObjectRecord[] = [], wires?: FrameWireRecord[]) {
  const doc: BoardDoc = { ...createEmptyDoc(), title: 'Card wires', frames, objects, ...(wires?.length ? { wires } : {}) }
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

/** A clipboard event on the page, as the browser sends one; returns what the clipboard holds after it. */
function clip(type: 'cut' | 'paste', data = new Map<string, string>()): Map<string, string> {
  const clipboardData = {
    getData: (t: string) => data.get(t) ?? '',
    setData: (t: string, v: string) => void data.set(t, v),
    clearData: () => data.clear(),
    files: [],
    items: [],
    get types() {
      return [...data.keys()]
    },
  }
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: clipboardData })
  document.body.dispatchEvent(event)
  return data
}

/** A primary press at `from`, a move and a release at `to`; returns whether the press was claimed. */
async function drag(from: { x: number; y: number }, to: { x: number; y: number }): Promise<boolean> {
  const down = new MouseEvent('mousedown', { button: 0, buttons: 1, clientX: from.x, clientY: from.y, bubbles: true, cancelable: true })
  host.dispatchEvent(down)
  window.dispatchEvent(new MouseEvent('mousemove', { button: 0, buttons: 1, clientX: to.x, clientY: to.y }))
  window.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: 0, clientX: to.x, clientY: to.y }))
  await tick()
  return down.defaultPrevented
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

describe('E1: the Wire tool joins two cards', () => {
  it('makes one wire between the nearest edges, undoes, redoes and saves it', async () => {
    const { editor, doc, store } = await open([], [card('a', 40, 40), card('b', 400, 40)])
    editor.setTool('wire')
    expect(await drag({ x: 190, y: 80 }, { x: 410, y: 80 })).toBe(true)
    expect(doc().wires).toEqual([{ id: expect.any(String), fromFrameId: 'a', fromEdge: 'right', toFrameId: 'b', toEdge: 'left' }])

    editor.undo()
    expect(doc().wires).toBeUndefined()
    editor.redo()
    expect(doc().wires).toHaveLength(1)

    await flush()
    const saved = store.saves.at(-1)!.doc
    expect(saved.wires).toEqual(doc().wires)

    // Read back in a new editor: the wire is still there.
    const again = await open(saved.frames, saved.objects, saved.wires)
    expect(again.doc().wires).toEqual(doc().wires)
  })

  it('a drag that ends on empty canvas, or on the card it began on, makes nothing', async () => {
    const { editor, doc } = await open([], [card('a', 40, 40), card('b', 400, 40)])
    editor.setTool('wire')
    await drag({ x: 190, y: 80 }, { x: 300, y: 400 })
    await drag({ x: 190, y: 80 }, { x: 60, y: 60 })
    expect(doc().wires).toBeUndefined()
  })
})

describe('E2: frames join frames, cards join cards', () => {
  it('a drag from a card onto a frame makes nothing', async () => {
    const { editor, doc } = await open([F('f', 400, 300)], [card('a', 40, 40)])
    editor.setTool('wire')
    await drag({ x: 190, y: 80 }, { x: 500, y: 360 }) // the frame's inside
    await drag({ x: 190, y: 80 }, { x: 400, y: 360 }) // the frame's outline
    expect(doc().wires).toBeUndefined()
  })

  it('a drag from a frame’s port onto a card makes nothing; onto a card inside another frame, wires the frames', async () => {
    const { editor, doc } = await open([F('f', 40, 300), F('g', 600, 300, 300, 200)], [card('loose', 400, 40), card('inside', 640, 340, { frameId: 'g' })])
    editor.setTool('wire')
    const port = portPosition({ left: 40, top: 300, width: 200, height: 120 }, 'right')
    await drag(port, { x: 420, y: 60 })
    expect(doc().wires).toBeUndefined()
    await drag(port, { x: 700, y: 380 })
    expect(doc().wires).toEqual([{ id: expect.any(String), fromFrameId: 'f', fromEdge: 'right', toFrameId: 'g', toEdge: 'top' }])
  })

  it('wires two cards inside the same frame as cards, not the frame', async () => {
    const { editor, doc } = await open([F('g', 0, 0, 700, 300)], [card('a', 40, 100, { frameId: 'g' }), card('b', 400, 100, { frameId: 'g' })])
    editor.setTool('wire')
    await drag({ x: 190, y: 140 }, { x: 410, y: 140 })
    expect(doc().wires).toEqual([{ id: expect.any(String), fromFrameId: 'a', fromEdge: 'right', toFrameId: 'b', toEdge: 'left' }])
    expect(doc().objects.map((o) => o.frameId)).toEqual(['g', 'g'])
  })

  it('addWire joins two cards, but never a frame and a card', async () => {
    const { editor, doc } = await open([F('f', 40, 300)], [card('a', 40, 40), card('b', 400, 40)])
    expect(editor.addWire('f', 'top', 'a', 'bottom')).toBeNull()
    expect(editor.addWire('a', 'bottom', 'f', 'top')).toBeNull()
    expect(editor.addWire('a', 'right', 'a', 'left')).toBeNull()
    expect(editor.addWire('a', 'right', 'gone', 'left')).toBeNull()
    expect(editor.addWire('a', 'right', 'b', 'left', { arrow: true })).toBeTruthy()
    expect(editor.addWire('a', 'right', 'b', 'left')).toBeNull() // the same wire again
    expect(doc().wires).toEqual([{ id: expect.any(String), fromFrameId: 'a', fromEdge: 'right', toFrameId: 'b', toEdge: 'left', arrow: true }])
  })
})

describe('E3: a selected card’s ports', () => {
  it('a drag from a selected card’s port to another card makes a wire', async () => {
    const { select, doc } = await open([], [card('a', 40, 40), card('b', 400, 40)])
    select('a')
    expect(await drag(portPosition(boxOf(40, 40), 'right'), { x: 450, y: 110 })).toBe(true)
    expect(doc().wires).toEqual([{ id: expect.any(String), fromFrameId: 'a', fromEdge: 'right', toFrameId: 'b', toEdge: 'bottom' }])
  })

  it('a locked card shows no ports: the press is not claimed', async () => {
    const { select, doc } = await open([], [card('a', 40, 40, { locked: true }), card('b', 400, 40)])
    select('a')
    expect(await drag(portPosition(boxOf(40, 40), 'right'), { x: 410, y: 80 })).toBe(false)
    expect(doc().wires).toBeUndefined()
  })

  it('with two cards selected, no ports', async () => {
    const { select, doc } = await open([], [card('a', 40, 40), card('b', 400, 40), card('c', 400, 300)])
    select('a', 'c')
    expect(await drag(portPosition(boxOf(40, 40), 'right'), { x: 410, y: 80 })).toBe(false)
    expect(doc().wires).toBeUndefined()
  })
})

describe('E4: deleting and duplicating wired cards', () => {
  const wired = (): FrameWireRecord[] => [
    { id: 'w1', fromFrameId: 'a', fromEdge: 'right', toFrameId: 'b', toEdge: 'left' },
    { id: 'w2', fromFrameId: 'b', fromEdge: 'right', toFrameId: 'c', toEdge: 'left', arrow: true },
  ]

  it('a deleted card takes its wires in the same undo step', async () => {
    const { editor, select, doc } = await open([], [card('a', 40, 40), card('b', 300, 40), card('c', 560, 40)], wired())
    select('b')
    editor.deleteSelection()
    expect(doc().objects.map((o) => o.id)).toEqual(['a', 'c'])
    expect(doc().wires).toBeUndefined()
    editor.undo()
    expect(doc().objects.map((o) => o.id)).toEqual(['a', 'b', 'c'])
    expect(doc().wires).toEqual(wired())
  })

  it('a selected wire between cards is deleted with Delete, and comes back with Undo', async () => {
    const { editor, doc } = await open([], [card('a', 40, 40), card('b', 300, 40), card('c', 560, 40)], wired())
    editor.selectWire('w1')
    editor.handleKeyDown(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
    expect(doc().wires?.map((w) => w.id)).toEqual(['w2'])
    expect(doc().objects).toHaveLength(3)
    editor.undo()
    expect(doc().wires?.map((w) => w.id)).toEqual(['w1', 'w2'])
  })

  it('a deleted frame takes its cards’ wires only when it takes the cards (Cut), not on Delete', async () => {
    const { editor, select, doc } = await open([F('g', 0, 0, 500, 200)], [card('a', 40, 40, { frameId: 'g' }), card('b', 600, 40)], [wired()[0]!])
    select('g')
    editor.deleteSelection()
    expect(doc().wires).toEqual([wired()[0]]) // the card stays, loose, and keeps its wire
    editor.undo()
    select('g')
    clip('cut')
    expect(doc().objects.map((o) => o.id)).toEqual(['b'])
    expect(doc().wires).toBeUndefined()
  })

  it('Cut takes two wired cards and their wire; Paste brings the wire back between the pasted cards', async () => {
    const { select, doc } = await open([], [card('a', 40, 40), card('b', 300, 40), card('c', 560, 40)], [wired()[0]!])
    select('a', 'b')
    const data = clip('cut')
    expect(doc().objects.map((o) => o.id)).toEqual(['c'])
    expect(doc().wires).toBeUndefined()
    clip('paste', data)
    const pasted = doc().objects.filter((o) => o.id !== 'c').map((o) => o.id)
    expect(pasted).toHaveLength(2)
    expect(doc().wires).toEqual([{ id: expect.any(String), fromFrameId: pasted[0], fromEdge: 'right', toFrameId: pasted[1], toEdge: 'left' }])
  })

  it('Duplicate copies a wire only when both its cards are copied', async () => {
    const { editor, select, doc } = await open([], [card('a', 40, 40), card('b', 300, 40), card('c', 560, 40)], wired())
    select('a')
    editor.duplicateSelection()
    expect(doc().wires).toHaveLength(2)
    select('b', 'c')
    editor.duplicateSelection()
    const wires = doc().wires!
    expect(wires).toHaveLength(3)
    const copy = wires[2]!
    const ids = new Set(doc().objects.map((o) => o.id))
    expect(copy).toMatchObject({ fromEdge: 'right', toEdge: 'left', arrow: true })
    expect([copy.fromFrameId, copy.toFrameId].every((id) => ids.has(id) && !['a', 'b', 'c'].includes(id))).toBe(true)
  })
})

describe('E5: moving and words', () => {
  it('moving a card leaves its wire joined and the words unchanged', async () => {
    const before = [card('a', 40, 40, { text: 'Pressing notes' }), card('b', 400, 40, { text: 'Proof schedule' })]
    const { editor, canvas, select, doc } = await open([], before)
    const words = doc().objects
    expect(editor.addWire('a', 'right', 'b', 'left')).toBeTruthy()
    expect(doc().objects).toEqual(words)
    const t = press(canvas, select('a'))
    dragBy(canvas, t, 30, 200)
    release(canvas, t)
    await tick()
    expect(doc().objects.find((o) => o.id === 'a')).toMatchObject({ left: 70, top: 240, text: 'Pressing notes' })
    expect(doc().wires).toEqual([{ id: expect.any(String), fromFrameId: 'a', fromEdge: 'right', toFrameId: 'b', toEdge: 'left' }])
  })
})

describe('E6: naming and reading back', () => {
  it('a selected wire between a note card and a text names both', async () => {
    const { editor } = await open([], [card('n', 40, 40, { text: 'Some words', noteFile: 'Pressing notes.md' }), card('t', 400, 40, { text: 'Proof schedule\nWeek 1' })])
    const id = editor.addWire('n', 'right', 't', 'left')!
    editor.selectWire(id)
    expect(editor.getState().selection).toMatchObject({ kind: 'wire', wire: { fromFrameId: 'n', fromFrameName: 'Pressing notes', toFrameId: 't', toFrameName: 'Proof schedule' } })
  })

  it('a board read back keeps its card wires and frame wires, and drops a frame joined to a card', async () => {
    const { doc } = await open(
      [F('f', 40, 300), F('g', 400, 300)],
      [card('a', 40, 40), card('b', 400, 40)],
      [
        { id: 'cards', fromFrameId: 'a', fromEdge: 'right', toFrameId: 'b', toEdge: 'left' },
        { id: 'frames', fromFrameId: 'f', fromEdge: 'right', toFrameId: 'g', toEdge: 'left' },
        { id: 'mixed', fromFrameId: 'f', fromEdge: 'top', toFrameId: 'a', toEdge: 'bottom' },
      ],
    )
    expect(doc().wires?.map((w) => w.id)).toEqual(['cards', 'frames'])
  })
})
