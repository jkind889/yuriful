import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc, parseDoc } from '../model/doc.ts'
import type { BoardDoc, FrameRecord, ImagePin, ImageRecord, ObjectRecord, StoredAsset, TextRecord } from '../model/types.ts'
import { CONFLICT_MESSAGE } from '../persistence/autosave.ts'
import { BoardConflictError } from '../persistence/boardStore.ts'
import { pinAnchor, regionFromDrag } from '../model/imagePins.ts'
import { Editor } from './Editor.ts'
import { idOf } from './objects.ts'
import { canvasOf, dragBy, press, release, tick } from './testing/drive.ts'
import type { Canvas, FakeObject } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore } from './testing/fakes.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

/**
 * Pins on the fake canvas (agent canvas spec rules 71, 72 and R1; rules P1 to P5 of
 * `model/imagePins.ts`): the three commands, what they refuse, history, what is saved, and the pin
 * following its image through duplication, deletion, cropping and replacement.
 *
 * The stored image `a1` decodes as 200 x 100. Image P sits at (100, 50) at scale 1.
 */
const asset = (id: string): StoredAsset => ({ id, name: `${id}.png`, type: 'image/png', bytes: new Uint8Array([7, 8, 9]).buffer })
const F = (id: string, left: number, top: number, width = 600, height = 400): FrameRecord => ({ id, name: `Frame ${id}`, left, top, width, height })
const img = (id: string, left: number, top: number, extra: Partial<ImageRecord> = {}): ImageRecord => ({
  type: 'image', id, left, top, angle: 0, assetId: 'a1', scaleX: 1, scaleY: 1, ...extra,
})
const caption = (id: string, of: string): TextRecord => ({ type: 'text', id, left: 100, top: 160, angle: 0, text: 'cap', fontSize: 14, width: 200, captionOf: of })
const file = (name: string, type = 'image/png') => new File([new Uint8Array([1, 2, 3])], name, { type })
const R = { x: 20, y: 10, width: 40, height: 20 }

let host: HTMLDivElement
const editors: Editor[] = []
const flush = () => vi.advanceTimersByTimeAsync(10_000)

async function board(frames: FrameRecord[], objects: ObjectRecord[], opts: { load?: boolean } = {}) {
  const doc: BoardDoc = { ...createEmptyDoc(), title: 'Pins', frames, objects }
  const store = new SpyStore({ doc, assets: new Map([['a1', asset('a1')]]) })
  const assets = new FakeAssets(new Set())
  const editor = new Editor(host, store, assets, undefined, { measurer: new FakeCardMeasurer() })
  editors.push(editor)
  const canvas: Canvas = canvasOf(editor)
  if (opts.load !== false) {
    store.holdLoad = false
    await editor.init()
  }
  const obj = (id: string): FakeObject => {
    const found = canvas.objects.find((o) => idOf(o as never) === id)
    if (!found) throw new Error(`no object ${id} on the canvas`)
    return found
  }
  const doc_ = () => (editor as unknown as { getDoc: () => BoardDoc }).getDoc()
  const recs = () => doc_().objects
  const rec = (id: string) => {
    const found = recs().find((o) => o.id === id)
    if (!found) throw new Error(`no record ${id}`)
    return found as ImageRecord
  }
  const pins = (id: string): ImagePin[] | undefined => rec(id).pins
  const undoDepth = () => {
    let n = 0
    while (editor.getState().canUndo) {
      editor.undo()
      n++
    }
    for (let i = 0; i < n; i++) editor.redo()
    return n
  }
  const lastSaved = () => store.saves[store.saves.length - 1]!.doc
  return { editor, store, canvas, obj, rec, recs, pins, undoDepth, lastSaved }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  host = document.createElement('div')
  document.body.appendChild(host)
})
afterEach(() => {
  editors.splice(0).forEach((e) => e.dispose())
  host.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('adding, editing and deleting a pin', () => {
  it('add: one undo step; the words trimmed; the pin last; undo and redo; saved and read back', async () => {
    const b = await board([], [img('P', 100, 50, { pins: [{ id: 'old', region: { x: 0, y: 0, width: 5, height: 5 }, words: 'first' }] })])
    expect(b.editor.addImagePin('P', R, '  this spacing \r\n there ')).toBe(true)
    const pins = b.pins('P')!
    expect(pins.map((p) => p.words)).toEqual(['first', 'this spacing \n there'])
    expect(pins[1]!.region).toEqual(R)
    expect(pins[1]!.id).not.toBe('old')
    expect(b.undoDepth()).toBe(1)

    b.editor.undo()
    expect(b.pins('P')!.map((p) => p.id)).toEqual(['old'])
    b.editor.redo()
    expect(b.pins('P')).toEqual(pins)

    await flush()
    const saved = b.lastSaved()
    expect((saved.objects[0] as ImageRecord).pins).toEqual(pins)
    expect((parseDoc(JSON.parse(JSON.stringify(saved)))!.objects[0] as ImageRecord).pins).toEqual(pins)
  })

  it('edit: one undo step; the same words make no step; undo brings the old words back', async () => {
    const b = await board([], [img('P', 100, 50, { pins: [{ id: 'p', region: R, words: 'before' }] })])
    expect(b.editor.editImagePin('P', 'p', ' before ')).toBe(true)
    expect(b.editor.getState().canUndo).toBe(false)
    expect(b.editor.editImagePin('P', 'p', 'after')).toBe(true)
    expect(b.pins('P')).toEqual([{ id: 'p', region: R, words: 'after' }])
    expect(b.undoDepth()).toBe(1)
    b.editor.undo()
    expect(b.pins('P')).toEqual([{ id: 'p', region: R, words: 'before' }])
  })

  it('delete: one undo step; the last pin gone leaves no pins field; undo brings it back', async () => {
    const b = await board([], [img('P', 100, 50, { pins: [{ id: 'p', region: R, words: 'w' }] })])
    expect(b.editor.deleteImagePin('P', 'p')).toBe(true)
    expect('pins' in b.rec('P')).toBe(false)
    expect(b.undoDepth()).toBe(1)
    b.editor.undo()
    expect(b.pins('P')).toEqual([{ id: 'p', region: R, words: 'w' }])
  })

  it('the region is clipped to the original and rounded', async () => {
    const b = await board([], [img('P', 100, 50)])
    expect(b.editor.addImagePin('P', { x: 190.123, y: 90, width: 50, height: 50 }, 'edge')).toBe(true)
    expect(b.pins('P')![0]!.region).toEqual({ x: 190.12, y: 90, width: 9.88, height: 10 })
  })

  it('a pin may lie where the crop does not show (R1): it is stored all the same', async () => {
    const b = await board([], [img('P', 150, 50, { crop: { x: 50, y: 0, width: 100, height: 100 } })])
    expect(b.editor.addImagePin('P', { x: 0, y: 0, width: 20, height: 20 }, 'outside')).toBe(true)
    const rec = b.rec('P')
    expect(pinAnchor(rec, rec.pins![0]!.region).outside).toBe(true)
  })
})

describe('what is refused (nothing changes, no step)', () => {
  it('bad words, bad regions, a region outside the original, a pin or image that is not there, a text', async () => {
    const b = await board([], [img('P', 100, 50, { pins: [{ id: 'p', region: R, words: 'w' }] }), caption('t', 'P')])
    const before = JSON.stringify(b.recs())
    expect(b.editor.addImagePin('P', R, '   ')).toBe(false)
    expect(b.editor.addImagePin('P', R, 'x'.repeat(2001))).toBe(false)
    expect(b.editor.addImagePin('P', { x: -1, y: 0, width: 10, height: 10 }, 'w')).toBe(false)
    expect(b.editor.addImagePin('P', { x: 0, y: 0, width: 0, height: 10 }, 'w')).toBe(false)
    expect(b.editor.addImagePin('P', { x: 0, y: 0, width: Number.NaN, height: 10 }, 'w')).toBe(false)
    expect(b.editor.addImagePin('P', { x: 200, y: 0, width: 10, height: 10 }, 'w')).toBe(false)
    expect(b.editor.addImagePin('nope', R, 'w')).toBe(false)
    expect(b.editor.addImagePin('t', R, 'w')).toBe(false)
    expect(b.editor.editImagePin('P', 'nope', 'w')).toBe(false)
    expect(b.editor.editImagePin('P', 'p', '')).toBe(false)
    expect(b.editor.deleteImagePin('P', 'nope')).toBe(false)
    expect(b.editor.deleteImagePin('nope', 'p')).toBe(false)
    expect(JSON.stringify(b.recs())).toBe(before)
    expect(b.editor.getState().canUndo).toBe(false)
  })

  it('a locked image', async () => {
    const b = await board([], [img('P', 100, 50, { locked: true, pins: [{ id: 'p', region: R, words: 'w' }] })])
    expect(b.editor.addImagePin('P', R, 'w')).toBe(false)
    expect(b.editor.editImagePin('P', 'p', 'x')).toBe(false)
    expect(b.editor.deleteImagePin('P', 'p')).toBe(false)
    expect(b.pins('P')).toEqual([{ id: 'p', region: R, words: 'w' }])
  })

  it('before the board has loaded, mid-gesture and on a read-only board', async () => {
    const early = await board([], [img('P', 100, 50)], { load: false })
    expect(early.editor.addImagePin('P', R, 'w')).toBe(false)

    const b = await board([], [img('P', 100, 50, { pins: [{ id: 'p', region: R, words: 'w' }] }), img('Q', 400, 50)])
    const t = press(b.canvas, b.obj('Q'))
    dragBy(b.canvas, t, 5, 0)
    expect(b.editor.addImagePin('P', R, 'w')).toBe(false)
    expect(b.editor.editImagePin('P', 'p', 'x')).toBe(false)
    expect(b.editor.deleteImagePin('P', 'p')).toBe(false)
    release(b.canvas, t)
    await tick()
    expect(b.pins('P')).toEqual([{ id: 'p', region: R, words: 'w' }])

    b.store.saveError = new BoardConflictError()
    b.editor.setTitle('conflict')
    await flush()
    expect(b.editor.getState().readOnly).toBe(CONFLICT_MESSAGE)
    expect(b.editor.addImagePin('P', R, 'w')).toBe(false)
    expect(b.editor.editImagePin('P', 'p', 'x')).toBe(false)
    expect(b.editor.deleteImagePin('P', 'p')).toBe(false)
  })

  it('an open crop is applied first, as its own step, then the pin is added', async () => {
    const b = await board([], [img('P', 100, 50)])
    b.editor.selectLayer('P')
    b.editor.startCrop()
    ;(b.editor as unknown as { crop: { rect: object } }).crop.rect = { x: 0, y: 0, width: 100, height: 100 }
    expect(b.editor.addImagePin('P', R, 'w')).toBe(true)
    expect(b.editor.getState().cropping).toBe(false)
    expect(b.rec('P').crop).toEqual({ x: 0, y: 0, width: 100, height: 100 })
    expect(b.pins('P')!.length).toBe(1)
    expect(b.undoDepth()).toBe(2)
  })
})

describe('a pin follows its image (rule 72)', () => {
  const pinned = (extra: Partial<ImageRecord> = {}) => img('P', 100, 50, { pins: [{ id: 'p', region: R, words: 'this spacing' }], ...extra })

  it('moving, resizing and cropping the image keep the region in source pixels', async () => {
    const b = await board([], [pinned()])
    b.editor.selectLayer('P')
    const t = press(b.canvas, b.obj('P'))
    dragBy(b.canvas, t, 40, 30)
    release(b.canvas, t)
    await tick()
    expect(b.rec('P').left).toBe(140)
    expect(b.pins('P')).toEqual([{ id: 'p', region: R, words: 'this spacing' }])
    b.editor.startCrop()
    ;(b.editor as unknown as { crop: { rect: object } }).crop.rect = { x: 100, y: 0, width: 100, height: 100 }
    b.editor.selectLayer('P') // leaves crop mode, applying it
    expect(b.rec('P').crop).toEqual({ x: 100, y: 0, width: 100, height: 100 })
    expect(b.pins('P')).toEqual([{ id: 'p', region: R, words: 'this spacing' }])
  })

  it('Duplicate copies the pins with the image; the copies are separate', async () => {
    const b = await board([], [pinned()])
    b.editor.selectLayer('P')
    b.editor.duplicateSelection()
    const copy = b.recs().find((o) => o.id !== 'P') as ImageRecord
    expect(copy.pins).toEqual([{ id: 'p', region: R, words: 'this spacing' }])
    expect(b.editor.editImagePin(copy.id, 'p', 'only the copy')).toBe(true)
    expect(b.pins('P')![0]!.words).toBe('this spacing')
  })

  it('deleting the image deletes its pins in the same step; undo brings both back', async () => {
    const b = await board([F('A', 0, 0)], [pinned({ frameId: 'A' }), caption('c', 'P')])
    b.editor.selectLayer('P')
    b.editor.deleteSelection()
    expect(b.recs()).toEqual([])
    expect(b.undoDepth()).toBe(1)
    b.editor.undo()
    expect(b.pins('P')).toEqual([{ id: 'p', region: R, words: 'this spacing' }])
    expect(b.rec('P').frameId).toBe('A')
  })

  it('Replace keeps the pins on the same part of the picture: the same fraction of the new original', async () => {
    const b = await board([], [pinned()])
    b.editor.selectLayer('P')
    await b.editor.replaceImageFile(b.editor.replaceTarget()!, file('wide-400x100.png'))
    expect(b.rec('P').assetId).not.toBe('a1')
    expect(b.pins('P')).toEqual([{ id: 'p', region: { x: 40, y: 10, width: 80, height: 20 }, words: 'this spacing' }])
    b.editor.undo()
    expect(b.pins('P')).toEqual([{ id: 'p', region: R, words: 'this spacing' }])
  })
})

describe('pinImageRecord with pinAnchor and regionFromDrag', () => {
  it('gives the record with the original size, so a drag makes a region and the pin sits in it', async () => {
    const b = await board([], [img('P', 100, 50, { angle: 0, scaleX: 2, scaleY: 2 })])
    const rec = b.editor.pinImageRecord('P')!
    expect(rec.sourceWidth).toBe(200)
    expect(rec.sourceHeight).toBe(100)
    const region = regionFromDrag(rec, { x: 140, y: 70 }, { x: 220, y: 110 })!
    expect(region).toEqual(R)
    expect(b.editor.addImagePin('P', region, 'here')).toBe(true)
    const anchor = pinAnchor(b.editor.pinImageRecord('P')!, b.pins('P')![0]!.region)
    expect(anchor).toEqual({ x: 180, y: 90, outside: false })
    expect(b.editor.pinImageRecord('nope')).toBeNull()
  })
})
