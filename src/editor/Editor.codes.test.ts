import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyDoc } from '../model/doc.ts'
import { isValidItemCode } from '../model/itemCodes.ts'
import type { BoardDoc, FrameRecord, ObjectRecord, Scene, StoredAsset } from '../model/types.ts'
import { Autosaver } from '../persistence/autosave.ts'
import { VaultUnreachableError } from '../persistence/boardStore.ts'
import type { BoardStore, RevisionToken } from '../persistence/boardStore.ts'
import { BOARD_CLIPBOARD_TYPE } from './boardClipboard.ts'
import { Editor } from './Editor.ts'
import { idOf } from './objects.ts'
import { canvasOf, dragBy, press, release, tick } from './testing/drive.ts'
import { ActiveSelection } from './testing/fakeFabric.ts'
import type { FakeObject } from './testing/fakeFabric.ts'
import { FakeAssets, FakeCardMeasurer, SpyStore, stubTextLayout } from './testing/fakes.ts'

/**
 * The tab's side of step 6a (agent canvas, Slice 6 plan, rules L2 and L3): the codes a save stores,
 * kept by the editor across edits, undo and redo, and fresh on copies. The rules themselves are tested
 * in `src/model/itemCodes.rules.test.ts`.
 */

vi.mock('fabric', () => import('./testing/fakeFabric.ts'))

const asset = (id: string): StoredAsset => ({ id, name: `${id}.png`, type: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer })
const frame: FrameRecord = { id: 'F', name: 'Sleeves', left: 0, top: 0, width: 600, height: 400 }
const pic: ObjectRecord = { type: 'image', id: 'p', left: 20, top: 20, angle: 0, assetId: 'a1', scaleX: 1, scaleY: 1, frameId: 'F' }
const note: ObjectRecord = { type: 'text', id: 'n', left: 800, top: 40, angle: 0, text: 'Loose note', fontSize: 24, width: 200 }

let host: HTMLDivElement
const editors: Editor[] = []
const flush = () => vi.advanceTimersByTimeAsync(10_000)

async function setup(frames: FrameRecord[] = [frame], objects: ObjectRecord[] = [pic, note]) {
  const doc: BoardDoc = { ...createEmptyDoc(), title: 'Codes', frames, objects }
  const store = new SpyStore({ doc, assets: new Map([['a1', asset('a1')]]) })
  store.holdLoad = false
  const editor = new Editor(host, store, new FakeAssets(), undefined, { measurer: new FakeCardMeasurer() })
  editors.push(editor)
  await editor.init()
  const canvas = canvasOf(editor)
  const obj = (id: string) => canvas.objects.find((o) => idOf(o as never) === id) as FakeObject
  const select = (...ids: string[]) => {
    const objs = ids.map(obj)
    canvas.setActiveObject(objs.length === 1 ? objs[0]! : new ActiveSelection(objs))
    editor.getState()
  }
  const inner = editor as unknown as { history: { current: Scene } }
  const last = () => store.saves.at(-1)?.doc
  const codes = (doc: BoardDoc | undefined = last()) => new Map([...(doc?.frames ?? []), ...(doc?.objects ?? [])].map((r) => [r.id, r.code]))
  return { editor, store, canvas, obj, select, inner, last, codes }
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

describe('L3: what a save stores for codes', () => {
  it('L3: opening a board without codes and only panning or zooming stores no code', async () => {
    const { editor, store, codes } = await setup()
    editor.zoomBy(2)
    await flush()
    expect(store.saves).toHaveLength(1) // the browser's own store saves the view (V7): a save with no change of yours
    for (const doc of store.saves.map((s) => s.doc)) expect([...codes(doc).values()].every((c) => c === undefined)).toBe(true)
  })

  it('L3: a change of yours gives every frame and item a code; the history and canvas hold none', async () => {
    const { editor, inner, codes } = await setup()
    editor.setTitle('Renamed')
    await flush()
    const given = codes()
    expect([...given.keys()]).toEqual(['F', 'p', 'n'])
    for (const [id, c] of given) expect(isValidItemCode(c), id).toBe(true)
    expect(new Set(given.values()).size).toBe(3)
    for (const rec of [...inner.history.current.frames, ...inner.history.current.objects]) expect(rec).not.toHaveProperty('code')
  })

  it('L3: an item keeps its code across moves, later saves, undo and redo', async () => {
    const { editor, canvas, obj, codes } = await setup()
    editor.setTitle('Renamed')
    await flush()
    const first = codes()
    const t = press(canvas, obj('n'))
    dragBy(canvas, t, 40, 10)
    release(canvas, t)
    await tick()
    await flush()
    expect(codes()).toEqual(first)
    editor.undo()
    await flush()
    expect(codes()).toEqual(first)
    editor.redo()
    await flush()
    expect(codes()).toEqual(first)
  })

  it('L3: an item deleted, saved without it, then brought back by undo comes back with its own code', async () => {
    const { editor, select, codes, last } = await setup()
    editor.setTitle('Renamed')
    await flush()
    const noteCode = codes().get('n')
    select('n')
    editor.deleteSelection()
    await flush()
    expect(last()!.objects.map((o) => o.id)).not.toContain('n')
    editor.undo()
    await flush()
    expect(codes().get('n')).toBe(noteCode)
  })

  it('L3: codes stored on the board are kept from the first save on (nothing is regenerated)', async () => {
    const { editor, codes } = await setup([{ ...frame, code: 'F3' }], [{ ...pic, code: 'K4' }, { ...note, code: 'X9Y' }])
    editor.setTitle('Renamed')
    await flush()
    expect(codes()).toEqual(new Map([['F', 'F3'], ['p', 'K4'], ['n', 'X9Y']]))
  })

  it('L3: Duplicate gives the copies fresh codes; the originals keep theirs', async () => {
    const { editor, select, codes, last } = await setup([{ ...frame, code: 'F3' }], [{ ...pic, code: 'K4' }, { ...note, code: 'X9Y' }])
    select('F', 'n')
    editor.duplicateSelection()
    await flush()
    const saved = codes()
    expect(saved.get('F')).toBe('F3')
    expect(saved.get('p')).toBe('K4')
    expect(saved.get('n')).toBe('X9Y')
    expect(last()!.frames.length + last()!.objects.length).toBe(6)
    for (const [id, c] of saved) expect(isValidItemCode(c), id).toBe(true)
    expect(new Set(saved.values()).size).toBe(6)
  })

  it('L3: a paste gives the pasted copies fresh codes, even from a clipboard that carries codes', async () => {
    const { codes, last } = await setup([{ ...frame, code: 'F3' }], [{ ...pic, code: 'K4' }, { ...note, code: 'X9Y' }])
    const payload = JSON.stringify({
      yuriful: 1,
      board: { version: 1, title: 'Clipboard', objects: [{ ...note, id: 'other', code: 'X9Y' }], viewport: { zoom: 1, panX: 0, panY: 0 } },
      selected: ['other'],
    })
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { getData: (t: string) => (t === BOARD_CLIPBOARD_TYPE ? payload : ''), types: [BOARD_CLIPBOARD_TYPE], files: [], items: [] } })
    document.body.dispatchEvent(event)
    await flush()
    const saved = codes()
    expect(last()!.objects).toHaveLength(3)
    expect(saved.get('n')).toBe('X9Y')
    const pasted = last()!.objects.find((o) => !['p', 'n'].includes(o.id))!
    expect(isValidItemCode(pasted.code)).toBe(true)
    expect(pasted.code).not.toBe('X9Y')
  })

  it('L3: a retry after a lost reply and a closing save while a save is in flight send the exact same codes', async () => {
    const initial: BoardDoc = { ...createEmptyDoc(), title: 'Codes', frames: [frame], objects: [pic, note] }
    const current: BoardDoc = { ...initial, title: 'Edited' }
    const sent: BoardDoc[] = []
    const closing: BoardDoc[] = []
    let releaseFirst: (() => void) | null = null
    let attempt = 0
    const store: BoardStore = {
      load: async () => ({ doc: initial, assets: new Map(), token: { kind: 'rev', rev: 'r1' } }),
      save: async (doc) => {
        sent.push(doc)
        attempt++
        if (attempt === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve
          })
          throw new VaultUnreachableError('lost reply')
        }
        return { kind: 'rev', rev: `r${attempt + 1}` }
      },
      sendClosing: (doc) => {
        closing.push(doc)
        return true
      },
      pruneAssets: async () => {},
    }
    const saver = new Autosaver({ store, getDoc: () => current, bytes: () => undefined, onStatus: () => {} })
    const r1: RevisionToken = { kind: 'rev', rev: 'r1' }
    saver.markLoaded(r1, initial)
    saver.markDirty()
    const firstFlush = saver.flush()
    // While save 1 is in flight, the tab hides and sends a closing save.
    saver.hide()
    expect(closing).toHaveLength(1)
    expect(sent).toHaveLength(1)
    const codesOf = (d: BoardDoc) => [...d.frames, ...d.objects].map((r) => [r.id, r.code])
    expect(codesOf(closing[0]!)).toEqual(codesOf(sent[0]!))
    expect(codesOf(sent[0]!).every(([, c]) => isValidItemCode(c))).toBe(true)

    // Save 1 fails with a lost reply; retry sends the exact same codes.
    releaseFirst!()
    await firstFlush
    await saver.retry()
    expect(sent).toHaveLength(2)
    expect(codesOf(sent[1]!)).toEqual(codesOf(sent[0]!))

    // A quiet view-only save after reverting an unsaved change before any save succeeded adds no codes.
    let quietCurrent: BoardDoc = { ...initial, title: 'Temp' }
    const quietSent: BoardDoc[] = []
    let failNext = true
    const quietStore: BoardStore = {
      load: async () => ({ doc: initial, assets: new Map(), token: r1 }),
      save: async (doc) => {
        quietSent.push(doc)
        if (failNext) {
          failNext = false
          throw new VaultUnreachableError('offline')
        }
        return { kind: 'rev', rev: 'r2' }
      },
      pruneAssets: async () => {},
    }
    const quietSaver = new Autosaver({ store: quietStore, getDoc: () => quietCurrent, bytes: () => undefined, onStatus: () => {} })
    quietSaver.markLoaded(r1, initial)
    quietSaver.markDirty()
    await quietSaver.flush()
    expect(quietSent).toHaveLength(1)
    quietCurrent = { ...initial, viewport: { zoom: 1.5, panX: 10, panY: 20 } }
    await quietSaver.retry()
    expect(quietSent).toHaveLength(2)
    expect([...quietSent[1]!.frames, ...quietSent[1]!.objects].every((r) => r.code === undefined)).toBe(true)
    saver.dispose()
    quietSaver.dispose()
  })
})
