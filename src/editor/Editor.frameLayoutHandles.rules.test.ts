/**
 * Step 8c-3 at the editor's methods, on the fake canvas (docs/agent-canvas-slice-8-plan.md,
 * rules H1 to H7, Y15, Y29, Y32, Y39, M4, M5, G1, G2, L5).
 * Written before the implementation; mirrors src/editor/Editor.frameLayoutGrid.rules.test.ts.
 * Real geometry, live DOM rendering and Fabric's real event order are proven in
 * e2e/frameLayoutHandles.spec.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import { LAYOUT_GAP, LAYOUT_PAD, columnWidth, shownColumns } from '../model/frameLayout.ts'
import type { BoardDoc, FrameRecord, ImageRecord, ObjectRecord, StoredAsset, TextRecord } from '../model/types.ts'
import { Editor } from './Editor.ts'
import type { EditorOptions } from './Editor.ts'
import { idOf, isImage } from './objects.ts'
import { canvasOf, mouse, tick } from './testing/drive.ts'
import { ActiveSelection } from './testing/fakeFabric.ts'
import type { Canvas, FakeObject, FakeTransform } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, stubTextLayout } from './testing/fakes.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

// ---- Fixtures & helpers (adapted from Editor.frameLayoutGrid.rules.test.ts, no edits there) ----

const asset = (id: string, name: string): StoredAsset => ({
  id,
  name,
  type: 'image/png',
  bytes: new Uint8Array([1, 2, 3]).buffer,
})

const DEFAULT_ASSETS: ReadonlyMap<string, StoredAsset> = new Map([
  ['a-sq', asset('a-sq', 'sq-150x150.png')],
  ['a-wide', asset('a-wide', 'wide-200x100.png')],
  ['a-short', asset('a-short', 'short-200x60.png')],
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
  assetId: 'a-short',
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
  width: 150,
  ...patch,
})

let host: HTMLDivElement
const editors: Editor[] = []
const flush = () => vi.advanceTimersByTimeAsync(10_000)

function make(frames: FrameRecord[], objects: ObjectRecord[], options: EditorOptions = { measurer: new FakeCardMeasurer() }) {
  const doc: BoardDoc = { ...createEmptyDoc(), title: 'Side handles', frames, objects, viewport: { zoom: 1, panX: 0, panY: 0 } }
  const store = new SpyStore({ doc, assets: new Map(DEFAULT_ASSETS) })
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
  const select = (...ids: string[]) => {
    const objs = ids.map(obj)
    const active = objs.length === 1 ? objs[0]! : new ActiveSelection(objs)
    canvas.setActiveObject(active)
    editor.getState()
    return active
  }
  return { editor, store, canvas, obj, doc, rec, select }
}

/**
 * Whether control `key` is visible on a fake Fabric object: `hasControls` must be true and the
 * control must not have been hidden with `setControlsVisibility({ [key]: false })`.
 */
const controlVisible = (obj: FakeObject, key: string): boolean => obj.hasControls && obj.controls[key] !== false

const CORNER_AND_VERT_HANDLES = ['tl', 'tr', 'bl', 'br', 'mt', 'mb'] as const
const ALL_SIZE_HANDLES = ['tl', 'tr', 'bl', 'br', 'ml', 'mr', 'mt', 'mb'] as const

/**
 * Drives a side-handle (`ml` or `mr`) pull on the fake canvas using `mouse(0, x, y)` scene
 * coordinates (zoom 1), matching `drive.ts`: fires `before:transform`, `mouse:down`, then
 * `object:scaling` (for images) or `object:resizing` (for texts) plus `mouse:move` for each
 * pointer X, and finally `object:modified` + `mouse:up` when `releaseAt()` is called.
 */
interface SidePull {
  transform: FakeTransform
  moveTo: (pointerX: number) => void
  releaseAt: (pointerX: number) => Promise<void>
}

function startSidePull(canvas: Canvas, target: FakeObject, corner: 'ml' | 'mr'): SidePull {
  const originX = corner === 'mr' ? 'left' : 'right'
  const action = isImage(target as never) ? 'scaleX' : 'resizing'
  const startX = corner === 'mr' ? target.left + target.width * target.scaleX : target.left
  const y = target.top + (target.height * target.scaleY) / 2
  const down = mouse(0, startX, y)
  const transform: FakeTransform = {
    target,
    action,
    actionPerformed: false,
    corner,
    originX,
    originY: 'center',
    original: { scaleX: target.scaleX, scaleY: target.scaleY, left: target.left, top: target.top },
  }
  canvas._currentTransform = transform
  canvas.fire('before:transform', { e: down, transform })
  canvas.fire('mouse:down', { e: down, target })

  const moveTo = (pointerX: number) => {
    const move = mouse(0, pointerX, y)
    transform.actionPerformed = true
    canvas.fire(action === 'scaleX' ? 'object:scaling' : 'object:resizing', { e: move, target, transform })
    canvas.fire('mouse:move', { e: move, target })
  }

  const releaseAt = async (pointerX: number) => {
    const up = mouse(0, pointerX, y)
    if (transform.actionPerformed) {
      canvas.fire('object:modified', { e: up, target, transform, action: transform.action })
    }
    canvas.fire('mouse:up', { e: up, isClick: !transform.actionPerformed, target })
    canvas._currentTransform = null
    await tick()
  }

  return { transform, moveTo, releaseAt }
}

/** Pulls a card's `ml` or `mr` handle so the distance from the opposite edge to the pointer is `draggedWidth`. */
async function pullToWidth(canvas: Canvas, target: FakeObject, corner: 'ml' | 'mr', draggedWidth: number) {
  const left = target.left
  const right = target.left + target.width * target.scaleX
  const pointerX = corner === 'mr' ? left + draggedWidth : right - draggedWidth
  const pull = startSidePull(canvas, target, corner)
  pull.moveTo(pointerX)
  await pull.releaseAt(pointerX)
}

/** Standard 3-column frame (columns of 150, gap 12, two-col width 312, threshold 225). */
const FRAME_3 = (id: string, layout: 'masonry' | 'grid', left = 100) => F(id, left, 60, 506, 540, { layout, columns: 3 })
const COL_W = columnWidth(506, 3) // 150
const TWO_W = 2 * COL_W + LAYOUT_GAP // 312
const STEP = COL_W + LAYOUT_GAP // 162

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

// ---- H1: Which cards show side handles ------------------------------------------------------

describe('H1: which cards show side handles', () => {
  it('H1: one selected, unlocked image or text in a 3-column Masonry or Grid frame shows ml, mr and mtr only', async () => {
    const b = await board(
      [FRAME_3('M', 'masonry', 40), FRAME_3('G', 'grid', 600)],
      [
        img('m-pic', 0, 0, { frameId: 'M', column: 0 }),
        txt('m-txt', 0, 0, 'Masonry note', { frameId: 'M', column: 1 }),
        img('g-pic', 0, 0, { frameId: 'G' }),
        txt('g-txt', 0, 0, 'Grid note', { frameId: 'G' }),
      ],
    )

    for (const id of ['m-pic', 'm-txt', 'g-pic', 'g-txt']) {
      const o = b.select(id)
      expect(controlVisible(o, 'ml'), `${id} ml`).toBe(true)
      expect(controlVisible(o, 'mr'), `${id} mr`).toBe(true)
      expect(controlVisible(o, 'mtr'), `${id} mtr`).toBe(true)
      for (const h of CORNER_AND_VERT_HANDLES) {
        expect(controlVisible(o, h), `${id} ${h}`).toBe(false)
      }
    }
  })

  it('H1: a caption, a Column card, a narrow one-column Masonry/Grid card, a 1-column setting, a locked card, and a two-card selection show no side handles', async () => {
    const b = await board(
      [
        FRAME_3('M', 'masonry', 40),
        FRAME_3('G', 'grid', 600),
        F('C', 1160, 60, 300, 400, { layout: 'column' }),
        F('NM', 40, 640, 220, 400, { layout: 'masonry', columns: 3 }), // narrow: shownColumns === 1
        F('NG', 300, 640, 220, 400, { layout: 'grid', columns: 3 }), // narrow: shownColumns === 1
        F('ONE', 560, 640, 400, 400, { layout: 'masonry', columns: 1 }), // 1 column set
      ],
      [
        img('m-pic', 0, 0, { frameId: 'M', column: 0 }),
        txt('m-cap', 0, 0, 'Caption', { frameId: 'M', captionOf: 'm-pic', fontSize: 14 }),
        img('m-pic2', 0, 0, { frameId: 'M', column: 1 }),
        img('m-locked', 0, 0, { frameId: 'M', column: 2, locked: true }),
        img('g-pic', 0, 0, { frameId: 'G' }),
        txt('g-cap', 0, 0, 'Grid caption', { frameId: 'G', captionOf: 'g-pic', fontSize: 14 }),
        txt('g-locked', 0, 0, 'Locked note', { frameId: 'G', locked: true }),
        img('c-pic', 0, 0, { frameId: 'C' }),
        txt('c-txt', 0, 0, 'Col note', { frameId: 'C' }),
        img('nm-pic', 0, 0, { frameId: 'NM' }),
        txt('ng-txt', 0, 0, 'Narrow grid', { frameId: 'NG' }),
        img('one-pic', 0, 0, { frameId: 'ONE' }),
      ],
    )

    expect(shownColumns(220, 3)).toBe(1)

    // Captions: no side handles (and no size handles).
    for (const id of ['m-cap', 'g-cap']) {
      const o = b.select(id)
      expect(controlVisible(o, 'ml'), `${id} ml`).toBe(false)
      expect(controlVisible(o, 'mr'), `${id} mr`).toBe(false)
      for (const h of CORNER_AND_VERT_HANDLES) expect(controlVisible(o, h), `${id} ${h}`).toBe(false)
    }

    // Column frame, narrow 1-shown Masonry/Grid, and 1-column Masonry: turn handle only.
    for (const id of ['c-pic', 'c-txt', 'nm-pic', 'ng-txt', 'one-pic']) {
      const o = b.select(id)
      expect(controlVisible(o, 'mtr'), `${id} mtr`).toBe(true)
      for (const h of ALL_SIZE_HANDLES) expect(controlVisible(o, h), `${id} ${h}`).toBe(false)
    }

    // Locked cards: no handles at all.
    for (const id of ['m-locked', 'g-locked']) {
      b.editor.selectLayer(id)
      const o = b.obj(id)
      expect(o.hasControls, `${id} hasControls`).toBe(false)
      expect(controlVisible(o, 'ml'), `${id} ml`).toBe(false)
      expect(controlVisible(o, 'mr'), `${id} mr`).toBe(false)
      expect(controlVisible(o, 'mtr'), `${id} mtr`).toBe(false)
    }

    // Two cards selected together: no side handles.
    const multi = b.select('m-pic', 'm-pic2')
    expect(controlVisible(multi, 'ml')).toBe(false)
    expect(controlVisible(multi, 'mr')).toBe(false)
  })

  it('H1: lowering columns to 1 hides side handles on Masonry and Grid cards, and raising back to 2 shows them again', async () => {
    for (const layout of ['masonry', 'grid'] as const) {
      const b = await board(
        [F('F', 40, 40, 506, 400, { layout, columns: 2 })],
        [img('pic', 0, 0, { frameId: 'F' }), txt('note', 0, 0, 'Hello', { frameId: 'F' })],
      )

      expect(controlVisible(b.obj('pic'), 'ml'), `${layout} initial pic ml`).toBe(true)
      expect(controlVisible(b.obj('pic'), 'mr'), `${layout} initial pic mr`).toBe(true)
      expect(controlVisible(b.obj('note'), 'ml'), `${layout} initial note ml`).toBe(true)
      expect(controlVisible(b.obj('note'), 'mr'), `${layout} initial note mr`).toBe(true)

      b.select('F')
      b.editor.changeColumns(-1)
      expect(controlVisible(b.obj('pic'), 'ml'), `${layout} 1-col pic ml`).toBe(false)
      expect(controlVisible(b.obj('pic'), 'mr'), `${layout} 1-col pic mr`).toBe(false)
      expect(controlVisible(b.obj('pic'), 'mtr'), `${layout} 1-col pic mtr`).toBe(true)
      expect(controlVisible(b.obj('note'), 'ml'), `${layout} 1-col note ml`).toBe(false)
      expect(controlVisible(b.obj('note'), 'mr'), `${layout} 1-col note mr`).toBe(false)

      b.editor.changeColumns(1)
      expect(controlVisible(b.obj('pic'), 'ml'), `${layout} 2-col pic ml`).toBe(true)
      expect(controlVisible(b.obj('pic'), 'mr'), `${layout} 2-col pic mr`).toBe(true)
      expect(controlVisible(b.obj('note'), 'ml'), `${layout} 2-col note ml`).toBe(true)
      expect(controlVisible(b.obj('note'), 'mr'), `${layout} 2-col note mr`).toBe(true)

      editors.splice(0).forEach((e) => e.dispose())
    }
  })
})

// ---- H4: All six remembered-column cases in 3-column Masonry --------------------------------

describe('H4: remembered column for every side-handle pull in 3-column Masonry', () => {
  async function masonryBoard(dPatch: Partial<ImageRecord>) {
    return board(
      [FRAME_3('M', 'masonry', 100)],
      [
        img('a', 0, 0, { frameId: 'M', assetId: 'a-sq', column: 0 }),
        img('b', 0, 0, { frameId: 'M', assetId: 'a-sq', column: 1 }),
        img('c', 0, 0, { frameId: 'M', assetId: 'a-sq', column: 2 }),
        img('d', 0, 0, { frameId: 'M', assetId: 'a-short', ...dPatch }),
        img('e', 0, 0, { frameId: 'M', assetId: 'a-sq', column: 0 }),
        img('f', 0, 0, { frameId: 'M', assetId: 'a-sq', column: 1 }),
        img('g', 0, 0, { frameId: 'M', assetId: 'a-sq', column: 2 }),
      ],
    )
  }

  const colLeft = (col: number) => 100 + LAYOUT_PAD + col * STEP

  it('H4 (1): right handle of a card in column 0 spans columns 0 and 1 and remembers column 0', async () => {
    const b = await masonryBoard({ column: 0 })
    b.select('d')
    await pullToWidth(b.canvas, b.obj('d'), 'mr', 260)

    expect(b.rec('d')).toMatchObject({ span: 2, column: 0 })
    expect(b.rec('d').left).toBeCloseTo(colLeft(0), 1)
    expect(b.obj('d').width * b.obj('d').scaleX).toBeCloseTo(TWO_W, 1)
  })

  it('H4 (2): left handle of a card in column 1 spans columns 0 and 1 and remembers column 0', async () => {
    const b = await masonryBoard({ column: 1 })
    b.select('d')
    await pullToWidth(b.canvas, b.obj('d'), 'ml', 260)

    expect(b.rec('d')).toMatchObject({ span: 2, column: 0 })
    expect(b.rec('d').left).toBeCloseTo(colLeft(0), 1)
    expect(b.obj('d').width * b.obj('d').scaleX).toBeCloseTo(TWO_W, 1)
  })

  it('H4 (3): right handle of a card in column 2 (last) spans columns 1 and 2 and remembers column 1', async () => {
    const b = await masonryBoard({ column: 2 })
    b.select('d')
    await pullToWidth(b.canvas, b.obj('d'), 'mr', 260)

    expect(b.rec('d')).toMatchObject({ span: 2, column: 1 })
    expect(b.rec('d').left).toBeCloseTo(colLeft(1), 1)
    expect(b.obj('d').width * b.obj('d').scaleX).toBeCloseTo(TWO_W, 1)
  })

  it('H4 (4): left handle of a card in column 0 (first) spans columns 0 and 1 and remembers column 0', async () => {
    const b = await masonryBoard({ column: 0 })
    b.select('d')
    await pullToWidth(b.canvas, b.obj('d'), 'ml', 260)

    expect(b.rec('d')).toMatchObject({ span: 2, column: 0 })
    expect(b.rec('d').left).toBeCloseTo(colLeft(0), 1)
    expect(b.obj('d').width * b.obj('d').scaleX).toBeCloseTo(TWO_W, 1)
  })

  it('H4 (5): bringing a two-column card back to one column by its right handle keeps the left of its two columns', async () => {
    // Spanning columns 0 and 1 -> keeps column 0.
    const b0 = await masonryBoard({ column: 0, span: 2 })
    b0.select('d')
    await pullToWidth(b0.canvas, b0.obj('d'), 'mr', 140)
    expect(b0.rec('d').span).toBeUndefined()
    expect(b0.rec('d').column).toBe(0)
    expect(b0.rec('d').left).toBeCloseTo(colLeft(0), 1)
    editors.splice(0).forEach((e) => e.dispose())

    // Spanning columns 1 and 2 -> keeps column 1.
    const b1 = await masonryBoard({ column: 1, span: 2 })
    b1.select('d')
    await pullToWidth(b1.canvas, b1.obj('d'), 'mr', 140)
    expect(b1.rec('d').span).toBeUndefined()
    expect(b1.rec('d').column).toBe(1)
    expect(b1.rec('d').left).toBeCloseTo(colLeft(1), 1)
  })

  it('H4 (6): bringing a two-column card back to one column by its left handle keeps the right of its two columns', async () => {
    // Spanning columns 0 and 1 -> keeps column 1.
    const b0 = await masonryBoard({ column: 0, span: 2 })
    b0.select('d')
    await pullToWidth(b0.canvas, b0.obj('d'), 'ml', 140)
    expect(b0.rec('d').span).toBeUndefined()
    expect(b0.rec('d').column).toBe(1)
    expect(b0.rec('d').left).toBeCloseTo(colLeft(1), 1)
    editors.splice(0).forEach((e) => e.dispose())

    // Spanning columns 1 and 2 -> keeps column 2.
    const b1 = await masonryBoard({ column: 1, span: 2 })
    b1.select('d')
    await pullToWidth(b1.canvas, b1.obj('d'), 'ml', 140)
    expect(b1.rec('d').span).toBeUndefined()
    expect(b1.rec('d').column).toBe(2)
    expect(b1.rec('d').left).toBeCloseTo(colLeft(2), 1)
  })
})

// ---- H5: Grid and narrow Masonry never write or alter remembered columns --------------------

describe('H5: no column stored in Grid, and remembered columns untouched in narrow Masonry', () => {
  it('H5: left and right pulls in a Grid frame store span only and never write column on any card', async () => {
    const b = await board(
      [FRAME_3('G', 'grid', 100)],
      [
        img('a', 0, 0, { frameId: 'G', assetId: 'a-short' }),
        img('b', 0, 0, { frameId: 'G', assetId: 'a-short' }),
        img('c', 0, 0, { frameId: 'G', assetId: 'a-short' }),
      ],
    )

    // Pull b's left handle past 1.5 columns -> span: 2, no column on any card.
    b.select('b')
    await pullToWidth(b.canvas, b.obj('b'), 'ml', 260)
    expect(b.rec('b').span).toBe(2)
    for (const o of b.doc().objects) expect(o.column, `after ml to 2: ${o.id}`).toBeUndefined()

    // Pull b's left handle back to 1 column -> span removed, still no column on any card.
    b.select('b')
    await pullToWidth(b.canvas, b.obj('b'), 'ml', 140)
    expect(b.rec('b').span).toBeUndefined()
    for (const o of b.doc().objects) expect(o.column, `after ml to 1: ${o.id}`).toBeUndefined()

    // Pull c's right handle past 1.5 columns (G2 wraps it to row 1) -> span: 2, no column on any card.
    b.select('c')
    await pullToWidth(b.canvas, b.obj('c'), 'mr', 260)
    expect(b.rec('c').span).toBe(2)
    for (const o of b.doc().objects) expect(o.column, `after mr on 3rd: ${o.id}`).toBeUndefined()
  })

  it('H5: in a 3-column Masonry frame narrowed so 2 columns show, pulling a side handle stores span and changes no remembered column', async () => {
    // 364 wide -> shownColumns(364, 3) === 2, columnWidth === 160, threshold === 240.
    const narrow = F('M', 100, 60, 364, 540, { layout: 'masonry', columns: 3 })
    expect(shownColumns(narrow.width, 3)).toBe(2)
    const b = await board(
      [narrow],
      [
        img('a', 0, 0, { frameId: 'M', assetId: 'a-short', column: 0 }),
        img('b', 0, 0, { frameId: 'M', assetId: 'a-short', column: 2 }),
        img('c', 0, 0, { frameId: 'M', assetId: 'a-short', column: 1 }),
      ],
    )

    b.select('b')
    await pullToWidth(b.canvas, b.obj('b'), 'ml', 280) // > 240
    expect(b.rec('b').span).toBe(2)
    expect(b.doc().objects.map((o) => o.column)).toEqual([0, 2, 1])

    b.select('b')
    await pullToWidth(b.canvas, b.obj('b'), 'ml', 140) // <= 240
    expect(b.rec('b').span).toBeUndefined()
    expect(b.doc().objects.map((o) => o.column)).toEqual([0, 2, 1])
  })
})

// ---- H6: One undo step when changed, none otherwise; nothing stored before release; Esc -----

describe('H6: undo steps, mid-pull isolation and Esc cancellation', () => {
  it('H6: letting go at two columns makes one undo step, Undo/Redo restore exact boards, and getDoc/autosave see nothing before release', async () => {
    const b = await board(
      [FRAME_3('M', 'masonry', 100)],
      [
        img('a', 0, 0, { frameId: 'M', assetId: 'a-short', column: 0 }),
        img('b', 0, 0, { frameId: 'M', assetId: 'a-sq', column: 1 }),
        img('c', 0, 0, { frameId: 'M', assetId: 'a-sq', column: 0 }),
      ],
    )
    const before = b.doc()
    const aObj = b.obj('a')
    const bTopBefore = b.obj('b').top

    b.select('a')
    const pull = startSidePull(b.canvas, aObj, 'mr')
    const targetX = aObj.left + 260 // > 225
    pull.moveTo(targetX)

    // While held: preview shows two columns on canvas, but getDoc() and saves are completely untouched.
    expect(b.obj('a').width * b.obj('a').scaleX).toBeCloseTo(TWO_W, 1)
    expect(b.obj('b').top).toBeGreaterThan(bTopBefore)
    expect(b.doc()).toEqual(before)
    expect(b.editor.getState().canUndo).toBe(false)
    await flush()
    expect(b.store.saves).toHaveLength(0)

    // Letting go records exactly one undo step with span: 2.
    await pull.releaseAt(targetX)
    const after = b.doc()
    expect(b.rec('a')).toMatchObject({ span: 2, column: 0 })
    expect(b.editor.getState().canUndo).toBe(true)

    b.editor.undo()
    expect(b.doc()).toEqual(before)
    expect(b.editor.getState().canUndo).toBe(false)
    expect(b.editor.getState().canRedo).toBe(true)

    b.editor.redo()
    expect(b.doc()).toEqual(after)
    expect(b.editor.getState().canUndo).toBe(true)
    expect(b.editor.getState().canRedo).toBe(false)
  })

  it('H6: pulling without crossing 1.5 columns — or crossing and returning before release — makes no undo step and writes nothing', async () => {
    const b = await board(
      [FRAME_3('M', 'masonry', 100)],
      [
        img('a', 0, 0, { frameId: 'M', assetId: 'a-short', column: 0 }),
        img('b', 0, 0, { frameId: 'M', assetId: 'a-sq', column: 1 }),
      ],
    )
    const before = b.doc()

    // 1. Pull staying below 1.5 * 150 = 225 (at 200) and release.
    b.select('a')
    await pullToWidth(b.canvas, b.obj('a'), 'mr', 200)
    expect(b.doc()).toEqual(before)
    expect(b.editor.getState().canUndo).toBe(false)

    // 2. Pull past 225 (to 270) then pull back under 225 (to 180) before releasing.
    const aObj = b.obj('a')
    const pull = startSidePull(b.canvas, aObj, 'mr')
    pull.moveTo(aObj.left + 270)
    expect(b.obj('a').width * b.obj('a').scaleX).toBeCloseTo(TWO_W, 1)
    pull.moveTo(aObj.left + 180)
    await pull.releaseAt(aObj.left + 180)

    expect(b.doc()).toEqual(before)
    expect(b.editor.getState().canUndo).toBe(false)
    await flush()
    expect(b.store.saves).toHaveLength(0)
  })

  it('H6, Y32: pressing Esc while holding a side handle past the threshold puts every record back with no undo step and no save', async () => {
    const b = await board(
      [FRAME_3('M', 'masonry', 100)],
      [
        img('a', 0, 0, { frameId: 'M', assetId: 'a-short', column: 0 }),
        img('b', 0, 0, { frameId: 'M', assetId: 'a-sq', column: 1 }),
        img('c', 0, 0, { frameId: 'M', assetId: 'a-sq', column: 0 }),
      ],
    )
    const before = b.doc()
    const aLeftBefore = b.obj('a').left
    const bTopBefore = b.obj('b').top

    b.select('a')
    const pull = startSidePull(b.canvas, b.obj('a'), 'mr')
    pull.moveTo(aLeftBefore + 270)

    // Preview has expanded a to two columns and pushed b down.
    expect(b.obj('a').width * b.obj('a').scaleX).toBeCloseTo(TWO_W, 1)
    expect(b.obj('b').top).toBeGreaterThan(bTopBefore)

    // Esc cancels while still held.
    b.editor.handleKeyDown(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await pull.releaseAt(aLeftBefore + 270)

    expect(b.doc()).toEqual(before)
    expect(b.obj('a').width * b.obj('a').scaleX).toBeCloseTo(COL_W, 1)
    expect(b.obj('b').top).toBeCloseTo(bTopBefore, 1)
    expect(b.editor.getState().canUndo).toBe(false)
    await flush()
    expect(b.store.saves).toHaveLength(0)
  })
})

// ---- H7: Text card's side handle sets span, never dragged wrap width ------------------------

describe('H7: a text card side handle sets columns, not dragged wrap width', () => {
  it('H7: in Masonry and Grid, a note pulled to 260 gets span: 2 and width 312; pulled to 190 gets span undefined and width 150', async () => {
    for (const layout of ['masonry', 'grid'] as const) {
      const b = await board(
        [FRAME_3('F', layout, 100)],
        [
          txt('note', 0, 0, 'One two three four five six seven eight nine ten', { frameId: 'F', ...(layout === 'masonry' && { column: 0 }) }),
          img('other', 0, 0, { frameId: 'F', assetId: 'a-sq', ...(layout === 'masonry' && { column: 1 }) }),
        ],
      )

      // Pull to 190 (< 225): stays 1 column, width stays exactly 150 (never 190).
      b.select('note')
      await pullToWidth(b.canvas, b.obj('note'), 'mr', 190)
      expect((b.rec('note') as TextRecord).span, `${layout} under threshold`).toBeUndefined()
      expect((b.rec('note') as TextRecord).width, `${layout} width under threshold`).toBe(COL_W)

      // Pull to 260 (> 225, != 312): becomes 2 columns, stored width is exactly 312 (never 260).
      b.select('note')
      await pullToWidth(b.canvas, b.obj('note'), 'mr', 260)
      expect((b.rec('note') as TextRecord).span, `${layout} over threshold`).toBe(2)
      expect((b.rec('note') as TextRecord).width, `${layout} width over threshold`).toBe(TWO_W)

      // Pull back to 190 (< 225, != 150): back to 1 column, stored width is exactly 150 (never 190).
      b.select('note')
      await pullToWidth(b.canvas, b.obj('note'), 'mr', 190)
      expect((b.rec('note') as TextRecord).span, `${layout} back to 1`).toBeUndefined()
      expect((b.rec('note') as TextRecord).width, `${layout} width back to 1`).toBe(COL_W)

      editors.splice(0).forEach((e) => e.dispose())
    }
  })
})
