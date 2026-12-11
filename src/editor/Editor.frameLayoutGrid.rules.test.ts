/**
 * Step 8c-2 at the editor's methods, on the fake canvas (docs/agent-canvas-slice-8-plan.md,
 * rules E1 to E6, Y16, Y17, Y19, Y26, Y28, Y41, Y44, Y45, M3, M4, L3).
 * Written before the implementation; mirrors src/editor/Editor.frameLayout.rules.test.ts.
 * Real geometry and Fabric's real event order are proven in e2e/frameLayoutGrid.spec.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { captionGap } from '../model/captions.ts'
import { createEmptyDoc } from '../model/doc.ts'
import { LAYOUT_GAP, LAYOUT_PAD, columnWidth } from '../model/frameLayout.ts'
import type { BoardDoc, FrameRecord, ImageRecord, ObjectRecord, StoredAsset, TextRecord } from '../model/types.ts'
import { BoardConflictError } from '../persistence/boardStore.ts'
import { Editor } from './Editor.ts'
import type { EditorOptions } from './Editor.ts'
import { idOf } from './objects.ts'
import { canvasOf, dragBy, mouse, press, release, tick } from './testing/drive.ts'
import { ActiveSelection } from './testing/fakeFabric.ts'
import type { Canvas, FakeObject, FakeTransform } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, stubTextLayout } from './testing/fakes.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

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

let host: HTMLDivElement
const editors: Editor[] = []
const flush = () => vi.advanceTimersByTimeAsync(10_000)

function make(frames: FrameRecord[], objects: ObjectRecord[], options: EditorOptions = { measurer: new FakeCardMeasurer() }) {
  const doc: BoardDoc = { ...createEmptyDoc(), title: 'Grid layouts', frames, objects, viewport: { zoom: 1, panX: 0, panY: 0 } }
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
  const frame = (id: string) => doc().frames.find((f) => f.id === id)!
  const members = (frameId: string) => doc().objects.filter((o) => o.frameId === frameId && !(o.type === 'text' && o.captionOf))
  const select = (...ids: string[]) => {
    const objs = ids.map(obj)
    canvas.setActiveObject(objs.length === 1 ? objs[0]! : new ActiveSelection(objs))
    editor.getState()
  }
  return { editor, store, canvas, obj, doc, rec, frame, members, select }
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

// ---- E1 & E6: Turning Grid on from Freeform, guards, Duplicate empty ------------------------

describe('E1, E6, Y19, Y45: turning Grid on, guards and Duplicate empty', () => {
  it('E1, E6, Y16: chooseLayout("grid") puts cards in reading order into square cells in one undo step, and Undo restores Freeform', async () => {
    // 3 columns of 150 (width 506). Stored order [bot, right, left]; reading order [left, right, bot].
    const b = await board(
      [F('G', 0, 0, 506, 500)],
      [
        img('bot', 30, 320, { frameId: 'G', assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5 }),
        img('right', 280, 40, { frameId: 'G', assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5 }),
        img('left', 30, 40, { frameId: 'G', assetId: 'a-sq', scaleX: 0.5, scaleY: 0.5 }),
      ],
    )
    const before = b.doc()
    b.select('G')
    b.editor.chooseLayout('grid')

    expect(b.frame('G').layout).toBe('grid')
    expect(b.members('G').map((m) => m.id)).toEqual(['left', 'right', 'bot'])
    const cell = columnWidth(506, 3) // 150
    expect(b.rec('left')).toMatchObject({ left: LAYOUT_PAD, top: LAYOUT_PAD, scaleX: 1, scaleY: 1 })
    expect(b.rec('right')).toMatchObject({ left: LAYOUT_PAD + cell + LAYOUT_GAP, top: LAYOUT_PAD, scaleX: 1, scaleY: 1 })
    expect(b.rec('bot')).toMatchObject({ left: LAYOUT_PAD + 2 * (cell + LAYOUT_GAP), top: LAYOUT_PAD, scaleX: 1, scaleY: 1 })

    b.editor.undo()
    expect(b.doc()).toEqual(before)
    expect(b.editor.getState().canUndo).toBe(false)
  })

  it('E1, Y19: chooseLayout("grid") and changeColumns respect locked, read-only, mid-gesture and mid-crop guards', async () => {
    // Locked Grid frame: changeColumns does nothing.
    const locked = await board(
      [F('G', 0, 0, 668, 500, { layout: 'grid', columns: 3, locked: true })],
      [img('a', 0, 0, { frameId: 'G' })],
    )
    locked.editor.selectLayer('G')
    locked.editor.changeColumns(1)
    locked.editor.chooseLayout(null)
    expect(locked.frame('G')).toMatchObject({ layout: 'grid', columns: 3 })
    expect(locked.editor.getState().canUndo).toBe(false)
    editors.splice(0).forEach((e) => e.dispose())

    // Read-only board: changeColumns and chooseLayout do nothing.
    const ro = await board(
      [F('G', 0, 0, 668, 500, { layout: 'grid', columns: 3 })],
      [img('a', 0, 0, { frameId: 'G' })],
    )
    ro.store.saveError = new BoardConflictError()
    ro.editor.setTitle('conflict')
    await flush()
    expect(ro.editor.getState().readOnly).not.toBeNull()
    ro.select('G')
    ro.editor.changeColumns(1)
    ro.editor.chooseLayout('column')
    expect(ro.frame('G')).toMatchObject({ layout: 'grid', columns: 3 })
    editors.splice(0).forEach((e) => e.dispose())

    // Mid-gesture and mid-crop: chooseLayout("grid") does nothing.
    const g = await board([F('G', 0, 0, 506, 500)], [img('a', 40, 40, { frameId: 'G' })])
    g.select('G')
    const t = press(g.canvas, g.obj('G'))
    g.editor.chooseLayout('grid')
    release(g.canvas, t)
    await tick()
    expect(g.frame('G').layout).toBeUndefined()
    expect(g.editor.getState().canUndo).toBe(false)

    g.select('a')
    g.editor.startCrop()
    selectRaw(g.canvas, g.obj('G'))
    g.editor.chooseLayout('grid')
    expect(g.frame('G').layout).toBeUndefined()
    expect(g.editor.getState().canUndo).toBe(false)
  })

  it('E1, Y45: Duplicate empty on a Grid frame keeps layout: "grid" and columns', async () => {
    const b = await board(
      [F('G', 0, 0, 668, 400, { layout: 'grid', columns: 4 })],
      [img('a', 0, 0, { frameId: 'G' })],
    )
    b.select('G')
    b.editor.duplicateFrameEmpty()
    const copy = b.doc().frames[1]!
    expect(copy).toMatchObject({ layout: 'grid', columns: 4, width: 668, height: 400 })
    expect(b.members(copy.id)).toEqual([])
  })
})

// ---- E2: Columns stepper on Grid and untouched remembered masonry columns -------------------

describe('E2: changeColumns works for Grid and leaves remembered masonry columns untouched', () => {
  it('E2, Y41, L3: changeColumns raises and lowers columns on a Grid frame, respects canMore on narrow frames, and is one undo step each', async () => {
    // 668 wide fits 4 cols of 150 (4*150 + 3*12 + 32 = 668), fits 5 cols? 5*120 + 4*12 + 32 = 680 > 668 -> max 4!
    const b = await board(
      [F('G', 0, 0, 668, 600, { layout: 'grid', columns: 3 })],
      [
        img('a', 0, 0, { frameId: 'G', assetId: 'a-sq' }),
        img('b', 0, 0, { frameId: 'G', assetId: 'a-sq' }),
        img('c', 0, 0, { frameId: 'G', assetId: 'a-sq' }),
        img('d', 0, 0, { frameId: 'G', assetId: 'a-sq' }),
      ],
    )
    b.select('G')
    expect(b.editor.getState().selection?.frameLayout).toEqual({
      layout: 'grid',
      columns: 3,
      canFewer: true,
      canMore: true,
    })

    // Raise 3 -> 4: all four cards sit in row 0 at 150 x 150, one undo step; canMore becomes false (5 does not fit).
    b.editor.changeColumns(1)
    expect(b.frame('G').columns).toBe(4)
    expect(b.editor.getState().selection?.frameLayout).toEqual({
      layout: 'grid',
      columns: 4,
      canFewer: true,
      canMore: false,
    })
    const cell4 = columnWidth(668, 4) // 150
    expect(b.rec('d').top).toBeCloseTo(LAYOUT_PAD, 1)
    expect(b.rec('d').left).toBeCloseTo(LAYOUT_PAD + 3 * (cell4 + LAYOUT_GAP), 1)

    // Trying to raise past what fits is a no-op.
    b.editor.changeColumns(1)
    expect(b.frame('G').columns).toBe(4)

    // Lower 4 -> 2 (two steps): d wraps to row 1 col 1.
    b.editor.changeColumns(-1)
    b.editor.changeColumns(-1)
    expect(b.frame('G').columns).toBe(2)
    const cell2 = columnWidth(668, 2) // 312
    expect(b.rec('d').top).toBeCloseTo(LAYOUT_PAD + cell2 + LAYOUT_GAP, 1)

    // Undo restores 3 columns in one step.
    b.editor.undo()
    expect(b.frame('G').columns).toBe(3)
  })

  it('E2, M3, M4: changing columns in Grid touches no remembered masonry column; returning to Masonry deals out-of-range columns and keeps in-range ones', async () => {
    // 668 wide fits 4 columns. Start in Masonry with 4 columns and pinned columns [3, 1, 0].
    const b = await board(
      [F('F', 0, 0, 668, 600, { layout: 'masonry', columns: 4 })],
      [
        img('a', 0, 0, { frameId: 'F', assetId: 'a-sq', column: 3 }),
        img('b', 0, 0, { frameId: 'F', assetId: 'a-sq', column: 1 }),
        img('c', 0, 0, { frameId: 'F', assetId: 'a-sq', column: 0 }),
      ],
    )
    expect(b.members('F').map((m) => m.column)).toEqual([3, 1, 0])

    // Switch to Grid and lower columns 4 -> 3 -> 2: remembered columns must stay [3, 1, 0]!
    b.select('F')
    b.editor.chooseLayout('grid')
    expect(b.frame('F').layout).toBe('grid')
    expect(b.members('F').map((m) => m.column)).toEqual([3, 1, 0])

    b.editor.changeColumns(-1)
    expect(b.frame('F').columns).toBe(3)
    expect(b.members('F').map((m) => m.column)).toEqual([3, 1, 0])

    b.editor.changeColumns(-1)
    expect(b.frame('F').columns).toBe(2)
    expect(b.members('F').map((m) => m.column)).toEqual([3, 1, 0])

    // Switch back to Masonry (now with 2 columns):
    // - 'a' remembered column 3 (out of range for 2 columns) -> dealt to column 0 (shortest, leftmost)
    // - 'b' remembered column 1 (still in range) -> stays in column 1!
    // - 'c' remembered column 0 (still in range) -> stays in column 0 (under 'a')!
    b.editor.chooseLayout('masonry')
    expect(b.frame('F').layout).toBe('masonry')
    expect(b.rec('a').column).toBe(0)
    expect(b.rec('b').column).toBe(1)
    expect(b.rec('c').column).toBe(0)
    expect(b.rec('c').top).toBeGreaterThan(b.rec('a').top)
  })
})

// ---- E3 & E4: Measuring text (`flows`), pictures in square cells, and side captions ---------

describe('E3, E4: grid measuring on records (flows, square cells, side captions)', () => {
  it('E3: a short note beside a tall note sits at the top of its cell (flows), while a portrait picture is fitted to cell height and centred across its slot and down the stretched row', async () => {
    // Frame 506 wide -> 3 cols of 150.
    // Under FakeCardMeasurer: 1 line at fontSize 20 = 25px; 10 lines at fontSize 20 = 250px (> cell 150).
    // Portrait 'pic' is 100 x 300 -> fitted inside 150 x 150 -> scale 0.5 -> 50 x 150,
    // centred across col 2 (left = 16 + 2*162 + (150 - 50)/2 = 390) and down row 0 (top = 16 + (250 - 150)/2 = 66).
    const b = await board(
      [F('G', 0, 0, 506, 600, { layout: 'grid', columns: 3 })],
      [
        txt('short', 0, 0, 'Short', { frameId: 'G', fontSize: 20 }),
        txt('tall', 0, 0, Array.from({ length: 10 }, (_, i) => `Line ${i + 1}`).join('\n'), { frameId: 'G', fontSize: 20 }),
        img('pic', 0, 0, { frameId: 'G', assetId: 'a-tall' }),
        img('row1', 0, 0, { frameId: 'G', assetId: 'a-sq' }),
      ],
    )
    const cell = columnWidth(506, 3) // 150
    const rowHeight = 250

    const shortRec = b.rec('short') as TextRecord
    const tallRec = b.rec('tall') as TextRecord
    const picRec = b.rec('pic') as ImageRecord
    const row1Rec = b.rec('row1') as ImageRecord

    // Short note sits at the TOP of its cell (not vertically centred in the 250px row!), at slot width.
    expect(shortRec.width).toBeCloseTo(cell, 1)
    expect(shortRec.left).toBeCloseTo(LAYOUT_PAD, 1)
    expect(shortRec.top).toBeCloseTo(LAYOUT_PAD, 1)

    // Tall note stretches the row.
    expect(tallRec.width).toBeCloseTo(cell, 1)
    expect(tallRec.left).toBeCloseTo(LAYOUT_PAD + cell + LAYOUT_GAP, 1)
    expect(tallRec.top).toBeCloseTo(LAYOUT_PAD, 1)

    // Portrait picture fitted to cell height (150), NOT stretched to 250, centred horizontally and vertically.
    expect(picRec.scaleX).toBeCloseTo(0.5, 4)
    expect(picRec.scaleY).toBeCloseTo(0.5, 4)
    expect(picRec.left).toBeCloseTo(LAYOUT_PAD + 2 * (cell + LAYOUT_GAP) + (cell - 50) / 2, 1)
    expect(picRec.top).toBeCloseTo(LAYOUT_PAD + (rowHeight - cell) / 2, 1)

    // Row 1 starts one gap below the stretched row.
    expect(row1Rec.left).toBeCloseTo(LAYOUT_PAD, 1)
    expect(row1Rec.top).toBeCloseTo(LAYOUT_PAD + rowHeight + LAYOUT_GAP, 1)
  })

  it('E4: a tall portrait with a caption beside it is brought down to the cell side, the caption takes the rest of the slot width, and arranging again changes nothing', async () => {
    // 3 cols of 150. Tall portrait (100 x 300) with caption on its right (fontSize 14 -> gap = captionGap(14) = 6).
    // Under Y46 alone, picture+caption narrowed proportionally would leave picture height > 150.
    // Under E4: picture height = 150 -> picture width = 50 (scale 0.5); caption width = 150 - 6 - 50 = 94.
    const gap = captionGap(14)
    const b = await board(
      [F('G', 0, 0, 506, 500, { layout: 'grid', columns: 3 })],
      [
        img('pic', 0, 0, { frameId: 'G', assetId: 'a-tall', scaleX: 1, scaleY: 1 }),
        txt('cap', 0, 0, 'Side note', { frameId: 'G', captionOf: 'pic', captionSide: 'right', fontSize: 14, width: 50 }),
        img('next', 0, 0, { frameId: 'G', assetId: 'a-sq' }),
      ],
    )
    const cell = columnWidth(506, 3) // 150
    const first = b.doc()
    const pic = b.rec('pic') as ImageRecord
    const cap = b.rec('cap') as TextRecord

    const picW = 100 * pic.scaleX
    const picH = 300 * pic.scaleY
    expect(picH).toBeCloseTo(cell, 1)
    expect(picW + gap + cap.width).toBeCloseTo(cell, 1)
    expect(pic.left).toBeCloseTo(LAYOUT_PAD, 1)
    expect(cap.left).toBeCloseTo(pic.left + picW + gap, 1)
    expect(cap.top).toBeCloseTo(pic.top, 1)

    // Arranging again changes nothing (Y14).
    ;(b.editor as unknown as { commit: () => void }).commit()
    expect(b.doc()).toEqual(first)
    expect(b.editor.getState().canUndo).toBe(false)
  })
})

// ---- E5: Dropping back where a card was changes nothing -------------------------------------

describe('E5: dropping a card back where it was in a Grid frame makes no step and does not mark the board changed', () => {
  it('E5: nudging a note, a square picture, a portrait narrower than its cell, or a captioned picture back onto its place makes no undo step and no save', async () => {
    const b = await board(
      [F('G', 0, 0, 506, 600, { layout: 'grid', columns: 3 })],
      [
        txt('note', 0, 0, 'A note', { frameId: 'G' }),
        img('sq', 0, 0, { frameId: 'G', assetId: 'a-sq' }),
        img('tall', 0, 0, { frameId: 'G', assetId: 'a-tall' }),
        img('capImg', 0, 0, { frameId: 'G', assetId: 'a-sq' }),
        txt('cap', 0, 0, 'Underneath', { frameId: 'G', captionOf: 'capImg', fontSize: 14, width: 150 }),
      ],
    )
    const cell = columnWidth(506, 3) // 150
    // Confirm the board actually arranged as a Grid before testing drops (otherwise a no-op drag would pass trivially).
    expect((b.rec('tall') as ImageRecord).scaleY).toBeCloseTo(cell / 300, 3)
    const before = b.doc()

    for (const id of ['note', 'sq', 'tall', 'capImg'] as const) {
      const o = b.obj(id)
      const cx = o.left + (o.width * o.scaleX) / 2
      const cy = o.top + (o.height * o.scaleY) / 2
      const t = press(b.canvas, o)
      dragBy(b.canvas, t, 4, 3)
      releaseAt(b.canvas, t, cx + 4, cy + 3)
      await tick()
      expect(b.doc(), `drop back ${id}`).toEqual(before)
      expect(b.editor.getState().canUndo, `no undo for ${id}`).toBe(false)
    }

    await flush()
    expect(b.store.saves).toHaveLength(0)

    // Real reorder: drag capImg onto the left half of note -> capImg becomes first in one undo step.
    const note = b.obj('note')
    const t = press(b.canvas, b.obj('capImg'))
    dragBy(b.canvas, t, note.left + 10 - b.obj('capImg').left, note.top + 10 - b.obj('capImg').top)
    releaseAt(b.canvas, t, note.left + 10, note.top + 10)
    await tick()
    expect(b.members('G').map((m) => m.id)).toEqual(['capImg', 'note', 'sq', 'tall'])
    expect(b.editor.getState().canUndo).toBe(true)
  })
})

// ---- E6: Arrivals without a point go last ---------------------------------------------------

describe('E6: arrivals without a point go last in a Grid frame', () => {
  it('E6: pasting with no pointer over the board puts the copy last in the Grid frame even when the view centre lies over the first card', async () => {
    // In jsdom host is 0x0 -> canvas is 1x1 -> viewCenterScene() is (0.5, 0.5).
    // Placing G at (-40, -40) puts cell 0 (a) at (-24..126, -24..126), so (0.5, 0.5) is directly over the left half of 'a'!
    const b = await board(
      [F('G', -40, -40, 506, 500, { layout: 'grid', columns: 3 })],
      [
        img('a', 0, 0, { frameId: 'G', assetId: 'a-sq' }),
        img('b', 0, 0, { frameId: 'G', assetId: 'a-sq' }),
        img('c', 0, 0, { frameId: 'G', assetId: 'a-sq' }),
        img('loose', 600, 100, { assetId: 'a-wide', scaleX: 0.5, scaleY: 0.5 }),
      ],
    )
    const cell = columnWidth(506, 3) // 150
    // Confirm grid arranged before pasting.
    expect(b.rec('a').left).toBeCloseTo(-40 + LAYOUT_PAD, 1)
    expect(b.rec('b').left).toBeCloseTo(-40 + LAYOUT_PAD + cell + LAYOUT_GAP, 1)

    // Copy 'loose' and paste with NO pointer over host (this.pointer is null).
    b.select('loose')
    const data = clipEvent('copy', new Map())
    clipEvent('paste', data)

    const members = b.members('G')
    expect(members.map((m) => m.id).slice(0, 3)).toEqual(['a', 'b', 'c'])
    expect(members).toHaveLength(4)
    const pasted = members[3]!
    // Goes last -> row 1, col 0!
    expect(pasted.left).toBeCloseTo(-40 + LAYOUT_PAD, 1)
    expect(pasted.top).toBeCloseTo(-40 + LAYOUT_PAD + cell + LAYOUT_GAP + (cell - cell / 2) / 2, 1)
  })
})

// ---- Y17 & Y28 for a Grid frame -------------------------------------------------------------

describe('Y17, Y28, Y44: turning Grid off, deleting a member, and deleting the Grid frame', () => {
  it('Y17, M3, Z1: turning Grid off leaves every card where it stood, removes remembered columns, keeps frame.columns, one undo step', async () => {
    const b = await board(
      [F('G', 20, 30, 506, 500, { layout: 'grid', columns: 3 })],
      [
        img('a', 0, 0, { frameId: 'G', assetId: 'a-tall', column: 2 }),
        img('b', 0, 0, { frameId: 'G', assetId: 'a-wide', span: 2 }),
      ],
    )
    const cell = columnWidth(506, 3) // 150
    expect((b.rec('a') as ImageRecord).scaleY).toBeCloseTo(cell / 300, 3)
    const arrangedA = b.rec('a')
    const arrangedB = b.rec('b')

    b.select('G')
    b.editor.chooseLayout(null)

    expect(b.frame('G').layout).toBeUndefined()
    expect(b.frame('G').columns).toBe(3)
    expect(b.rec('a')).toMatchObject({ left: arrangedA.left, top: arrangedA.top, scaleX: (arrangedA as ImageRecord).scaleX, scaleY: (arrangedA as ImageRecord).scaleY })
    expect(b.rec('a').column).toBeUndefined()
    expect(b.rec('b')).toMatchObject({ left: arrangedB.left, top: arrangedB.top, span: 2 })
    expect(b.editor.getState().canUndo).toBe(true)

    b.editor.undo()
    expect(b.frame('G').layout).toBe('grid')
    expect(b.rec('a').column).toBe(2)
  })

  it('Y28, Y44: deleting a member closes up the grid; deleting the Grid frame leaves cards where they were, loose, with span and column stripped', async () => {
    const b = await board(
      [F('G', 0, 0, 506, 500, { layout: 'grid', columns: 3 })],
      [
        img('a', 0, 0, { frameId: 'G', assetId: 'a-sq', column: 2 }),
        img('b', 0, 0, { frameId: 'G', assetId: 'a-sq', span: 2 }),
        img('c', 0, 0, { frameId: 'G', assetId: 'a-tall' }),
      ],
    )
    const cell = columnWidth(506, 3) // 150
    // Confirm arranged: a in col 0, b (span 2) in cols 1-2, c in row 1 col 0.
    expect(b.rec('b').left).toBeCloseTo(LAYOUT_PAD + cell + LAYOUT_GAP + (2 * cell + LAYOUT_GAP - cell) / 2, 1)
    expect(b.rec('c').top).toBeCloseTo(LAYOUT_PAD + cell + LAYOUT_GAP, 1)

    // Delete 'a': 'b' moves up to cols 0-1, 'c' moves up to row 0 col 2!
    b.select('a')
    b.editor.deleteSelection()
    expect(b.members('G').map((m) => m.id)).toEqual(['b', 'c'])
    expect(b.rec('c').top).toBeCloseTo(LAYOUT_PAD, 1)

    const bBeforeFrameDel = b.rec('b')
    const cBeforeFrameDel = b.rec('c')

    // Delete the Grid frame: 'b' and 'c' stay at their exact positions, loose, with span and column removed.
    b.select('G')
    b.editor.deleteSelection()
    expect(b.doc().frames).toEqual([])
    expect(b.rec('b').frameId).toBeUndefined()
    expect(b.rec('b').span).toBeUndefined()
    expect(b.rec('b').column).toBeUndefined()
    expect(b.rec('b').left).toBeCloseTo(bBeforeFrameDel.left, 1)
    expect(b.rec('b').top).toBeCloseTo(bBeforeFrameDel.top, 1)
    expect(b.rec('c').frameId).toBeUndefined()
    expect(b.rec('c').left).toBeCloseTo(cBeforeFrameDel.left, 1)
    expect(b.rec('c').top).toBeCloseTo(cBeforeFrameDel.top, 1)
  })
})
