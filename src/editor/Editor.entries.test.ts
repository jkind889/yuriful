import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_VIEWPORT, createEmptyDoc, parseDoc, sceneEqual, serializeDoc, valuesEqual } from '../model/doc.ts'
import { applyOps, invertOps } from '../model/ops.ts'
import type { BoardState, Op } from '../model/ops.ts'
import { DOC_VERSION } from '../model/types.ts'
import type { BoardDoc, FrameRecord, ImageRecord, StoredAsset, TextRecord } from '../model/types.ts'
import { BoardConflictError } from '../persistence/boardStore.ts'
import { Editor } from './Editor.ts'
import { idOf } from './objects.ts'
import { canvasOf, dragBy, press, release, scaleBy, tick } from './testing/drive.ts'
import type { Canvas, FakeObject } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, deferred, stubTextLayout } from './testing/fakes.ts'
import type { StoredBoard } from './testing/fakes.ts'
import { insertText, startEditing, textAdapterOf } from './testing/editing.ts'

/**
 * Agent canvas, Slice 1b: what the editor hands the store with each save (rules 17 to 27, the
 * editor-level rows of the second grid). `SpyStore` itself checks rule 18 on every save of every
 * editor test; these tests pin which entry each script produces.
 */

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

const asset = (id: string): StoredAsset => ({ id, name: `${id}.png`, type: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer })
// The stored frames and cards already carry label codes (rule L3 of the Slice 6 plan) and the sizes the fakes
// measure (`FakeAssets`: 200 by 100 pixels; `FakeCardMeasurer`: one line of 24 is 30 tall), so that no save here
// adds a code or a size to them (rules Z3 and Z5 of the Slice 4 plan) and each entry holds only what the script changed.
const FRAME_CODES: Record<string, string> = { f1: 'F3', f2: 'F4' }
const frame = (id: string, left: number): FrameRecord => ({ id, code: FRAME_CODES[id], name: `Frame ${id}`, left, top: 400, width: 300, height: 200 })
const image: ImageRecord = { type: 'image', id: 'img-1', code: 'K4', left: 100, top: 50, angle: 0, assetId: 'a1', scaleX: 1, scaleY: 1, sourceWidth: 200, sourceHeight: 100 }
const text: TextRecord = { type: 'text', id: 'txt-1', code: 'X9', left: 500, top: 40, angle: 0, text: 'keep me', fontSize: 24, width: 240, drawnHeight: 30 }
const storedDoc = (): BoardDoc => ({ ...createEmptyDoc(), title: 'Stored', frames: [frame('f1', 0)], objects: [image, text] })

let host: HTMLDivElement
const editors: Editor[] = []
const flush = () => vi.advanceTimersByTimeAsync(10_000)

async function setup(stored: StoredBoard | null = { doc: storedDoc(), assets: new Map([['a1', asset('a1')]]) }) {
  const store = new SpyStore(stored)
  store.holdLoad = false
  const editor = new Editor(host, store, new FakeAssets(), undefined, { measurer: new FakeCardMeasurer() })
  editors.push(editor)
  await editor.init()
  const canvas = canvasOf(editor)
  const obj = (id: string): FakeObject => {
    const found = canvas.objects.find((o) => idOf(o as never) === id)
    if (!found) throw new Error(`no object ${id} on the canvas`)
    return found
  }
  /** The board the store holds after its save number `n` (from 1), as it reads back. */
  const storedAt = (n: number): BoardState => readBack(store.saves[n - 1]!.doc)
  return { editor, store, canvas, obj, storedAt }
}

function readBack(board: BoardState): BoardState {
  const back = parseDoc(structuredClone(serializeDoc({ version: DOC_VERSION, ...board, viewport: { ...DEFAULT_VIEWPORT } })))
  if (!back) throw new Error('the board does not read back')
  return back
}
const sameStored = (x: BoardState, y: BoardState) => {
  const a = readBack(x)
  const b = readBack(y)
  return sceneEqual(a, b) && a.title === b.title && valuesEqual(a.appearance ?? null, b.appearance ?? null)
}
/** Each operation as "kind stack id" (or "board"), for asserting what an entry holds. */
const shape = (ops: readonly Op[] | undefined) => (ops ?? []).map((op) => (op.op === 'board' ? 'board' : `${op.op} ${op.stack} ${op.op === 'add' ? op.record.id : op.id}`))
const fieldsOf = (op: Op | undefined) => (op && op.op === 'set' ? [...Object.keys(op.set ?? {}), ...(op.unset ?? [])].sort() : [])

// ---- crop mode's handles, as a browser reports a drag on them ------------------------------------

let held = 0
function dragCrop(canvas: Canvas, from: [number, number], to: [number, number]) {
  held |= 1
  canvas.upperCanvasEl.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: held, bubbles: true, cancelable: true, clientX: from[0], clientY: from[1] }))
  window.dispatchEvent(new MouseEvent('mousemove', { clientX: to[0], clientY: to[1], buttons: held }))
  held &= ~1
  document.body.dispatchEvent(new MouseEvent('mouseup', { button: 0, buttons: held, bubbles: true, cancelable: true, clientX: to[0], clientY: to[1] }))
}

let restoreLayout = () => {}
beforeEach(() => {
  held = 0
  restoreLayout = stubTextLayout()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) // autosave's debounce; microtasks stay real
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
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

describe('loading', () => {
  it('a board loaded and left alone makes no save and no entry (rule 23, grid: board loaded, nothing changed)', async () => {
    const { store } = await setup()
    await flush()
    expect(store.attempts).toHaveLength(0)
    expect(store.entries).toHaveLength(0)
  })

  it("a restored board's first entry starts from the loaded board and its revision (Editor.init)", async () => {
    const { editor, store } = await setup()
    editor.setTitle('Renamed')
    await flush()
    expect(store.saves).toHaveLength(1)
    expect(store.saves[0]!.entry).toMatchObject({ base: { kind: 'rev', rev: 'stored' }, author: { kind: 'person' }, ops: [{ op: 'board', title: { to: 'Renamed', was: 'Stored' } }] })
    expect(typeof store.saves[0]!.entry!.at).toBe('number')
  })

  it('the save that promotes an old wired board carries no entry; the first edit starts from the board it stored (Editor.init)', async () => {
    const doc: BoardDoc = { ...storedDoc(), frames: [frame('f1', 0), frame('f2', 400)], wires: [{ id: 'w1', fromFrameId: 'f1', fromEdge: 'right', toFrameId: 'f2', toEdge: 'left' }] }
    const { editor, store } = await setup({ doc, assets: new Map([['a1', asset('a1')]]), needsWireFence: true })
    expect(store.saves).toHaveLength(1)
    expect(store.saves[0]!.entry).toBeUndefined()
    editor.setTitle('After the promotion')
    await flush()
    expect(store.saves[1]!.entry).toMatchObject({ base: { kind: 'rev', rev: 'spy-1' }, ops: [{ op: 'board', title: { to: 'After the promotion', was: 'Stored' } }] })
  })

  it('the first save of a new board adds everything on it, from the empty board with the default title (rule 24)', async () => {
    const { editor, store } = await setup(null)
    editor.addText() // a new text, edited at once
    insertText(editor, 'hello')
    await flush()
    const entry = store.saves.at(-1)!.entry
    expect(entry?.base).toEqual({ kind: 'absent' })
    expect(shape(entry?.ops).every((s) => s.startsWith('add object'))).toBe(true)
    expect(shape(entry?.ops)).toHaveLength(1)
  })
})

describe('what an entry holds', () => {
  it('a save while a text is being edited holds the words typed so far (rule 21, grid)', async () => {
    const { editor, store, obj } = await setup()
    startEditing(editor, obj('txt-1'), 'end')
    insertText(editor, ' and more')
    await flush() // the save runs while the edit is still open
    expect(textAdapterOf(editor).editedTarget()).toBe(obj('txt-1'))
    const entry = store.saves.at(-1)!.entry
    expect(shape(entry?.ops)).toEqual(['set object txt-1'])
    expect((entry!.ops[0] as unknown as { set: { text: string } }).set.text).toBe('keep me and more')
  })

  it('a save during a drag holds the board from before it; the entry after release holds the move (rule 21, grid)', async () => {
    const { editor, store, canvas, obj } = await setup()
    editor.setTitle('Renamed') // dirty before the drag starts
    const t = press(canvas, obj('img-1'))
    dragBy(canvas, t, 100, 50)
    await flush() // the debounce fires mid-drag
    expect(store.saves).toHaveLength(1)
    expect(store.saves[0]!.entry!.ops).toEqual([{ op: 'board', title: { to: 'Renamed', was: 'Stored' } }])
    release(canvas, t)
    await tick()
    await flush()
    expect(store.saves).toHaveLength(2)
    expect(store.saves[1]!.entry!.ops).toEqual([{ op: 'set', stack: 'object', id: 'img-1', set: { left: 200, top: 100 }, was: { set: { left: 100, top: 50 } } }])
  })

  it('a save during a resize holds the board from before it; the entry after release holds the new size (rule 21, grid)', async () => {
    const { editor, store, canvas, obj } = await setup()
    editor.setTitle('Renamed')
    const t = press(canvas, obj('img-1'), { action: 'scale', corner: 'br' })
    scaleBy(canvas, t, 2)
    await flush()
    expect(store.saves[0]!.entry!.ops).toEqual([{ op: 'board', title: { to: 'Renamed', was: 'Stored' } }])
    release(canvas, t)
    await tick()
    await flush()
    const ops = store.saves.at(-1)!.entry!.ops
    expect(shape(ops)).toEqual(['set object img-1'])
    expect(fieldsOf(ops[0])).toEqual(expect.arrayContaining(['scaleX', 'scaleY']))
  })

  it('a save while a crop is open holds the board from before it; the entry after applying holds the crop (rule 21, grid)', async () => {
    const { editor, store, canvas } = await setup()
    editor.selectLayer('img-1')
    editor.startCrop()
    dragCrop(canvas, [300, 150], [200, 150]) // the right edge in: keep source x 0..100
    editor.setTitle('Renamed mid-crop')
    await flush()
    expect(store.saves[0]!.entry!.ops).toEqual([{ op: 'board', title: { to: 'Renamed mid-crop', was: 'Stored' } }])
    editor.applyCrop()
    await flush()
    const ops = store.saves.at(-1)!.entry!.ops
    expect(shape(ops)).toEqual(['set object img-1'])
    expect(fieldsOf(ops[0])).toContain('crop')
  })

  it('a title change alone is one board operation (rule 25)', async () => {
    const { editor, store } = await setup()
    editor.setTitle('Issue 05')
    await flush()
    expect(store.entries.map((e) => e.ops)).toEqual([[{ op: 'board', title: { to: 'Issue 05', was: 'Stored' } }]])
  })

  it('an appearance change alone is one board operation (rule 25)', async () => {
    const { editor, store } = await setup()
    editor.setBoardStyle({ background: '#222222', pattern: 'grid', patternColor: '#444444' })
    await flush()
    expect(store.entries.map((e) => e.ops)).toEqual([[{ op: 'board', appearance: { to: { style: { background: '#222222', pattern: 'grid', patternColor: '#444444' } }, was: null } }]])
  })

  it('pan and zoom alone save as before, with no entry (rule 23, grid: only the view changed)', async () => {
    const { editor, store } = await setup()
    editor.zoomBy(2)
    await flush()
    expect(editor.jumpToFrame('f1')).toBe(true)
    await flush()
    expect(store.saves.length).toBeGreaterThanOrEqual(2)
    expect(store.saves.every((s) => s.entry === undefined)).toBe(true)
    expect(store.entries).toHaveLength(0)
  })
})

describe('undo and redo (rule 22)', () => {
  it('several undo steps before one save are one entry (grid: succeeds after one or more undo steps)', async () => {
    const { editor, store, canvas, obj, storedAt } = await setup()
    for (const id of ['img-1', 'txt-1']) {
      const t = press(canvas, obj(id))
      dragBy(canvas, t, 30, 30)
      release(canvas, t)
      await tick()
      await flush()
    }
    expect(store.entries).toHaveLength(2)
    editor.undo()
    editor.undo()
    await flush()
    expect(store.saves).toHaveLength(3)
    expect(store.entries).toHaveLength(3)
    expect(shape(store.entries[2]!.ops).sort()).toEqual(['set object img-1', 'set object txt-1'])
    expect(sameStored(storedDoc(), applyOps(storedAt(2), store.entries[2]!.ops))).toBe(true) // back to the loaded board
  })

  it('undo straight after a save, then save, is one entry that reverses the first; redo likewise (grid)', async () => {
    const { editor, store, canvas, obj, storedAt } = await setup()
    const t = press(canvas, obj('img-1'))
    dragBy(canvas, t, 40, 0)
    release(canvas, t)
    await tick()
    await flush()
    const first = store.entries[0]!.ops
    editor.undo()
    await flush()
    const undone = store.entries[1]!.ops
    expect(sameStored(applyOps(storedAt(1), undone), applyOps(storedAt(1), invertOps(first)))).toBe(true)
    editor.redo()
    await flush()
    const redone = store.entries[2]!.ops
    expect(sameStored(applyOps(storedAt(2), redone), applyOps(storedAt(2), first))).toBe(true)
    expect(store.entries).toHaveLength(3)
  })

  it('undo and redo that end on the saved board before the next save: the saver still saves, with no entry', async () => {
    const { editor, store, canvas, obj } = await setup()
    const t = press(canvas, obj('img-1'))
    dragBy(canvas, t, 40, 0)
    release(canvas, t)
    await tick()
    await flush()
    expect(store.saves).toHaveLength(1)
    editor.undo()
    editor.redo() // both before the debounce fires
    await flush()
    expect(store.saves).toHaveLength(2) // today's saver saves whenever the board was marked dirty
    expect(store.saves[1]!.entry).toBeUndefined()
    expect(store.entries).toHaveLength(1)
  })
})

describe('saves in flight, disposal and read-only sessions', () => {
  it('a change made while a save is in flight is in the next entry, never in that one and never twice (rule 19)', async () => {
    const { editor, store } = await setup()
    store.saveGate = deferred<void>()
    editor.setTitle('First')
    await flush() // save 1 is held in flight
    editor.setBoardStyle({ background: '#222222', pattern: 'grid', patternColor: '#444444' })
    const gate = store.saveGate
    store.saveGate = null
    gate.resolve()
    await flush()
    expect(store.entries.map((e) => shape(e.ops))).toEqual([['board'], ['board']])
    expect(store.entries[0]!.ops[0]).toEqual({ op: 'board', title: { to: 'First', was: 'Stored' } })
    expect(store.entries[1]!.ops[0]).toMatchObject({ op: 'board', appearance: { was: null } })
    expect(store.entries[1]!.base).toEqual({ kind: 'rev', rev: 'spy-1' })
  })

  it('each save reads the board once: a change that lands just after it is read is in the next save and entry, not this one', async () => {
    const { editor, store } = await setup()
    const inner = editor as unknown as { getDoc: () => BoardDoc }
    const read = inner.getDoc.bind(editor)
    let reads = 0
    inner.getDoc = () => {
      reads++
      const doc = read()
      if (reads === 1) editor.setTitle('Late') // lands right after the board was read for save 1
      return doc
    }
    editor.setTitle('Early')
    await flush()
    expect(store.saves).toHaveLength(2)
    expect(reads).toBe(2) // one read per save
    expect(store.saves[0]!.doc.title).toBe('Early')
    expect(store.entries[0]!.ops).toEqual([{ op: 'board', title: { to: 'Early', was: 'Stored' } }])
    expect(store.saves[1]!.doc.title).toBe('Late')
    expect(store.entries[1]!.ops).toEqual([{ op: 'board', title: { to: 'Late', was: 'Early' } }])
  })

  it('the editor disposed while a save is in flight: that save finishes with its entry; nothing after (grid)', async () => {
    const { editor, store } = await setup()
    store.saveGate = deferred<void>()
    editor.setTitle('Before leaving')
    await flush()
    expect(store.attempts).toHaveLength(1)
    editor.setTitle('Too late')
    editor.dispose()
    store.saveGate.resolve()
    store.saveGate = null
    await flush()
    expect(store.saves).toHaveLength(1)
    expect(store.saves[0]!.entry!.ops).toEqual([{ op: 'board', title: { to: 'Before leaving', was: 'Stored' } }])
    await flush()
    expect(store.attempts).toHaveLength(1)
  })

  it('a read-only session produces nothing: a board that could not be loaded in full', async () => {
    const { editor, store } = await setup({ doc: storedDoc(), assets: new Map() }) // the image's bytes are missing
    expect(editor.getState().readOnly).not.toBeNull()
    editor.setTitle('Never saved')
    editor.zoomBy(2)
    await flush()
    expect(store.attempts).toHaveLength(0)
    expect(store.entries).toHaveLength(0)
  })

  it('a read-only session produces nothing: after another tab changed the board, no later save or entry', async () => {
    const { editor, store, canvas, obj } = await setup()
    store.saveError = new BoardConflictError()
    editor.setTitle('Refused')
    await flush()
    expect(store.attempts).toHaveLength(1)
    expect(editor.getState().readOnly).not.toBeNull()
    store.saveError = null
    editor.setTitle('Still refused')
    const t = press(canvas, obj('img-1'))
    dragBy(canvas, t, 10, 10)
    release(canvas, t)
    await tick()
    editor.zoomBy(2)
    await flush()
    expect(store.attempts).toHaveLength(1)
    expect(store.saves).toHaveLength(0)
    expect(store.entries).toHaveLength(0)
  })

  it('replaying every entry from the loaded board gives the board last stored: nothing missing, nothing twice (rules 17, 19)', async () => {
    const { editor, store, canvas, obj } = await setup()
    startEditing(editor, obj('txt-1'), 'end')
    insertText(editor, '!')
    await flush()
    textAdapterOf(editor).finishEditing()
    store.saveGate = deferred<void>()
    let t = press(canvas, obj('img-1'))
    dragBy(canvas, t, 25, 5)
    release(canvas, t)
    await tick()
    await flush() // held in flight
    editor.setTitle('Mid-flight') // lands while the save is in flight
    store.saveError = new Error('Disk full') // and the next save fails
    const gate = store.saveGate
    store.saveGate = null
    gate.resolve()
    await flush()
    store.saveError = null
    editor.undo()
    t = press(canvas, obj('txt-1'))
    dragBy(canvas, t, -20, 0)
    release(canvas, t)
    await tick()
    editor.zoomBy(0.5)
    editor.retrySave()
    await flush()
    let board: BoardState = storedDoc()
    for (const entry of store.entries) board = applyOps(board, entry.ops)
    expect(sameStored(board, store.saves.at(-1)!.doc)).toBe(true)
    // The held save and the one after it failed: the last save covers everything since the first.
    expect(store.attempts).toHaveLength(4)
    expect(store.saves).toHaveLength(2)
    expect(store.entries).toHaveLength(2)
    expect(store.entries[1]!.base).toEqual({ kind: 'rev', rev: 'spy-1' })
    expect(editor.getState().save.kind).toBe('saved')
  })
})
