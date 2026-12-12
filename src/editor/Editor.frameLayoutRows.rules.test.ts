/**
 * Step 8d at the editor's methods, on the fake canvas (docs/agent-canvas-slice-8-plan.md,
 * rules R1 to R8, Z1 to Z3, Y16 to Y20, Y45, Y47, M12).
 * Written before the implementation; mirrors src/editor/Editor.frameLayoutGrid.rules.test.ts.
 * Real geometry, wrapping, hit testing and Fabric's event order are proven in e2e/frameLayoutRows.spec.ts.
 *
 * Seams assumed (until Step 8d defines them on Editor / FrameLayoutInfo / model types):
 * - `Editor.chooseLayout('rows')`
 * - `Editor.chooseRowSize('small' | 'medium' | 'large')`
 * - `FrameLayoutInfo.rowSize: 'small' | 'medium' | 'large'` (absent stored field -> 'medium')
 * - `FrameRecord.rowSize?: 'small' | 'large'`
 * - `TextRecord.scale?: number`
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc, round, roundPositive } from '../model/doc.ts'
import { LAYOUT_PAD, arrange } from '../model/frameLayout.ts'
import type { FrameLayout, LayoutPiece } from '../model/frameLayout.ts'
import { heldFixedHeight } from '../model/paper.ts'
import type { BoardDoc, FrameRecord, ImageRecord, ObjectRecord, StoredAsset, TextRecord } from '../model/types.ts'
import { BoardConflictError } from '../persistence/boardStore.ts'
import { Editor } from './Editor.ts'
import type { EditorOptions, FrameLayoutInfo } from './Editor.ts'
import { idOf, isText } from './objects.ts'
import { canvasOf, dragBy, mouse, press, pressCanvas, release, releaseCanvas, tick } from './testing/drive.ts'
import { boardCanUndo, insertText, replaceText, startEditing } from './testing/editing.ts'
import { ActiveSelection } from './testing/fakeFabric.ts'
import type { Canvas, FakeObject, FakeTransform } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, stubTextLayout } from './testing/fakes.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

// ---- Local type wrappers (Step 8d fields/commands not yet in types) -------------------------

type RowSizeChoice = 'small' | 'medium' | 'large'
type RowsFrameRec = FrameRecord & { rowSize?: 'small' | 'large' }
type ScaledTextRec = TextRecord & { scale?: number }
type RowsFrameLayoutInfo = FrameLayoutInfo & { rowSize?: RowSizeChoice }

const chooseLayout = (editor: Editor, layout: FrameLayout | null) =>
  (editor as unknown as { chooseLayout: (l: FrameLayout | null) => void }).chooseLayout(layout)

function chooseRowSize(editor: Editor, size: RowSizeChoice) {
  const api = editor as unknown as { chooseRowSize?: (s: RowSizeChoice) => void }
  expect(typeof api.chooseRowSize, 'Editor.chooseRowSize must exist').toBe('function')
  api.chooseRowSize!(size)
}

function expectScale(s: number | undefined, label: string): number {
  expect(typeof s, `${label}: expected numeric scale`).toBe('number')
  expect(Number.isFinite(s) && s! > 0, `${label}: expected positive finite scale`).toBe(true)
  return s!
}

const layoutInfoOf = (editor: Editor): RowsFrameLayoutInfo | null =>
  (editor.getState().selection?.frameLayout as RowsFrameLayoutInfo | null) ?? null

const asset = (id: string, name: string): StoredAsset => ({
  id,
  name,
  type: 'image/png',
  bytes: new Uint8Array([1, 2, 3]).buffer,
})

const DEFAULT_ASSETS: ReadonlyMap<string, StoredAsset> = new Map([
  ['a-sq', asset('a-sq', 'sq-150x150.png')],
  ['a-wide', asset('a-wide', 'wide-200x100.png')],
  ['a-tall', asset('a-tall', 'tall-100x200.png')],
])

const F = (id: string, left: number, top: number, width: number, height: number, patch: Partial<RowsFrameRec> = {}): RowsFrameRec =>
  ({
    id,
    name: `Frame ${id}`,
    left,
    top,
    width,
    height,
    ...patch,
  }) as RowsFrameRec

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

const txt = (id: string, left: number, top: number, text: string, patch: Partial<ScaledTextRec> = {}): ScaledTextRec =>
  ({
    type: 'text',
    id,
    left,
    top,
    angle: 0,
    text,
    fontSize: 16,
    width: 200,
    ...patch,
  }) as ScaledTextRec

let host: HTMLDivElement
const editors: Editor[] = []
const flush = () => vi.advanceTimersByTimeAsync(10_000)

function make(frames: FrameRecord[], objects: ObjectRecord[], options: EditorOptions = { measurer: new FakeCardMeasurer() }) {
  const doc: BoardDoc = { ...createEmptyDoc(), title: 'Rows layouts', frames, objects, viewport: { zoom: 1, panX: 0, panY: 0 } }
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
  const textRec = (id: string) => rec(id) as ScaledTextRec
  const frame = (id: string) => doc().frames.find((f) => f.id === id)! as RowsFrameRec
  const members = (frameId: string) => doc().objects.filter((o) => o.frameId === frameId && !(o.type === 'text' && o.captionOf))
  const select = (...ids: string[]) => {
    const objs = ids.map(obj)
    canvas.setActiveObject(objs.length === 1 ? objs[0]! : new ActiveSelection(objs))
    editor.getState()
  }
  const finishEditing = () => (editor as unknown as { finishEditing: () => void }).finishEditing()
  return { editor, store, canvas, obj, doc, rec, textRec, frame, members, select, finishEditing }
}

const selectRaw = (canvas: Canvas, obj: FakeObject) => {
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

const noFit = () => ({ width: 0, height: 0 })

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

// ---- R1: chooseLayout('rows'), guards, one undo step, Duplicate empty -----------------------

describe('R1, Y19, Y45: turning Rows on, guards, span/column preserved, and Duplicate empty', () => {
  it('R1, Y16: chooseLayout("rows") arranges cards in reading order into rows as one undo step, and Undo/Redo are exact', async () => {
    // Frame 600 wide (inside 568). Stored order [bot, right, left]; reading order [left, right, bot].
    // 'left' = a-wide (200x100, aspect 2), 'right' = a-sq (150x150, aspect 1),
    // 'bot' = 4-line text at fontSize 20, width 200 -> FakeCardMeasurer height = 4*25 = 100 -> aspect 2.
    // Place 'bot' well below row 0 (top 400) so readingOrderOf does not pair it as a note under 'left' (R2).
    const f = F('R', 0, 0, 600, 500)
    const b = await board(
      [f],
      [
        txt('bot', 160, 400, 'L1\nL2\nL3\nL4', { frameId: 'R', fontSize: 20, width: 200 }),
        img('right', 320, 40, { frameId: 'R', assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5 }),
        img('left', 30, 40, { frameId: 'R', assetId: 'a-wide', scaleX: 0.5, scaleY: 0.5 }),
      ],
    )
    const before = b.doc()

    b.select('R')
    chooseLayout(b.editor, 'rows')

    expect(b.frame('R').layout).toBe('rows')
    expect(b.members('R').map((m) => m.id)).toEqual(['left', 'right', 'bot'])

    const pieces: LayoutPiece[] = [
      { id: 'left', aspect: 2 },
      { id: 'right', aspect: 1 },
      { id: 'bot', aspect: 2 },
    ]
    const expected = arrange(f, { layout: 'rows', columns: 3, rowHeight: 180 }, pieces, noFit)
    const expLeft = expected[0]!
    const expRight = expected[1]!
    const expBot = expected[2]!

    const recLeft = b.rec('left') as ImageRecord
    expect(recLeft.left).toBeCloseTo(expLeft.left, 1)
    expect(recLeft.top).toBeCloseTo(expLeft.top, 1)
    expect(200 * recLeft.scaleX).toBeCloseTo(expLeft.width, 1)
    expect(100 * recLeft.scaleY).toBeCloseTo(expLeft.height, 1)

    const recRight = b.rec('right') as ImageRecord
    expect(recRight.left).toBeCloseTo(expRight.left, 1)
    expect(recRight.top).toBeCloseTo(expRight.top, 1)
    expect(150 * recRight.scaleX).toBeCloseTo(expRight.width, 1)

    // 'bot' is alone in row 1 (inside width 568) -> scale = 568 / 200 = 2.84; own width/fontSize untouched!
    const recBot = b.textRec('bot')
    expect(recBot.left).toBeCloseTo(expBot.left, 1)
    expect(recBot.top).toBeCloseTo(expBot.top, 1)
    expect(recBot.width).toBe(200)
    expect(recBot.fontSize).toBe(20)
    expect(recBot.scale).toBeCloseTo(expBot.width / 200, 3)

    const arranged = b.doc()
    // Exactly one undo step; Undo restores Freeform and original records; Redo brings Rows back.
    b.editor.undo()
    expect(b.doc()).toEqual(before)
    expect(b.editor.getState().canUndo).toBe(false)

    b.editor.redo()
    expect(b.doc()).toEqual(arranged)
  })

  it('R1: switching from Masonry to Rows leaves span and remembered column untouched and ignores them', async () => {
    const f = F('R', 0, 0, 600, 500, { layout: 'masonry', columns: 3 })
    const b = await board(
      [f],
      [
        img('a', 0, 0, { frameId: 'R', assetId: 'a-wide', span: 2, column: 1 }),
        img('b', 0, 0, { frameId: 'R', assetId: 'a-sq', column: 2 }),
      ],
    )
    b.select('R')
    chooseLayout(b.editor, 'rows')

    expect(b.frame('R').layout).toBe('rows')
    expect(b.rec('a').span).toBe(2)
    expect(b.rec('a').column).toBe(1)
    expect(b.rec('b').column).toBe(2)
    // Both fit in row 0 at rowHeight 180 (360 + 12 + 180 = 552 < 568).
    expect(b.rec('a').top).toBeCloseTo(LAYOUT_PAD, 1)
    expect(b.rec('b').top).toBeCloseTo(LAYOUT_PAD, 1)
  })

  it('R1, Y19: chooseLayout("rows") respects before-load, locked, read-only, mid-gesture and mid-crop guards, and finishes a text edit first', async () => {
    // Before load
    const held = make([F('R', 0, 0, 600, 500)], [img('a', 40, 40, { frameId: 'R' })])
    const initP = held.editor.init()
    chooseLayout(held.editor, 'rows')
    held.store.releaseLoad()
    await initP
    expect((held.editor as unknown as { getDoc: () => BoardDoc }).getDoc().frames[0]!.layout).toBeUndefined()
    editors.splice(0).forEach((e) => e.dispose())

    // Locked frame
    const locked = await board([F('R', 0, 0, 600, 500, { locked: true })], [img('a', 40, 40, { frameId: 'R' })])
    locked.editor.selectLayer('R')
    chooseLayout(locked.editor, 'rows')
    expect(locked.frame('R').layout).toBeUndefined()
    expect(locked.editor.getState().canUndo).toBe(false)
    editors.splice(0).forEach((e) => e.dispose())

    // Read-only board
    const ro = await board([F('R', 0, 0, 600, 500)], [img('a', 40, 40, { frameId: 'R' })])
    ro.store.saveError = new BoardConflictError()
    ro.editor.setTitle('conflict')
    await flush()
    expect(ro.editor.getState().readOnly).not.toBeNull()
    ro.select('R')
    chooseLayout(ro.editor, 'rows')
    expect(ro.frame('R').layout).toBeUndefined()
    editors.splice(0).forEach((e) => e.dispose())

    // Mid-gesture and mid-crop
    const g = await board([F('R', 0, 0, 600, 500)], [img('a', 40, 40, { frameId: 'R' }), txt('t', 100, 100, 'Edit me')])
    g.select('R')
    const t = press(g.canvas, g.obj('R'))
    chooseLayout(g.editor, 'rows')
    release(g.canvas, t)
    await tick()
    expect(g.frame('R').layout).toBeUndefined()
    expect(g.editor.getState().canUndo).toBe(false)

    g.select('a')
    g.editor.startCrop()
    selectRaw(g.canvas, g.obj('R'))
    chooseLayout(g.editor, 'rows')
    expect(g.frame('R').layout).toBeUndefined()
    g.editor.cancelCrop()

    // Finishes an open text edit first.
    startEditing(g.editor, g.obj('t'), 'end')
    insertText(g.editor, ' more')
    selectRaw(g.canvas, g.obj('R'))
    chooseLayout(g.editor, 'rows')
    expect(g.editor.getState().editingText).toBe(false)
    expect(g.frame('R').layout).toBe('rows')
  })

  it('R1, R2, Y45: Duplicate empty on a Rows frame keeps layout: "rows" and rowSize', async () => {
    const b = await board(
      [F('R', 0, 0, 600, 400, { layout: 'rows', rowSize: 'large' })],
      [img('a', 0, 0, { frameId: 'R' })],
    )
    b.select('R')
    b.editor.duplicateFrameEmpty()
    const copy = b.doc().frames[1]! as RowsFrameRec
    expect(copy).toMatchObject({ layout: 'rows', rowSize: 'large', width: 600, height: 400 })
    expect(b.members(copy.id)).toEqual([])
  })
})

// ---- R2: chooseRowSize, guards, one step, no-op when unchanged ------------------------------

describe('R2, Z1 to Z3: chooseRowSize arranges with 120 / 180 / 240, respects guards, and is one undo step', () => {
  it('R2: chooseRowSize switches between small (120), medium (180, absent) and large (240), regroups rows in one step, ignores no-op, and survives layout switches', async () => {
    // 6 pictures in 600-wide frame (inside 568): [wide(2), sq(1), tall(0.5), sq(1), wide(2), sq(1)].
    // Row breaks differ for 120 ([4, 2]), 180 ([3, 3]), and 240 ([2, 3, 1]).
    const f = F('R', 0, 0, 600, 600, { layout: 'rows' })
    const b = await board(
      [f],
      [
        img('p0', 0, 0, { frameId: 'R', assetId: 'a-wide' }),
        img('p1', 0, 0, { frameId: 'R', assetId: 'a-sq' }),
        img('p2', 0, 0, { frameId: 'R', assetId: 'a-tall' }),
        img('p3', 0, 0, { frameId: 'R', assetId: 'a-sq' }),
        img('p4', 0, 0, { frameId: 'R', assetId: 'a-wide' }),
        img('p5', 0, 0, { frameId: 'R', assetId: 'a-sq' }),
      ],
    )
    const pieces: LayoutPiece[] = [
      { id: 'p0', aspect: 2 },
      { id: 'p1', aspect: 1 },
      { id: 'p2', aspect: 0.5 },
      { id: 'p3', aspect: 1 },
      { id: 'p4', aspect: 2 },
      { id: 'p5', aspect: 1 },
    ]
    const expectedAt = (rowHeight: number) => arrange(f, { layout: 'rows', columns: 3, rowHeight }, pieces, noFit)

    b.select('R')
    // Default is medium (stored rowSize absent).
    expect(Object.prototype.hasOwnProperty.call(b.frame('R'), 'rowSize')).toBe(false)
    expect(layoutInfoOf(b.editor)?.rowSize).toBe('medium')

    // Choosing medium when already medium does nothing and records no undo step.
    const initialDoc = b.doc()
    chooseRowSize(b.editor, 'medium')
    expect(b.doc()).toEqual(initialDoc)
    expect(b.editor.getState().canUndo).toBe(false)

    // Choose small (120): p3 moves into row 0!
    chooseRowSize(b.editor, 'small')
    expect(b.frame('R').rowSize).toBe('small')
    expect(layoutInfoOf(b.editor)?.rowSize).toBe('small')
    const expSmall = expectedAt(120)
    expect(b.rec('p3').top).toBeCloseTo(expSmall[3]!.top, 1)
    expect(b.rec('p3').top).toBeCloseTo(LAYOUT_PAD, 1)
    expect(b.editor.getState().canUndo).toBe(true)

    // Choosing small again is a no-op (still 1 undo step, Undo returns to initialDoc).
    chooseRowSize(b.editor, 'small')
    b.editor.undo()
    expect(b.doc()).toEqual(initialDoc)
    expect(b.editor.getState().canUndo).toBe(false)

    // Choose large (240): p5 sits alone on row 2!
    chooseRowSize(b.editor, 'large')
    expect(b.frame('R').rowSize).toBe('large')
    const expLarge = expectedAt(240)
    expect(b.rec('p5').top).toBeCloseTo(expLarge[5]!.top, 1)
    expect(b.rec('p5').left).toBeCloseTo(LAYOUT_PAD, 1)
    expect(150 * (b.rec('p5') as ImageRecord).scaleX).toBeCloseTo(568, 1)

    // Switch to Column and back to Rows: rowSize stays 'large'!
    chooseLayout(b.editor, 'column')
    expect(b.frame('R').rowSize).toBe('large')
    // Calling chooseRowSize while in Column is ignored.
    chooseRowSize(b.editor, 'small')
    expect(b.frame('R').rowSize).toBe('large')

    chooseLayout(b.editor, 'rows')
    expect(b.frame('R').rowSize).toBe('large')
    expect(b.rec('p5').top).toBeCloseTo(expLarge[5]!.top, 1)

    // Choose medium: rowSize field removed (absent), arranged at 180.
    chooseRowSize(b.editor, 'medium')
    expect(Object.prototype.hasOwnProperty.call(b.frame('R'), 'rowSize')).toBe(false)
    expect(layoutInfoOf(b.editor)?.rowSize).toBe('medium')
    const expMed = expectedAt(180)
    expect(b.rec('p3').top).toBeCloseTo(expMed[3]!.top, 1)
  })

  it('R2, Y19: chooseRowSize respects locked, read-only, mid-gesture, mid-crop and non-Rows guards', async () => {
    // Locked Rows frame
    const locked = await board([F('R', 0, 0, 600, 500, { layout: 'rows', locked: true })], [img('a', 0, 0, { frameId: 'R' })])
    locked.editor.selectLayer('R')
    chooseRowSize(locked.editor, 'small')
    expect(locked.frame('R').rowSize).toBeUndefined()
    expect(locked.editor.getState().canUndo).toBe(false)
    editors.splice(0).forEach((e) => e.dispose())

    // Read-only board
    const ro = await board([F('R', 0, 0, 600, 500, { layout: 'rows' })], [img('a', 0, 0, { frameId: 'R' })])
    ro.store.saveError = new BoardConflictError()
    ro.editor.setTitle('conflict')
    await flush()
    ro.select('R')
    chooseRowSize(ro.editor, 'large')
    expect(ro.frame('R').rowSize).toBeUndefined()
    editors.splice(0).forEach((e) => e.dispose())

    // Mid-gesture and mid-crop
    const g = await board([F('R', 0, 0, 600, 500, { layout: 'rows' })], [img('a', 0, 0, { frameId: 'R' })])
    g.select('R')
    const t = press(g.canvas, g.obj('R'))
    chooseRowSize(g.editor, 'small')
    release(g.canvas, t)
    await tick()
    expect(g.frame('R').rowSize).toBeUndefined()
    expect(g.editor.getState().canUndo).toBe(false)

    g.select('a')
    g.editor.startCrop()
    selectRaw(g.canvas, g.obj('R'))
    chooseRowSize(g.editor, 'large')
    expect(g.frame('R').rowSize).toBeUndefined()
    g.editor.cancelCrop()

    // Freeform frame: ignored
    const free = await board([F('FF', 0, 0, 600, 500)], [img('a', 40, 40, { frameId: 'FF' })])
    free.select('FF')
    chooseRowSize(free.editor, 'small')
    expect(free.frame('FF').rowSize).toBeUndefined()
    expect(free.editor.getState().canUndo).toBe(false)
  })
})

// ---- R5: Which records have scale after arranging -------------------------------------------

describe('R5: only text members of a Rows frame and captions of pictures in one carry scale', () => {
  it('R5: Rows members and captions of Rows pictures get positive finite scale; loose, Column, Freeform texts and loose captions have none', async () => {
    const b = await board(
      [
        F('R', 0, 0, 600, 500, { layout: 'rows' }),
        F('C', 700, 0, 300, 400, { layout: 'column' }),
        F('FF', 1100, 0, 300, 400),
      ],
      [
        // Rows frame: upright text, fixed-height text, picture + caption
        txt('r-note', 0, 0, 'L1\nL2\nL3', { frameId: 'R', fontSize: 16, width: 200 }),
        txt('r-fixed', 0, 0, 'Fixed\nLines', { frameId: 'R', fontSize: 16, width: 160, height: 80 }),
        img('r-pic', 0, 0, { frameId: 'R', assetId: 'a-wide' }),
        txt('r-cap', 0, 0, 'Caption in rows', { frameId: 'R', captionOf: 'r-pic', fontSize: 14, width: 180 }),
        // Non-Rows texts and captions
        txt('c-note', 0, 0, 'In column', { frameId: 'C', fontSize: 16, width: 200 }),
        txt('ff-note', 1120, 40, 'In freeform', { frameId: 'FF', fontSize: 16, width: 200 }),
        txt('loose-note', 100, 600, 'Loose', { fontSize: 16, width: 200 }),
        img('loose-pic', 400, 600, { assetId: 'a-sq' }),
        txt('loose-cap', 400, 760, 'Loose caption', { captionOf: 'loose-pic', fontSize: 14, width: 150 }),
      ],
    )

    // Rows text members and caption of Rows picture have positive finite scale, own sizes untouched.
    for (const id of ['r-note', 'r-fixed', 'r-cap'] as const) {
      const s = b.textRec(id).scale
      expect(typeof s === 'number' && Number.isFinite(s) && s > 0, `${id} has positive scale`).toBe(true)
    }
    expect(b.textRec('r-note')).toMatchObject({ width: 200, fontSize: 16 })
    expect(b.textRec('r-fixed')).toMatchObject({ width: 160, fontSize: 16, height: 80 })

    // Images and non-Rows texts have NO scale property.
    expect(Object.prototype.hasOwnProperty.call(b.rec('r-pic'), 'scale')).toBe(false)
    for (const id of ['c-note', 'ff-note', 'loose-note', 'loose-cap'] as const) {
      expect(Object.prototype.hasOwnProperty.call(b.rec(id), 'scale'), `${id} must have no scale`).toBe(false)
    }
  })
})

// ---- R6: Every way of leaving folds scale into stored sizes in one step ---------------------

describe('R6: leaving a Rows frame folds scale into stored sizes in one step, with exact Undo and Redo', () => {
  // Helper: single 3-line text (width 200, fontSize 16) alone in a 332-wide Rows frame (inside 300) -> scale === 1.5!
  const soloFrame = () => F('R', 0, 0, 332, 400, { layout: 'rows' })
  const soloNote = (extra: Partial<ScaledTextRec> = {}) =>
    txt('n', 0, 0, 'Line 1\nLine 2\nLine 3', { frameId: 'R', fontSize: 16, width: 200, ...extra })

  it('R6: dragging a scaled note (including fixed height and minHeight) out to open canvas folds scale in one step; Undo and Redo are exact', async () => {
    const b = await board(
      [soloFrame()],
      [soloNote({ height: 80, minHeight: 40 })],
    )
    const before = b.doc()
    const startRec = b.textRec('n')
    expect(startRec.scale).toBeCloseTo(1.5, 4)
    const oldScale = startRec.scale!

    // Drag 'n' far outside the frame (to x=600, y=100).
    const o = b.obj('n')
    const t = press(b.canvas, o)
    dragBy(b.canvas, t, 600, 100)
    releaseAt(b.canvas, t, 600 + 100, 100 + 40)
    await tick()

    const after = b.doc()
    const left = b.textRec('n')
    const expectedFont = roundPositive(16 * oldScale, 2) // 24
    expect(left.frameId).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(left, 'scale')).toBe(false)
    expect(left.fontSize).toBe(expectedFont)
    expect(left.width).toBe(roundPositive(200 * oldScale)) // 300
    expect(left.height).toBe(heldFixedHeight(roundPositive(80 * oldScale), expectedFont, undefined)) // 120
    expect(left.minHeight).toBe(round(40 * oldScale)) // 60

    b.editor.undo()
    expect(b.doc()).toEqual(before)
    expect(b.editor.getState().canUndo).toBe(false)

    b.editor.redo()
    expect(b.doc()).toEqual(after)
  })

  it('R6: turning Rows to Freeform folds every text’s scale and keeps cards in place in one undo step', async () => {
    const b = await board([soloFrame()], [soloNote()])
    const before = b.doc()
    const s = b.textRec('n').scale!
    expect(s).toBeCloseTo(1.5, 4)

    b.select('R')
    chooseLayout(b.editor, null)

    const after = b.doc()
    const n = b.textRec('n')
    expect(b.frame('R').layout).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(n, 'scale')).toBe(false)
    expect(n.fontSize).toBe(roundPositive(16 * s, 2))
    expect(n.width).toBe(roundPositive(200 * s))
    expect(n.left).toBeCloseTo(before.objects[0]!.left, 1)
    expect(n.top).toBeCloseTo(before.objects[0]!.top, 1)

    b.editor.undo()
    expect(b.doc()).toEqual(before)
    expect(b.editor.getState().canUndo).toBe(false)

    b.editor.redo()
    expect(b.doc()).toEqual(after)
  })

  it('R6: turning Rows to Column, Grid or Masonry folds scale first then fits to the new layout in one step', async () => {
    for (const target of ['column', 'grid', 'masonry'] as const) {
      // Frame 506 wide (inside 474): solo text of width 200 gets scale = 474 / 200 = 2.37!
      const b = await board([F('R', 0, 0, 506, 500, { layout: 'rows' })], [soloNote()])
      const before = b.doc()
      const s = b.textRec('n').scale!
      expect(s).toBeCloseTo(474 / 200, 3)

      b.select('R')
      chooseLayout(b.editor, target)

      const after = b.doc()
      const n = b.textRec('n')
      expect(b.frame('R').layout, target).toBe(target)
      expect(Object.prototype.hasOwnProperty.call(n, 'scale'), target).toBe(false)
      // Folded fontSize kept; width fitted to new layout's slot width (474 for column, 150 for 3-col grid/masonry).
      expect(n.fontSize, target).toBe(roundPositive(16 * s, 2))
      expect(n.width, target).toBeCloseTo(target === 'column' ? 474 : 150, 1)

      b.editor.undo()
      expect(b.doc(), `${target} undo`).toEqual(before)
      expect(b.editor.getState().canUndo, `${target} one step`).toBe(false)

      b.editor.redo()
      expect(b.doc(), `${target} redo`).toEqual(after)
      editors.splice(0).forEach((e) => e.dispose())
    }
  })

  it('R6: deleting the Rows frame folds scale into its freed text cards in one undo step', async () => {
    const b = await board([soloFrame()], [soloNote()])
    const before = b.doc()
    const s = b.textRec('n').scale!
    expect(s).toBeCloseTo(1.5, 4)

    b.select('R')
    b.editor.deleteSelection()

    const after = b.doc()
    const n = b.textRec('n')
    expect(b.doc().frames).toEqual([])
    expect(n.frameId).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(n, 'scale')).toBe(false)
    expect(n.fontSize).toBe(roundPositive(16 * s, 2))
    expect(n.width).toBe(roundPositive(200 * s))

    b.editor.undo()
    expect(b.doc()).toEqual(before)
    expect(b.editor.getState().canUndo).toBe(false)

    b.editor.redo()
    expect(b.doc()).toEqual(after)
  })

  it('R6: copying a scaled note inside a Rows frame and pasting outside folds scale on the paste while keeping the original scaled', async () => {
    // Place frame far from view centre (0.5, 0.5) so paste with no pointer lands on open canvas!
    const b = await board(
      [F('R', 400, 400, 332, 400, { layout: 'rows' })],
      [soloNote()],
    )
    const origScale = b.textRec('n').scale!
    expect(origScale).toBeCloseTo(1.5, 4)

    b.select('n')
    const data = clipEvent('copy', new Map())
    clipEvent('paste', data)

    expect(b.doc().objects).toHaveLength(2)
    const pasted = b.doc().objects.find((o) => o.id !== 'n')! as ScaledTextRec
    expect(pasted.frameId).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(pasted, 'scale')).toBe(false)
    expect(pasted.fontSize).toBe(roundPositive(16 * origScale, 2))
    expect(pasted.width).toBe(roundPositive(200 * origScale))

    // Original in the Rows frame is untouched.
    expect(b.textRec('n').scale).toBeCloseTo(origScale, 4)
    expect(b.textRec('n').fontSize).toBe(16)
    expect(b.textRec('n').width).toBe(200)
  })

  it('R6: duplicating a scaled note inside a Rows frame makes a second tile in the frame without folding its own sizes', async () => {
    const b = await board([soloFrame()], [soloNote()])
    expect(b.textRec('n').scale).toBeCloseTo(1.5, 4)

    b.select('n')
    b.editor.duplicateSelection()

    const members = b.members('R') as ScaledTextRec[]
    expect(members).toHaveLength(2)
    for (const m of members) {
      expect(m.frameId).toBe('R')
      expect(m.fontSize).toBe(16)
      expect(m.width).toBe(200)
      expect(typeof m.scale === 'number' && m.scale > 0).toBe(true)
    }
    // Y9: at row height 180 one 3-line note (200 by 60 here, aspect 3.33) is already 600 wide, past the 300
    // inside width, so each note closes a row of its own and fills it: scale 300 / 200 = 1.5 for both, never
    // 1.5 * 1.5. (Corrected: this test first expected the two to share one row at 0.72, which Y9 rules out.)
    const expected = arrange(soloFrame(), { layout: 'rows', columns: 3, rowHeight: 180 }, members.map((m) => ({ id: m.id, aspect: 200 / 60 })), noFit)
    expect(members[0]!.scale).toBeCloseTo(expected[0]!.width / 200, 3)
    expect(members[1]!.scale).toBeCloseTo(expected[1]!.width / 200, 3)
    expect(members[0]!.scale).toBeCloseTo(1.5, 3)
    expect(members[1]!.top).toBeGreaterThan(members[0]!.top + 60 * 1.5)
  })

  it('R6: dragging a captioned picture out of a Rows frame folds its caption’s scale in one step; Undo restores both', async () => {
    const b = await board(
      [F('R', 0, 0, 500, 400, { layout: 'rows' })],
      [
        img('p', 0, 0, { frameId: 'R', assetId: 'a-sq' }),
        txt('c', 0, 0, 'Cover caption', { frameId: 'R', captionOf: 'p', fontSize: 14, width: 180 }),
      ],
    )
    const before = b.doc()
    const capScale = b.textRec('c').scale!
    expect(typeof capScale === 'number' && capScale > 0 && Math.abs(capScale - 1) > 0.1).toBe(true)
    const capWidthBefore = b.textRec('c').width

    const o = b.obj('p')
    const t = press(b.canvas, o)
    dragBy(b.canvas, t, 700, 100)
    releaseAt(b.canvas, t, 700 + 80, 100 + 80)
    await tick()

    const after = b.doc()
    const capAfter = b.textRec('c')
    expect(b.rec('p').frameId).toBeUndefined()
    expect(capAfter.captionOf).toBe('p')
    expect(Object.prototype.hasOwnProperty.call(capAfter, 'scale')).toBe(false)
    expect(capAfter.fontSize).toBe(roundPositive(14 * capScale, 2))
    expect(capAfter.width).toBe(roundPositive(capWidthBefore * capScale))

    b.editor.undo()
    expect(b.doc()).toEqual(before)
    expect(b.editor.getState().canUndo).toBe(false)

    b.editor.redo()
    expect(b.doc()).toEqual(after)
  })
})

// ---- R8: No arrange while a member or caption is edited; one arrange when the edit ends -----

describe('R8, Y47: typing in a Rows frame does not arrange until the edit ends', () => {
  it('R8: typing lines into a Rows text member moves or rescales nothing while editing, then arranges once when the edit ends', async () => {
    // 600-wide Rows frame (inside 568):
    // Row 0: p0 (wide, aspect 2) + p1 (sq, aspect 1) + p2 (sq, aspect 1) -> 360+12+180+12+180 = 744 >= 568
    // Row 1: n (1-line text, width 200, fontSize 20 -> h=25, aspect 8 -> closes row 1 at 1440 >= 568)
    //        Wait: use 4-line text (h=100, aspect 2) beside p3 (sq, aspect 1) so row 1 has 2 cards!
    // Row 2: p4 (wide, aspect 2) + p5 (sq, aspect 1)
    const f = F('R', 0, 0, 600, 700, { layout: 'rows' })
    const b = await board(
      [f],
      [
        img('p0', 0, 0, { frameId: 'R', assetId: 'a-wide' }),
        img('p1', 0, 0, { frameId: 'R', assetId: 'a-sq' }),
        img('p2', 0, 0, { frameId: 'R', assetId: 'a-sq' }),
        txt('n', 0, 0, 'L1\nL2\nL3\nL4', { frameId: 'R', fontSize: 20, width: 200 }),
        img('p3', 0, 0, { frameId: 'R', assetId: 'a-wide' }),
        img('p4', 0, 0, { frameId: 'R', assetId: 'a-wide' }),
        img('p5', 0, 0, { frameId: 'R', assetId: 'a-sq' }),
      ],
    )
    const before = b.doc()
    const scaleBefore = expectScale(b.textRec('n').scale, 'R8 member initial scale')
    const p3Before = b.rec('p3')
    const p4Before = b.rec('p4')
    const p5Before = b.rec('p5')

    startEditing(b.editor, b.obj('n'), 'end')
    insertText(b.editor, '\nLine 5\nLine 6\nLine 7\nLine 8')

    // While editing: nothing moved or changed scale, and no board undo step yet.
    expect(b.rec('p3')).toEqual(p3Before)
    expect(b.rec('p4')).toEqual(p4Before)
    expect(b.rec('p5')).toEqual(p5Before)
    expect(b.textRec('n').left).toBe(before.objects.find((o) => o.id === 'n')!.left)
    expect(b.textRec('n').top).toBe(before.objects.find((o) => o.id === 'n')!.top)
    expect(b.textRec('n').width).toBe(200)
    expect(b.textRec('n').scale).toBe(scaleBefore)
    expect(boardCanUndo(b.editor)).toBe(false)

    // Finishing the edit arranges the frame once for the taller shape (now 8 lines -> h=200 -> aspect 1 instead of 2!).
    b.finishEditing()
    const after = b.doc()
    expect(b.textRec('n').scale).not.toBeCloseTo(scaleBefore, 2)
    expect(b.rec('p4').top).not.toBeCloseTo(p4Before.top, 1)
    expect(b.editor.getState().canUndo).toBe(true)

    // One undo step puts back words, scale and every box.
    b.editor.undo()
    expect(b.doc()).toEqual(before)
    expect(b.editor.getState().canUndo).toBe(false)

    b.editor.redo()
    expect(b.doc()).toEqual(after)
  })

  it('R8: typing lines into a caption of a picture in a Rows frame does not arrange until the edit ends', async () => {
    const f = F('R', 0, 0, 600, 600, { layout: 'rows' })
    const b = await board(
      [f],
      [
        img('p1', 0, 0, { frameId: 'R', assetId: 'a-wide' }),
        txt('c1', 0, 0, 'Short caption', { frameId: 'R', captionOf: 'p1', fontSize: 14, width: 200 }),
        img('p2', 0, 0, { frameId: 'R', assetId: 'a-wide' }),
        img('p3', 0, 0, { frameId: 'R', assetId: 'a-sq' }),
      ],
    )
    const before = b.doc()
    const capScaleBefore = expectScale(b.textRec('c1').scale, 'R8 caption initial scale')
    const p2Before = b.rec('p2')
    const p3Before = b.rec('p3')

    startEditing(b.editor, b.obj('c1'), 'end')
    insertText(b.editor, '\nExtra line 2\nExtra line 3\nExtra line 4')

    // While editing: nothing in the frame moves or rescales.
    expect(b.rec('p2')).toEqual(p2Before)
    expect(b.rec('p3')).toEqual(p3Before)
    expect(b.textRec('c1').scale).toBe(capScaleBefore)
    expect(boardCanUndo(b.editor)).toBe(false)

    // Ending the edit arranges the frame for the taller pair in one step.
    b.finishEditing()
    expect(b.textRec('c1').scale).not.toBeCloseTo(capScaleBefore, 2)
    expect(b.editor.getState().canUndo).toBe(true)

    b.editor.undo()
    expect(b.doc()).toEqual(before)
    expect(b.editor.getState().canUndo).toBe(false)
  })

  it('R8, Y47: a new text started in a Rows frame floats while typing, joins as a scaled tile on finish, and leaves no trace when empty', async () => {
    const f = F('R', 0, 0, 600, 500, { layout: 'rows' })
    const b = await board(
      [f],
      [
        img('p1', 0, 0, { frameId: 'R', assetId: 'a-wide' }),
        img('p2', 0, 0, { frameId: 'R', assetId: 'a-wide' }),
      ],
    )
    const before = b.doc()
    const ids = () => new Set(b.canvas.objects.map((o) => idOf(o as never)))

    // Press Text tool inside the frame (below row 0).
    const known = ids()
    b.editor.setTool('text')
    pressCanvas(b.canvas, 80, 260)
    releaseCanvas(b.canvas, 80, 260)
    await tick()
    const made = b.canvas.objects.find((o) => isText(o as never) && !known.has(idOf(o as never)))!
    const madeId = idOf(made as never)!

    replaceText(b.editor, 'New tile\nSecond line')
    // While typing: not in the frame, no scale, nothing moved.
    expect(b.textRec(madeId).frameId).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(b.textRec(madeId), 'scale')).toBe(false)
    expect(b.rec('p1')).toEqual(before.objects[0])
    expect(b.rec('p2')).toEqual(before.objects[1])
    expect(boardCanUndo(b.editor)).toBe(false)

    // Finish edit: joins Rows frame as a scaled tile in one undo step.
    b.finishEditing()
    const joined = b.textRec(madeId)
    expect(joined.frameId).toBe('R')
    expect(typeof joined.scale === 'number' && joined.scale > 0).toBe(true)
    expect(b.editor.getState().canUndo).toBe(true)

    b.editor.undo()
    expect(b.doc()).toEqual(before)
    expect(b.editor.getState().canUndo).toBe(false)

    // Empty new text: leaves no trace and no undo step.
    b.editor.setTool('text')
    pressCanvas(b.canvas, 80, 260)
    releaseCanvas(b.canvas, 80, 260)
    await tick()
    b.finishEditing()
    await tick()
    expect(b.doc()).toEqual(before)
    expect(b.editor.getState().canUndo).toBe(false)
  })
})
