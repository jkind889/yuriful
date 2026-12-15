import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { BoardDoc, ImageRecord, Scene, StoredAsset, TextRecord } from '../model/types.ts'
import { Editor } from './Editor.ts'
import type { DomScene } from './domScene.ts'
import { idOf } from './objects.ts'
import { canvasOf, press, release, tick } from './testing/drive.ts'
import type { FakeObject } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, stubTextLayout } from './testing/fakes.ts'
import { insertText, startEditing, textAdapterOf } from './testing/editing.ts'

/**
 * The tab's side of step 4a-0 (agent canvas, Slice 4 plan, rules Z1 to Z8): what a save stores for a
 * card's size, measured by the editor. The rules themselves are tested in `src/model/sizes.rules.test.ts`
 * and in a real browser in `e2e/vaultSizes.spec.ts`; this pins the measurement the editor hands over.
 */

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

/** Heights that depend on the wrap width, so that a card laid out at another width is told apart: 400 / width lines of 1.25 font sizes. */
class WrappingMeasurer extends FakeCardMeasurer {
  override measureHeight(_el: HTMLElement, rec: TextRecord): number {
    if (rec.height !== undefined) return rec.height
    return Math.max(rec.minHeight ?? 0, Math.ceil(400 / rec.width) * rec.fontSize * 1.25)
  }
}

const asset = (id: string, name: string): StoredAsset => ({ id, name, type: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer })
const bare: TextRecord = { type: 'text', id: 'bare', left: 0, top: 0, angle: 30, text: 'one\ntwo', fontSize: 20, width: 200 }
const paper: TextRecord = { type: 'text', id: 'paper', left: 300, top: 0, angle: 0, text: 'sheet', fontSize: 20, width: 200, surface: 'card' }
const fixed: TextRecord = { type: 'text', id: 'fixed', left: 600, top: 0, angle: 0, text: 'held', fontSize: 20, width: 200, height: 90 }
const picture: ImageRecord = { type: 'image', id: 'pic', left: 0, top: 300, angle: 0, assetId: 'a1', scaleX: 0.5, scaleY: 0.5, crop: { x: 10, y: 10, width: 100, height: 50 } }

let host: HTMLDivElement
const editors: Editor[] = []
const flush = () => vi.advanceTimersByTimeAsync(10_000)

async function setup(objects: BoardDoc['objects'], measurer: FakeCardMeasurer = new FakeCardMeasurer()) {
  const doc: BoardDoc = { ...createEmptyDoc(), title: 'Sizes', objects }
  const store = new SpyStore({ doc, assets: new Map([['a1', asset('a1', 'cover-400x300.png')]]) })
  store.holdLoad = false
  const editor = new Editor(host, store, new FakeAssets(), undefined, { measurer })
  editors.push(editor)
  await editor.init()
  const canvas = canvasOf(editor)
  const obj = (id: string) => canvas.objects.find((o) => idOf(o as never) === id) as FakeObject
  const inner = editor as unknown as { scene: DomScene; history: { current: Scene }; getDoc: () => BoardDoc }
  const saved = (id: string) => store.saves.at(-1)?.doc.objects.find((o) => o.id === id)
  return { editor, store, canvas, obj, inner, saved }
}

let restoreLayout = () => {}
beforeEach(() => {
  restoreLayout = stubTextLayout()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('ResizeObserver', class { observe() {}; disconnect() {} })
  host = document.createElement('div')
  document.body.appendChild(host)
})
afterEach(() => {
  restoreLayout()
  editors.splice(0).forEach((e) => e.dispose())
  host.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('what a save stores for the size of each card (Z1, Z2, Z3)', () => {
  it('a text that grows is stored at its card’s height, the sheet’s on paper, in board units at any zoom and turn; an image at its original’s size', async () => {
    const { editor, store, inner, saved } = await setup([bare, paper, fixed, picture])
    editor.zoomBy(2.5) // the view is magnified: the stored heights are in board units all the same
    editor.setTitle('Renamed') // a change of yours: the save fills every card in (Z3, Z4)
    await flush()
    expect(store.saves).toHaveLength(1)
    // FakeCardMeasurer: two lines of 20 are 50 tall; one line of 20 is 25, and the sheet adds 15 above and below.
    expect((saved('bare') as TextRecord).drawnHeight).toBe(50)
    expect((saved('paper') as TextRecord).drawnHeight).toBe(55)
    expect(inner.scene.layer.heightOf('paper')).toBe(55)
    expect(saved('fixed')).not.toHaveProperty('drawnHeight')
    expect(saved('pic')).toMatchObject({ sourceWidth: 400, sourceHeight: 300 }) // the original's, whatever the crop and scale
  })

  it('Z8: sizes are never part of a step: the scene, history and undo hold none, and the save after an undo measures again', async () => {
    const { editor, inner, obj, saved } = await setup([bare])
    startEditing(editor, obj('bare'), 'end')
    insertText(editor, '\nthree')
    textAdapterOf(editor).finishEditing()
    await flush()
    expect((saved('bare') as TextRecord).drawnHeight).toBe(75)
    expect(inner.getDoc().objects[0]).not.toHaveProperty('drawnHeight')
    expect(inner.history.current.objects[0]).not.toHaveProperty('drawnHeight')
    editor.undo()
    await flush()
    expect((saved('bare') as TextRecord).text).toBe('one\ntwo')
    expect((saved('bare') as TextRecord).drawnHeight).toBe(50)
    expect(inner.history.current.objects[0]).not.toHaveProperty('drawnHeight')
  })
})

describe('a save during a gesture (Z6, Z7)', () => {
  it('a save while a side handle drags stores no height measured at the live width; the save after release stores the new one', async () => {
    const text: TextRecord = { ...bare, angle: 0, text: 'wraps', width: 100 }
    const { editor, canvas, obj, store, saved } = await setup([text], new WrappingMeasurer())
    editor.setTitle('Dirty before the drag')
    const t = press(canvas, obj('bare'), { action: 'resizing', corner: 'mr' })
    obj('bare').set({ width: 200 })
    t.actionPerformed = true
    canvas.fire('object:resizing', { e: { button: 0 }, target: obj('bare'), transform: t })
    await flush() // the debounce fires mid-drag: the save holds the board from before it
    expect(store.saves).toHaveLength(1)
    expect(saved('bare')).toMatchObject({ width: 100 })
    // The card is drawn at the live width (two lines, 50 tall); the record saved is at 100 (four lines): no height rather than a wrong one.
    expect(saved('bare')).not.toHaveProperty('drawnHeight')
    release(canvas, t)
    await tick()
    await flush()
    expect(saved('bare')).toMatchObject({ width: 200, drawnHeight: 50 })
  })
})
