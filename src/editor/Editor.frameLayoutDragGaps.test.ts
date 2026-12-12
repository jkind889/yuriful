/**
 * Step 8c-3, making room while dragging (docs/agent-canvas-slice-8-plan.md, D2, D3, D5): cases the tests
 * written first leave out, met while building. A caption dragged off its picture and a two-column card moved
 * in its masonry frame are each drawn while held exactly as the release leaves them (a turned note is proven
 * in e2e/frameLayoutPreviewPicture.spec.ts: the fake gives a text no angle). The harness is copied from
 * Editor.frameLayoutDrag.rules.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import { columnWidth, LAYOUT_GAP, LAYOUT_PAD } from '../model/frameLayout.ts'
import { DEFAULT_PREFS } from '../model/prefs.ts'
import type { CanvasPrefs } from '../model/prefs.ts'
import type { BoardDoc, FrameRecord, ImageRecord, ObjectRecord, Scene, StoredAsset, TextRecord } from '../model/types.ts'
import { Editor } from './Editor.ts'
import type { EditorOptions } from './Editor.ts'
import { idOf } from './objects.ts'
import { canvasOf, tick } from './testing/drive.ts'
import { ActiveSelection } from './testing/fakeFabric.ts'
import type { Canvas, FakeObject, FakeTransform } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, stubTextLayout } from './testing/fakes.ts'

vi.mock('fabric', async () => {
  const fake = await import('./testing/fakeFabric.ts')
  class Shadow {
    constructor(public readonly options: unknown) {}
  }
  const proto = fake.FakeObject.prototype as unknown as {
    getScaledWidth?: () => number
    getScaledHeight?: () => number
  }
  proto.getScaledWidth ??= function (this: FakeObject) {
    return this.width * this.scaleX
  }
  proto.getScaledHeight ??= function (this: FakeObject) {
    return this.height * this.scaleY
  }
  return { ...fake, Shadow }
})

const asset = (id: string, name: string): StoredAsset => ({
  id,
  name,
  type: 'image/png',
  bytes: new Uint8Array([1, 2, 3]).buffer,
})

const DEFAULT_ASSETS: ReadonlyMap<string, StoredAsset> = new Map([
  ['a-sq', asset('a-sq', 'sq-150x150.png')],
  ['a-wide', asset('a-wide', 'wide-200x100.png')],
  ['a-tall', asset('a-tall', 'tall-100x300.png')],
])

const F = (id: string, left: number, top: number, width: number, height: number, patch: Partial<FrameRecord> = {}): FrameRecord => ({
  id,
  name: `Frame ${id}`,
  left,
  top,
  width,
  height,
  ...patch,
})

const img = (id: string, left: number, top: number, patch: Partial<ImageRecord> = {}): ImageRecord => ({
  type: 'image',
  id,
  left,
  top,
  angle: 0,
  assetId: 'a-sq',
  scaleX: 1,
  scaleY: 1,
  ...patch,
})

const txt = (id: string, left: number, top: number, text: string, patch: Partial<TextRecord> = {}): TextRecord => ({
  type: 'text',
  id,
  left,
  top,
  angle: 0,
  text,
  fontSize: 20,
  width: 200,
  ...patch,
})

interface ObjectBox {
  left: number
  top: number
  width: number
  height: number
  angle: number
}

const objBox = (o: FakeObject): ObjectBox => ({
  left: o.left,
  top: o.top,
  width: o.width * o.scaleX,
  height: o.height * o.scaleY,
  angle: o.angle,
})

const expectSameBox = (actual: ObjectBox, expected: ObjectBox, label: string) => {
  expect(actual.left, `${label}.left`).toBeCloseTo(expected.left, 1)
  expect(actual.top, `${label}.top`).toBeCloseTo(expected.top, 1)
  expect(actual.width, `${label}.width`).toBeCloseTo(expected.width, 1)
  expect(actual.height, `${label}.height`).toBeCloseTo(expected.height, 1)
  expect(actual.angle, `${label}.angle`).toBeCloseTo(expected.angle, 1)
}

const mouseEv = (
  type: 'mousedown' | 'mousemove' | 'mouseup',
  x: number,
  y: number,
  opts: { ctrl?: boolean; meta?: boolean; buttons?: number } = {},
) =>
  new MouseEvent(type, {
    button: 0,
    buttons: opts.buttons ?? (type === 'mouseup' ? 0 : 1),
    clientX: x,
    clientY: y,
    ctrlKey: opts.ctrl === true,
    metaKey: opts.meta === true,
    bubbles: true,
    cancelable: true,
  })

/** Primary press with a real MouseEvent (Editor's previewTransform checks `e instanceof MouseEvent`). */
function pressAt(
  canvas: Canvas,
  target: FakeObject,
  x: number,
  y: number,
  opts: { action?: string; corner?: string; originX?: FakeTransform['originX']; originY?: FakeTransform['originY'] } = {},
): FakeTransform {
  const transform: FakeTransform = {
    target,
    action: opts.action ?? 'drag',
    actionPerformed: false,
    corner: opts.corner ?? '',
    originX: opts.originX ?? 'left',
    originY: opts.originY ?? 'top',
    original: { scaleX: target.scaleX, scaleY: target.scaleY, left: target.left, top: target.top },
  }
  const e = mouseEv('mousedown', x, y)
  canvas._currentTransform = transform
  canvas.fire('before:transform', { e, transform })
  canvas.fire('mouse:down', { e, target })
  return transform
}

/** Drag step with a real MouseEvent at scene point `(px, py)` (matching FakeFabric.getScenePoint). */
function moveAt(
  canvas: Canvas,
  transform: FakeTransform,
  dx: number,
  dy: number,
  px: number,
  py: number,
  mods: { ctrl?: boolean; meta?: boolean } = {},
) {
  const target = transform.target
  for (const o of target instanceof ActiveSelection ? [target, ...target.getObjects()] : [target]) {
    o.left += dx
    o.top += dy
  }
  transform.actionPerformed = true
  const e = mouseEv('mousemove', px, py, mods)
  canvas.fire('object:moving', { e, target, transform })
  canvas.fire('mouse:move', { e, target })
}

/** Release at scene point `(px, py)` with a real MouseEvent. */
function releaseAt(
  canvas: Canvas,
  transform: FakeTransform,
  px: number,
  py: number,
  mods: { ctrl?: boolean; meta?: boolean } = {},
) {
  const e = mouseEv('mouseup', px, py, { ...mods, buttons: 0 })
  if (transform.actionPerformed) {
    canvas.fire('object:modified', { e, target: transform.target, transform, action: transform.action })
  }
  canvas.fire('mouse:up', { e, isClick: !transform.actionPerformed, target: transform.target })
  canvas._currentTransform = null
}

/** Drag a single object (or ActiveSelection) from its centre to scene point `(toX, toY)` and hold. */
function startDragTo(
  canvas: Canvas,
  target: FakeObject,
  toX: number,
  toY: number,
  mods: { ctrl?: boolean; meta?: boolean } = {},
): { transform: FakeTransform; x: number; y: number } {
  const cx = target.left + (target.width * target.scaleX) / 2
  const cy = target.top + (target.height * target.scaleY) / 2
  const transform = pressAt(canvas, target, cx, cy)
  moveAt(canvas, transform, toX - cx, toY - cy, toX, toY, mods)
  return { transform, x: toX, y: toY }
}

let host: HTMLDivElement
const editors: Editor[] = []

async function board(
  frames: FrameRecord[],
  objects: ObjectRecord[] = [],
  opts: { prefs?: Partial<CanvasPrefs>; options?: EditorOptions } = {},
) {
  const prefs: CanvasPrefs = { ...DEFAULT_PREFS, ...opts.prefs }
  const doc: BoardDoc = { ...createEmptyDoc(), title: 'Drag preview', frames, objects, viewport: { zoom: 1, panX: 0, panY: 0 } }
  const store = new SpyStore({ doc, assets: new Map(DEFAULT_ASSETS) })
  const editor = new Editor(host, store, new FakeAssets(), () => prefs, opts.options ?? { measurer: new FakeCardMeasurer() })
  editors.push(editor)
  store.holdLoad = false
  await editor.init()
  const canvas = canvasOf(editor)
  const obj = (id: string): FakeObject => {
    const found = canvas.objects.find((o) => idOf(o as never) === id)
    if (!found) throw new Error(`no object ${id}`)
    return found
  }
  const inner = editor as unknown as {
    getDoc(): BoardDoc
    history: { current: Scene; canUndo: boolean; canRedo: boolean }
    snapshot(): Scene
    enterReadOnly(message: string): void
  }
  const getDoc = () => inner.getDoc()
  const rec = (id: string) => getDoc().objects.find((o) => o.id === id)!
  const members = (frameId: string) => getDoc().objects.filter((o) => o.frameId === frameId && !(o.type === 'text' && o.captionOf))
  const select = (...ids: string[]) => {
    const objs = ids.map(obj)
    const active = objs.length === 1 ? objs[0]! : new ActiveSelection(objs)
    canvas.setActiveObject(active)
    editor.getState()
    return active
  }
  return { editor, store, canvas, obj, inner, doc: getDoc, rec, members, select }
}

let restoreLayout = () => {}
beforeEach(() => {
  restoreLayout = stubTextLayout()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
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

describe('D2, D5: a caption dragged off its picture', () => {
  it('draws the picture without it while held, and the release leaves every card where it was drawn', async () => {
    const b = await board(
      [F('C', 0, 0, 300, 700, { layout: 'column' })],
      [
        img('p1', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        txt('cap1', 0, 0, 'Caption line one\nCaption line two', { frameId: 'C', captionOf: 'p1', fontSize: 16 }),
        img('p2', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
      ],
    )
    const p1 = objBox(b.obj('p1'))
    const p2Before = objBox(b.obj('p2'))
    const cap = objBox(b.obj('cap1'))
    expect(p2Before.top).toBeGreaterThan(p1.top + p1.height + cap.height) // the caption stands under p1

    // The caption alone, carried out of the frame to open canvas.
    b.select('cap1')
    const d = startDragTo(b.canvas, b.obj('cap1'), 700, 300)
    const held = objBox(b.obj('p2'))
    expect(held.top).toBeCloseTo(p1.top + p1.height + LAYOUT_GAP, 1) // p1 stands alone, p2 under it

    releaseAt(b.canvas, d.transform, d.x, d.y)
    await tick()
    expect(b.rec('cap1')).not.toHaveProperty('captionOf')
    expectSameBox(objBox(b.obj('p2')), held, 'p2 after release')
    expectSameBox(objBox(b.obj('p1')), p1, 'p1 after release')
  })
})

describe('D2, D3, D5: a two-column card moved in its masonry frame', () => {
  it('keeps its two columns in the place held open, and the release leaves every card where it was drawn', async () => {
    // 506 wide: three columns of 150. w spans columns 0 and 1; under it a and b; c in column 2; e, last, in column 1.
    const b = await board(
      [F('M', 0, 0, 506, 800, { layout: 'masonry', columns: 3 })],
      [
        img('w', 0, 0, { frameId: 'M', assetId: 'a-wide', span: 2, column: 0 }),
        img('a', 0, 0, { frameId: 'M', column: 0 }),
        img('b', 0, 0, { frameId: 'M', column: 1 }),
        img('c', 0, 0, { frameId: 'M', column: 2 }),
        img('e', 0, 0, { frameId: 'M', column: 1 }),
      ],
    )
    const w = objBox(b.obj('w'))
    expect(w.width).toBeCloseTo(2 * columnWidth(506, 3) + LAYOUT_GAP, 1)
    const a = objBox(b.obj('a'))
    // Carried down past the middle of a, in column 0.
    const d = startDragTo(b.canvas, b.obj('w'), LAYOUT_PAD + 75, a.top + a.height * 0.8)
    const ids = ['a', 'b', 'c', 'e']
    const held = Object.fromEntries(ids.map((id) => [id, objBox(b.obj(id))]))
    expect(held.a!.top).toBeCloseTo(LAYOUT_PAD, 1) // a moved up to the top of its column
    expect(objBox(b.obj('w')).width).toBeCloseTo(w.width, 1) // the held card keeps its size (D4)
    // w goes in after a and b, across columns 0 and 1: e stands under its place, not under b.
    expect(held.e!.top).toBeCloseTo(held.b!.top + held.b!.height + LAYOUT_GAP + w.height + LAYOUT_GAP, 1)

    releaseAt(b.canvas, d.transform, d.x, d.y)
    await tick()
    expect(b.rec('w')).toMatchObject({ span: 2 })
    for (const id of ids) expectSameBox(objBox(b.obj(id)), held[id]!, `${id} after release`)
  })
})
