/**
 * Step 8c-3 at the editor's methods, on the fake canvas (docs/agent-canvas-slice-8-plan.md,
 * rules D1 to D10, Y32, Y34 to Y38). Written before the implementation; mirrors
 * src/editor/Editor.frameLayout.rules.test.ts and Editor.frameLayoutGrid.rules.test.ts.
 * Real geometry, DOM cards, wrapping, zoom/pan and Fabric's real event order are proven in
 * e2e/frameLayoutDrag.spec.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import { columnWidth, LAYOUT_GAP, LAYOUT_PAD } from '../model/frameLayout.ts'
import { DEFAULT_PREFS } from '../model/prefs.ts'
import type { CanvasPrefs } from '../model/prefs.ts'
import { boardToMarkdown } from '../model/reading/boardToMarkdown.ts'
import { readingOrderOf } from '../model/reading/order.ts'
import type { BoardDoc, FrameRecord, ImageRecord, ObjectRecord, Scene, StoredAsset, TextRecord } from '../model/types.ts'
import { Editor } from './Editor.ts'
import type { EditorOptions } from './Editor.ts'
import { idOf } from './objects.ts'
import { canvasOf, scaleBy, tick } from './testing/drive.ts'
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

const markdownOf = (doc: BoardDoc) =>
  boardToMarkdown(doc, {
    file: 'Layouts.board.jsonl',
    imageFiles: new Map([
      ['a-sq', 'sq-150x150.png'],
      ['a-wide', 'wide-200x100.png'],
      ['a-tall', 'tall-100x300.png'],
    ]),
    order: readingOrderOf(doc),
  })

let host: HTMLDivElement
const editors: Editor[] = []
const flush = () => vi.advanceTimersByTimeAsync(10_000)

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
  // With jsdom's zero-size host every held drag starts edge pan. Only real Fabric can replay that transform.
  host.getBoundingClientRect = () => new DOMRect(0, 0, 1280, 900)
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

// =================================================================================================
// D1: which gestures make room (and which do not)
// =================================================================================================

describe('D1: which gestures make room while dragging', () => {
  it('D1, D2: dragging an image across a Column frame moves the other cards during the drag', async () => {
    // Column inside width 268; a-wide (200x100) fits at 268x134.
    const b = await board(
      [F('C', 0, 0, 300, 600, { layout: 'column' })],
      [
        img('a', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        img('b', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        img('c', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
      ],
    )
    const bBefore = objBox(b.obj('b'))
    const cBefore = objBox(b.obj('c'))
    expect(bBefore.top).toBeCloseTo(LAYOUT_PAD + 134 + LAYOUT_GAP, 1)

    // Drag 'a' down into the lower half of 'b' and hold.
    const targetY = bBefore.top + bBefore.height * 0.75
    const drag = startDragTo(b.canvas, b.obj('a'), 150, targetY)

    // While held: 'b' moved up to the top of the frame; 'c' stays in slot 2.
    expect(objBox(b.obj('b')).top).toBeCloseTo(LAYOUT_PAD, 1)
    expect(objBox(b.obj('c')).top).toBeCloseTo(cBefore.top, 1)

    releaseAt(b.canvas, drag.transform, drag.x, drag.y)
    await tick()
    expect(b.members('C').map((m) => m.id)).toEqual(['b', 'a', 'c'])
  })

  it('D1, D2: dragging a text card across a Column frame moves the other cards during the drag', async () => {
    const b = await board(
      [F('C', 0, 0, 300, 600, { layout: 'column' })],
      [
        txt('t1', 0, 0, 'First card', { frameId: 'C' }),
        txt('t2', 0, 0, 'Second card\nLine two', { frameId: 'C' }),
        txt('t3', 0, 0, 'Third card', { frameId: 'C' }),
      ],
    )
    const t2Before = objBox(b.obj('t2'))
    const drag = startDragTo(b.canvas, b.obj('t1'), 150, t2Before.top + t2Before.height * 0.8)

    // While held: 't2' moved up to the top of the frame.
    expect(objBox(b.obj('t2')).top).toBeCloseTo(LAYOUT_PAD, 1)

    releaseAt(b.canvas, drag.transform, drag.x, drag.y)
    await tick()
    expect(b.members('C').map((m) => m.id)).toEqual(['t2', 't1', 't3'])
  })

  it('D1, D2: dragging two cards selected together opens room for both in their order', async () => {
    const b = await board(
      [F('C', 0, 0, 300, 800, { layout: 'column' })],
      [
        img('c1', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        img('c2', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        img('c3', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        img('c4', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
      ],
    )
    const c3Before = objBox(b.obj('c3'))
    const c4Before = objBox(b.obj('c4'))
    const sel = b.select('c1', 'c2')
    const drag = startDragTo(b.canvas, sel, 150, c3Before.top + c3Before.height * 0.8)

    // While held: c3 moved up to slot 0; c4 sits below c3 + open room for both c1 and c2.
    const c3Held = objBox(b.obj('c3'))
    const c4Held = objBox(b.obj('c4'))
    expect(c3Held.top).toBeCloseTo(LAYOUT_PAD, 1)
    expect(c4Held.top).toBeCloseTo(c4Before.top, 1)
    expect(c4Held.top - (c3Held.top + c3Held.height)).toBeCloseTo(2 * 134 + 3 * LAYOUT_GAP, 1)

    releaseAt(b.canvas, drag.transform, drag.x, drag.y)
    await tick()
    expect(b.members('C').map((m) => m.id)).toEqual(['c3', 'c1', 'c2', 'c4'])
    expectSameBox(objBox(b.obj('c3')), c3Held, 'c3 after release')
    expectSameBox(objBox(b.obj('c4')), c4Held, 'c4 after release')
  })

  it('D1: dragging a picture with a caption carries the caption and opens room for the pair', async () => {
    const b = await board(
      [F('C', 0, 0, 300, 800, { layout: 'column' })],
      [
        img('p1', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        txt('cap1', 0, 0, 'Caption line one\nCaption line two', { frameId: 'C', captionOf: 'p1', fontSize: 16 }),
        img('p2', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        img('p3', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
      ],
    )
    const p1Before = objBox(b.obj('p1'))
    const capBefore = objBox(b.obj('cap1'))
    const p2Before = objBox(b.obj('p2'))
    const pairHeight = capBefore.top + capBefore.height - p1Before.top
    expect(pairHeight).toBeGreaterThan(p1Before.height + 30)

    // Drag p1 down past p2's middle.
    const targetY = p2Before.top + p2Before.height * 0.8
    const drag = startDragTo(b.canvas, b.obj('p1'), 150, targetY)

    // Caption travelled with p1 by the same delta.
    const dy = b.obj('p1').top - p1Before.top
    expect(b.obj('cap1').top - capBefore.top).toBeCloseTo(dy, 1)

    // While held: p2 moved up to slot 0, and p3 leaves room for the whole pair (picture + caption).
    const p2Held = objBox(b.obj('p2'))
    const p3Held = objBox(b.obj('p3'))
    expect(p2Held.top).toBeCloseTo(LAYOUT_PAD, 1)
    expect(p3Held.top - (p2Held.top + p2Held.height)).toBeCloseTo(pairHeight + 2 * LAYOUT_GAP, 1)

    releaseAt(b.canvas, drag.transform, drag.x, drag.y)
    await tick()
    expectSameBox(objBox(b.obj('p2')), p2Held, 'p2 after release')
    expectSameBox(objBox(b.obj('p3')), p3Held, 'p3 after release')
  })

  it('D1: dragging a frame alone over a layout frame makes no room (guard)', async () => {
    const b = await board(
      [F('C', 0, 0, 300, 600, { layout: 'column' }), F('Free', 500, 0, 200, 200)],
      [
        img('a', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        img('b', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        img('inFree', 520, 40, { frameId: 'Free', assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5 }),
      ],
    )
    const aBefore = objBox(b.obj('a'))
    const bBefore = objBox(b.obj('b'))

    const drag = startDragTo(b.canvas, b.obj('Free'), 150, 150)
    expectSameBox(objBox(b.obj('a')), aBefore, 'a while frame dragged')
    expectSameBox(objBox(b.obj('b')), bBefore, 'b while frame dragged')

    releaseAt(b.canvas, drag.transform, drag.x, drag.y)
    await tick()
    expectSameBox(objBox(b.obj('a')), aBefore, 'a after frame drag')
    expectSameBox(objBox(b.obj('b')), bBefore, 'b after frame drag')
  })

  it('D1: scaling a selection and rotating a card make no room (guard)', async () => {
    const b = await board(
      [F('C', 0, 0, 300, 600, { layout: 'column' })],
      [
        img('a', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        img('b', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        img('l1', 360, 80, { assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5 }),
        img('l2', 450, 140, { assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5 }),
      ],
    )
    const aBefore = objBox(b.obj('a'))
    const bBefore = objBox(b.obj('b'))

    // 1. Scale a loose multi-selection across the layout frame.
    const sel = b.select('l1', 'l2')
    const st = pressAt(b.canvas, sel, sel.left, sel.top, { action: 'scale', corner: 'bl', originX: 'right', originY: 'top' })
    scaleBy(b.canvas, st, 2.5)
    expectSameBox(objBox(b.obj('a')), aBefore, 'a during scale')
    expectSameBox(objBox(b.obj('b')), bBefore, 'b during scale')
    releaseAt(b.canvas, st, 150, 200)
    await tick()

    // 2. Rotate a member of the layout frame: no room made while rotating.
    const rt = pressAt(b.canvas, b.obj('a'), 150, 20, { action: 'rotate', corner: 'mtr' })
    b.obj('a').angle = 30
    rt.actionPerformed = true
    b.canvas.fire('object:rotating', { e: mouseEv('mousemove', 220, 40), target: b.obj('a'), transform: rt })
    expectSameBox(objBox(b.obj('b')), bBefore, 'b while a is rotating')
    releaseAt(b.canvas, rt, 220, 40)
    await tick()
  })
})

// =================================================================================================
// D2 & D5: objects' places just before release equal their places after release
// =================================================================================================

describe('D2, D5: every non-dragged card is already at its final place before release', () => {
  it('D2, D5: Column reorder (later and earlier) — boxes just before release equal boxes after release', async () => {
    const b = await board(
      [F('C', 0, 0, 300, 800, { layout: 'column' })],
      [
        img('a', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        img('b', 0, 0, { frameId: 'C', assetId: 'a-sq' }),
        img('c', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
      ],
    )
    const b0 = objBox(b.obj('b'))
    const c0 = objBox(b.obj('c'))

    // Move 'a' later (between b and c): pointer in lower half of b.
    const d1 = startDragTo(b.canvas, b.obj('a'), 150, b0.top + b0.height * 0.75)
    const held1 = { b: objBox(b.obj('b')), c: objBox(b.obj('c')) }
    expect(held1.b.top).not.toBeCloseTo(b0.top, 0) // preview moved b!
    releaseAt(b.canvas, d1.transform, d1.x, d1.y)
    await tick()
    expect(b.members('C').map((m) => m.id)).toEqual(['b', 'a', 'c'])
    expectSameBox(objBox(b.obj('b')), held1.b, 'b after later drop')
    expectSameBox(objBox(b.obj('c')), held1.c, 'c after later drop')

    // Move 'c' earlier (to the very top, upper half of b).
    const bNow = objBox(b.obj('b'))
    const d2 = startDragTo(b.canvas, b.obj('c'), 150, bNow.top + 15)
    const held2 = { b: objBox(b.obj('b')), a: objBox(b.obj('a')) }
    expect(held2.b.top).not.toBeCloseTo(bNow.top, 0) // preview pushed b down!
    expect(c0.top).toBeGreaterThan(b0.top)
    releaseAt(b.canvas, d2.transform, d2.x, d2.y)
    await tick()
    expect(b.members('C').map((m) => m.id)).toEqual(['c', 'b', 'a'])
    expectSameBox(objBox(b.obj('b')), held2.b, 'b after earlier drop')
    expectSameBox(objBox(b.obj('a')), held2.a, 'a after earlier drop')
  })

  it('D2, D5: Grid reorder — boxes just before release equal boxes after release', async () => {
    // 506 wide -> 3 cols of 150.
    const b = await board(
      [F('G', 0, 0, 506, 500, { layout: 'grid', columns: 3 })],
      [
        img('g1', 0, 0, { frameId: 'G', assetId: 'a-sq' }),
        img('g2', 0, 0, { frameId: 'G', assetId: 'a-wide' }),
        img('g3', 0, 0, { frameId: 'G', assetId: 'a-tall' }),
        img('g4', 0, 0, { frameId: 'G', assetId: 'a-sq' }),
      ],
    )
    const g2Init = objBox(b.obj('g2'))
    const g3Init = objBox(b.obj('g3'))

    // Drag g1 onto the right half of g3 -> order [g2, g3, g1, g4].
    const d = startDragTo(b.canvas, b.obj('g1'), g3Init.left + g3Init.width * 0.8, g3Init.top + g3Init.height / 2)
    const held = { g2: objBox(b.obj('g2')), g3: objBox(b.obj('g3')), g4: objBox(b.obj('g4')) }
    expect(held.g2.left).not.toBeCloseTo(g2Init.left, 0) // g2 shifted into col 0!
    expect(held.g3.left).not.toBeCloseTo(g3Init.left, 0) // g3 shifted into col 1!

    releaseAt(b.canvas, d.transform, d.x, d.y)
    await tick()
    expect(b.members('G').map((m) => m.id)).toEqual(['g2', 'g3', 'g1', 'g4'])
    expectSameBox(objBox(b.obj('g2')), held.g2, 'g2 after release')
    expectSameBox(objBox(b.obj('g3')), held.g3, 'g3 after release')
    expectSameBox(objBox(b.obj('g4')), held.g4, 'g4 after release')
  })

  it('D2, D5: Masonry move to another column — boxes just before release equal boxes after release', async () => {
    // 452 wide -> 3 cols of 132.
    const colW = columnWidth(452, 3)
    const b = await board(
      [F('M', 0, 0, 452, 600, { layout: 'masonry', columns: 3 })],
      [
        img('m0a', 0, 0, { frameId: 'M', assetId: 'a-sq', column: 0 }),
        img('m0b', 0, 0, { frameId: 'M', assetId: 'a-wide', column: 0 }),
        img('m1a', 0, 0, { frameId: 'M', assetId: 'a-sq', column: 1 }),
        img('m2a', 0, 0, { frameId: 'M', assetId: 'a-wide', column: 2 }),
      ],
    )
    const m0bInit = objBox(b.obj('m0b'))
    const m1aInit = objBox(b.obj('m1a'))
    const m2aInit = objBox(b.obj('m2a'))

    // Drag m0a into column 1, above m1a's middle!
    const col1X = LAYOUT_PAD + colW + LAYOUT_GAP + colW / 2
    const d = startDragTo(b.canvas, b.obj('m0a'), col1X, m1aInit.top + 15)
    const held = { m0b: objBox(b.obj('m0b')), m1a: objBox(b.obj('m1a')), m2a: objBox(b.obj('m2a')) }
    expect(held.m0b.top).toBeCloseTo(LAYOUT_PAD, 1) // col 0 closed up
    expect(held.m0b.top).not.toBeCloseTo(m0bInit.top, 0)
    expect(held.m1a.top).toBeGreaterThan(m1aInit.top + 80) // col 1 opened above m1a
    expectSameBox(held.m2a, m2aInit, 'm2a untouched in col 2')

    releaseAt(b.canvas, d.transform, d.x, d.y)
    await tick()
    expect(b.rec('m0a').column).toBe(1)
    expectSameBox(objBox(b.obj('m0b')), held.m0b, 'm0b after release')
    expectSameBox(objBox(b.obj('m1a')), held.m1a, 'm1a after release')
    expectSameBox(objBox(b.obj('m2a')), held.m2a, 'm2a after release')
  })

  it('D2, D5: across frames (one layout frame to another, third untouched; loose in; member out)', async () => {
    const b = await board(
      [
        F('F1', 0, 0, 300, 600, { layout: 'column' }),
        F('F2', 400, 0, 300, 600, { layout: 'column' }),
        F('F3', 800, 0, 300, 600, { layout: 'column' }),
      ],
      [
        img('a1', 0, 0, { frameId: 'F1', assetId: 'a-wide' }),
        img('a2', 0, 0, { frameId: 'F1', assetId: 'a-wide' }),
        img('b1', 0, 0, { frameId: 'F2', assetId: 'a-wide' }),
        img('b2', 0, 0, { frameId: 'F2', assetId: 'a-wide' }),
        img('c1', 0, 0, { frameId: 'F3', assetId: 'a-wide' }),
        img('loose', 1200, 100, { assetId: 'a-wide', scaleX: 0.5, scaleY: 0.5 }),
      ],
    )
    const b1Init = objBox(b.obj('b1'))
    const b2Init = objBox(b.obj('b2'))
    const c1Init = objBox(b.obj('c1'))

    // 1. Drag a1 from F1 into F2 between b1 and b2: F1 closes up, F2 opens, F3 untouched.
    const d1 = startDragTo(b.canvas, b.obj('a1'), 550, b1Init.top + b1Init.height * 0.8)
    const held1 = { a2: objBox(b.obj('a2')), b1: objBox(b.obj('b1')), b2: objBox(b.obj('b2')), c1: objBox(b.obj('c1')) }
    expect(held1.a2.top).toBeCloseTo(LAYOUT_PAD, 1) // F1 closed up
    expect(held1.b2.top).toBeGreaterThan(b2Init.top + 100) // F2 opened
    expectSameBox(held1.c1, c1Init, 'F3 untouched')
    releaseAt(b.canvas, d1.transform, d1.x, d1.y)
    await tick()
    expectSameBox(objBox(b.obj('a2')), held1.a2, 'a2 after cross-frame release')
    expectSameBox(objBox(b.obj('b1')), held1.b1, 'b1 after cross-frame release')
    expectSameBox(objBox(b.obj('b2')), held1.b2, 'b2 after cross-frame release')
    expectSameBox(objBox(b.obj('c1')), c1Init, 'c1 after cross-frame release')

    // 2. Drag loose into F1 above a2: F1 opens.
    const d2 = startDragTo(b.canvas, b.obj('loose'), 150, LAYOUT_PAD + 10)
    const a2Held2 = objBox(b.obj('a2'))
    expect(a2Held2.top).toBeGreaterThan(LAYOUT_PAD + 100)
    releaseAt(b.canvas, d2.transform, d2.x, d2.y)
    await tick()
    expectSameBox(objBox(b.obj('a2')), a2Held2, 'a2 after loose-in release')

    // 3. Drag loose back out of F1 to open canvas: F1 closes up while held.
    const d3 = startDragTo(b.canvas, b.obj('loose'), 1200, 100)
    const a2Held3 = objBox(b.obj('a2'))
    expect(a2Held3.top).toBeCloseTo(LAYOUT_PAD, 1)
    releaseAt(b.canvas, d3.transform, d3.x, d3.y)
    await tick()
    expectSameBox(objBox(b.obj('a2')), a2Held3, 'a2 after drag-out release')
  })
})

// =================================================================================================
// D6: only a preview (getDoc, autosave, history, boardToMarkdown; Esc, blur, read-only; drop back)
// =================================================================================================

describe('D6: drag preview touches neither records, saves, history nor reading form; cancellations restore', () => {
  const fixture = () =>
    board(
      [F('C', 0, 0, 300, 600, { layout: 'column' })],
      [
        img('a', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        img('b', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        txt('t', 0, 0, 'Third note', { frameId: 'C' }),
      ],
    )

  it('D6: while drag preview is active, getDoc(), autosave, history and boardToMarkdown(getDoc()) match the pre-drag board', async () => {
    const b = await fixture()
    // Make the board dirty before the drag so an autosave actually fires mid-drag!
    b.editor.setTitle('Before drag')
    const preDoc = b.doc()
    const preHistory = b.inner.history.current
    const preMd = markdownOf(preDoc)
    const bInit = objBox(b.obj('b'))

    // Drag 'a' past 'b' so the preview moves 'b' up to slot 0.
    const d = startDragTo(b.canvas, b.obj('a'), 150, bInit.top + bInit.height * 0.8)
    expect(objBox(b.obj('b')).top).toBeCloseTo(LAYOUT_PAD, 1) // preview is active

    // getDoc(), history and reading form all show the board as it was when the drag began.
    expect(b.doc()).toEqual(preDoc)
    expect(b.inner.history.current).toEqual(preHistory)
    expect(b.inner.history.canUndo).toBe(false)
    expect(markdownOf(b.doc())).toBe(preMd)

    // Let autosave fire while the preview is active: the saved board has pre-drag geometry.
    await flush()
    expect(b.store.saves.length).toBeGreaterThanOrEqual(1)
    const saved = b.store.saves.at(-1)!.doc
    // A save also writes what only a save carries (item codes, a picture's source size, a text's drawn height).
    expect(saved.objects).toMatchObject(preDoc.objects)
    expect(saved.frames).toMatchObject(preDoc.frames)

    releaseAt(b.canvas, d.transform, d.x, d.y)
    await tick()
  })

  const cancels: Array<[string, (b: Awaited<ReturnType<typeof fixture>>) => void]> = [
    ['Esc', (b) => b.editor.handleKeyDown(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))],
    ['window blur', () => window.dispatchEvent(new Event('blur'))],
    ['going read-only', (b) => b.inner.enterReadOnly('Another tab changed this board.')],
  ]

  for (const [how, cancel] of cancels) {
    it(`D6: ${how} during drag preview puts every record and every canvas object back with no undo step and no save`, async () => {
      const b = await fixture()
      const preDoc = b.doc()
      const preBoxes = { a: objBox(b.obj('a')), b: objBox(b.obj('b')), t: objBox(b.obj('t')) }

      const d = startDragTo(b.canvas, b.obj('a'), 150, preBoxes.b.top + preBoxes.b.height * 0.8)
      expect(objBox(b.obj('b')).top).toBeCloseTo(LAYOUT_PAD, 1) // preview moved b

      cancel(b)
      releaseAt(b.canvas, d.transform, d.x, d.y)
      await tick()
      await flush()

      expect(b.doc()).toEqual(preDoc)
      expectSameBox(objBox(b.obj('a')), preBoxes.a, `a after ${how}`)
      expectSameBox(objBox(b.obj('b')), preBoxes.b, `b after ${how}`)
      expectSameBox(objBox(b.obj('t')), preBoxes.t, `t after ${how}`)
      expect(b.editor.getState().canUndo).toBe(false)
      expect(b.store.saves).toHaveLength(0)
    })
  }

  it('D6: dragging away to open room, returning to own place and releasing makes no undo step and no save', async () => {
    const b = await fixture()
    const preDoc = b.doc()
    const aInit = objBox(b.obj('a'))
    const bInit = objBox(b.obj('b'))

    // Drag down past b so preview moves b, then drag back over a's own place.
    const d = startDragTo(b.canvas, b.obj('a'), 150, bInit.top + bInit.height * 0.8)
    expect(objBox(b.obj('b')).top).toBeCloseTo(LAYOUT_PAD, 1)

    const backY = aInit.top + aInit.height / 2
    moveAt(b.canvas, d.transform, 0, backY - d.y, 150, backY)
    expectSameBox(objBox(b.obj('b')), bInit, 'b restored while held over own place')

    releaseAt(b.canvas, d.transform, 150, backY)
    await tick()
    await flush()

    expect(b.doc()).toEqual(preDoc)
    expect(b.editor.getState().canUndo).toBe(false)
    expect(b.store.saves).toHaveLength(0)
  })
})

// =================================================================================================
// D9: a selection holding a frame makes no room; release still arranges
// =================================================================================================

describe('D9: a selection holding a frame makes no room while held; release still arranges', () => {
  it('D9: dragging [frame, loose] over a layout frame moves no card of that frame while held, and arranges on release', async () => {
    const b = await board(
      [F('C', 0, 0, 300, 600, { layout: 'column' }), F('Carry', 450, 0, 200, 200)],
      [
        img('a', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        img('b', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        img('loose', 480, 260, { assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5 }), // centre (517.5, 297.5)
      ],
    )
    const aInit = objBox(b.obj('a'))
    const bInit = objBox(b.obj('b'))
    const sel = b.select('Carry', 'loose')

    // Drag selection left by -360 so loose's centre moves to (157.5, 297.5) — inside C over b!
    const t = pressAt(b.canvas, sel, 500, 280)
    moveAt(b.canvas, t, -360, -100, 140, 180)

    // While held: neither a nor b moved!
    expectSameBox(objBox(b.obj('a')), aInit, 'a while [frame, loose] held')
    expectSameBox(objBox(b.obj('b')), bInit, 'b while [frame, loose] held')

    // Release: loose joins C and C is arranged as today (Y20).
    releaseAt(b.canvas, t, 140, 180)
    await tick()
    expect(b.rec('loose').frameId).toBe('C')
    expect(b.members('C')).toHaveLength(3)
    const arranged = b.members('C').map((m) => objBox(b.obj(m.id)))
    expect(arranged[0]!.top).toBeCloseTo(LAYOUT_PAD, 1)
    expect(arranged[1]!.top - (arranged[0]!.top + arranged[0]!.height)).toBeCloseTo(LAYOUT_GAP, 1)
    expect(arranged[2]!.top - (arranged[1]!.top + arranged[1]!.height)).toBeCloseTo(LAYOUT_GAP, 1)
  })
})

// =================================================================================================
// D10: at a picture's edge the cards hold still while a caption candidate is present
// =================================================================================================

describe('D10: at a picture edge cards hold still while a caption candidate is present; Ctrl and captionSnap=false bypass it', () => {
  // Column C: left 0..300, inside 16..284.
  // p1 (a-wide -> 268x134): left 16..284, top 16..150.
  // p2 (a-wide -> 268x134): left 16..284, top 162..296.
  // Loose note: width 50, height ~25 (fontSize 20), starts at left 340 (centre x = 365, y = 70).
  // Moving note left:
  //   - note.left = 292 (cx = 317): 292 - 284 = 8 <= 14 -> captionSnap ON (right of p1), cx outside C (317 > 300).
  //   - note.left = 272 (cx = 297): |272 - 284| = 12 <= 14 -> captionSnap STILL ON, cx INSIDE C (297 < 300, upper half of p1)!
  //   - note.left = 200 (cx = 225): |200 - 284| = 84 > 14 -> captionSnap OFF, cx INSIDE C (upper half of p1)!
  const makeD10Board = (prefs?: Partial<CanvasPrefs>) =>
    board(
      [F('C', 0, 0, 300, 600, { layout: 'column' })],
      [
        img('p1', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        img('p2', 0, 0, { frameId: 'C', assetId: 'a-wide' }),
        txt('note', 340, 60, 'Tag', { width: 50, fontSize: 16, minHeight: 0 }),
      ],
      { prefs },
    )

  it('D10: cards hold still while caption candidate is active (even inside frame), resume when it clears, and attach on release', async () => {
    const b = await makeD10Board()
    const p1Init = objBox(b.obj('p1'))
    const p2Init = objBox(b.obj('p2'))
    const note = b.obj('note')
    const halfW = note.width / 2
    const cy = note.top + note.height / 2

    const t = pressAt(b.canvas, note, note.left + halfW, cy)

    // Step 1: outside frame and outside snap (note.left = 305 -> 21px from p1.right=284).
    const moveNoteLeftTo = (targetLeft: number, mods: { ctrl?: boolean } = {}) => {
      const dx = targetLeft - note.left
      moveAt(b.canvas, t, dx, 0, targetLeft + halfW, cy, mods)
    }

    moveNoteLeftTo(305)
    expect(b.editor.getFeedbackSnapshot().snap).toBeNull()
    expectSameBox(objBox(b.obj('p1')), p1Init, 'p1 before snap')

    // Step 2: enter p1's right snap zone (note.left = 292, distance = 8 <= 14).
    moveNoteLeftTo(292)
    expect(b.editor.getFeedbackSnapshot().snap).toMatchObject({ imageId: 'p1', side: 'right' })
    expectSameBox(objBox(b.obj('p1')), p1Init, 'p1 at snap entry')
    expectSameBox(objBox(b.obj('p2')), p2Init, 'p2 at snap entry')

    // Step 3: further small movements into C's reach while snap stays active (note.left = 286 -> 278 -> 272 -> cx = 297 < 300!).
    for (const nextLeft of [286, 278, 272]) {
      moveNoteLeftTo(nextLeft)
      expect(b.editor.getFeedbackSnapshot().snap, `snap at left=${nextLeft}`).toMatchObject({ imageId: 'p1', side: 'right' })
      expectSameBox(objBox(b.obj('p1')), p1Init, `p1 frozen at left=${nextLeft}`)
      expectSameBox(objBox(b.obj('p2')), p2Init, `p2 frozen at left=${nextLeft}`)
    }

    // Step 4: move further left until snap clears (note.left = 180, cx = 205 in upper half of p1): preview resumes (D2)!
    moveNoteLeftTo(180)
    expect(b.editor.getFeedbackSnapshot().snap).toBeNull()
    expect(objBox(b.obj('p1')).top).toBeGreaterThan(p1Init.top + 10)
    expect(objBox(b.obj('p2')).top).toBeGreaterThan(p2Init.top + 10)
    const p1Opened = objBox(b.obj('p1'))
    const p2Opened = objBox(b.obj('p2'))

    // Step 5: move back into p1's right snap zone: cards freeze at the shifted preview state even as cx exits C!
    moveNoteLeftTo(272)
    expect(b.editor.getFeedbackSnapshot().snap).toMatchObject({ imageId: 'p1', side: 'right' })
    expectSameBox(objBox(b.obj('p1')), p1Opened, 'p1 held shifted on re-entering snap')
    expectSameBox(objBox(b.obj('p2')), p2Opened, 'p2 held shifted on re-entering snap')
    moveNoteLeftTo(292)
    expect(b.editor.getFeedbackSnapshot().snap).toMatchObject({ imageId: 'p1', side: 'right' })
    expectSameBox(objBox(b.obj('p1')), p1Opened, 'p1 still frozen outside C while snap active')
    expectSameBox(objBox(b.obj('p2')), p2Opened, 'p2 still frozen outside C while snap active')

    // Step 6: release while snap is active -> becomes p1's right caption and frame arranges!
    releaseAt(b.canvas, t, 292 + halfW, cy)
    await tick()
    expect(b.rec('note')).toMatchObject({ captionOf: 'p1', captionSide: 'right', frameId: 'C' })
    expect(b.rec('p1').top).toBeCloseTo(LAYOUT_PAD, 1)
  })

  it('D10: with Ctrl held, no caption candidate shows and cards open room throughout', async () => {
    const b = await makeD10Board()
    const p1Init = objBox(b.obj('p1'))
    const note = b.obj('note')
    const halfW = note.width / 2
    const cy = note.top + note.height / 2

    const t = pressAt(b.canvas, note, note.left + halfW, cy)
    for (const nextLeft of [292, 286, 272]) {
      moveAt(b.canvas, t, nextLeft - note.left, 0, nextLeft + halfW, cy, { ctrl: true })
      expect(b.editor.getFeedbackSnapshot().snap, `no snap at left=${nextLeft} with Ctrl`).toBeNull()
    }
    // At left=272 (cx=297 < 300, upper half of p1), p1 has already shifted down to open room!
    const p1Held = objBox(b.obj('p1'))
    expect(p1Held.top).toBeGreaterThan(p1Init.top + 10)

    releaseAt(b.canvas, t, 272 + halfW, cy, { ctrl: true })
    await tick()
    expect((b.rec('note') as TextRecord).captionOf).toBeUndefined()
    expect(b.rec('note').frameId).toBe('C')
    expectSameBox(objBox(b.obj('p1')), p1Held, 'p1 unchanged on Ctrl release')
  })

  it('D10: with captionSnap preference off, no caption candidate shows and cards open room throughout', async () => {
    const b = await makeD10Board({ captionSnap: false })
    const p1Init = objBox(b.obj('p1'))
    const note = b.obj('note')
    const halfW = note.width / 2
    const cy = note.top + note.height / 2

    const t = pressAt(b.canvas, note, note.left + halfW, cy)
    for (const nextLeft of [292, 286, 272]) {
      moveAt(b.canvas, t, nextLeft - note.left, 0, nextLeft + halfW, cy)
      expect(b.editor.getFeedbackSnapshot().snap, `no snap at left=${nextLeft} with pref off`).toBeNull()
    }
    const p1Held = objBox(b.obj('p1'))
    expect(p1Held.top).toBeGreaterThan(p1Init.top + 10)

    releaseAt(b.canvas, t, 272 + halfW, cy)
    await tick()
    expect((b.rec('note') as TextRecord).captionOf).toBeUndefined()
    expect(b.rec('note').frameId).toBe('C')
    expectSameBox(objBox(b.obj('p1')), p1Held, 'p1 unchanged on release with pref off')
  })
})
