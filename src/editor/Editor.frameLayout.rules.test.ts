import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import { columnWidth, dropAt, LAYOUT_GAP, LAYOUT_PAD } from '../model/frameLayout.ts'
import type * as FrameLayoutModule from '../model/frameLayout.ts'
import type { BoardDoc, FrameRecord, ImageRecord, ObjectRecord, Scene, StoredAsset, TextRecord } from '../model/types.ts'
import { BoardConflictError } from '../persistence/boardStore.ts'
import { Editor } from './Editor.ts'
import type { EditorOptions } from './Editor.ts'
import { idOf, isText, setFrameLayout, textDataOf } from './objects.ts'
import { canvasOf, dragBy, mouse, press, pressCanvas, release, releaseCanvas, tick } from './testing/drive.ts'
import { ActiveSelection } from './testing/fakeFabric.ts'
import type { Canvas, FakeObject, FakeTransform } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, stubTextLayout } from './testing/fakes.ts'
import { insertText, replaceText, selectText, startEditing, textAdapterOf } from './testing/editing.ts'
import { FakeNoteApi, VaultSpyStore } from './Editor.proposals.testkit.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))
// The real engine, watched: one test makes `dropAt` also return an `order` (rule Y26, last sentence).
vi.mock('../model/frameLayout.ts', async (importOriginal) => {
  const real = await importOriginal<typeof FrameLayoutModule>()
  return { ...real, dropAt: vi.fn(real.dropAt) }
})

/**
 * Step 8b at the editor's methods, on the fake canvas (docs/agent-canvas-slice-8-plan.md): the
 * Columns readout (Y41), a text started inside a layout frame (Y47, which replaced Y42's timing), loose
 * items and the fields they carry (Y44), Duplicate empty (Y45), the layout control's guards (Y19), a
 * late font load (Y31), a drop that changes no place (Y26), and Undo, Redo and a cancelled gesture
 * arranging again (Y48, which replaced the last sentence of Y32). Real geometry and Fabric's own event
 * order are proven in e2e/frameLayout.spec.ts.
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

describe('Y47: a text started inside a layout frame joins it when its first edit ends', () => {
  type Board = Awaited<ReturnType<typeof board>>
  // Column: 300 wide, photos of 268 × 134. Masonry: 452 wide, three columns of 132, photos of 132 × 66.
  const frameFor = (layout: 'column' | 'masonry') => F('L', 0, 0, layout === 'column' ? 300 : 452, 800, { layout, ...(layout === 'masonry' && { columns: 3 }) })
  const slotFor = (layout: 'column' | 'masonry') => (layout === 'column' ? 300 - 2 * LAYOUT_PAD : columnWidth(452, 3))
  const cardsFor = (layout: 'column' | 'masonry') => [img('a', 0, 0, { frameId: 'L', ...(layout === 'masonry' && { column: 0 }) }), img('b', 0, 0, { frameId: 'L', ...(layout === 'masonry' && { column: 0 }) })]
  const ids = (b: Board) => b.canvas.objects.map((o) => idOf(o as never))
  const bottomOf = (b: Board, id: string) => b.rec(id).top + 100 * ((b.rec(id) as ImageRecord).scaleY ?? 1)
  const words = (made: FakeObject) => (textDataOf(made as never) as TextRecord).text

  /** A press of the Text tool at a scene point; the new text, being typed into. */
  const pressText = async (b: Board, x: number, y: number) => {
    const known = new Set(ids(b))
    b.editor.setTool('text')
    pressCanvas(b.canvas, x, y)
    releaseCanvas(b.canvas, x, y)
    await tick()
    const made = b.canvas.objects.find((o) => isText(o as never) && !known.has(idOf(o as never)))
    if (!made) throw new Error('no new text')
    expect(b.editor.getState().editingText).toBe(true)
    return made
  }

  for (const layout of ['column', 'masonry'] as const) {
    it(`${layout}: points 1 to 3, between two cards: drawn as on the open canvas and in no frame while typed into, then it joins there as one undo step`, async () => {
      const b = await board([frameFor(layout)], cardsFor(layout))
      // The open canvas first: the same press far from every frame, left empty.
      const open = await pressText(b, 1000, 1000)
      const ref = { dx: 1000 - open.left, dy: 1000 - open.top, width: open.width }
      b.finishEditing()
      await tick()
      const before = b.doc()
      const order = ids(b)
      const aBottom = bottomOf(b, 'a')
      const bTop = b.rec('b').top
      expect(bTop).toBe(aBottom + LAYOUT_GAP)

      const made = await pressText(b, 40, aBottom + 4)
      const id = idOf(made as never)!
      // Point 1: the same box at the same place as on the open canvas.
      expect(made.left).toBe(40 - ref.dx)
      expect(made.top).toBe(aBottom + 4 - ref.dy)
      expect(made.width).toBe(ref.width)
      // Point 2: in no frame, and nothing moves or changes size for it, whatever is typed.
      replaceText(b.editor, 'A note between\nwith a second line\nand a third')
      expect(b.rec(id).frameId).toBeUndefined()
      expect(b.rec(id).column).toBeUndefined()
      expect(made.width).toBe(ref.width)
      expect(b.rec('b')).toEqual(before.objects.find((o) => o.id === 'b'))
      expect(b.obj('b').top).toBe(bTop)
      expect(b.history().canUndo).toBe(false) // the board's history: while typing, Undo steps the edit's own

      // Point 3: the edit ends with words: it joins after a, at the frame's width, and b makes room.
      b.finishEditing()
      const after = b.doc()
      const t = b.rec(id) as TextRecord
      expect(t.frameId).toBe('L')
      if (layout === 'masonry') expect(t.column).toBe(0)
      expect(after.objects.filter((o) => o.frameId === 'L').map((o) => o.id)).toEqual(['a', id, 'b'])
      expect(t.width).toBe(slotFor(layout))
      expect(t.left).toBe(LAYOUT_PAD)
      expect(t.top).toBe(aBottom + LAYOUT_GAP)
      expect(b.rec('b').top).toBeGreaterThan(t.top + 3 * 25)
      expect(b.history().current).toEqual(b.snapshot())
      // One undo step, the only one: Undo takes the text away and closes the room, Redo brings both back.
      b.editor.undo()
      expect(b.doc()).toEqual(before)
      expect(ids(b)).toEqual(order)
      expect(b.editor.getState().canUndo).toBe(false)
      b.editor.redo()
      expect(b.doc()).toEqual(after)
    })

    it(`${layout}: point 3, pressed below the last card: it joins at the end`, async () => {
      const b = await board([frameFor(layout)], cardsFor(layout))
      const bBottom = bottomOf(b, 'b')
      const made = await pressText(b, 40, bBottom + 40)
      replaceText(b.editor, 'At the end')
      b.finishEditing()
      const id = idOf(made as never)!
      expect(b.doc().objects.filter((o) => o.frameId === 'L').map((o) => o.id)).toEqual(['a', 'b', id])
      expect(b.rec(id).top).toBe(bBottom + LAYOUT_GAP)
    })
  }

  // Point 4, each way an edit ends with nothing in it.
  const escape = (b: Board) => textAdapterOf(b.editor).editedRoot()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  const endings: Array<[string, (b: Board) => void]> = [
    ['a click elsewhere', (b) => b.finishEditing()],
    ['Esc', escape],
    ['another tool', (b) => b.editor.setTool('frame')],
  ]
  for (const layout of ['column', 'masonry'] as const) {
    for (const [how, end] of endings) {
      it(`${layout}: point 4, left empty by ${how}: no card, no undo step, the same stacking order, nothing saved`, async () => {
        // A card made after the frame's cards stands between them and the new text in the stacking order.
        const b = await board([frameFor(layout)], [...cardsFor(layout), txt('later', 900, 40, 'Made later')])
        const before = b.doc()
        const order = ids(b)
        await pressText(b, 40, bottomOf(b, 'a') + 4)
        end(b)
        await tick()
        await flush()
        expect(b.editor.getState().editingText).toBe(false)
        expect(b.doc()).toEqual(before)
        expect(ids(b)).toEqual(order)
        expect(b.editor.getState().canUndo).toBe(false)
        expect(b.store.saves).toHaveLength(0)
      })
    }

    it(`${layout}: points 4 and 6, typed, saved while typed, then undone back to nothing inside the edit and left`, async () => {
      const b = await board([frameFor(layout)], [...cardsFor(layout), txt('later', 900, 40, 'Made later')])
      const before = b.doc()
      const order = ids(b)
      const made = await pressText(b, 40, bottomOf(b, 'a') + 4)
      const id = idOf(made as never)!
      insertText(b.editor, 'Gone soon')
      await flush()
      // Point 6: a save made while typing stores what it stores on the open canvas: the text loose where it was pressed, the cards unmoved.
      const whileTyping = b.store.saves.at(-1)!.doc
      expect(whileTyping.objects.find((o) => o.id === id)).toMatchObject({ left: made.left, top: made.top })
      expect(whileTyping.objects.find((o) => o.id === id)!.frameId).toBeUndefined()
      for (const card of ['a', 'b', 'later']) expect(whileTyping.objects.find((o) => o.id === card)).toMatchObject({ left: b.rec(card).left, top: b.rec(card).top })
      // Undo inside the edit, back to nothing, then the edit is left.
      for (let i = 0; i < 20 && words(made) !== ''; i++) b.editor.undo()
      expect(words(made)).toBe('')
      b.finishEditing()
      await tick()
      await flush()
      expect(b.doc()).toEqual(before)
      expect(ids(b)).toEqual(order)
      expect(b.editor.getState().canUndo).toBe(false)
      const saved = b.store.saves.at(-1)!.doc
      expect(saved.objects.map((o) => o.id)).toEqual(before.objects.map((o) => o.id))
      for (const card of ['a', 'b', 'later']) expect(saved.objects.find((o) => o.id === card)).toMatchObject({ left: b.rec(card).left, top: b.rec(card).top })
    })
  }

  it('point 5: near the right edge of a narrow masonry frame, its box mostly outside: it joins the frame it was pressed in', async () => {
    // 200 wide: one column of 168 shows. The default box from a press at x 150 has its middle well outside the frame.
    const b = await board([F('M', 0, 0, 200, 500, { layout: 'masonry' })])
    const made = await pressText(b, 150, 60)
    expect(made.left + made.width / 2).toBeGreaterThan(200)
    replaceText(b.editor, 'Hook in the second verse')
    const id = idOf(made as never)!
    expect(b.rec(id).frameId).toBeUndefined()
    b.finishEditing()
    expect(b.rec(id)).toMatchObject({ frameId: 'M', width: 200 - 2 * LAYOUT_PAD, left: LAYOUT_PAD, top: LAYOUT_PAD })
  })

  it('point 5: typed until its middle lies below the reach of the frame it was pressed in, it still joins that frame', async () => {
    // L runs from y 0 to 120; its one photo (268 × 134) runs to 150, so its reach runs to 166.
    const b = await board([F('L', 0, 0, 300, 120, { layout: 'column' })], [img('a', 0, 0, { frameId: 'L' })])
    const made = await pressText(b, 40, 155)
    replaceText(b.editor, 'line\n'.repeat(20) + 'line')
    expect(made.top + made.height / 2).toBeGreaterThan(166 + 100)
    b.finishEditing()
    expect(b.rec(idOf(made as never)!)).toMatchObject({ frameId: 'L', top: LAYOUT_PAD + 134 + LAYOUT_GAP })
  })

  it('point 5: when the frame is no longer a layout frame as the edit ends, the text is owned as any new text is', async () => {
    const b = await board([F('L', 0, 0, 300, 600, { layout: 'column' })], [img('a', 0, 0, { frameId: 'L' })])
    const made = await pressText(b, 40, 300)
    replaceText(b.editor, 'Stays where it is')
    const at = { left: made.left, top: made.top }
    setFrameLayout(b.obj('L') as never, undefined) // no person can do this mid-edit: the frame is freeform as the edit ends
    b.finishEditing()
    expect(b.rec(idOf(made as never)!)).toMatchObject({ frameId: 'L', ...at })
  })

  it('point 7: a text started in a freeform frame belongs to it from the press, as before', async () => {
    const b = await board([F('R', 0, 0, 600, 600)], [img('a', 40, 40, { frameId: 'R' })])
    const made = await pressText(b, 300, 300)
    replaceText(b.editor, 'Free note')
    expect(b.rec(idOf(made as never)!).frameId).toBe('R')
  })

  // Rule Y47.9: nothing done during a new text's first edit makes an undo step of its own. Every command the
  // panel and the keyboard offer on a text being edited, whichever path it takes (the edit's session, or a step).
  const duringEdit: Array<[string, (b: Board) => void]> = [
    ['Font size', (b) => b.editor.setFontSize(36)],
    ['Font', (b) => b.editor.setTextFont('serif')],
    ['Heading', (b) => b.editor.setHeading(1)],
    ['Bold', (b) => b.editor.toggleMark('bold')],
    ['Inline code', (b) => b.editor.toggleCode()],
    ['a list', (b) => b.editor.toggleTextBlock('bulletList')],
    ['a divider', (b) => b.editor.insertTextDivider()],
    ['Alignment', (b) => b.editor.setTextAlign('center')],
    ['Colour', (b) => b.editor.setTextColor('#b03a2e')],
    ['Paper', (b) => b.editor.setTextPaper(true)],
    ['a link to a frame', (b) => {
      selectText(b.editor, 0, 5)
      b.editor.setTextLink('L')
      selectText(b.editor, 6)
    }],
  ]
  /** Starts a text between the two cards of a frame, types, runs `command`, types more and leaves it. */
  const typeWith = async (layout: 'column' | 'masonry', command?: (b: Board) => void) => {
    const b = await board([frameFor(layout)], cardsFor(layout))
    const before = b.doc()
    const made = await pressText(b, 40, bottomOf(b, 'a') + 4)
    const id = idOf(made as never)!
    insertText(b.editor, 'Night ')
    command?.(b)
    insertText(b.editor, 'prints')
    expect(b.history().canUndo).toBe(false) // nothing recorded while it is typed into
    b.finishEditing()
    await flush()
    const record: Partial<TextRecord> = { ...(b.rec(id) as TextRecord) }
    delete record.id // ids differ from board to board
    return { b, before, id, after: b.doc(), made: record }
  }
  for (const layout of ['column', 'masonry'] as const) {
    for (const [what, command] of duringEdit) {
      it(`${layout}: Y47.9, ${what} changed while a new text is typed: one undo step, the change included`, async () => {
        const plain = await typeWith(layout)
        const { b, before, id, after, made } = await typeWith(layout, command)
        expect(made).not.toEqual(plain.made) // the command did something
        expect(after.objects.find((o) => o.id === id)!.frameId).toBe('L')
        expect(after.objects.filter((o) => o.frameId === 'L').map((o) => o.id)).toEqual(['a', id, 'b'])
        b.editor.undo()
        expect(b.doc()).toEqual(before)
        expect(b.editor.getState().canUndo).toBe(false)
        b.editor.redo()
        expect(b.doc()).toEqual(after)
        expect(b.editor.getState().canRedo).toBe(false)
      })
    }
  }

  // Y47.9 changes nothing elsewhere: on the open canvas and in a freeform frame a font size changed while a new
  // text is typed into still makes everything up to that point an undo step of its own (README, "Undo after you leave").
  for (const where of ['the open canvas', 'a freeform frame'] as const) {
    it(`Y47.9 leaves ${where} as it was: type, change the size, type more, Esc makes two undo steps`, async () => {
      const b = await board([F('R', 600, 0, 600, 600)])
      const before = b.doc()
      const made = await pressText(b, where === 'the open canvas' ? 100 : 700, 100)
      const id = idOf(made as never)!
      insertText(b.editor, 'Night ')
      b.editor.setFontSize(36)
      expect(b.history().canUndo).toBe(true) // the size change made a step at once
      insertText(b.editor, 'prints')
      escape(b)
      await tick()
      expect(b.rec(id)).toMatchObject({ fontSize: 36, text: 'Night prints', ...(where === 'a freeform frame' && { frameId: 'R' }) })
      b.editor.undo()
      expect(b.rec(id)).toMatchObject({ fontSize: 36, text: 'Night ' })
      b.editor.undo()
      expect(b.doc()).toEqual(before)
      expect(b.editor.getState().canUndo).toBe(false)
    })
  }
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

describe('Y48: after Undo, Redo and a cancelled gesture, layout frames are arranged again', () => {
  it('points 1 to 4: an arranged step comes back to the last bit; a step stored unarranged is arranged after Undo and after Redo, with no step of its own and the redo steps kept', async () => {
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

    // A step stored unarranged (as no step can be, unless something outside the history changed) is arranged when Undo goes to it.
    const arrangedTop = before.objects.find((o) => o.id === 'c')!.top
    b.editor.undo()
    const restored = b.history().current
    b.history().map((s) => (s === restored ? { ...s, objects: s.objects.map((o) => (o.id === 'c' ? { ...o, left: 99.5, top: 700.25 } : o)) } : s))
    b.editor.redo()
    expect(b.doc()).toEqual(after)
    b.editor.undo()
    expect(b.rec('c')).toMatchObject({ left: LAYOUT_PAD, top: arrangedTop })
    expect(b.obj('c')).toMatchObject({ left: LAYOUT_PAD, top: arrangedTop })
    expect(b.history().current).toEqual(b.snapshot()) // what the next step starts from
    expect(b.editor.getState()).toMatchObject({ canUndo: false, canRedo: true })
    // And when Redo goes to one.
    const redone = (b.history() as unknown as { stack: Scene[] }).stack[1]!
    b.history().map((s) => (s === redone ? { ...s, objects: s.objects.map((o) => (o.id === 'b' ? { ...o, left: 3, top: 400 } : o)) } : s))
    b.editor.redo()
    expect(b.doc()).toEqual(after)
    expect(b.history().current).toEqual(b.snapshot())
    expect(b.editor.getState()).toMatchObject({ canUndo: true, canRedo: false })
  })

  /** A column frame holding a note card and a card under it, and a loose card, on a board kept in a folder. */
  const NOTE = 'Grow.md'
  async function noteBoard() {
    const notes = new FakeNoteApi({ [NOTE]: 'Short\n' })
    const doc: BoardDoc = {
      ...createEmptyDoc(),
      title: 'Notes',
      frames: [F('C', 0, 0, 400, 800, { layout: 'column' })],
      objects: [txt('note', 0, 0, 'Short', { frameId: 'C', noteFile: NOTE }), txt('tail', 0, 0, 'The card below', { frameId: 'C' }), txt('loose', 700, 40, 'A loose card')],
      viewport: { zoom: 1, panX: 0, panY: 0 },
    }
    const store = new VaultSpyStore({ doc, assets: new Map() }, { notes: notes.api })
    store.holdLoad = false
    const editor = new Editor(host, store, new FakeAssets(), undefined, { measurer: new FakeCardMeasurer() })
    editors.push(editor)
    await editor.init()
    await tick()
    await flush()
    const canvas = canvasOf(editor)
    const obj = (id: string) => canvas.objects.find((o) => idOf(o as never) === id) as FakeObject
    const inner = editor as unknown as { getDoc(): BoardDoc; history: { current: Scene }; snapshot(): Scene; enterReadOnly(message: string): void }
    const changeOutside = async (content: string) => {
      notes.put(NOTE, content)
      editor.noteEvent({ type: 'note-changed', path: NOTE, revision: `r${notes.files.get(NOTE)!.rev}`, content, mtimeMs: 0 })
      await tick()
      await tick()
    }
    const saved = (id: string) => store.saves.at(-1)?.doc.objects.find((o) => o.id === id) as TextRecord | undefined
    return { editor, store, canvas, obj, inner, changeOutside, saved }
  }
  const GROWN = 'Short\n\nAn outside paragraph\n' // two paragraphs: 50 high
  const SHORT_TAIL = LAYOUT_PAD + 25 + LAYOUT_GAP
  const GROWN_TAIL = LAYOUT_PAD + 50 + LAYOUT_GAP

  it('points 3 and 4: a note grown in its file, then Undo of an earlier step: no overlap on screen, in the save and in what the next step starts from; Redo is still there', async () => {
    const env = await noteBoard()
    expect(env.obj('tail').top).toBe(SHORT_TAIL)
    env.canvas.setActiveObject(env.obj('loose'))
    env.editor.getState()
    env.editor.deleteSelection()
    await env.changeOutside(GROWN)
    await tick()
    expect(env.obj('tail').top).toBe(GROWN_TAIL)

    env.editor.undo()
    expect(env.obj('loose')).toBeDefined()
    expect(env.obj('tail').top).toBe(GROWN_TAIL)
    expect(env.inner.history.current).toEqual(env.inner.snapshot())
    expect(env.editor.getState()).toMatchObject({ canUndo: false, canRedo: true })
    await flush()
    expect(env.saved('tail')!.top).toBe(GROWN_TAIL)
    expect(env.saved('note')!.text).toContain('An outside paragraph')
    expect(env.saved('loose')).toBeDefined()

    env.editor.redo()
    expect(env.canvas.objects.some((o) => idOf(o as never) === 'loose')).toBe(false)
    expect(env.obj('tail').top).toBe(GROWN_TAIL)
    env.editor.undo()
    expect(env.obj('tail').top).toBe(GROWN_TAIL)
    expect(env.inner.history.current).toEqual(env.inner.snapshot())
  })

  const cancels: Array<[string, (env: Awaited<ReturnType<typeof noteBoard>>) => void]> = [
    ['Esc', (env) => env.editor.handleKeyDown(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))],
    ['a lost window', () => window.dispatchEvent(new Event('blur'))],
    ['the board going read-only', (env) => env.inner.enterReadOnly('Another tab changed this board.')],
  ]
  for (const [how, cancel] of cancels) {
    it(`point 5: a note grown in its file during a drag cancelled by ${how}: everything is put back, then the frame is arranged, with no step`, async () => {
      const env = await noteBoard()
      const looseAt = { left: env.obj('loose').left, top: env.obj('loose').top }
      const t = press(env.canvas, env.obj('loose'))
      dragBy(env.canvas, t, 80, 40)
      await env.changeOutside(GROWN)
      cancel(env)
      release(env.canvas, t)
      await tick()
      await tick()
      expect(env.obj('loose')).toMatchObject(looseAt)
      expect(env.obj('tail').top).toBe(GROWN_TAIL)
      expect(env.inner.history.current).toEqual(env.inner.snapshot())
      expect(env.editor.getState().canUndo).toBe(false)
      await flush()
      if (how !== 'the board going read-only') {
        expect(env.saved('tail')!.top).toBe(GROWN_TAIL)
        expect(env.saved('note')!.text).toContain('An outside paragraph')
      }
    })
  }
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
