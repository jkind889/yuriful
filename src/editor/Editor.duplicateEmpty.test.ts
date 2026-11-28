import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { BoardDoc, FrameRecord, ImageRecord, ObjectRecord, StoredAsset, TextRecord, Viewport } from '../model/types.ts'
import { Editor } from './Editor.ts'
import { idOf } from './objects.ts'
import { canvasOf, press, release, tick } from './testing/drive.ts'
import { ActiveSelection } from './testing/fakeFabric.ts'
import type { FakeObject } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, stubTextLayout } from './testing/fakes.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

/**
 * Duplicate empty (rules D1 to D7) on the fake canvas: a new frame of the source's size beside it,
 * owning nothing. The panel button, real geometry and the view are proven in e2e/duplicate-empty.spec.ts.
 */

const asset = (id: string): StoredAsset => ({ id, name: `${id}.png`, type: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer })
const F = (id: string, left: number, top: number, width: number, height: number, patch: Partial<FrameRecord> = {}): FrameRecord => ({ id, name: `Frame ${id}`, left, top, width, height, ...patch })
const img = (id: string, left: number, top: number, patch: Partial<ImageRecord> = {}): ImageRecord => ({ type: 'image', id, left, top, angle: 0, assetId: 'a1', scaleX: 1, scaleY: 1, ...patch })
const txt = (id: string, left: number, top: number, text: string, patch: Partial<TextRecord> = {}): TextRecord => ({ type: 'text', id, left, top, angle: 0, text, fontSize: 24, width: 200, ...patch })

const VIEW = { width: 1200, height: 800 }
let host: HTMLDivElement
const editors: Editor[] = []
const flush = () => vi.advanceTimersByTimeAsync(10_000)

function make(frames: FrameRecord[], objects: ObjectRecord[], opts: { viewport?: Viewport; editable?: Set<'blocks' | 'height' | 'surface'> } = {}) {
  const doc: BoardDoc = { ...createEmptyDoc(), title: 'Spreads', frames, objects, viewport: opts.viewport ?? { zoom: 1, panX: 0, panY: 0 } }
  const store = new SpyStore({ doc, assets: new Map([['a1', asset('a1')]]) })
  const editor = new Editor(host, store, new FakeAssets(), undefined, { measurer: new FakeCardMeasurer(), ...(opts.editable && { editableRichFields: opts.editable }) })
  editors.push(editor)
  return { editor, store, canvas: canvasOf(editor) }
}

async function board(frames: FrameRecord[], objects: ObjectRecord[] = [], opts: Parameters<typeof make>[2] = {}) {
  const made = make(frames, objects, opts)
  made.store.holdLoad = false
  await made.editor.init()
  const { editor, store, canvas } = made
  const obj = (id: string): FakeObject => {
    const found = canvas.objects.find((o) => idOf(o as never) === id)
    if (!found) throw new Error(`no object ${id}`)
    return found
  }
  const doc = () => (editor as unknown as { getDoc: () => BoardDoc }).getDoc()
  const select = (...ids: string[]) => {
    const objs = ids.map(obj)
    canvas.setActiveObject(objs.length === 1 ? objs[0]! : new ActiveSelection(objs))
  }
  const selected = () => canvas.getActiveObjects().map((o) => idOf(o as never) ?? '')
  const added = () => doc().frames.at(-1)!
  return { editor, store, canvas, obj, doc, select, selected, added }
}

let restoreLayout = () => {}
beforeEach(() => {
  restoreLayout = stubTextLayout()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  host = document.createElement('div')
  host.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: VIEW.width, bottom: VIEW.height, ...VIEW, toJSON: () => ({}) })
  document.body.appendChild(host)
})
afterEach(() => {
  restoreLayout()
  editors.splice(0).forEach((e) => e.dispose())
  host.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

// UNFORGIVEN (U) owns two cards and a cover; a loose note sits where the copy will land.
const U = F('U', 40, 40, 400, 300, { name: 'UNFORGIVEN' })
const CONTENT: ObjectRecord[] = [
  txt('t1', 60, 60, 'Fearless', { frameId: 'U' }),
  txt('t2', 60, 120, 'Antifragile 정리', { frameId: 'U' }),
  img('cover', 200, 180, { frameId: 'U' }),
  txt('loose', 520, 80, 'A loose note'),
]

describe('Duplicate empty', () => {
  it('adds one frame of the source’s size beside it, named as Duplicate names it, owning and moving nothing; selected alone and front-most; one undo step; saved (D2, D3, D4, D6)', async () => {
    const b = await board([U, F('far', 2000, 2000, 100, 100)], CONTENT)
    b.select('U')
    const before = b.doc()
    b.editor.duplicateFrameEmpty()
    const after = b.doc()
    expect(after.frames).toHaveLength(3)
    const copy = after.frames[2]!
    expect(copy).toEqual({ id: copy.id, name: 'UNFORGIVEN copy', left: 480, top: 40, width: 400, height: 300 })
    expect(copy.id).not.toBe('U')
    expect(after.frames.slice(0, 2)).toEqual(before.frames)
    expect(after.objects).toEqual(before.objects) // the loose note under the copy stays loose
    expect(b.selected()).toEqual([copy.id])
    expect(b.editor.getState().selection).toMatchObject({ kind: 'frame', memberCount: 0 })
    await flush()
    expect(b.store.attempts.length).toBeGreaterThan(0)
    b.editor.undo()
    expect(b.doc().frames).toEqual(before.frames)
    expect(b.doc().objects).toEqual(before.objects)
    expect(b.editor.getState().canUndo).toBe(false)
    b.editor.redo()
    expect(b.doc().frames).toEqual(after.frames)
  })

  it('steps right past every frame its rectangle would overlap, but not one it only touches (D3)', async () => {
    // candidate 140..240 × 0..100: A overlaps → 300..400; B overlaps that → 460..560; C and D only touch it.
    const b = await board([F('S', 0, 0, 100, 100), F('A', 120, 50, 140, 20), F('B', 390, 0, 30, 200), F('C', 560, 0, 50, 50), F('D', 460, 100, 50, 50)])
    b.select('S')
    b.editor.duplicateFrameEmpty()
    expect(b.added()).toMatchObject({ left: 460, top: 0, width: 100, height: 100 })
    // Again from the same source: right of the first copy, never on a frame.
    b.select('S')
    b.editor.duplicateFrameEmpty()
    expect(b.added()).toMatchObject({ left: 650, top: 0 })
    const touching = await board([F('S', 0, 0, 100, 100), F('T', 240, 0, 50, 50), F('V', 140, 100, 50, 50)])
    touching.select('S')
    touching.editor.duplicateFrameEmpty()
    expect(touching.added()).toMatchObject({ left: 140, top: 0 })
  })

  it('keeps the place and size to stored precision', async () => {
    const b = await board([F('S', 12.5, 10.25, 100.25, 50.5)])
    b.select('S')
    b.editor.duplicateFrameEmpty()
    expect(b.added()).toMatchObject({ left: 152.75, top: 10.25, width: 100.25, height: 50.5 })
  })

  it('works on a locked frame, changing nothing about it; the copy is unlocked (D1)', async () => {
    const b = await board([{ ...U, locked: true }], CONTENT)
    b.editor.selectLayer('U')
    b.editor.duplicateFrameEmpty()
    const [source, copy] = b.doc().frames
    expect(source).toEqual({ ...U, locked: true })
    expect(copy).toMatchObject({ name: 'UNFORGIVEN copy', width: 400, height: 300 })
    expect(copy!.locked).toBeUndefined()
    expect(b.selected()).toEqual([copy!.id])
  })

  it('does nothing without exactly one frame selected, before load, on a read-only board or mid-gesture (D1)', async () => {
    const b = await board([U], CONTENT)
    const frames = () => b.doc().frames.length
    b.editor.duplicateFrameEmpty() // nothing selected
    b.select('t1')
    b.editor.duplicateFrameEmpty()
    b.select('U', 'loose')
    b.editor.duplicateFrameEmpty()
    expect(frames()).toBe(1)
    b.select('U')
    const transform = press(b.canvas, b.obj('U'))
    b.editor.duplicateFrameEmpty()
    release(b.canvas, transform)
    await tick()
    expect(frames()).toBe(1)
    expect(b.editor.getState().canUndo).toBe(false)
    editors.splice(0).forEach((e) => e.dispose())

    const loading = make([U], CONTENT)
    const init = loading.editor.init()
    loading.editor.duplicateFrameEmpty()
    loading.store.releaseLoad()
    await init
    expect(loading.canvas.objects).toHaveLength(1 + CONTENT.length)
    editors.splice(0).forEach((e) => e.dispose())

    const ro = await board([U], [txt('p', 0, 0, 'Paper', { surface: 'card' })], { editable: new Set(['blocks', 'height']) })
    expect(ro.editor.getState().readOnly).not.toBeNull()
    ro.editor.duplicateFrameEmpty()
    await flush()
    expect(ro.store.attempts).toHaveLength(0)
  })
})

describe('Duplicate empty and the view (D5)', () => {
  it('leaves the view alone when the copy is entirely visible', async () => {
    const b = await board([U], CONTENT)
    b.select('U')
    b.editor.duplicateFrameEmpty()
    expect(b.editor.getViewport()).toEqual({ zoom: 1, panX: 0, panY: 0 })
  })

  it('pans, zoom unchanged, to centre a copy that is not entirely visible; Undo leaves the view; a jump’s return ends', async () => {
    const b = await board([F('R', 700, 100, 400, 300, { name: 'Right' }), F('J', 3000, 3000, 200, 200, { name: 'Jump' })], [], { viewport: { zoom: 0.5, panX: 100, panY: 50 } })
    expect(b.editor.jumpToFrame('R')).toBe(true)
    expect(b.editor.getState().jumpReturns).toBe(true)
    const jumped = b.editor.getViewport()
    const zoom = jumped.zoom
    expect(zoom * (1140 + 400) + jumped.panX).toBeGreaterThan(VIEW.width) // the copy's place is off the view
    b.select('R')
    b.editor.duplicateFrameEmpty()
    const copy = b.added()
    expect(copy).toMatchObject({ left: 1140, top: 100 })
    const vp = b.editor.getViewport()
    expect(vp.zoom).toBe(zoom)
    expect(vp.zoom * (copy.left + copy.width / 2) + vp.panX).toBeCloseTo(VIEW.width / 2, 5)
    expect(vp.zoom * (copy.top + copy.height / 2) + vp.panY).toBeCloseTo(VIEW.height / 2, 5)
    expect(b.editor.getState().jumpReturns).toBe(false)
    b.editor.undo()
    expect(b.editor.getViewport()).toEqual(vp)
  })

  it('pans at the stored zoom when the copy lands off the right of the view', async () => {
    const b = await board([F('R', 900, 100, 250, 200, { name: 'Right' })], [], { viewport: { zoom: 1.5, panX: -300, panY: 0 } })
    b.select('R')
    b.editor.duplicateFrameEmpty()
    const copy = b.added()
    const vp = b.editor.getViewport()
    expect(vp.zoom).toBe(1.5)
    expect(vp.zoom * (copy.left + copy.width / 2) + vp.panX).toBeCloseTo(VIEW.width / 2, 5)
    expect(vp.zoom * (copy.top + copy.height / 2) + vp.panY).toBeCloseTo(VIEW.height / 2, 5)
    await flush()
    expect(b.store.attempts.at(-1)?.doc.viewport).toEqual(vp)
  })
})
