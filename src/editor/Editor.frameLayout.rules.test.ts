import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import { columnWidth, dropAt, LAYOUT_GAP, LAYOUT_PAD } from '../model/frameLayout.ts'
import type * as FrameLayoutModule from '../model/frameLayout.ts'
import type { BoardDoc, FrameRecord, ImageRecord, ObjectRecord, Scene, StoredAsset, TextRecord } from '../model/types.ts'
import { BoardConflictError } from '../persistence/boardStore.ts'
import { Editor } from './Editor.ts'
import type { EditorOptions } from './Editor.ts'
import { idOf, isText } from './objects.ts'
import { canvasOf, dragBy, mouse, press, pressCanvas, release, releaseCanvas, tick } from './testing/drive.ts'
import { ActiveSelection } from './testing/fakeFabric.ts'
import type { Canvas, FakeObject, FakeTransform } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, stubTextLayout } from './testing/fakes.ts'
import { replaceText, startEditing } from './testing/editing.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))
// The real engine, watched: one test makes `dropAt` also return an `order` (rule Y26, last sentence).
vi.mock('../model/frameLayout.ts', async (importOriginal) => {
  const real = await importOriginal<typeof FrameLayoutModule>()
  return { ...real, dropAt: vi.fn(real.dropAt) }
})

/**
 * Step 8b at the editor's methods, on the fake canvas (docs/agent-canvas-slice-8-plan.md): the
 * Columns readout (Y41), a Text-tool text in a narrow masonry frame (Y42), loose items and the
 * fields they carry (Y44), Duplicate empty (Y45), the layout control's guards (Y19), a late font
 * load (Y31), a drop that changes no place (Y26) and undo and redo (Y20, Y32). Real geometry and
 * Fabric's own event order are proven in e2e/frameLayout.spec.ts.
 */

const asset = (id: string): StoredAsset => ({ id, name: `${id}.png`, type: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer })
const F = (id: string, left: number, top: number, width: number, height: number, patch: Partial<FrameRecord> = {}): FrameRecord => ({ id, name: `Frame ${id}`, left, top, width, height, ...patch })
// The fake draws every image 200 × 100 at scale 1.
const img = (id: string, left: number, top: number, patch: Partial<ImageRecord> = {}): ImageRecord => ({ type: 'image', id, left, top, angle: 0, assetId: 'a1', scaleX: 1, scaleY: 1, ...patch })
const txt = (id: string, left: number, top: number, text: string, patch: Partial<TextRecord> = {}): TextRecord => ({ type: 'text', id, left, top, angle: 0, text, fontSize: 20, width: 200, ...patch })

class GrowingMeasurer extends FakeCardMeasurer {
  factor = 1
  override measureHeight(el: HTMLElement, rec: TextRecord): number {
    return super.measureHeight(el, rec) * this.factor
  }
}

let host: HTMLDivElement
const editors: Editor[] = []
const flush = () => vi.advanceTimersByTimeAsync(10_000)

function make(frames: FrameRecord[], objects: ObjectRecord[], options: EditorOptions = { measurer: new FakeCardMeasurer() }) {
  const doc: BoardDoc = { ...createEmptyDoc(), title: 'Layouts', frames, objects, viewport: { zoom: 1, panX: 0, panY: 0 } }
  const store = new SpyStore({ doc, assets: new Map([['a1', asset('a1')]]) })
  const editor = new Editor(host, store, new FakeAssets(), undefined, options)
  editors.push(editor)
  return { editor, store, canvas: canvasOf(editor) }
}

async function board(frames: FrameRecord[], objects: ObjectRecord[] = [], options?: EditorOptions) {
  const made = make(frames, objects, options)
  made.store.holdLoad = false
  await made.editor.init()
  const { editor, store, canvas } = made
  const obj = (id: string): FakeObject => {
    const found = canvas.objects.find((o) => idOf(o as never) === id)
    if (!found) throw new Error(`no object ${id}`)
    return found
  }
  const doc = () => (editor as unknown as { getDoc: () => BoardDoc }).getDoc()
  const rec = (id: string) => doc().objects.find((o) => o.id === id)!
  const frame = (id: string) => doc().frames.find((f) => f.id === id)!
  const select = (...ids: string[]) => {
    const objs = ids.map(obj)
    canvas.setActiveObject(objs.length === 1 ? objs[0]! : new ActiveSelection(objs))
    editor.getState()
  }
  const history = () => (editor as unknown as { history: { current: Scene; canUndo: boolean; map: (fn: (s: Scene) => Scene) => void } }).history
  const snapshot = () => (editor as unknown as { snapshot: () => Scene }).snapshot()
  const finishEditing = () => (editor as unknown as { finishEditing: () => void }).finishEditing()
  return { editor, store, canvas, obj, doc, rec, frame, select, history, snapshot, finishEditing }
}

/** Makes `obj` the selection without telling the editor, as a pick it has not yet seen. */
const select = (canvas: Canvas, obj: FakeObject) => {
  ;(canvas as unknown as { active: FakeObject }).active = obj
}

/** Button release at a point (scene coordinates at zoom 1), as Fabric's `__onMouseUp` sends it. */
function releaseAt(canvas: Canvas, transform: FakeTransform, x: number, y: number) {
  if (transform.actionPerformed) canvas.fire('object:modified', { e: mouse(0, x, y), target: transform.target, transform, action: transform.action })
  canvas.fire('mouse:up', { e: mouse(0, x, y), isClick: !transform.actionPerformed, target: transform.target })
  canvas._currentTransform = null
}

function clipEvent(type: 'copy' | 'paste', data: Map<string, string>) {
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

let restoreLayout = () => {}
beforeEach(() => {
  restoreLayout = stubTextLayout()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  host = document.createElement('div')
  document.body.appendChild(host)
})
afterEach(() => {
  restoreLayout()
  editors.splice(0).forEach((e) => e.dispose())
  host.remove()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Y41: the Columns readout shows the number set', () => {
  it('on a frame wide enough for 2, set to 4: the readout says 4, More is off, Fewer lowers to 3 and every card forgets its column', async () => {
    // 300 wide: 2 columns of 120 fit (2 × 120 + 12 + 2 × 16 = 284), 3 do not.
    const b = await board([F('M', 0, 0, 300, 600, { layout: 'masonry', columns: 4 })], [img('a', 0, 0, { frameId: 'M', column: 0 }), img('c', 0, 0, { frameId: 'M', column: 3 })])
    expect(b.rec('a')).toMatchObject({ column: 0 }) // too narrow: dealt for now, the stored columns stay (M5)
    expect(b.rec('c')).toMatchObject({ column: 3 })
    b.select('M')
    expect(b.editor.getState().selection?.frameLayout).toEqual({ layout: 'masonry', columns: 4, canFewer: true, canMore: false })
    b.editor.changeColumns(1)
    expect(b.frame('M').columns).toBe(4)
    expect(b.editor.getState().canUndo).toBe(false)
    b.editor.changeColumns(-1)
    expect(b.frame('M').columns).toBe(3)
    expect(b.rec('a').column).toBeUndefined()
    expect(b.rec('c').column).toBeUndefined()
    expect(b.editor.getState().selection?.frameLayout).toMatchObject({ columns: 3, canMore: false })
    b.editor.undo()
    expect(b.frame('M').columns).toBe(4)
    expect(b.rec('c')).toMatchObject({ column: 3 })
  })
})

describe('Y42: a text started inside a layout frame joins it', () => {
  it('a Text-tool click near the right edge of a narrow masonry frame: the new text belongs to the frame, takes its place and width, and stays after its first edit ends', async () => {
    // 200 wide: one column of 168 shows. The default 240-wide box from a press at x 150 has its middle at 270, outside the frame.
    const b = await board([F('M', 0, 0, 200, 500, { layout: 'masonry' })])
    b.editor.setTool('text')
    pressCanvas(b.canvas, 150, 60)
    releaseCanvas(b.canvas, 150, 60)
    await tick()
    const made = b.canvas.objects.find((o) => isText(o as never))!
    expect(made.left).toBe(LAYOUT_PAD)
    expect(made.top).toBe(LAYOUT_PAD)
    replaceText(b.editor, 'Hook in the second verse')
    const id = idOf(made as never)!
    expect(b.rec(id)).toMatchObject({ frameId: 'M', width: 200 - 2 * LAYOUT_PAD })
    b.finishEditing()
    expect(b.rec(id)).toMatchObject({ frameId: 'M', width: 200 - 2 * LAYOUT_PAD, left: LAYOUT_PAD, top: LAYOUT_PAD })
  })
})

describe('Y44: a loose item carries neither span nor column', () => {
  const M1 = F('M1', 0, 0, 600, 600, { layout: 'masonry', columns: 2 })
  const M2 = F('M2', 800, 0, 600, 600, { layout: 'masonry', columns: 2 })

  it('after its frame is deleted', async () => {
    const b = await board([M1], [img('w', 0, 0, { frameId: 'M1', span: 2, column: 0 }), img('n', 0, 0, { frameId: 'M1', column: 1 })])
    expect(b.rec('w')).toMatchObject({ span: 2, column: 0 })
    b.select('M1')
    b.editor.deleteSelection()
    for (const id of ['w', 'n']) {
      expect(b.rec(id).frameId).toBeUndefined()
      expect(b.rec(id).span).toBeUndefined()
      expect(b.rec(id).column).toBeUndefined()
    }
  })

  it('after a paste outside every frame', async () => {
    const b = await board([M1], [img('w', 0, 0, { frameId: 'M1', span: 2, column: 0 })])
    b.select('w')
    const data = clipEvent('copy', new Map())
    host.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 1000, clientY: 1200 }))
    clipEvent('paste', data)
    const pasted = b.doc().objects.find((o) => o.id !== 'w')!
    expect(pasted).toBeDefined()
    expect(pasted.frameId).toBeUndefined()
    expect(pasted.span).toBeUndefined()
    expect(pasted.column).toBeUndefined()
  })

  it('dragged from one masonry frame into another: it loses its span and takes the column its new frame gives', async () => {
    const b = await board([M1, M2], [img('w', 0, 0, { frameId: 'M1', span: 2, column: 0 }), img('n', 0, 0, { frameId: 'M1', column: 1 })])
    expect(b.rec('w')).toMatchObject({ frameId: 'M1', span: 2, column: 0 })
    const t = press(b.canvas, b.obj('w'))
    dragBy(b.canvas, t, 900, 0)
    // Column 1 of M2 runs from 800 + 16 + 278 + 12 = 1106 to 1384.
    releaseAt(b.canvas, t, 1250, 100)
    await tick()
    const w = b.rec('w')
    expect(w.frameId).toBe('M2')
    expect(w.span).toBeUndefined()
    expect(w.column).toBe(1)
    expect(w.left).toBeCloseTo(800 + LAYOUT_PAD + columnWidth(600, 2) + LAYOUT_GAP, 1)
  })
})

describe('Y45: an empty copy keeps the layout', () => {
  it('Duplicate empty on a masonry frame with 4 columns makes an empty masonry frame with 4 columns', async () => {
    const b = await board([F('M', 0, 0, 800, 400, { layout: 'masonry', columns: 4 })], [img('a', 0, 0, { frameId: 'M' })])
    b.select('M')
    b.editor.duplicateFrameEmpty()
    const copy = b.doc().frames[1]!
    expect(copy).toMatchObject({ layout: 'masonry', columns: 4, width: 800, height: 400 })
    expect(b.doc().objects.filter((o) => o.frameId === copy.id)).toEqual([])
  })
})

describe('Y19: the layout control follows every guard a frame command has', () => {
  const FR = F('M', 0, 0, 600, 600)
  const CARDS = [img('a', 40, 300), img('b', 40, 40)].map((r) => ({ ...r, frameId: 'M' }))

  it('before the board has loaded: nothing changes', async () => {
    const m = make([FR], CARDS)
    const ready = m.editor.init()
    m.editor.chooseLayout('column')
    m.editor.changeColumns(1)
    m.store.releaseLoad()
    await ready
    expect((m.editor as unknown as { getDoc: () => BoardDoc }).getDoc().frames[0]!.layout).toBeUndefined()
    expect(m.editor.getState().canUndo).toBe(false)
  })

  it('on a read-only board, on a locked frame, mid-gesture and mid-crop: nothing changes and no undo step is made', async () => {
    // Read-only: a save that met a newer copy elsewhere.
    const ro = await board([{ ...FR, layout: 'masonry' }], CARDS)
    ro.store.saveError = new BoardConflictError()
    ro.editor.setTitle('conflict')
    await flush()
    expect(ro.editor.getState().readOnly).not.toBeNull()
    const attempts = ro.store.attempts.length
    ro.select('M')
    ro.editor.chooseLayout('column')
    ro.editor.changeColumns(1)
    await flush()
    expect(ro.frame('M')).toMatchObject({ layout: 'masonry' })
    expect(ro.frame('M').columns).toBeUndefined()
    expect(ro.store.attempts).toHaveLength(attempts)
    editors.splice(0).forEach((e) => e.dispose())

    const locked = await board([{ ...FR, layout: 'masonry', locked: true }], CARDS)
    locked.editor.selectLayer('M')
    locked.editor.chooseLayout('column')
    locked.editor.changeColumns(1)
    expect(locked.frame('M')).toMatchObject({ layout: 'masonry' })
    expect(locked.frame('M').columns).toBeUndefined()
    expect(locked.editor.getState().canUndo).toBe(false)
    editors.splice(0).forEach((e) => e.dispose())

    const b = await board([FR], CARDS)
    b.select('M')
    const t = press(b.canvas, b.obj('M'))
    b.editor.chooseLayout('masonry')
    release(b.canvas, t)
    await tick()
    expect(b.frame('M').layout).toBeUndefined()
    expect(b.editor.getState().canUndo).toBe(false)

    b.select('a')
    b.editor.startCrop()
    expect(b.editor.getState().cropping).toBe(true)
    select(b.canvas, b.obj('M')) // the frame selected while the crop is open
    b.editor.chooseLayout('masonry')
    b.editor.changeColumns(1)
    expect(b.frame('M').layout).toBeUndefined()
    expect(b.editor.getState().canUndo).toBe(false)
  })

  it('during a text edit: the edit is finished first, as its own undo step, then the layout changes in one more', async () => {
    const b = await board([F('M', 0, 0, 600, 600)], [txt('t', 40, 40, 'Draft', { frameId: 'M' }), img('a', 40, 200, { frameId: 'M' })])
    startEditing(b.editor, b.obj('t'))
    replaceText(b.editor, 'Final words')
    select(b.canvas, b.obj('M')) // the frame's row picked in the Layers panel
    b.editor.chooseLayout('column')
    expect(b.frame('M').layout).toBe('column')
    expect(b.rec('t')).toMatchObject({ text: 'Final words' })
    b.editor.undo()
    expect(b.frame('M').layout).toBeUndefined()
    expect(b.rec('t')).toMatchObject({ text: 'Final words' })
    b.editor.undo()
    expect((b.rec('t') as TextRecord).text).toBe('Draft')
  })
})

describe('Y31: a late font load arranges the layout frames again', () => {
  it('with no history step and without marking the board changed', async () => {
    const fonts = new EventTarget()
    Object.defineProperty(document, 'fonts', { value: fonts, configurable: true })
    try {
      const measurer = new GrowingMeasurer()
      const b = await board([F('C', 0, 0, 400, 800, { layout: 'column' })], [txt('t1', 0, 0, 'First', { frameId: 'C' }), txt('t2', 0, 0, 'Second', { frameId: 'C' })], { measurer })
      expect(b.rec('t2').top).toBe(LAYOUT_PAD + 25 + LAYOUT_GAP) // one line of 20 × 1.25
      measurer.factor = 3
      fonts.dispatchEvent(new Event('loadingdone'))
      await tick()
      expect(b.rec('t2').top).toBe(LAYOUT_PAD + 75 + LAYOUT_GAP)
      expect(b.history().current).toEqual(b.snapshot())
      expect(b.editor.getState().canUndo).toBe(false)
      await flush()
      expect(b.store.saves).toHaveLength(0)
    } finally {
      delete (document as unknown as { fonts?: unknown }).fonts
    }
  })
})

describe('Y26: a drop that changes no place changes nothing', () => {
  it('when dropAt also returns an order that moves no card, the stored order is kept and no undo step is made', async () => {
    // Two columns of 278: a and c in column 0, b in column 1, stored a, b, c.
    const M = F('M', 0, 0, 600, 600, { layout: 'masonry', columns: 2 })
    const b = await board([M], [img('a', 0, 0, { frameId: 'M', column: 0 }), img('b', 0, 0, { frameId: 'M', column: 1 }), img('c', 0, 0, { frameId: 'M', column: 0 })])
    const before = b.doc()
    expect(before.objects.map((o) => o.id)).toEqual(['a', 'b', 'c'])
    const real = (await vi.importActual<typeof FrameLayoutModule>('../model/frameLayout.ts')).dropAt
    // b and a share no column: storing b first moves no card.
    vi.mocked(dropAt).mockImplementationOnce((...args) => ({ ...real(...args), order: ['b', 'a'] }))
    const c = b.obj('c')
    const t = press(b.canvas, c)
    dragBy(b.canvas, t, 4, 3) // a nudge: the pointer stays inside c's place
    releaseAt(b.canvas, t, c.left + 20, c.top + 20)
    await tick()
    expect(vi.mocked(dropAt)).toHaveBeenCalled()
    expect(b.doc()).toEqual(before)
    expect(b.editor.getState().canUndo).toBe(false)
  })
})

describe('Y20, Y32: undo and redo restore snapshots and arrange nothing', () => {
  it('an arranged step comes back to the last bit; a stored step is put back as it is, unarranged', async () => {
    const C = F('C', 0, 0, 337, 800, { layout: 'column' })
    const b = await board([C], [img('a', 0, 0, { frameId: 'C' }), img('b', 0, 0, { frameId: 'C' }), img('c', 0, 0, { frameId: 'C' })])
    const before = b.doc()
    b.select('a')
    b.editor.deleteSelection()
    const after = b.doc()
    expect(after.objects.find((o) => o.id === 'b')!.top).toBe(LAYOUT_PAD) // closed up (Y28)
    b.editor.undo()
    expect(b.doc()).toEqual(before)
    b.editor.redo()
    expect(b.doc()).toEqual(after)

    // A step stored unarranged (as no step can be today) is restored as it is.
    const current = b.history().current
    b.editor.undo()
    const restored = b.history().current
    b.history().map((s) => (s === restored ? { ...s, objects: s.objects.map((o) => (o.id === 'c' ? { ...o, left: 99.5, top: 700.25 } : o)) } : s))
    b.editor.redo()
    expect(b.history().current).toBe(current)
    b.editor.undo()
    expect(b.rec('c')).toMatchObject({ left: 99.5, top: 700.25 })
  })
})

describe('Review fix 2: the end of the first edit of a new text judges a layout frame by its reach', () => {
  it('a text typed until its middle lies below the frame, inside its reach, joins the frame', async () => {
    // C runs from y 100 to 200; its photo (268 × 134) runs to 250, so its reach runs to 266.
    const b = await board([F('C', 0, 100, 300, 100, { layout: 'column' })], [img('a', 0, 0, { frameId: 'C' })])
    expect(b.rec('a').top + 134).toBeGreaterThan(200)
    b.editor.setTool('text')
    pressCanvas(b.canvas, 20, 10)
    releaseCanvas(b.canvas, 20, 10)
    await tick()
    const made = b.canvas.objects.find((o) => isText(o as never))!
    // Thirteen lines of 30: its middle at y 205, below the frame and inside the reach.
    replaceText(b.editor, 'line\n'.repeat(12) + 'line')
    expect(made.top + made.height / 2).toBeGreaterThan(200)
    expect(made.top + made.height / 2).toBeLessThan(266)
    b.finishEditing()
    expect(b.rec(idOf(made as never)!).frameId).toBe('C')
  })
})
