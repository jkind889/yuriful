/**
 * Step 8c-3, what the rules leave to the build (docs/agent-canvas-slice-8-plan.md, H3, H6, Y32, D2, D6):
 * a lost window while a side handle is held, what the live view and an agent's pictures are given while a
 * frame is drawn as letting go would leave it, and the preview's form for a dragged card (held cards, a
 * frame's order, a caption taken off its picture). On the fake canvas; the real events are proven in
 * e2e/frameLayoutHandles.spec.ts and e2e/frameLayoutDrag.spec.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import { LAYOUT_GAP, LAYOUT_PAD, columnWidth } from '../model/frameLayout.ts'
import type { BoardDoc, FrameRecord, ImageRecord, ObjectRecord, StoredAsset } from '../model/types.ts'
import { Editor } from './Editor.ts'
import type { LayoutPreview } from './frameArrange.ts'
import { idOf } from './objects.ts'
import { canvasOf, mouse, tick } from './testing/drive.ts'
import type { Canvas, FakeObject, FakeTransform } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, stubTextLayout } from './testing/fakes.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

const asset = (id: string, name: string): StoredAsset => ({ id, name, type: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer })
const ASSETS: ReadonlyMap<string, StoredAsset> = new Map([
  ['a-sq', asset('a-sq', 'sq-150x150.png')],
  ['a-short', asset('a-short', 'short-200x60.png')],
])

const FRAME: FrameRecord = { id: 'M', name: 'Frame M', left: 100, top: 60, width: 506, height: 540, layout: 'masonry', columns: 3 }
const img = (id: string, assetId: string, column: number): ImageRecord => ({ type: 'image', id, left: 0, top: 0, angle: 0, assetId, scaleX: 1, scaleY: 1, frameId: 'M', column })
const COL_W = columnWidth(FRAME.width, 3) // 150
const STEP = COL_W + LAYOUT_GAP // 162

let host: HTMLDivElement
let restoreLayout = () => {}
const editors: Editor[] = []

async function board(objects: ObjectRecord[]) {
  return boardWith([FRAME], objects)
}

async function boardWith(frames: FrameRecord[], objects: ObjectRecord[]) {
  const doc: BoardDoc = { ...createEmptyDoc(), title: 'Preview', frames, objects, viewport: { zoom: 1, panX: 0, panY: 0 } }
  const store = new SpyStore({ doc, assets: new Map(ASSETS) })
  const editor = new Editor(host, store, new FakeAssets(), undefined, { measurer: new FakeCardMeasurer() })
  editors.push(editor)
  store.holdLoad = false
  await editor.init()
  const canvas = canvasOf(editor)
  const obj = (id: string): FakeObject => canvas.objects.find((o) => idOf(o as never) === id)!
  const getDoc = () => (editor as unknown as { getDoc: () => BoardDoc }).getDoc()
  return { editor, store, canvas, obj, getDoc }
}

/** Presses a picture's right side handle and moves it `draggedWidth` from the picture's left edge (as Fabric's events reach the editor). */
function holdRightHandle(canvas: Canvas, target: FakeObject, draggedWidth: number): () => Promise<void> {
  canvas.setActiveObject(target)
  const y = target.top + 10
  const transform: FakeTransform = { target, action: 'scaleX', actionPerformed: false, corner: 'mr', originX: 'left', originY: 'center', original: { scaleX: target.scaleX, scaleY: target.scaleY, left: target.left, top: target.top } }
  canvas._currentTransform = transform
  canvas.fire('before:transform', { e: mouse(0, target.left + target.width * target.scaleX, y), transform })
  canvas.fire('mouse:down', { e: mouse(0, target.left + target.width * target.scaleX, y), target })
  const x = target.left + draggedWidth
  transform.actionPerformed = true
  canvas.fire('object:scaling', { e: mouse(0, x, y), target, transform })
  canvas.fire('mouse:move', { e: mouse(0, x, y), target })
  return async () => {
    canvas.fire('object:modified', { e: mouse(0, x, y), target, transform, action: transform.action })
    canvas.fire('mouse:up', { e: mouse(0, x, y), isClick: false, target })
    canvas._currentTransform = null
    await tick()
  }
}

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

describe('Y32: a lost window while a side handle is held', () => {
  it('puts the frame back as it stood, with no undo step and no save', async () => {
    const b = await board([img('a', 'a-short', 0), img('b', 'a-sq', 1), img('c', 'a-sq', 0)])
    const before = b.getDoc()
    const bTop = b.obj('b').top
    void holdRightHandle(b.canvas, b.obj('a'), 270)
    expect(b.obj('b').top).toBeGreaterThan(bTop) // drawn as letting go would leave it

    window.dispatchEvent(new Event('blur'))
    await tick()

    expect(b.getDoc()).toEqual(before)
    expect(b.obj('a').width * b.obj('a').scaleX).toBeCloseTo(COL_W, 1)
    expect(b.obj('b').top).toBeCloseTo(bTop, 1)
    expect(b.editor.getState().canUndo).toBe(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(b.store.saves).toHaveLength(0)
  })
})

describe('H2 as written: a picture narrower than its two cells in a grid', () => {
  it('measures from the picture\'s own edge, so moving its right handle at all brings it back to one column (a known limit)', async () => {
    // A square photo two cells wide in a grid is fitted to the cell's side (G5): 150 wide in the middle of its 312.
    const grid: FrameRecord = { ...FRAME, layout: 'grid' }
    const square: ImageRecord = { type: 'image', id: 'sq', left: 0, top: 0, angle: 0, assetId: 'a-sq', scaleX: 1, scaleY: 1, frameId: 'M', span: 2 }
    const b = await boardWith([grid], [square])
    const sq = b.obj('sq')
    expect(sq.width * sq.scaleX).toBeCloseTo(COL_W, 1)
    expect(sq.left).toBeCloseTo(FRAME.left + LAYOUT_PAD + STEP / 2, 1) // two cells: (312 - 150) / 2 in from the first
    void holdRightHandle(b.canvas, sq, sq.width * sq.scaleX + 1)

    expect(sq.left).toBeCloseTo(FRAME.left + LAYOUT_PAD, 1) // drawn in one cell, as letting go would leave it
  })
})

describe('D6: the live view and an agent\'s pictures while a frame is drawn as letting go would leave it', () => {
  it('are given every box as it is drawn, during the pull and once it is let go', async () => {
    const b = await board([img('a', 'a-short', 0), img('b', 'a-sq', 1), img('c', 'a-sq', 0)])
    const items = () => (b.editor as unknown as { liveItems: () => Array<{ id: string; box: { left: number; top: number; right: number; bottom: number } }> }).liveItems()
    const before = items()
    const release = holdRightHandle(b.canvas, b.obj('a'), 270)
    expect(b.obj('b').top).toBeGreaterThan(before.find((i) => i.id === 'b')!.box.top + 10)

    // Slice 6, L11: what the canvas draws, the preview included.
    expect(items().find((i) => i.id === 'b')!.box.top).toBeCloseTo(b.obj('b').top, 5)
    expect(items()).not.toEqual(before)

    await release()
    const after = items()
    expect(after.find((i) => i.id === 'a')!.box.right - after.find((i) => i.id === 'a')!.box.left).toBeCloseTo(2 * COL_W + LAYOUT_GAP, 1)
  })
})

describe('D2: the preview\'s form for a dragged card, which part two of Step 8c-3 uses', () => {
  type Plan = { obj: FakeObject; left: number; top: number }
  const planOf = (b: Awaited<ReturnType<typeof board>>, preview: LayoutPreview): Plan[] =>
    (b.editor as unknown as { arranger: { plan: (p: LayoutPreview) => Plan[] } }).arranger.plan(preview)
  const at = (plans: Plan[], id: string) => plans.find((p) => idOf(p.obj as never) === id)

  it('a held card that is in no order gets no place and its column closes up; the others keep theirs', async () => {
    // Column 0: a (short) over c; column 1: b.
    const b = await board([img('a', 'a-short', 0), img('b', 'a-sq', 1), img('c', 'a-sq', 0)])
    const plans = planOf(b, { frames: new Set(['M']), held: new Set(['a']) })

    expect(at(plans, 'a')).toBeUndefined()
    expect(at(plans, 'c')).toMatchObject({ left: FRAME.left + LAYOUT_PAD, top: FRAME.top + LAYOUT_PAD })
    expect(at(plans, 'b')).toMatchObject({ left: FRAME.left + LAYOUT_PAD + STEP, top: FRAME.top + LAYOUT_PAD })
  })

  it('a held card in a frame\'s order holds its place open at the size the frame would give it, and is neither moved nor resized', async () => {
    const b = await board([img('a', 'a-short', 0), img('b', 'a-sq', 1), img('c', 'a-sq', 0)])
    const loose = b.obj('b')
    const before = { left: loose.left, top: loose.top, scaleX: loose.scaleX }
    // b, held, goes into column 0 between a and c.
    const plans = planOf(b, { frames: new Set(['M']), held: new Set(['b']), order: new Map([['M', ['a', 'b', 'c']]]), cards: new Map([['b', { column: 0 }]]) })

    expect(plans.map((p) => idOf(p.obj as never))).toEqual(['a', 'c'])
    const aHeight = b.obj('a').height * b.obj('a').scaleY
    expect(at(plans, 'c')!.top).toBeCloseTo(FRAME.top + LAYOUT_PAD + aHeight + LAYOUT_GAP + COL_W + LAYOUT_GAP, 1)
    expect({ left: loose.left, top: loose.top, scaleX: loose.scaleX }).toEqual(before)
  })

  it('a column of null forgets the one a card remembers', async () => {
    const b = await board([img('a', 'a-sq', 2), img('b', 'a-sq', 2)])
    const plans = planOf(b, { frames: new Set(['M']), cards: new Map([['a', { column: null }]]) })
    // Without a column, a is dealt to the first column; b keeps column 2.
    expect(at(plans, 'a')!.left).toBeCloseTo(FRAME.left + LAYOUT_PAD, 5)
    expect(at(plans, 'b')!.left).toBeCloseTo(FRAME.left + LAYOUT_PAD + 2 * STEP, 5)
  })

  it('only the frames named are arranged', async () => {
    const b = await board([img('a', 'a-short', 0), img('b', 'a-sq', 1)])
    expect(planOf(b, { frames: new Set(['elsewhere']), held: new Set(['a']) })).toEqual([])
  })
})
