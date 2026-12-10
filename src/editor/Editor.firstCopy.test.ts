/**
 * Slice 2d: the editor opening a board as the first copy or rule 33a decided (`init(opening)`):
 * read-only with its sentence and nothing loaded, saved or pruned; or loaded from the store, with
 * the copy's notice shown once the board is open.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import type { BoardDoc, StoredAsset } from '../model/types.ts'
import { copiedNotice, movedToVaultMessage } from '../persistence/firstCopy.ts'
import type { BoardOpening, CopyOffer } from '../persistence/firstCopy.ts'
import { Editor } from './Editor.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, stubTextLayout } from './testing/fakes.ts'

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

const asset = (id: string): StoredAsset => ({ id, name: `${id}.png`, type: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer })

const browserDoc = (): BoardDoc => ({
  ...createEmptyDoc(),
  title: 'Moved Board',
  objects: [
    { type: 'image', id: 'img-1', left: 10, top: 20, angle: 0, assetId: 'a1', scaleX: 1, scaleY: 1 },
    { type: 'text', id: 'txt-1', left: 300, top: 40, angle: 0, text: 'keep me', fontSize: 24, width: 240 },
  ],
  viewport: { zoom: 1.5, panX: 110, panY: 70 },
})

let host: HTMLDivElement
const editors: Editor[] = []
const make = (store: SpyStore, assets = new FakeAssets()) => {
  const e = new Editor(host, store, assets, undefined, { measurer: new FakeCardMeasurer(), place: 'Studio' })
  editors.push(e)
  return e
}
const flush = () => vi.advanceTimersByTimeAsync(10_000)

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
  document.body.appendChild(host)
})
afterEach(() => {
  restoreLayout()
  editors.splice(0).forEach((e) => e.dispose())
  host.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Editor.init with an opening (Slice 2d)', () => {
  it.each([
    ['the copy failed', 'Your board could not be copied to Studio: Can’t reach Yuriful. Nothing was changed. Reload to try again.'],
    ['rule 33a', movedToVaultMessage('Studio')],
  ])('read-only (%s): the board shown with its sentence, its store never loaded, and nothing saved or pruned after edits', async (_what, message) => {
    const store = new SpyStore(null)
    const load = vi.spyOn(store, 'load')
    const assets = new FakeAssets()
    await assets.load(asset('a1')) // the opening decoded the browser's images in the editor's own cache
    const editor = make(store, assets)
    const opening: BoardOpening = { kind: 'blocked', message, partial: browserDoc() }
    await editor.init(Promise.resolve(opening))

    const state = editor.getState()
    expect(state.ready).toBe(true)
    expect(state.readOnly).toBe(message)
    expect(state.title).toBe('Moved Board')
    expect(state.objectCount).toBe(2)
    expect(state.viewport).toEqual({ zoom: 1.5, panX: 110, panY: 70 })
    expect(state.notice).toBeNull()
    expect(load).not.toHaveBeenCalled()

    editor.setTitle('must not save')
    editor.addText()
    editor.selectAll()
    editor.deleteSelection()
    await flush()
    expect(store.attempts).toHaveLength(0)
    expect(store.prunes).toHaveLength(0)
    expect(editor.getState().title).toBe('Moved Board')
  })

  it('loaded from the store with the copy’s notice: shown once the board is open, not before, and the board is editable', async () => {
    const store = new SpyStore({ doc: browserDoc(), assets: new Map([['a1', asset('a1')]]) })
    const editor = make(store)
    let open!: (o: BoardOpening) => void
    const opening = new Promise<BoardOpening>((resolve) => (open = resolve))
    const init = editor.init(opening)
    await flush()
    expect(editor.getState().ready).toBe(false)
    expect(editor.getState().notice).toBeNull()

    open({ kind: 'load', notice: copiedNotice('Studio') })
    await flush()
    expect(editor.getState().ready).toBe(false) // the store's load is still held
    expect(editor.getState().notice).toBeNull()
    store.releaseLoad()
    await init

    const state = editor.getState()
    expect(state.ready).toBe(true)
    expect(state.readOnly).toBeNull()
    expect(state.title).toBe('Moved Board')
    expect(state.notice).toMatchObject({ kind: 'info', message: 'Your board was copied to Studio. The copy in this browser is unchanged.' })

    editor.setTitle('Edited in vault')
    await flush()
    expect(store.saves.map((s) => s.doc.title)).toEqual(['Edited in vault'])
  })

  it('loaded from the store without a notice (a new board, or a refused copy): no notice', async () => {
    const store = new SpyStore(null)
    store.holdLoad = false
    const editor = make(store)
    await editor.init(Promise.resolve({ kind: 'load' }))
    expect(editor.getState().ready).toBe(true)
    expect(editor.getState().readOnly).toBeNull()
    expect(editor.getState().notice).toBeNull()
  })

  it('an opening that fails opens read-only and saves nothing', async () => {
    const store = new SpyStore(null)
    store.holdLoad = false
    const editor = make(store)
    await editor.init(Promise.reject(new Error('boom')))
    expect(editor.getState().readOnly).toContain('boom')
    editor.setTitle('x')
    await flush()
    expect(store.attempts).toHaveLength(0)
  })

  it('disposed while the opening runs: nothing is shown and nothing loaded', async () => {
    const store = new SpyStore(null)
    const load = vi.spyOn(store, 'load')
    const editor = make(store)
    let open!: (o: BoardOpening) => void
    const init = editor.init(new Promise<BoardOpening>((resolve) => (open = resolve)))
    editor.dispose()
    open({ kind: 'load', notice: copiedNotice('Studio') })
    await init
    expect(load).not.toHaveBeenCalled()
  })
})

describe('Editor.init with the copy offered (2f, rule O10)', () => {
  const offer = (): CopyOffer => ({ message: 'Your board in this browser can be copied to Studio.', copy: async () => ({ kind: 'new' }) })

  it('the folder’s own load comes back empty: the strip shows over the new empty board', async () => {
    const store = new SpyStore(null)
    store.holdLoad = false
    const editor = make(store)
    const offered = offer()
    await editor.init(Promise.resolve({ kind: 'load', offer: offered }))
    expect(editor.getState().readOnly).toBeNull()
    expect(editor.getState().copyOffer).toEqual({ message: offered.message, copying: false })
  })

  it('the folder’s own load brings back a board (another tab copied first): the board opens and the strip is dropped, silently', async () => {
    const store = new SpyStore({ doc: browserDoc(), assets: new Map([['a1', asset('a1')]]) })
    store.holdLoad = false
    const editor = make(store)
    await editor.init(Promise.resolve({ kind: 'load', offer: offer() }))
    const state = editor.getState()
    expect(state.ready).toBe(true)
    expect(state.readOnly).toBeNull()
    expect(state.title).toBe('Moved Board')
    expect(state.copyOffer).toBeNull()
    expect(state.notice).toBeNull()

    void editor.copyOffered() // nothing is offered, so nothing is copied
    editor.setTitle('Edited in vault')
    await flush()
    expect(editor.getState().copyOffer).toBeNull()
    expect(store.saves.map((s) => s.doc.title)).toEqual(['Edited in vault'])
  })
})
