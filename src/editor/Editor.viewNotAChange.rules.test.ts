/**
 * Slice 2e (docs/agent-canvas-slice-2-plan.md, rules V1, V3, V4, V5, V6, V7):
 * When the store provides `saveView` (a vault), changing the view alone remembers the view through
 * `saveView` without marking the board unsaved, changing header status, restarting save timers,
 * triggering saves, or raising `beforeunload`. Without `saveView` (browser storage), everything
 * stays as today.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { BoardDoc, FrameRecord, ImageRecord, SaveState, StoredAsset, TextRecord, Viewport } from '../model/types.ts'
import { UNREACHABLE_RETRY_MS } from '../persistence/autosave.ts'
import { BoardConflictError, StorageBusyError, VaultUnreachableError } from '../persistence/boardStore.ts'
import type { BoardOpening } from '../persistence/firstCopy.ts'
import { describeSave } from '../ui/Header.tsx'
import { Editor } from './Editor.ts'
import { canvasOf } from './testing/drive.ts'
import type { Canvas } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, deferred, stubTextLayout } from './testing/fakes.ts'
import type { StoredBoard } from './testing/fakes.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

const VIEW_SIZE = { width: 1200, height: 800 }
const PLACE = 'Studio'

const asset = (id: string): StoredAsset => ({ id, name: `${id}.png`, type: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer })
const frame = (id: string, left: number, top: number): FrameRecord => ({ id, name: `Frame ${id}`, left, top, width: 320, height: 220 })
const image: ImageRecord = { type: 'image', id: 'img-1', left: 100, top: 100, angle: 0, assetId: 'a1', scaleX: 1, scaleY: 1, frameId: 'f1' }
const text: TextRecord = { type: 'text', id: 'txt-1', left: 540, top: 120, angle: 0, text: 'keep me', fontSize: 24, width: 220, frameId: 'f2' }

const storedDoc = (viewport: Viewport = { zoom: 1, panX: 0, panY: 0 }): BoardDoc => ({
  ...createEmptyDoc(),
  title: 'Stored',
  frames: [frame('f1', 80, 80), frame('f2', 500, 80)],
  objects: [image, text],
  viewport,
})

/** A `SpyStore` implementing the optional `saveView` method that a vault store provides. */
class VaultSpyStore extends SpyStore {
  readonly savedViews: Viewport[] = []
  saveView(view: Viewport): void {
    this.savedViews.push({ ...view })
  }
}

let host: HTMLDivElement
const editors: Editor[] = []
const flush = () => vi.advanceTimersByTimeAsync(10_000)

async function setupVault(stored: StoredBoard | null = { doc: storedDoc(), assets: new Map([['a1', asset('a1')]]) }) {
  const store = new VaultSpyStore(stored)
  store.holdLoad = false
  const editor = new Editor(host, store, new FakeAssets(), undefined, { measurer: new FakeCardMeasurer(), place: PLACE })
  editors.push(editor)
  await editor.init()
  return { editor, store, canvas: canvasOf(editor) }
}

async function setupBrowser(stored: StoredBoard | null = { doc: storedDoc(), assets: new Map([['a1', asset('a1')]]) }) {
  const store = new SpyStore(stored)
  store.holdLoad = false
  const editor = new Editor(host, store, new FakeAssets(), undefined, { measurer: new FakeCardMeasurer() })
  editors.push(editor)
  await editor.init()
  return { editor, store, canvas: canvasOf(editor) }
}

function panByDrag(canvas: Canvas, button: 0 | 1, dx: number, dy: number) {
  const mask = button === 0 ? 1 : 4
  canvas.upperCanvasEl.dispatchEvent(
    new MouseEvent('mousedown', { button, buttons: mask, bubbles: true, cancelable: true, clientX: 200, clientY: 200 }),
  )
  window.dispatchEvent(new MouseEvent('mousemove', { buttons: mask, clientX: 200 + dx / 2, clientY: 200 + dy / 2 }))
  window.dispatchEvent(new MouseEvent('mousemove', { buttons: mask, clientX: 200 + dx, clientY: 200 + dy }))
  document.body.dispatchEvent(
    new MouseEvent('mouseup', { button, buttons: 0, bubbles: true, cancelable: true, clientX: 200 + dx, clientY: 200 + dy }),
  )
}

function wheelPan(dx: number, dy: number) {
  host.dispatchEvent(new WheelEvent('wheel', { deltaX: dx, deltaY: dy, clientX: 600, clientY: 400, bubbles: true, cancelable: true }))
}

function wheelZoom(deltaY: number) {
  host.dispatchEvent(new WheelEvent('wheel', { deltaY, ctrlKey: true, clientX: 600, clientY: 400, bubbles: true, cancelable: true }))
}

function dispatchBeforeUnload(): boolean {
  const ev = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent
  window.dispatchEvent(ev)
  return ev.defaultPrevented
}

function watchHeaderLabels(editor: Editor): { labels: string[]; kinds: SaveState['kind'][]; stop: () => void } {
  const labels = [describeSave(editor.getState().save, editor.place).label]
  const kinds: SaveState['kind'][] = [editor.getState().save.kind]
  const stop = editor.subscribe(() => {
    const save = editor.getState().save
    const label = describeSave(save, editor.place).label
    if (labels[labels.length - 1] !== label) labels.push(label)
    if (kinds[kinds.length - 1] !== save.kind) kinds.push(save.kind)
  })
  return { labels, kinds, stop }
}

let restoreLayout = () => {}
beforeEach(() => {
  restoreLayout = stubTextLayout()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  host = document.createElement('div')
  host.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: VIEW_SIZE.width,
    bottom: VIEW_SIZE.height,
    ...VIEW_SIZE,
    toJSON: () => ({}),
  })
  document.body.appendChild(host)
})

afterEach(() => {
  restoreLayout()
  editors.splice(0).forEach((e) => e.dispose())
  host.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('rule V1: view changes on a saved vault board', () => {
  it('rule V1: zooming (zoomBy, resetZoom, and wheel zoom) keeps the header saved, calls saveView with each new view, never saves, and never raises beforeunload', async () => {
    const { editor, store } = await setupVault()
    expect(store.savedViews).toEqual([]) // hydration does not call saveView
    const watched = watchHeaderLabels(editor)

    editor.zoomBy(1.25)
    expect(store.savedViews.at(-1)).toEqual(editor.getViewport())
    expect(dispatchBeforeUnload()).toBe(false)

    editor.zoomBy(1 / 1.25)
    expect(store.savedViews.at(-1)).toEqual(editor.getViewport())
    expect(dispatchBeforeUnload()).toBe(false)

    wheelZoom(-120)
    const zoomed = editor.getViewport()
    expect(zoomed.zoom).toBeGreaterThan(1)
    expect(store.savedViews.at(-1)).toEqual(zoomed)
    expect(dispatchBeforeUnload()).toBe(false)

    editor.resetZoom()
    expect(editor.getViewport().zoom).toBe(1)
    expect(store.savedViews.at(-1)).toEqual(editor.getViewport())
    expect(dispatchBeforeUnload()).toBe(false)

    await flush()
    watched.stop()
    expect(watched.kinds).toEqual(['saved'])
    expect(watched.labels).toEqual([`Saved to ${PLACE}`])
    expect(store.attempts).toHaveLength(0)
  })

  it('rule V1: panning (hand-tool drag, middle-button drag, and wheel pan) keeps the header saved, calls saveView with the final view, never saves, and never raises beforeunload', async () => {
    const { editor, store, canvas } = await setupVault()
    const watched = watchHeaderLabels(editor)

    editor.setTool('hand')
    panByDrag(canvas, 0, 80, 50)
    expect(editor.getViewport()).toEqual({ zoom: 1, panX: 80, panY: 50 })
    expect(store.savedViews.at(-1)).toEqual(editor.getViewport())
    expect(dispatchBeforeUnload()).toBe(false)

    editor.setTool('select')
    panByDrag(canvas, 1, -30, 40)
    expect(editor.getViewport()).toEqual({ zoom: 1, panX: 50, panY: 90 })
    expect(store.savedViews.at(-1)).toEqual(editor.getViewport())
    expect(dispatchBeforeUnload()).toBe(false)

    wheelPan(25, 35)
    expect(editor.getViewport()).toEqual({ zoom: 1, panX: 25, panY: 55 })
    expect(store.savedViews.at(-1)).toEqual(editor.getViewport())
    expect(dispatchBeforeUnload()).toBe(false)

    await flush()
    watched.stop()
    expect(watched.kinds).toEqual(['saved'])
    expect(watched.labels).toEqual([`Saved to ${PLACE}`])
    expect(store.attempts).toHaveLength(0)
  })

  it('rule V1: zoom to fit (fit) keeps the header saved, calls saveView with the new view, never saves, and never raises beforeunload', async () => {
    const { editor, store } = await setupVault()
    const before = editor.getViewport()
    const watched = watchHeaderLabels(editor)

    editor.fit()
    const after = editor.getViewport()
    expect(after).not.toEqual(before)
    expect(store.savedViews.at(-1)).toEqual(after)
    expect(dispatchBeforeUnload()).toBe(false)

    await flush()
    watched.stop()
    expect(watched.kinds).toEqual(['saved'])
    expect(watched.labels).toEqual([`Saved to ${PLACE}`])
    expect(store.attempts).toHaveLength(0)
  })

  it('rule V1: jumping to a frame (jumpToFrame, followLink) and returning (returnFromJump) keep the header saved, call saveView, never save, and never raise beforeunload', async () => {
    const { editor, store } = await setupVault()
    const start = editor.getViewport()
    const watched = watchHeaderLabels(editor)

    expect(editor.jumpToFrame('f1')).toBe(true)
    const jumped = editor.getViewport()
    expect(jumped).not.toEqual(start)
    expect(store.savedViews.at(-1)).toEqual(jumped)
    expect(dispatchBeforeUnload()).toBe(false)

    expect(editor.returnFromJump()).toBe(true)
    expect(editor.getViewport()).toEqual(start)
    expect(store.savedViews.at(-1)).toEqual(start)
    expect(dispatchBeforeUnload()).toBe(false)

    expect(editor.followLink('f2')).toBe(true)
    const linked = editor.getViewport()
    expect(linked).not.toEqual(start)
    expect(store.savedViews.at(-1)).toEqual(linked)
    expect(dispatchBeforeUnload()).toBe(false)

    await flush()
    watched.stop()
    expect(watched.kinds).toEqual(['saved'])
    expect(watched.labels).toEqual([`Saved to ${PLACE}`])
    expect(store.attempts).toHaveLength(0)
  })

  it('rule V1: starting a frame tour keeps the header saved, triggers no save, and never raises beforeunload', async () => {
    const { editor, store } = await setupVault()
    const watched = watchHeaderLabels(editor)

    // ASSUMED: frame tour renders detached previews without changing the board's viewport, so it
    // does not need to call `saveView` (only leave save state untouched and trigger no save).
    const session = editor.startFrameTour()
    expect(session).not.toBeNull()
    expect(session!.frames.length).toBeGreaterThan(0)
    expect(dispatchBeforeUnload()).toBe(false)

    await flush()
    watched.stop()
    expect(watched.kinds).toEqual(['saved'])
    expect(watched.labels).toEqual([`Saved to ${PLACE}`])
    expect(store.attempts).toHaveLength(0)
  })

  it('rule V1: a no-op view change (resetZoom at 100%, or jumping to an already-fitted frame) does not change save state or call saveView', async () => {
    const { editor, store } = await setupVault()
    expect(store.savedViews).toHaveLength(0)

    editor.resetZoom()
    expect(store.savedViews).toHaveLength(0)

    expect(editor.jumpToFrame('f1')).toBe(true)
    const countAfterFirstJump = store.savedViews.length
    expect(countAfterFirstJump).toBe(1)

    expect(editor.jumpToFrame('f1')).toBe(true)
    expect(store.savedViews).toHaveLength(countAfterFirstJump)
    expect(editor.getState().save.kind).toBe('saved')
  })
})

describe('rule V3: view changes while an edit is unsaved or saving', () => {
  it('rule V3: a view change during the half-second debounce after an edit keeps Unsaved changes, calls saveView, and lets one save fire at the original 500 ms mark', async () => {
    const { editor, store } = await setupVault()
    editor.setTitle('Edited title')
    expect(editor.getState().save.kind).toBe('dirty')
    expect(describeSave(editor.getState().save, PLACE).label).toBe('Unsaved changes')
    expect(dispatchBeforeUnload()).toBe(true)

    const watched = watchHeaderLabels(editor)
    await vi.advanceTimersByTimeAsync(300)
    expect(store.attempts).toHaveLength(0)

    // Pan, zoom, fit, jump, and return inside the remaining 200 ms.
    editor.zoomBy(1.25)
    wheelPan(40, 30)
    editor.fit()
    expect(editor.jumpToFrame('f1')).toBe(true)
    expect(editor.returnFromJump()).toBe(true)

    const viewAfter = editor.getViewport()
    expect(store.savedViews.at(-1)).toEqual(viewAfter)
    expect(editor.getState().save.kind).toBe('dirty')
    expect(watched.labels).toEqual(['Unsaved changes'])
    expect(store.attempts).toHaveLength(0)

    // 200 ms later (500 ms after the edit, only 200 ms after the view changes): the one save fires on time.
    await vi.advanceTimersByTimeAsync(200)
    expect(store.attempts).toHaveLength(1)
    expect(store.saves).toHaveLength(1)
    expect(store.saves[0]!.doc.title).toBe('Edited title')
    expect(store.saves[0]!.doc.viewport).toEqual(viewAfter)
    expect(editor.getState().save.kind).toBe('saved')

    // No extra save fires later.
    await flush()
    watched.stop()
    expect(store.attempts).toHaveLength(1)
  })

  it('rule V3: a view change while a save is in flight keeps Saving…, calls saveView, and schedules no second save after it finishes', async () => {
    const { editor, store, canvas } = await setupVault()
    store.saveGate = deferred<void>()
    editor.setTitle('In flight')
    await vi.advanceTimersByTimeAsync(500)

    expect(store.attempts).toHaveLength(1)
    expect(editor.getState().save.kind).toBe('saving')
    expect(describeSave(editor.getState().save, PLACE).label).toBe('Saving…')

    const watched = watchHeaderLabels(editor)
    editor.zoomBy(1.25)
    panByDrag(canvas, 1, 60, -40)
    const viewDuringFlight = editor.getViewport()

    expect(store.savedViews.at(-1)).toEqual(viewDuringFlight)
    expect(editor.getState().save.kind).toBe('saving')
    expect(watched.labels).toEqual(['Saving…'])

    const gate = store.saveGate
    store.saveGate = null
    gate.resolve()
    await flush()
    watched.stop()

    expect(editor.getState().save.kind).toBe('saved')
    expect(store.attempts).toHaveLength(1)
    expect(store.saves).toHaveLength(1)
  })
})

describe('rule V4: view changes while Yuriful is unreachable (or a save failed)', () => {
  it('rule V4: a view change while Yuriful is unreachable triggers no save attempt, keeps Can’t reach Yuriful, calls saveView, and preserves the retry schedule', async () => {
    const { editor, store, canvas } = await setupVault()
    store.saveError = new VaultUnreachableError()

    editor.setTitle('Offline edit')
    await vi.advanceTimersByTimeAsync(500)
    expect(store.attempts).toHaveLength(1)
    expect(editor.getState().save).toMatchObject({ kind: 'error', unreachable: true })
    expect(describeSave(editor.getState().save, PLACE).label).toBe('Can’t reach Yuriful')
    expect(dispatchBeforeUnload()).toBe(true)

    const watched = watchHeaderLabels(editor)

    // Halfway through the first 2000 ms retry wait, change the view several ways.
    await vi.advanceTimersByTimeAsync(1_000)
    editor.zoomBy(1.25)
    panByDrag(canvas, 1, 50, 20)
    editor.fit()
    expect(editor.jumpToFrame('f1')).toBe(true)
    expect(editor.returnFromJump()).toBe(true)

    expect(store.savedViews.at(-1)).toEqual(editor.getViewport())
    expect(store.attempts).toHaveLength(1)
    expect(watched.labels).toEqual(['Can’t reach Yuriful'])
    expect(dispatchBeforeUnload()).toBe(true)

    // 500 ms after the view changes (1500 ms since failure): no debounced save fires early.
    await vi.advanceTimersByTimeAsync(500)
    expect(store.attempts).toHaveLength(1)

    // At 2000 ms exact (`UNREACHABLE_RETRY_MS[0]`): automatic retry 1 fires on its own schedule.
    await vi.advanceTimersByTimeAsync(UNREACHABLE_RETRY_MS[0]! - 1_500)
    expect(store.attempts).toHaveLength(2)
    expect(watched.labels).toEqual(['Can’t reach Yuriful'])

    // Halfway through the 4000 ms wait (`UNREACHABLE_RETRY_MS[1]`): another view change does not disturb it.
    await vi.advanceTimersByTimeAsync(2_000)
    wheelPan(30, 30)
    expect(store.savedViews.at(-1)).toEqual(editor.getViewport())
    expect(store.attempts).toHaveLength(2)

    await vi.advanceTimersByTimeAsync(UNREACHABLE_RETRY_MS[1]! - 2_001)
    expect(store.attempts).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(store.attempts).toHaveLength(3)
    expect(watched.labels).toEqual(['Can’t reach Yuriful'])

    // Yuriful comes back: next scheduled try saves cleanly.
    store.saveError = null
    await vi.advanceTimersByTimeAsync(UNREACHABLE_RETRY_MS[2]!)
    watched.stop()
    expect(store.saves).toHaveLength(1)
    expect(editor.getState().save.kind).toBe('saved')
  })

  it('rule V1: a view change after a non-unreachable save error (e.g. file held) triggers no save attempt, calls saveView, and keeps Couldn’t save', async () => {
    // ASSUMED: V1 ("changing the view alone never changes the words in the header") also applies
    // during a non-unreachable save error ("Couldn’t save"), not only during "Can’t reach Yuriful" (V4).
    const { editor, store } = await setupVault()
    store.saveError = new StorageBusyError('Stored.board.jsonl is open in another program. Close it there, then Retry.')

    editor.setTitle('Held edit')
    await vi.advanceTimersByTimeAsync(500)
    expect(store.attempts).toHaveLength(1)
    expect(describeSave(editor.getState().save, PLACE).label).toBe('Couldn’t save')

    const watched = watchHeaderLabels(editor)
    editor.zoomBy(1.25)
    wheelPan(40, 20)
    expect(store.savedViews.at(-1)).toEqual(editor.getViewport())

    await flush()
    watched.stop()
    expect(store.attempts).toHaveLength(1)
    expect(watched.labels).toEqual(['Couldn’t save'])
  })
})

describe('rule V5: new folder never saved', () => {
  it('rule V5: view changes on a new vault keep Not saved yet, call saveView, trigger no save, never raise beforeunload, and carry the view into the first edit', async () => {
    const { editor, store, canvas } = await setupVault(null)
    expect(editor.getState().save).toEqual({ kind: 'new' })
    expect(describeSave(editor.getState().save, PLACE).label).toBe('Not saved yet')

    const watched = watchHeaderLabels(editor)

    editor.zoomBy(1.25)
    panByDrag(canvas, 1, 90, 45)
    wheelPan(15, -20)
    editor.fit()
    editor.zoomBy(1.25)
    const viewBeforeEdit = editor.getViewport()

    expect(store.savedViews.at(-1)).toEqual(viewBeforeEdit)
    expect(dispatchBeforeUnload()).toBe(false)

    await flush()
    expect(watched.kinds).toEqual(['new'])
    expect(watched.labels).toEqual(['Not saved yet'])
    expect(store.attempts).toHaveLength(0)

    // The first edit then saves carrying the current view.
    editor.setTitle('First board')
    await vi.advanceTimersByTimeAsync(500)
    watched.stop()
    expect(store.saves).toHaveLength(1)
    expect(store.saves[0]!.doc.title).toBe('First board')
    expect(store.saves[0]!.doc.viewport).toEqual(viewBeforeEdit)
    expect(editor.getState().save.kind).toBe('saved')
  })
})

describe('rule V6: read-only editor', () => {
  it('rule V6: a read-only editor (missing image at load) still pans and zooms, never calls saveView, and keeps Not saving', async () => {
    // Missing asset bytes -> hydrateBoard opens the board read-only.
    const { editor, store, canvas } = await setupVault({ doc: storedDoc(), assets: new Map() })
    expect(editor.getState().readOnly).not.toBeNull()
    expect(editor.getState().save.kind).toBe('unavailable')
    expect(describeSave(editor.getState().save, PLACE).label).toBe('Not saving')
    expect(store.savedViews).toEqual([])

    const watched = watchHeaderLabels(editor)
    const before = editor.getViewport()

    editor.zoomBy(1.25)
    panByDrag(canvas, 0, 70, 40) // read-only defaults to hand tool
    wheelPan(20, 15)
    editor.fit()
    expect(editor.jumpToFrame('f1')).toBe(true)
    expect(editor.returnFromJump()).toBe(true)
    editor.startFrameTour()
    editor.resetZoom()

    expect(editor.getViewport()).not.toEqual(before)
    await flush()
    watched.stop()

    expect(store.savedViews).toEqual([])
    expect(store.attempts).toHaveLength(0)
    expect(watched.kinds).toEqual(['unavailable'])
    expect(watched.labels).toEqual(['Not saving'])
  })

  it('rule V6: a read-only editor opened via a blocked BoardOpening never calls saveView', async () => {
    const store = new VaultSpyStore(null)
    store.holdLoad = false
    const assets = new FakeAssets()
    await assets.load(asset('a1'))
    const editor = new Editor(host, store, assets, undefined, { measurer: new FakeCardMeasurer(), place: PLACE })
    editors.push(editor)
    const opening: BoardOpening = { kind: 'blocked', message: 'Blocked read-only', partial: storedDoc() }
    await editor.init(Promise.resolve(opening))

    expect(editor.getState().readOnly).toBe('Blocked read-only')
    editor.zoomBy(1.5)
    wheelPan(40, 20)
    editor.fit()
    expect(editor.jumpToFrame('f1')).toBe(true)
    await flush()

    expect(store.savedViews).toEqual([])
    expect(store.attempts).toHaveLength(0)
  })

  it('rule V6: a tab that becomes read-only after a conflict stops calling saveView on later view changes', async () => {
    const { editor, store, canvas } = await setupVault()

    // Editable: view changes call saveView.
    editor.zoomBy(1.25)
    expect(store.savedViews).toHaveLength(1)

    // Conflict turns the tab read-only.
    store.saveError = new BoardConflictError()
    editor.setTitle('Conflicting edit')
    await vi.advanceTimersByTimeAsync(500)
    expect(editor.getState().readOnly).not.toBeNull()
    expect(editor.getState().save.kind).toBe('unavailable')
    store.saveError = null

    const countBeforeReadOnly = store.savedViews.length
    const viewAtConflict = editor.getViewport()
    editor.zoomBy(1.25)
    panByDrag(canvas, 0, 50, 30)
    expect(editor.getViewport()).not.toEqual(viewAtConflict)
    wheelZoom(-100)
    editor.fit()
    expect(editor.jumpToFrame('f1')).toBe(true)
    expect(editor.returnFromJump()).toBe(true)
    await flush()

    expect(store.savedViews).toHaveLength(countBeforeReadOnly)
    expect(store.attempts).toHaveLength(1)
  })
})

describe('rule V7: store without saveView (browser storage)', () => {
  it('rule V7: a store without saveView marks the board unsaved on pan, zoom, fit, jump, and return, raises beforeunload until saved, and saves the new view', async () => {
    const { editor, store, canvas } = await setupBrowser()
    expect('saveView' in store).toBe(false)

    // Zoom
    editor.zoomBy(1.25)
    expect(editor.getState().save.kind).toBe('dirty')
    expect(describeSave(editor.getState().save).label).toBe('Unsaved changes')
    expect(dispatchBeforeUnload()).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(store.saves).toHaveLength(1)
    expect(store.saves[0]!.doc.viewport).toEqual(editor.getViewport())
    expect(store.saves[0]!.entry).toBeUndefined()
    expect(editor.getState().save.kind).toBe('saved')
    expect(dispatchBeforeUnload()).toBe(false)

    // Pan
    panByDrag(canvas, 1, 60, 40)
    expect(editor.getState().save.kind).toBe('dirty')
    expect(dispatchBeforeUnload()).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(store.saves).toHaveLength(2)
    expect(store.saves[1]!.doc.viewport).toEqual(editor.getViewport())

    // Fit
    editor.fit()
    expect(editor.getState().save.kind).toBe('dirty')
    await vi.advanceTimersByTimeAsync(500)
    expect(store.saves).toHaveLength(3)
    expect(store.saves[2]!.doc.viewport).toEqual(editor.getViewport())

    // Jump and return
    expect(editor.jumpToFrame('f1')).toBe(true)
    expect(editor.getState().save.kind).toBe('dirty')
    await vi.advanceTimersByTimeAsync(500)
    expect(store.saves).toHaveLength(4)

    expect(editor.returnFromJump()).toBe(true)
    expect(editor.getState().save.kind).toBe('dirty')
    await vi.advanceTimersByTimeAsync(500)
    expect(store.saves).toHaveLength(5)
    expect(store.saves[4]!.doc.viewport).toEqual(editor.getViewport())
  })

  it('rule V7: on a store without saveView, a view change inside the half-second debounce after an edit restarts the debounce as today', async () => {
    const { editor, store } = await setupBrowser()
    editor.setTitle('Browser edit')
    await vi.advanceTimersByTimeAsync(300)
    expect(store.attempts).toHaveLength(0)

    editor.zoomBy(1.25)
    await vi.advanceTimersByTimeAsync(200) // 500 ms since edit, only 200 ms since zoom
    expect(store.attempts).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(300) // 500 ms since zoom
    expect(store.saves).toHaveLength(1)
    expect(store.saves[0]!.doc.title).toBe('Browser edit')
    expect(store.saves[0]!.doc.viewport).toEqual(editor.getViewport())
  })

  it('rule V7: on a store without saveView, a read-only editor still triggers no save on view changes', async () => {
    const { editor, store } = await setupBrowser({ doc: storedDoc(), assets: new Map() })
    expect(editor.getState().readOnly).not.toBeNull()
    editor.zoomBy(1.25)
    wheelPan(30, 30)
    await flush()
    expect(store.attempts).toHaveLength(0)
  })
})
