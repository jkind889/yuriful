import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { BoardDoc, FrameRecord, ImageRecord, ObjectRecord, Scene, StoredAsset, TextRecord } from '../model/types.ts'
import { Editor } from './Editor.ts'
import { PreviewCapture, frameSignature, mayReachFrame } from './previewCapture.ts'
import type { PreviewCaptureDeps } from './previewCapture.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, deferred, stubTextLayout } from './testing/fakes.ts'

/**
 * Rule L7 of the Slice 6 plan (docs/agent-canvas-slice-6-plan.md; spec rule 33; Spike 0 S4): frame
 * pictures drawn after a save, only for frames whose contents changed, never as part of the save.
 */

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

const frameA: FrameRecord = { id: 'A', name: 'Sleeves', left: 0, top: 0, width: 600, height: 400 }
const frameB: FrameRecord = { id: 'B', name: 'Covers', left: 2000, top: 0, width: 600, height: 400 }
const inA: ImageRecord = { type: 'image', id: 'p', left: 20, top: 20, angle: 0, assetId: 'a1', scaleX: 1, scaleY: 1, sourceWidth: 200, sourceHeight: 100, frameId: 'A' }
const inB: TextRecord = { type: 'text', id: 'n', left: 2100, top: 40, angle: 0, text: 'Loose note', fontSize: 24, width: 200, drawnHeight: 34 }
const far: TextRecord = { type: 'text', id: 'far', left: 9000, top: 9000, angle: 0, text: 'Far away', fontSize: 24, width: 200, drawnHeight: 34 }
const scene = (patch: Partial<Scene> = {}): Scene => ({ frames: [frameA, frameB], objects: [inA, inB, far], ...patch })
const moved = <T extends ObjectRecord>(rec: T, dx: number): T => ({ ...rec, left: rec.left + dx })

const DELAY = 1000

function harness(over: Partial<PreviewCaptureDeps> = {}) {
  const rendered: string[] = []
  const saved: Array<{ frameId: string; revision: string }> = []
  let busy = false
  const deps: PreviewCaptureDeps = {
    delayMs: DELAY,
    isBusy: () => busy,
    render: async (_scene, frame) => {
      rendered.push(frame.id)
      return new Blob([new Uint8Array([1])], { type: 'image/webp' })
    },
    save: async (frameId, _blob, revision) => void saved.push({ frameId, revision }),
    yieldToPage: () => Promise.resolve(),
    ...over,
  }
  const capture = new PreviewCapture(deps)
  return { capture, rendered, saved, setBusy: (b: boolean) => (busy = b) }
}

const wait = (ms = DELAY + 10) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('L7: which frames a save redraws', () => {
  it('stored() only remembers the board: nothing is drawn, asked or saved until the page is quiet', async () => {
    const render = vi.fn(async () => null)
    const isBusy = vi.fn(() => false)
    const { capture } = harness({ render, isBusy })
    capture.stored(scene(), 'r1')
    expect(render).not.toHaveBeenCalled()
    expect(isBusy).not.toHaveBeenCalled()
    await wait(DELAY - 10)
    expect(render).not.toHaveBeenCalled()
    await wait(20)
    expect(render).toHaveBeenCalledTimes(2)
  })

  it('draws every frame after the first save of the session, with the revision that save stored', async () => {
    const { capture, rendered, saved } = harness()
    capture.stored(scene(), 'r1')
    await wait()
    expect(rendered).toEqual(['A', 'B'])
    expect(saved).toEqual([{ frameId: 'A', revision: 'r1' }, { frameId: 'B', revision: 'r1' }])
  })

  it('a later save redraws only the frames whose contents changed', async () => {
    const { capture, rendered } = harness()
    capture.stored(scene(), 'r1')
    await wait()
    rendered.length = 0

    capture.stored(scene({ objects: [moved(inA, 5), inB, far] }), 'r2') // a photo in A moved
    await wait()
    expect(rendered).toEqual(['A'])

    capture.stored(scene({ objects: [moved(inA, 5), inB, moved(far, 50)] }), 'r3') // something far from both frames
    await wait()
    expect(rendered).toEqual(['A'])

    capture.stored(scene({ frames: [frameA, { ...frameB, width: 700 }], objects: [moved(inA, 5), inB, moved(far, 50)] }), 'r4') // B resized
    await wait()
    expect(rendered).toEqual(['A', 'B'])

    capture.stored(scene({ frames: [frameA, { ...frameB, width: 700 }], objects: [moved(inA, 5), { ...inB, left: 100 }, moved(far, 50)] }), 'r5') // the note left B for A: both
    await wait()
    expect(rendered).toEqual(['A', 'B', 'A', 'B'])
  })

  it('a frame removed and added back is drawn again', async () => {
    const { capture, rendered } = harness()
    capture.stored(scene(), 'r1')
    await wait()
    capture.stored(scene({ frames: [frameA] }), 'r2')
    await wait()
    capture.stored(scene(), 'r3')
    await wait()
    expect(rendered).toEqual(['A', 'B', 'B'])
  })

  it('a picture the store refuses, or that cannot be drawn yet, is tried again after the next save', async () => {
    let refuse = true
    let ready = false
    const { capture, rendered, saved } = harness({
      save: async (frameId, _b, revision) => {
        if (refuse && frameId === 'A') throw new Error('Yuriful did not keep the frame picture (503).')
        saved.push({ frameId, revision })
      },
      render: async (_s, frame) => {
        rendered.push(frame.id)
        return frame.id === 'B' && !ready ? null : new Blob([new Uint8Array([1])], { type: 'image/webp' })
      },
    })
    capture.stored(scene(), 'r1')
    await expect(wait()).resolves.not.toThrow()
    expect(saved).toEqual([])
    refuse = false
    ready = true
    capture.stored(scene(), 'r2') // nothing changed, but neither picture was kept
    await wait()
    expect(rendered).toEqual(['A', 'B', 'A', 'B'])
    expect(saved).toEqual([{ frameId: 'A', revision: 'r2' }, { frameId: 'B', revision: 'r2' }])
  })

  it('a render that throws is a frame not drawn: the others are still drawn', async () => {
    const { capture, saved } = harness({
      render: async (_s, frame) => {
        if (frame.id === 'A') throw new Error('no 2D canvas')
        return new Blob([new Uint8Array([1])])
      },
    })
    capture.stored(scene(), 'r1')
    await wait()
    expect(saved.map((s) => s.frameId)).toEqual(['B'])
  })
})

describe('pictures an earlier version of the drawing code made', () => {
  it('draws those frames once, quietly and with no save, and never again by itself', async () => {
    const { capture, rendered, saved, setBusy } = harness()
    setBusy(true)
    capture.outdated(['B', 'gone'], scene, 'r0')
    await wait()
    expect(rendered).toEqual([])
    setBusy(false)
    await wait()
    expect(saved).toEqual([{ frameId: 'B', revision: 'r0' }])
    await wait(DELAY * 100)
    expect(rendered).toEqual(['B'])
  })

  it('one that cannot be kept waits for the next save instead of being tried in a loop', async () => {
    let refuse = true
    const { capture, rendered } = harness({ save: async () => { if (refuse) throw new Error('503') } })
    capture.outdated(['B'], scene, 'r0')
    await wait(DELAY * 100)
    expect(rendered).toEqual(['B'])
    refuse = false
    capture.stored(scene(), 'r1')
    await wait(DELAY * 100)
    expect(rendered).toEqual(['B', 'A', 'B'])
  })

  it('a save before they are drawn takes their place and draws every frame', async () => {
    const { capture, saved } = harness()
    capture.outdated(['B'], scene, 'r0')
    capture.stored(scene(), 'r1')
    await wait()
    expect(saved).toEqual([{ frameId: 'A', revision: 'r1' }, { frameId: 'B', revision: 'r1' }])
  })

  it('no outdated picture: opening a board draws nothing', async () => {
    const { capture, rendered } = harness()
    capture.outdated([], scene, 'r0')
    await wait(DELAY * 100)
    expect(rendered).toEqual([])
  })
})

describe('L7: never in the person’s way', () => {
  it('waits while a gesture or text edit is under way, then draws', async () => {
    const { capture, rendered, setBusy } = harness()
    setBusy(true)
    capture.stored(scene(), 'r1')
    await wait()
    await wait()
    expect(rendered).toEqual([])
    setBusy(false)
    await wait()
    expect(rendered).toEqual(['A', 'B'])
  })

  it('stops between frames when the person starts something, and finishes the rest later', async () => {
    let busyNow = false
    const rendered: string[] = []
    const { capture, saved } = harness({
      render: async (_s, frame) => {
        rendered.push(frame.id)
        busyNow = true // the person grabs something while A is drawn
        return new Blob([new Uint8Array([1])])
      },
      isBusy: () => busyNow,
    })
    capture.stored(scene(), 'r1')
    await wait()
    expect(rendered).toEqual(['A'])
    busyNow = false
    await wait()
    expect(rendered).toEqual(['A', 'B']) // A was kept: not drawn twice
    expect(saved.map((s) => s.frameId)).toEqual(['A', 'B'])
  })

  it('a newer save while it draws starts again from the newer board', async () => {
    const gate = deferred<void>()
    const seen: Array<[string, string]> = []
    let first = true
    const { capture } = harness({
      render: async (s, frame) => {
        seen.push([frame.id, String(s.objects[0]!.left)])
        if (first) {
          first = false
          await gate.promise
        }
        return new Blob([new Uint8Array([1])])
      },
    })
    capture.stored(scene(), 'r1')
    await wait()
    capture.stored(scene({ objects: [moved(inA, 7), inB, far] }), 'r2')
    gate.resolve()
    await wait()
    await wait()
    // A from r1 was under way; B of r1 is skipped; A is drawn again from r2 (B unchanged since r1 was never kept, so drawn too).
    expect(seen).toEqual([['A', '20'], ['A', '27'], ['B', '27']])
  })

  it('dispose() cancels a waiting run and never saves a picture drawn before it', async () => {
    const gate = deferred<void>()
    const { capture, saved, rendered } = harness({
      render: async (_s, frame) => {
        rendered.push(frame.id)
        await gate.promise
        return new Blob([new Uint8Array([1])])
      },
    })
    capture.stored(scene(), 'r1')
    await wait()
    capture.dispose()
    gate.resolve()
    await wait()
    expect(saved).toEqual([])
    expect(rendered).toEqual(['A'])

    const other = harness()
    other.capture.stored(scene(), 'r1')
    other.capture.dispose()
    await wait()
    expect(other.rendered).toEqual([])
  })

  it('forgets a deleted frame immediately on stored(), so Delete -> Save -> Undo before the delay re-captures it', async () => {
    const h = harness()
    h.capture.stored(scene({ frames: [frameA], objects: [inA] }), 'r1')
    await wait()
    expect(h.saved).toEqual([{ frameId: 'A', revision: 'r1' }])

    // Delete frame A and save, then Undo and save again before the 1.5s preview delay runs.
    h.capture.stored(scene({ frames: [], objects: [inA] }), 'r2')
    h.capture.stored(scene({ frames: [frameA], objects: [inA] }), 'r3')
    await wait()
    expect(h.saved).toEqual([
      { frameId: 'A', revision: 'r1' },
      { frameId: 'A', revision: 'r3' },
    ])
  })
})

describe('L7: the frame signature', () => {
  it('refreshes the picture when only the fill changes', () => {
    expect(frameSignature(scene(), frameA)).not.toBe(frameSignature(scene(), { ...frameA, fill: 'transparent' }))
  })

  it('counts what may reach the frame, what it owns, and any image of unknown size; not what lies far away', () => {
    expect(mayReachFrame(inA, frameA)).toBe(true)
    expect(mayReachFrame(far, frameA)).toBe(false)
    expect(mayReachFrame({ ...inA, sourceWidth: undefined, sourceHeight: undefined, left: 9000 }, frameA)).toBe(true)
    // Turned 90° about its top-left, a wide image left of the frame reaches into it.
    const turned: ImageRecord = { ...inA, frameId: undefined, left: -50, top: -300, angle: 90, sourceWidth: 1000 }
    expect(mayReachFrame(turned, frameA)).toBe(true)
    const owned: TextRecord = { ...far, frameId: 'A' }
    expect(frameSignature(scene({ objects: [owned] }), frameA)).not.toBe(frameSignature(scene({ objects: [{ ...owned, text: 'Changed' }] }), frameA))
    expect(frameSignature(scene({ objects: [far] }), frameA)).toBe(frameSignature(scene({ objects: [{ ...far, text: 'Changed' }] }), frameA))
  })
})

// ---- the editor's side: after the save, never part of it ------------------------------------------

describe('L7: the editor draws frame pictures only after a save succeeded, and they never touch saving', () => {
  const asset = (id: string): StoredAsset => ({ id, name: `${id}.png`, type: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer })
  let host: HTMLDivElement
  let restoreLayout = () => {}
  const editors: Editor[] = []

  beforeEach(() => {
    restoreLayout = stubTextLayout()
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('createImageBitmap', undefined)
    // A 2D context that draws nothing, and a toBlob that encodes nothing: jsdom has neither.
    const ctx = new Proxy({}, { get: (_t, key) => (key === 'measureText' ? () => ({ width: 0 }) : () => {}), set: () => true })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ctx) as unknown as HTMLCanvasElement['getContext'])
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done: BlobCallback, type?: string) {
      done(new Blob([new Uint8Array([1])], { type: type ?? 'image/png' }))
    })
    host = document.createElement('div')
    document.body.appendChild(host)
  })
  afterEach(() => {
    restoreLayout()
    editors.splice(0).forEach((e) => e.dispose())
    host.remove()
    document.body.replaceChildren()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function setup(saveFramePreview?: (frameId: string, blob: Blob, revision: string) => Promise<void>) {
    const doc: BoardDoc = { ...createEmptyDoc(), title: 'Pictures', frames: [frameA], objects: [{ ...inA, frameId: 'A' }] }
    const store = new SpyStore({ doc, assets: new Map([['a1', asset('a1')]]) })
    store.holdLoad = false
    if (saveFramePreview) (store as unknown as { saveFramePreview: typeof saveFramePreview }).saveFramePreview = saveFramePreview
    const editor = new Editor(host, store, new FakeAssets(), undefined, { measurer: new FakeCardMeasurer() })
    editors.push(editor)
    await editor.init()
    return { editor, store }
  }

  it('a store that refuses every picture leaves the save state “Saved”, with no notice and the history as it was', async () => {
    const calls: string[] = []
    const { editor, store } = await setup(async (frameId) => {
      calls.push(frameId)
      throw new Error('Yuriful did not keep the frame picture (507).')
    })
    editor.setTitle('Renamed')
    for (let i = 0; i < 200 && store.saves.length === 0; i++) await vi.advanceTimersByTimeAsync(50)
    expect(calls).toEqual([]) // stored, and not drawn yet
    const inner = editor as unknown as { history: { current: Scene } }
    const before = { state: editor.getState(), history: structuredClone(inner.history.current) }
    expect(before.state.save.kind).toBe('saved')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(store.saves).toHaveLength(1)
    expect(calls).toEqual(['A'])
    const state = editor.getState()
    expect(state.save).toEqual(before.state.save)
    expect(state.notice).toBeNull()
    expect([state.canUndo, state.canRedo]).toEqual([before.state.canUndo, before.state.canRedo])
    expect(inner.history.current).toEqual(before.history)
    // Nothing more was saved because of it.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(store.saves).toHaveLength(1)
  })

  it('nothing is drawn while a save is on its way; the picture names the revision that save stored', async () => {
    const calls: Array<{ frameId: string; revision: string; savesThen: number; type: string }> = []
    const { editor, store } = await setup(async (frameId, blob, revision) => void calls.push({ frameId, revision, savesThen: store.saves.length, type: blob.type }))
    store.saveGate = deferred<void>()
    editor.setTitle('Renamed')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(calls).toEqual([])
    store.saveGate.resolve()
    store.saveGate = null
    await vi.advanceTimersByTimeAsync(10_000)
    expect(calls).toEqual([{ frameId: 'A', revision: expect.stringMatching(/^spy-\d+$/) as unknown as string, savesThen: 1, type: 'image/webp' }])
  })

  it('a failed save draws nothing', async () => {
    const calls: string[] = []
    const { editor, store } = await setup(async (frameId) => void calls.push(frameId))
    store.saveError = new Error('disk full')
    editor.setTitle('Renamed')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(calls).toEqual([])
  })

  it('a store without frame pictures (the browser’s own) draws nothing', async () => {
    const toBlob = vi.mocked(HTMLCanvasElement.prototype.toBlob)
    const { editor, store } = await setup()
    editor.setTitle('Renamed')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(store.saves.length).toBeGreaterThan(0)
    expect(toBlob).not.toHaveBeenCalled()
  })
})
